from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

from hnca_stt.audio import AudioError, convert_to_wav, cut_mp3, wav_duration

from .helpers import write_silent_wav


class Recorder:
    def __init__(self, returncode: int = 0, error: Exception | None = None) -> None:
        self.calls: list[list[str]] = []
        self.returncode = returncode
        self.error = error

    def __call__(self, args: list[str], **_kwargs: object) -> subprocess.CompletedProcess:
        self.calls.append(list(args))
        if self.error:
            raise self.error
        return subprocess.CompletedProcess(args, self.returncode, b"", "đầu ra có đường dẫn /secret/path".encode())


def test_convert_to_wav_asks_for_16khz_mono_pcm() -> None:
    run = Recorder()

    convert_to_wav(Path("/w/a.m4a"), Path("/w/a.wav"), run)

    assert run.calls == [
        [
            "ffmpeg",
            "-y",
            "-loglevel",
            "error",
            "-i",
            "/w/a.m4a",
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
            "/w/a.wav",
        ]
    ]


def test_cut_mp3_is_mono_64k_between_the_two_times() -> None:
    run = Recorder()

    cut_mp3(Path("/w/a.wav"), 12.5, 310.25, Path("/w/c0.mp3"), run)

    assert run.calls == [
        [
            "ffmpeg",
            "-y",
            "-loglevel",
            "error",
            "-ss",
            "12.500",
            "-to",
            "310.250",
            "-i",
            "/w/a.wav",
            "-ac",
            "1",
            "-b:a",
            "64k",
            "/w/c0.mp3",
        ]
    ]


def test_ffmpeg_failure_and_missing_binary_give_short_codes_without_output() -> None:
    with pytest.raises(AudioError) as failed:
        convert_to_wav(Path("a"), Path("b"), Recorder(returncode=1))
    with pytest.raises(AudioError) as missing:
        convert_to_wav(Path("a"), Path("b"), Recorder(error=FileNotFoundError("ffmpeg")))

    assert (failed.value.code, missing.value.code) == ("ffmpeg_failed", "ffmpeg_unavailable")
    assert "secret" not in str(failed.value)


def test_wav_duration_reads_frames_over_rate(tmp_path: Path) -> None:
    write_silent_wav(tmp_path / "a.wav", 12.5)

    assert wav_duration(tmp_path / "a.wav") == 12.5


def test_wav_duration_of_garbage_is_an_audio_error(tmp_path: Path) -> None:
    (tmp_path / "bad.wav").write_bytes(b"not a wav")

    with pytest.raises(AudioError) as caught:
        wav_duration(tmp_path / "bad.wav")

    assert caught.value.code == "wav_unreadable"


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg không có trên máy này")
def test_real_ffmpeg_roundtrip_converts_and_cuts(tmp_path: Path) -> None:
    source = tmp_path / "tone.m4a"
    subprocess.run(
        ["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-c:a", "aac", str(source)],
        check=True,
    )

    convert_to_wav(source, tmp_path / "tone.wav")
    cut_mp3(tmp_path / "tone.wav", 0.5, 2.5, tmp_path / "cut.mp3")

    assert abs(wav_duration(tmp_path / "tone.wav") - 3.0) < 0.2
    assert (tmp_path / "cut.mp3").stat().st_size > 1000


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg không có trên máy này")
def test_real_ffmpeg_reads_the_audio_of_an_mp4_with_video_and_no_m4a(tmp_path: Path) -> None:
    """Video đăng từ Zoom không có M4A: nguồn là MP4 có cả hình lẫn tiếng, tên file không đuôi `.m4a`."""
    source = tmp_path / "audio.src"
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc=size=160x120:rate=5:duration=3",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=3",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-shortest",
            "-f",
            "mp4",
            str(source),
        ],
        check=True,
    )

    convert_to_wav(source, tmp_path / "tone.wav")

    assert abs(wav_duration(tmp_path / "tone.wav") - 3.0) < 0.3
