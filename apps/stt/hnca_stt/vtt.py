"""Đọc VTT của Zoom (cue có tên người nói) và ghi VTT đầu ra."""

from __future__ import annotations

import html
import re
from dataclasses import dataclass

_TIMESTAMP = r"(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})"
_TIMING = re.compile(rf"({_TIMESTAMP})\s+-->\s+({_TIMESTAMP})")
_MAX_SPEAKER_CHARS = 60
_MAX_SPEAKER_WORDS = 8


@dataclass(frozen=True, slots=True)
class ZoomCue:
    """Một cue của transcript Zoom: giờ tính từ đầu bản ghi, tên người nói (nếu có), lời."""

    start: float
    end: float
    speaker: str | None
    text: str


@dataclass(frozen=True, slots=True)
class OutCue:
    """Một cue của VTT đầu ra."""

    start: float
    end: float
    speaker: str | None
    text: str


def _seconds(hours: str | None, minutes: str, seconds: str, millis: str) -> float:
    return int(hours or 0) * 3600 + int(minutes) * 60 + int(seconds) + int(millis.ljust(3, "0")) / 1000


def split_speaker(payload: str) -> tuple[str | None, str]:
    """Tách `Tên: lời`. Phần trước `: ` chỉ được nhận là tên khi ngắn và không giống một câu."""
    name, separator, rest = payload.partition(": ")
    name = name.strip()
    looks_like_name = (
        bool(separator)
        and 0 < len(name) <= _MAX_SPEAKER_CHARS
        and len(name.split()) <= _MAX_SPEAKER_WORDS
        and not re.search(r"[?!]", name)
    )
    if looks_like_name:
        return name, rest.strip()
    return None, payload.strip()


def parse_zoom_vtt(text: str) -> list[ZoomCue]:
    """Đọc VTT của Zoom thành danh sách cue theo thứ tự trong file. Khối không có dòng giờ bị bỏ qua.

    VTT `TRANSCRIPT` mở đầu mỗi cue bằng `Tên: `; VTT `CC` (phụ đề chạy theo lời nói) không có tên người nói. Hai loại
    chung một đường vào nên phân biệt theo cả file: nhận tên người nói chỉ khi ít nhất một nửa số cue có dạng `Tên: lời`,
    ngược lại mọi cue giữ nguyên lời (câu CC như `Ví dụ: ...` không bị cắt nhầm thành "người nói").
    """
    raw: list[tuple[float, float, str]] = []
    for block in re.split(r"\n\s*\n", text.replace("\r\n", "\n").replace("\r", "\n")):
        lines = [line for line in block.split("\n") if line.strip()]
        timing_index = next((i for i, line in enumerate(lines) if "-->" in line), None)
        if timing_index is None:
            continue
        match = _TIMING.search(lines[timing_index])
        payload = " ".join(line.strip() for line in lines[timing_index + 1 :])
        if match is None or not payload:
            continue
        groups = match.groups()
        start = _seconds(groups[1], groups[2], groups[3], groups[4])
        end = _seconds(groups[6], groups[7], groups[8], groups[9])
        raw.append((start, end, payload))
    split = [split_speaker(payload) for _, _, payload in raw]
    has_speakers = 2 * sum(1 for speaker, _ in split if speaker) >= len(raw)
    cues: list[ZoomCue] = []
    for (start, end, payload), (speaker, spoken) in zip(raw, split, strict=True):
        text = spoken if has_speakers else payload.strip()
        if text:
            cues.append(ZoomCue(start=start, end=end, speaker=speaker if has_speakers else None, text=text))
    return cues


def format_timestamp(seconds: float) -> str:
    """`HH:MM:SS.mmm`, tính bằng số nguyên mili giây để không bao giờ ra `60.000`."""
    total_ms = max(0, round(seconds * 1000))
    hours, rest = divmod(total_ms, 3_600_000)
    minutes, rest = divmod(rest, 60_000)
    secs, millis = divmod(rest, 1000)
    return f"{hours:02d}:{minutes:02d}:{secs:02d}.{millis:03d}"


def _escape(value: str) -> str:
    return html.escape(value, quote=False)


def render_vtt(cues: list[OutCue]) -> str:
    """VTT đầu ra: cue có tên ⇒ `<v Tên>chữ`; `&`, `<`, `>` trong chữ và tên được thoát."""
    parts = ["WEBVTT\n\n"]
    for index, cue in enumerate(cues, 1):
        voice = f"<v {_escape(cue.speaker).replace('>', '&gt;')}>" if cue.speaker else ""
        parts.append(f"{index}\n{format_timestamp(cue.start)} --> {format_timestamp(cue.end)}\n{voice}{_escape(cue.text)}\n\n")
    return "".join(parts)
