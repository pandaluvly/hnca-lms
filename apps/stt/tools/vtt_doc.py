"""Đọc lại VTT do `hnca_stt.vtt.render_vtt` ghi (cue có thể mở bằng `<v Tên>`)."""

from __future__ import annotations

import html
import re

from hnca_stt.vtt import OutCue

_TIMESTAMP = r"(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})"
_TIMING = re.compile(rf"{_TIMESTAMP}\s+-->\s+{_TIMESTAMP}")
_VOICE = re.compile(r"^<v ([^>]*)>")
_TAG = re.compile(r"</?[a-zA-Z][^>]*>")


def is_vtt(text: str) -> bool:
    return text.lstrip("﻿ \t\r\n").startswith("WEBVTT")


def _seconds(hours: str | None, minutes: str, seconds: str, millis: str) -> float:
    return int(hours or 0) * 3600 + int(minutes) * 60 + int(seconds) + int(millis.ljust(3, "0")) / 1000


def parse_vtt(text: str) -> list[OutCue]:
    """Cue theo thứ tự trong file. Khối không có dòng giờ hoặc không có chữ bị bỏ qua."""
    cues: list[OutCue] = []
    for block in re.split(r"\n\s*\n", text.replace("\r\n", "\n").replace("\r", "\n")):
        lines = [line for line in block.split("\n") if line.strip()]
        timing_index = next((i for i, line in enumerate(lines) if "-->" in line), None)
        if timing_index is None:
            continue
        match = _TIMING.search(lines[timing_index])
        payload = " ".join(line.strip() for line in lines[timing_index + 1 :])
        if match is None or not payload:
            continue
        voice = _VOICE.match(payload)
        speaker = html.unescape(voice.group(1)) if voice else None
        spoken = html.unescape(_TAG.sub("", payload[voice.end() :] if voice else payload)).strip()
        if spoken:
            cues.append(
                OutCue(
                    start=_seconds(*match.group(1, 2, 3, 4)),
                    end=_seconds(*match.group(5, 6, 7, 8)),
                    speaker=speaker,
                    text=spoken,
                )
            )
    return cues
