from __future__ import annotations

import gc
import tracemalloc
import wave
import weakref
from collections.abc import Callable
from pathlib import Path
from types import SimpleNamespace as NS

import numpy as np
import pytest

from hnca_stt import asr as asr_module
from hnca_stt.asr import SAMPLE_RATE, AsrError, Transcriber

FRAME = 160  # 10 ms
WINDOW = 10.0
MARGIN = 1.0


def write_wav(path: Path, seconds: float, bursts: list[tuple[float, float]] | None = None, rate: int = SAMPLE_RATE) -> Path:
    """WAV 16-bit mono: yên lặng, cộng các đoạn âm 440 Hz ở `bursts` (giây)."""
    samples = np.zeros(round(seconds * rate), dtype=np.int16)
    for start, end in bursts or []:
        first, last = round(start * rate), round(end * rate)
        t = np.arange(last - first) / rate
        samples[first:last] = (0.5 * 32767 * np.sin(2 * np.pi * 440 * t)).astype(np.int16)
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(rate)
        handle.writeframes(samples.tobytes())
    return path


class FakeModel:
    """Nghe âm thật trong mảng nhận được: mỗi đoạn âm liền nhau thành một từ, chữ là độ dài đoạn tính bằng mili giây
    (mỗi từ của bài test có độ dài riêng nên nhận ra được từ nào xuất hiện mấy lần). Ba từ gom thành một segment."""

    def __init__(self, words_per_segment: int = 3) -> None:
        self.calls: list[tuple[np.ndarray, dict]] = []
        self._per_segment = words_per_segment

    def transcribe(self, audio: np.ndarray, **kwargs: object) -> tuple[list[NS], NS]:
        self.calls.append((audio, kwargs))
        frames = len(audio) // FRAME
        active = np.square(audio[: frames * FRAME]).reshape(frames, FRAME).mean(axis=1) > 0.01
        words: list[NS] = []
        start: int | None = None
        for index, flag in enumerate([*active.tolist(), False]):
            if flag and start is None:
                start = index
            elif not flag and start is not None:
                duration_ms = (index - start) * 10
                words.append(NS(word=f" {duration_ms}", start=start * 0.01, end=index * 0.01, probability=0.9))
                start = None
        segments = [
            NS(start=chunk[0].start, end=chunk[-1].end, words=chunk)
            for chunk in (words[i : i + self._per_segment] for i in range(0, len(words), self._per_segment))
        ]
        return segments, NS()


class LengthOnlyModel:
    """Chỉ ghi độ dài mảng nhận được, không giữ mảng lại, để đo bộ nhớ của chính `Transcriber`."""

    def __init__(self) -> None:
        self.lengths: list[int] = []

    def transcribe(self, audio: np.ndarray, **_kwargs: object) -> tuple[list[NS], NS]:
        self.lengths.append(len(audio))
        return [], NS()


def transcriber(model: FakeModel | LengthOnlyModel, **options: float) -> Transcriber:
    settings = {"window_seconds": WINDOW, "margin_seconds": MARGIN, "silence_search_seconds": 2.5, **options}
    return Transcriber("/models/pho", 4, lambda _d, _t: model, **settings)


def numbered_words(starts: list[float]) -> list[tuple[float, float]]:
    """Từ thứ i bắt đầu ở `starts[i]` và dài (200 + 10 * i) ms, nên mỗi từ có độ dài riêng."""
    return [(round(start, 3), round(start + (200 + 10 * i) / 1000, 3)) for i, start in enumerate(starts)]


def heard(segments: list) -> list[tuple[str, float, float]]:
    return [(w.w, round(w.s, 3), round(w.e, 3)) for segment in segments for w in segment.words]


def expected(words: list[tuple[float, float]]) -> list[tuple[str, float, float]]:
    return [(str(round((e - s) * 1000)), s, e) for s, e in words]


def test_transcribe_passes_the_contract_parameters_and_converts_words(tmp_path: Path) -> None:
    wav = write_wav(tmp_path / "a.wav", 3.0, [(0.0, 0.4), (0.5, 1.0)])
    model = FakeModel(words_per_segment=2)
    loads: list[tuple[str, int]] = []

    def factory(model_dir: str, threads: int) -> FakeModel:
        loads.append((model_dir, threads))
        return model

    result = Transcriber("/models/pho", 4, factory).transcribe(wav)

    assert loads == [("/models/pho", 4)]
    assert len(model.calls) == 1
    audio, kwargs = model.calls[0]
    assert kwargs == {"language": "vi", "beam_size": 5, "word_timestamps": True, "vad_filter": True}
    assert isinstance(audio, np.ndarray) and audio.dtype == np.float32 and len(audio) == 3 * SAMPLE_RATE
    assert [(s.start, s.end) for s in result] == [(0.0, 1.0)]
    assert [(w.w, w.s, w.e, w.p) for w in result[0].words] == [("400", 0.0, 0.4, 0.9), ("500", 0.5, 1.0, 0.9)]


