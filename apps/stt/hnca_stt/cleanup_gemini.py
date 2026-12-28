"""Gemini `generateContent` cho bước dọn chữ: một lô `{i, text}` vào, JSON `[{i, text}]` ra. Chỉ có chữ, không có âm thanh."""

from __future__ import annotations

import json
import time
from collections.abc import Callable
from typing import Any
from urllib.parse import quote

import httpx

from .cleanup import CleanupError, build_instructions
from .cloud_gemini import GEMINI_BASE_URL, RETRY_STATUSES
from .cloud_openai import retry_delay

MAX_ATTEMPTS = 3
REQUEST_TIMEOUT_SECONDS = 60.0
REPLY_SCHEMA = {
    "type": "ARRAY",
    "items": {
        "type": "OBJECT",
        "properties": {"i": {"type": "INTEGER"}, "text": {"type": "STRING"}},
        "required": ["i", "text"],
    },
}


class GeminiCleaner:
    def __init__(
        self,
        api_key: str,
        model: str,
        client: httpx.Client | None = None,
        sleep: Callable[[float], None] = time.sleep,
        base_url: str = GEMINI_BASE_URL,
    ) -> None:
        self._headers = {"x-goog-api-key": api_key, "Content-Type": "application/json"}
        self._model = model
        self._client = client or httpx.Client(timeout=REQUEST_TIMEOUT_SECONDS)
        self._sleep = sleep
        self._url = f"{base_url}/v1beta/models/{quote(model, safe='')}:generateContent"

    def rewrite(self, batch: list[dict[str, Any]], vocabulary: list[str]) -> list[dict[str, Any]]:
        body = {
            "systemInstruction": {"parts": [{"text": build_instructions(vocabulary)}]},
            "contents": [{"role": "user", "parts": [{"text": json.dumps(batch, ensure_ascii=False)}]}],
            "generationConfig": {"responseMimeType": "application/json", "responseSchema": REPLY_SCHEMA},
        }
        return _reply_of(self._send(json.dumps(body)))

    def _send(self, content: str) -> httpx.Response:
        last_code = "cleanup_gemini_network"
        response: httpx.Response | None = None
        for attempt in range(MAX_ATTEMPTS):
            if attempt:
                self._sleep(retry_delay(attempt, response))
            response = None
            try:
                response = self._client.post(self._url, headers=self._headers, content=content)
            except httpx.TimeoutException:
                last_code = "cleanup_gemini_timeout"
                continue
            except httpx.TransportError:
                last_code = "cleanup_gemini_network"
                continue
            if response.status_code in RETRY_STATUSES:
                last_code = f"cleanup_gemini_http_{response.status_code}"
                continue
            if not response.is_success:
                raise CleanupError(f"cleanup_gemini_http_{response.status_code}")
            return response
        raise CleanupError(last_code)


def _reply_of(response: httpx.Response) -> list[dict[str, Any]]:
    """Gộp các đoạn chữ (bỏ đoạn `thought`) của ứng viên đầu tiên rồi đọc thành danh sách JSON."""
    try:
        parts = response.json()["candidates"][0]["content"]["parts"]
        text = "".join(part["text"] for part in parts if isinstance(part, dict) and not part.get("thought") and "text" in part)
        reply = json.loads(text)
    except (ValueError, KeyError, IndexError, TypeError) as error:
        raise CleanupError("cleanup_gemini_bad_response") from error
    if not isinstance(reply, list):
        raise CleanupError("cleanup_gemini_bad_response")
    return reply
