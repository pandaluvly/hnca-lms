"""Gợi ý chương cho video từ bản chữ đã dọn: một lần gọi Gemini, chuẩn hoá chặt rồi nộp cho API làm chương `ai` chờ duyệt.

Chỉ chạy cho việc của video (`Job.bai_viet_id`). Lỗi ở đây KHÔNG làm hỏng việc chép chữ: runner ghi mã ngắn vào `stats`.
Không log chữ chuyển được hay tiêu đề: chỉ mã enum và số đếm.
"""

from __future__ import annotations

import json
import re
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any
from urllib.parse import quote

import httpx

from .cloud_gemini import GEMINI_BASE_URL, RETRY_STATUSES
from .cloud_openai import retry_delay
from .vtt import OutCue

MAX_ATTEMPTS = 3
REQUEST_TIMEOUT_SECONDS = 120.0
BUCKET_SECONDS = 60
MAX_BUCKET_CHARS = 500
MAX_OUTLINE_CHARS = 150_000
MAX_CHAPTERS = 40
MIN_CHAPTERS = 2
MIN_GAP_SECONDS = 90
MAX_TITLE_CHARS = 120

REPLY_SCHEMA = {
    "type": "ARRAY",
    "items": {
        "type": "OBJECT",
        "properties": {"start_sec": {"type": "INTEGER"}, "title": {"type": "STRING"}},
        "required": ["start_sec", "title"],
    },
}

INSTRUCTIONS = (
    "Bạn chia bản chữ của một video bài giảng tiếng Việt thành các chương để người xem bấm nhảy tới đúng đoạn. "
    "Đầu vào là các dòng `[phút:giây] lời nói`. Trả về JSON: mảng các đối tượng `{start_sec, title}`. "
    "`start_sec` là giây tính từ đầu video, tăng dần, chương đầu bắt đầu ở giây 0, hai chương cách nhau ít nhất 2 phút. "
    f"`title` là tiêu đề tiếng Việt có dấu, tối đa {MAX_TITLE_CHARS} ký tự, nêu đúng nội dung đoạn đó, "
    "không emoji, không tên riêng của người học. "
    "Chỉ dựa vào bản chữ, không bịa nội dung không có trong đó. Video dài một đến vài giờ thì chia khoảng 6 đến 20 chương."
)