def test_a_segment_without_words_and_blank_words_survive_as_before(tmp_path: Path) -> None:
    class Raw:
        def transcribe(self, _audio: np.ndarray, **_kwargs: object) -> tuple[list[NS], NS]:
            word = NS(word=" ", start=0.4, end=0.5, probability=0.1)
            return [NS(start=0.0, end=1.0, words=[word]), NS(start=2.0, end=3.0, words=None)], NS()

    result = Transcriber("/m", 1, lambda _d, _t: Raw()).transcribe(write_wav(tmp_path / "a.wav", 3.0))

    assert [(s.start, s.end, s.words) for s in result] == [(0.0, 1.0, []), (2.0, 3.0, [])]


def test_every_word_comes_out_once_with_its_global_time_when_the_cuts_fall_in_silence(tmp_path: Path) -> None:
    # Ba mốc đều đặn ở 10, 20, 30 giây; mỗi mốc rơi vào một khoảng lặng dài hơn hai giây.
    starts = [0.5, 1.8, 3.1, 4.4, 5.7, 7.0, 8.3, 9.2] + [x + 10.6 for x in (1.0, 2.3, 3.6, 4.9, 6.2, 7.5, 8.4)]
    starts += [x + 20.6 for x in (1.0, 2.3, 3.6, 4.9, 6.2, 7.5, 8.4)] + [x + 30.6 for x in (1.0, 2.3, 3.6)]
    words = numbered_words(starts)
    wav = write_wav(tmp_path / "long.wav", 36.0, words)
    model = FakeModel()

    result = transcriber(model).transcribe(wav)

    assert heard(result) == expected(words)
    assert len(model.calls) == 4


def test_each_model_call_receives_at_most_one_window_plus_its_margins(tmp_path: Path) -> None:
    words = numbered_words([1.0, 12.0, 23.0, 34.0])
    wav = write_wav(tmp_path / "long.wav", 36.0, words)
    model = FakeModel()

    transcriber(model).transcribe(wav)

    longest = (WINDOW + 2 * MARGIN) * SAMPLE_RATE
    assert len(model.calls) >= 4
    for audio, _kwargs in model.calls:
        assert isinstance(audio, np.ndarray) and audio.dtype == np.float32
        assert len(audio) <= longest
    assert sum(len(audio) for audio, _ in model.calls) < 36 * SAMPLE_RATE + len(model.calls) * 2 * MARGIN * SAMPLE_RATE + 1


@pytest.mark.parametrize(
    "straddler",
    [(9.5, 10.2), (9.8, 10.5)],
    ids=["middle-before-the-cut", "middle-after-the-cut"],
)
def test_a_word_across_a_cut_is_neither_repeated_nor_lost(tmp_path: Path, straddler: tuple[float, float]) -> None:
    # Không tìm chỗ lặng nên mốc cắt cố định ở 10 giây, đúng giữa từ.
    words = [(3.0, 3.3), straddler, (12.0, 12.4)]
    wav = write_wav(tmp_path / "cut.wav", 15.0, words)
    model = FakeModel()

    result = transcriber(model, silence_search_seconds=0).transcribe(wav)

    assert heard(result) == expected(words)
    assert len(model.calls) == 2


def test_a_cut_with_no_margin_would_split_the_straddling_word(tmp_path: Path) -> None:
    wav = write_wav(tmp_path / "cut.wav", 15.0, [(9.8, 10.5)])

    result = transcriber(FakeModel(), silence_search_seconds=0, margin_seconds=0).transcribe(wav)

    assert heard(result) != expected([(9.8, 10.5)])


