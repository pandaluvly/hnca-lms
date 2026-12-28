"""ffmpeg: M4A hoặc MP4 (chỉ lấy tiếng) → WAV 16 kHz mono cho PhoWhisper, WAV → mp3 mono 64 kbps cho từng khúc gửi đám mây."""

from __future__ import annotations

import subprocess
import wave
from collections.abc import Callable, Sequence
from pathlib import Path

Runner = Callable[..., subprocess.CompletedProcess]

FFMPEG_TIMEOUT_SECONDS = 3600


class AudioError(Exception):
    """ffmpeg không chạy được hoặc trả lỗi. Chỉ mang mã ngắn, không mang đường dẫn hay đầu ra của ffmpeg."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def _run(run: Runner, args: Sequence[str]) -> None:
    try:
        result = run(args, capture_output=True, timeout=FFMPEG_TIMEOUT_SECONDS, check=False)
    except (OSError, subprocess.TimeoutExpired) as error:
        raise AudioError("ffmpeg_unavailable") from error
    if result.returncode != 0:
        raise AudioError("ffmpeg_failed")


def convert_to_wav(source: Path, target: Path, run: Runner = subprocess.run) -> None:
    _run(
        run,
        [
            "ffmpeg",
            "-y",
            "-loglevel",
            "error",
            "-i",
            str(source),
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
            str(target),
        ],
    )


def cut_mp3(wav: Path, start: float, end: float, target: Path, run: Runner = subprocess.run) -> None:
    _run(
        run,
        [
            "ffmpeg",
            "-y",
            "-loglevel",
            "error",
            "-ss",
            f"{start:.3f}",
            "-to",
            f"{end:.3f}",
            "-i",
            str(wav),
            "-ac",
            "1",
            "-b:a",
            "64k",
            str(target),
        ],
    )


def wav_duration(wav: Path) -> float:
    """Độ dài (giây) của file WAV."""
    try:
        with wave.open(str(wav), "rb") as handle:
            return handle.getnframes() / handle.getframerate()
    except (wave.Error, EOFError, OSError) as error:
        raise AudioError("wav_unreadable") from error
