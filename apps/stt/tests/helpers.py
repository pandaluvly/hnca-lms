"""Dựng dữ liệu giả cho test: từ, segment, cue Zoom, file WAV nhỏ. Mọi chữ ở đây do người viết test tự nghĩ ra."""

from __future__ import annotations

import wave
from pathlib import Path

from hnca_stt.chunking import Segment
from hnca_stt.merge import Word
from hnca_stt.vtt import ZoomCue


def words(tokens: str, start: float = 0.0, step: float = 0.4, prob: float = 0.9) -> list[Word]:
    """Các từ cách đều `step` giây, bắt đầu ở `start`."""
    return [Word(w=t, s=start + i * step, e=start + (i + 1) * step, p=prob) for i, t in enumerate(tokens.split())]


def zoom_cue(text: str, start: float, end: float, speaker: str | None = "Cô Lan") -> ZoomCue:
    return ZoomCue(start=start, end=end, speaker=speaker, text=text)


def segment_of(ws: list[Word]) -> Segment:
    return Segment(start=ws[0].s, end=ws[-1].e, words=ws)


def write_silent_wav(path: Path, seconds: float, framerate: int = 100) -> None:
    """WAV hợp lệ dài `seconds` giây ở tần số lấy mẫu thấp, đủ nhỏ để test nhanh."""
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(framerate)
        handle.writeframes(b"\x00\x00" * int(seconds * framerate))