def test_the_cut_moves_to_the_quietest_stretch_near_the_even_mark(tmp_path: Path) -> None:
    # Từ nói liền nhau quanh mốc 10 giây (kẽ hở 0.2 giây); khoảng lặng thật duy nhất là 11.28–12.08: mốc cắt phải rơi vào đó.
    words = numbered_words([8.0, 8.4, 8.81, 9.23, 9.66, 10.10, 10.55, 11.01, 12.08, 12.56])
    wav = write_wav(tmp_path / "quiet.wav", 15.0, words)
    model = FakeModel()

    result = transcriber(model).transcribe(wav)

    assert heard(result) == expected(words)
    first_window, second_window = model.calls[0][0], model.calls[1][0]
    cut = (len(first_window) / SAMPLE_RATE) - MARGIN
    assert 11.28 <= cut <= 12.08, cut
    assert len(second_window) / SAMPLE_RATE == pytest.approx(15.0 - (cut - MARGIN))


def test_memory_stays_near_one_window_not_the_whole_recording(tmp_path: Path) -> None:
    wav = write_wav(tmp_path / "silent.wav", 120.0)
    whole_float32 = 120 * SAMPLE_RATE * 4
    model = LengthOnlyModel()

    tracemalloc.start()
    try:
        transcriber(model).transcribe(wav)
        _current, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()

    assert len(model.lengths) >= 10
    assert peak < whole_float32 * 0.3, f"peak {peak} bytes vs whole {whole_float32}"


def test_model_is_loaded_once_and_again_after_unload(tmp_path: Path) -> None:
    loads: list[int] = []
    wavs = [write_wav(tmp_path / f"{name}.wav", 1.0) for name in "abc"]

    def factory(_d: str, _t: int) -> FakeModel:
        loads.append(1)
        return FakeModel()

    asr = Transcriber("/m", 1, factory)
    asr.transcribe(wavs[0])
    asr.transcribe(wavs[1])
    asr.unload()
    asr.transcribe(wavs[2])

    assert len(loads) == 2


def test_unload_trims_the_heap_only_after_the_model_is_dropped_and_collected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    models: list[weakref.ref[FakeModel]] = []
    trims: list[tuple[int, bool]] = []

    def factory(_d: str, _t: int) -> FakeModel:
        model = FakeModel()
        model.cycle = model  # vòng tham chiếu: bỏ tham chiếu chưa đủ, model chỉ chết khi gc.collect() chạy
        models.append(weakref.ref(model))
        return model

    class Libc:
        def malloc_trim(self, pad: int) -> int:
            trims.append((pad, models[0]() is None))
            return 1

    monkeypatch.setattr(asr_module.ctypes, "CDLL", lambda _name: Libc())
    asr = Transcriber("/m", 1, factory)
    asr.transcribe(write_wav(tmp_path / "a.wav", 1.0))

    gc.disable()  # để chỉ gc.collect() của unload() dọn được vòng tham chiếu
    try:
        asr.unload()
    finally:
        gc.enable()

    assert trims == [(0, True)]


def _libc_without_malloc_trim(_name: str | None) -> object:
    return object()


def _libc_that_cannot_be_opened(_name: str | None) -> object:
    raise OSError("không mở được libc")


@pytest.mark.parametrize(
    "open_libc",
    [_libc_without_malloc_trim, _libc_that_cannot_be_opened],
    ids=["no-malloc_trim", "cdll-oserror"],
)
def test_unload_is_silent_where_the_heap_cannot_be_trimmed(
    monkeypatch: pytest.MonkeyPatch, open_libc: Callable[[str | None], object]
) -> None:
    opened: list[str | None] = []

    def cdll(name: str | None) -> object:
        opened.append(name)
        return open_libc(name)

    monkeypatch.setattr(asr_module.ctypes, "CDLL", cdll)

    Transcriber("/m", 1, lambda _d, _t: FakeModel()).unload()

    assert opened == [None]


def test_any_failure_becomes_asr_error_without_the_original_message(tmp_path: Path) -> None:
    def factory(_d: str, _t: int) -> FakeModel:
        raise RuntimeError("không nạp được /models/pho: chữ nhạy cảm")

    with pytest.raises(AsrError) as caught:
        Transcriber("/m", 1, factory).transcribe(tmp_path / "a.wav")

    assert AsrError.code == "asr_error"
    assert "nhạy cảm" not in str(caught.value)


def test_a_wav_that_is_not_16khz_mono_16bit_or_is_missing_becomes_asr_error(tmp_path: Path) -> None:
    asr = Transcriber("/m", 1, lambda _d, _t: FakeModel())

    with pytest.raises(AsrError):
        asr.transcribe(write_wav(tmp_path / "wrong-rate.wav", 1.0, rate=8000))
    with pytest.raises(AsrError):
        asr.transcribe(tmp_path / "missing.wav")