class ChapterError(Exception):
    """Gọi Gemini hỏng. `code`: mã enum ngắn, không mang chữ tự do."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True, slots=True)
class Chapter:
    start_sec: int
    title: str


ChapterSuggester = Callable[[list[OutCue], float], list[Chapter]]


def build_outline(cues: list[OutCue]) -> str:
    """Gom cue theo phút thành `[mm:ss] lời`, mỗi phút tối đa `MAX_BUCKET_CHARS` ký tự, cả bản tối đa `MAX_OUTLINE_CHARS`."""
    buckets: dict[int, list[str]] = {}
    for cue in cues:
        text = " ".join(cue.text.split())
        if text:
            buckets.setdefault(int(cue.start // BUCKET_SECONDS), []).append(text)
    lines: list[str] = []
    total = 0
    for bucket in sorted(buckets):
        spoken = " ".join(buckets[bucket])[:MAX_BUCKET_CHARS]
        seconds = bucket * BUCKET_SECONDS
        line = f"[{seconds // 60:02d}:{seconds % 60:02d}] {spoken}"
        if total + len(line) > MAX_OUTLINE_CHARS:
            break
        lines.append(line)
        total += len(line) + 1
    return "\n".join(lines)


_CONTROL = re.compile("[\\x00-\\x1f\\x7f-\\x9f\\u200b-\\u200f\\u2028\\u2029\\ufeff]")


def clean_title(value: object) -> str | None:
    """Bỏ ký tự điều khiển, gộp khoảng trắng, cắt ở `MAX_TITLE_CHARS`. Rỗng hoặc không phải chữ ⇒ `None`."""
    if not isinstance(value, str):
        return None
    title = " ".join(_CONTROL.sub(" ", value).split())[:MAX_TITLE_CHARS].strip()
    return title or None


def normalize_chapters(raw: object, duration_seconds: float) -> list[Chapter]:
    """Chuẩn hoá đầu ra của mô hình: giây nguyên trong `[0, duration)`, tiêu đề sạch, tăng dần, bỏ chương sát nhau
    (< `MIN_GAP_SECONDS`), tối đa `MAX_CHAPTERS`. Dưới `MIN_CHAPTERS` chương dùng được ⇒ rỗng (không đề xuất gì)."""
    if not isinstance(raw, list):
        return []
    parsed: dict[int, str] = {}
    for item in raw:
        if not isinstance(item, dict):
            continue
        start = item.get("start_sec")
        if isinstance(start, bool) or not isinstance(start, int | float) or start != int(start):
            continue
        start = int(start)
        title = clean_title(item.get("title"))
        if title is not None and 0 <= start < duration_seconds:
            parsed.setdefault(start, title)
    chapters: list[Chapter] = []
    for start in sorted(parsed):
        if chapters and start - chapters[-1].start_sec < MIN_GAP_SECONDS:
            continue
        chapters.append(Chapter(start, parsed[start]))
        if len(chapters) == MAX_CHAPTERS:
            break
    return chapters if len(chapters) >= MIN_CHAPTERS else []


class GeminiChapterSuggester:
    def __init__(
        self,
        api_key: str,
        model: str,
        client: httpx.Client | None = None,
        sleep: Callable[[float], None] = time.sleep,
        base_url: str = GEMINI_BASE_URL,
    ) -> None:
        self._headers = {"x-goog-api-key": api_key, "Content-Type": "application/json"}
        self._client = client or httpx.Client(timeout=REQUEST_TIMEOUT_SECONDS)
        self._sleep = sleep
        self._url = f"{base_url}/v1beta/models/{quote(model, safe='')}:generateContent"

    def __call__(self, cues: list[OutCue], duration_seconds: float) -> list[Chapter]:
        outline = build_outline(cues)
        if not outline:
            return []
        body = {
            "systemInstruction": {"parts": [{"text": INSTRUCTIONS}]},
            "contents": [{"role": "user", "parts": [{"text": outline}]}],
            "generationConfig": {"responseMimeType": "application/json", "responseSchema": REPLY_SCHEMA},
        }
        return normalize_chapters(_reply_of(self._send(json.dumps(body))), duration_seconds)

    def _send(self, content: str) -> httpx.Response:
        last_code = "chapters_gemini_network"
        response: httpx.Response | None = None
        for attempt in range(MAX_ATTEMPTS):
            if attempt:
                self._sleep(retry_delay(attempt, response))
            response = None
            try:
                response = self._client.post(self._url, headers=self._headers, content=content)
            except httpx.TimeoutException:
                last_code = "chapters_gemini_timeout"
                continue
            except httpx.TransportError:
                last_code = "chapters_gemini_network"
                continue
            if response.status_code in RETRY_STATUSES:
                last_code = f"chapters_gemini_http_{response.status_code}"
                continue
            if not response.is_success:
                raise ChapterError(f"chapters_gemini_http_{response.status_code}")
            return response
        raise ChapterError(last_code)


def _reply_of(response: httpx.Response) -> Any:
    """Gộp các đoạn chữ (bỏ đoạn `thought`) của ứng viên đầu tiên rồi đọc thành JSON."""
    try:
        parts = response.json()["candidates"][0]["content"]["parts"]
        text = "".join(part["text"] for part in parts if isinstance(part, dict) and not part.get("thought") and "text" in part)
        return json.loads(text)
    except (KeyError, IndexError, TypeError, ValueError) as error:
        raise ChapterError("chapters_gemini_bad_reply") from error
