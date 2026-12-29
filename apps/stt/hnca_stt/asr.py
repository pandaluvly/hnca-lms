"""PhoWhisper (faster-whisper, int8) chạy trên CPU: WAV → các segment có từ, mốc và xác suất.

WAV của cả buổi (vài giờ) không bao giờ nằm trọn trong RAM: file được đọc từng cửa sổ, mỗi cửa sổ đổi sang float32 rồi đưa
vào model, xong thì bỏ. Cửa sổ cắt ở chỗ lặng nhất gần mốc đều đặn; mỗi cửa sổ đọc thêm một lề hai đầu để từ nằm sát chỗ cắt
vẫn được nghe trọn. Mỗi từ thuộc về đúng một cửa sổ, theo trung điểm của từ: không từ nào bị lặp hay mất ở biên.
"""

from __future__ import annotations

import contextlib
import ctypes
import gc
import wave
from collections.abc import Callable
from pathlib import Path
from typing import Any

import numpy as np

from .chunking import Segment
from .merge import Word

ModelFactory = Callable[[str, int], Any]

SAMPLE_RATE = 16_000
WINDOW_SECONDS = 600.0
MARGIN_SECONDS = 5.0
SILENCE_SEARCH_SECONDS = 30.0
_FRAME_SECONDS = 0.05
_QUIET_SPAN_FRAMES = 6
_QUIET_TOLERANCE = 1e-9


def _load_faster_whisper(model_dir: str, cpu_threads: int) -> Any:
    from faster_whisper import WhisperModel  # nạp muộn: chỉ máy chạy thật mới cần thư viện nặng này

    return WhisperModel(model_dir, device="cpu", compute_type="int8", cpu_threads=cpu_threads)


class AsrError(Exception):
    """Nạp model hoặc chạy nhận dạng lỗi. Chỉ mang mã ngắn."""

    code = "asr_error"


def _read_seconds(handle: wave.Wave_read, start: float, end: float) -> np.ndarray:
    """Đọc `[start, end)` giây của WAV thành float32 trong khoảng [-1, 1)."""
    first = max(0, round(start * SAMPLE_RATE))
    last = min(handle.getnframes(), round(end * SAMPLE_RATE))
    handle.setpos(first)
    raw = handle.readframes(max(0, last - first))
    audio = np.frombuffer(raw, dtype="<i2").astype(np.float32)
    audio /= 32768.0
    return audio


def _quietest_point(handle: wave.Wave_read, target: float, radius: float, total: float) -> float:
    """Mốc giây yên lặng nhất trong `[target - radius, target + radius]`; nhiều chỗ lặng ngang nhau thì lấy chỗ gần `target`."""
    lo = max(0.0, target - radius)
    hi = min(total, target + radius)
    audio = _read_seconds(handle, lo, hi)
    frame = round(_FRAME_SECONDS * SAMPLE_RATE)
    frames = len(audio) // frame
    if frames < _QUIET_SPAN_FRAMES:
        return min(max(target, lo), hi)
    energy = np.square(audio[: frames * frame]).reshape(frames, frame).mean(axis=1)
    spans = np.convolve(energy, np.ones(_QUIET_SPAN_FRAMES) / _QUIET_SPAN_FRAMES, mode="valid")
    centers = lo + (np.arange(len(spans)) + _QUIET_SPAN_FRAMES / 2) * _FRAME_SECONDS
    candidates = np.flatnonzero(spans <= spans.min() + _QUIET_TOLERANCE)
    best = candidates[np.argmin(np.abs(centers[candidates] - target))]
    return float(centers[best])


def _plan_cuts(handle: wave.Wave_read, total: float, window: float, search: float) -> list[float]:
    """Các mốc cắt giữa hai cửa sổ liền nhau; mỗi cửa sổ dài tối đa `window` giây giữa hai mốc."""
    cuts: list[float] = []
    previous = 0.0
    while total - previous > window:
        target = previous + window
        cut = _quietest_point(handle, target, search, total) if search > 0 else target
        cuts.append(cut)
        previous = cut
    return cuts


def _trim_heap() -> None:
    """Trả vùng heap đã free về cho hệ điều hành; libc không có `malloc_trim` hoặc không mở được thì bỏ qua."""
    # glibc giữ lại heap đã free. Đo trong container prod (glibc 2.36) với WAV 60 phút: RSS 3185 MB khi nhận dạng xong,
    # còn 1631 MB sau khi bỏ model, còn 106 MB sau malloc_trim(0).
    with contextlib.suppress(OSError, AttributeError):
        ctypes.CDLL(None).malloc_trim(0)


class Transcriber:
    """Giữ model trong bộ nhớ giữa các việc của một lượt chạy; `unload()` trả bộ nhớ khi lượt chạy xong."""

    def __init__(
        self,
        model_dir: str,
        cpu_threads: int,
        model_factory: ModelFactory = _load_faster_whisper,
        *,
        window_seconds: float = WINDOW_SECONDS,
        margin_seconds: float = MARGIN_SECONDS,
        silence_search_seconds: float = SILENCE_SEARCH_SECONDS,
    ) -> None:
        self._model_dir = model_dir
        self._cpu_threads = cpu_threads
        self._factory = model_factory
        self._model: Any = None
        self._window = window_seconds
        self._margin = margin_seconds
        # Vùng tìm chỗ lặng nằm gọn trong nửa cửa sổ để các mốc cắt luôn tăng dần.
        self._search = min(silence_search_seconds, window_seconds / 4)

    def transcribe(self, wav: Path) -> list[Segment]:
        try:
            if self._model is None:
                self._model = self._factory(self._model_dir, self._cpu_threads)
            segments: list[Segment] = []
            with wave.open(str(wav), "rb") as handle:
                if (handle.getnchannels(), handle.getsampwidth(), handle.getframerate()) != (1, 2, SAMPLE_RATE):
                    raise ValueError("wav must be 16 kHz mono 16-bit")
                total = handle.getnframes() / SAMPLE_RATE
                cuts = _plan_cuts(handle, total, self._window, self._search)
                bounds = [0.0, *cuts, total]
                for index in range(len(bounds) - 1):
                    segments.extend(self._transcribe_window(handle, bounds, index, total))
            return segments
        except Exception as error:
            raise AsrError from error

    def _transcribe_window(self, handle: wave.Wave_read, bounds: list[float], index: int, total: float) -> list[Segment]:
        """Nhận dạng cửa sổ `bounds[index]..bounds[index + 1]` (cộng lề) rồi giữ lại phần thuộc về cửa sổ này."""
        own_start = bounds[index]
        own_end = bounds[index + 1]
        first = index == 0
        last = index == len(bounds) - 2
        read_start = max(0.0, own_start - self._margin)
        audio = _read_seconds(handle, read_start, min(total, own_end + self._margin))
        raw_segments, _info = self._model.transcribe(audio, language="vi", beam_size=5, word_timestamps=True, vad_filter=True)
        raw_list = list(raw_segments)
        del audio

        def owned(start: float, end: float) -> bool:
            middle = read_start + (start + end) / 2
            return (first or middle >= own_start) and (last or middle < own_end)

        return [segment for raw in raw_list if (segment := _to_segment(raw, read_start, owned)) is not None]

    def unload(self) -> None:
        self._model = None
        gc.collect()
        _trim_heap()  # sau gc.collect(): bộ nhớ của model phải được free rồi mới trả được


def _to_segment(raw: Any, offset: float, owned: Callable[[float, float], bool]) -> Segment | None:
    """Đổi segment thô sang `Segment` với mốc cộng `offset`; chỉ giữ từ mà `owned(start, end)` nhận, `None` nếu không còn gì."""
    items = [item for item in (raw.words or []) if item.word.strip()]
    if not items:
        start, end = float(raw.start), float(raw.end)
        return Segment(start=start + offset, end=end + offset, words=[]) if owned(start, end) else None
    kept = [item for item in items if owned(float(item.start), float(item.end))]
    if not kept:
        return None
    words = [
        Word(w=item.word.strip(), s=float(item.start) + offset, e=float(item.end) + offset, p=float(item.probability))
        for item in kept
    ]
    if len(kept) == len(items):
        return Segment(start=float(raw.start) + offset, end=float(raw.end) + offset, words=words)
    return Segment(start=words[0].s, end=words[-1].e, words=words)
