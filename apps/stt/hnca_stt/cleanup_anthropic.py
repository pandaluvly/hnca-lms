"""Anthropic Messages API cho bước dọn chữ: một lô `{i, text}` vào, khối `tool_use` ép buộc `{"cues": [...]}` ra. Chỉ có chữ."""

from __future__ import annotations

import json
import time
from collections.abc import Callable
from typing import Any

import httpx

from .cleanup import CleanupError, build_instructions
from .cloud_openai import retry_delay

ANTHROPIC_BASE_URL = "https://api.anthropic.com"
ANTHROPIC_VERSION = "2023-06-01"
RETRY_STATUSES = {429, 500, 502, 503, 504, 529}
MAX_ATTEMPTS = 3
REQUEST_TIMEOUT_SECONDS = 60.0
MAX_OUTPUT_TOKENS = 8192
TOOL_NAME = "ghi_ban_da_sua"
TOOL = {
    "name": TOOL_NAME,
    "description": "Ghi các câu phụ đề đã sửa, cùng số phần tử và cùng i với đầu vào.",
    "input_schema": {
        "type": "object",
        "properties": {
            "cues": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {"i": {"type": "integer"}, "text": {"type": "string"}},
                    "required": ["i", "text"],
                },
            }
        },
        "required": ["cues"],
    },
}


class AnthropicCleaner:
    def __init__(
        self,
        api_key: str,
        model: str,
        client: httpx.Client | None = None,
        sleep: Callable[[float], None] = time.sleep,
        base_url: str = ANTHROPIC_BASE_URL,
    ) -> None:
        self._headers = {"x-api-key": api_key, "anthropic-version": ANTHROPIC_VERSION, "Content-Type": "application/json"}
        self._model = model
        self._client = client or httpx.Client(timeout=REQUEST_TIMEOUT_SECONDS)
        self._sleep = sleep
        self._url = f"{base_url}/v1/messages"

    def rewrite(self, batch: list[dict[str, Any]], vocabulary: list[str]) -> list[dict[str, Any]]:
        body = {
            "model": self._model,
            "max_tokens": MAX_OUTPUT_TOKENS,
            "system": build_instructions(vocabulary),
            "messages": [{"role": "user", "content": json.dumps(batch, ensure_ascii=False)}],
            "tools": [TOOL],
            "tool_choice": {"type": "tool", "name": TOOL_NAME},
        }
        return _reply_of(self._send(json.dumps(body)))

    def _send(self, content: str) -> httpx.Response:
        last_code = "cleanup_anthropic_network"
        response: httpx.Response | None = None
        for attempt in range(MAX_ATTEMPTS):
            if attempt:
                self._sleep(retry_delay(attempt, response))
            response = None
            try:
                response = self._client.post(self._url, headers=self._headers, content=content)
            except httpx.TimeoutException:
                last_code = "cleanup_anthropic_timeout"
                continue
            except httpx.TransportError:
                last_code = "cleanup_anthropic_network"
                continue
            if response.status_code in RETRY_STATUSES:
                last_code = f"cleanup_anthropic_http_{response.status_code}"
                continue
            if not response.is_success:
                raise CleanupError(f"cleanup_anthropic_http_{response.status_code}")
            return response
        raise CleanupError(last_code)


def _reply_of(response: httpx.Response) -> list[dict[str, Any]]:
    """Lấy `input.cues` của khối `tool_use` đầu tiên. Bị cắt (`max_tokens`) hay không có khối công cụ ⇒ hỏng."""
    try:
        message = response.json()
        if message["stop_reason"] == "max_tokens":
            raise ValueError
        block = next(b for b in message["content"] if isinstance(b, dict) and b.get("type") == "tool_use")
        cues = block["input"]["cues"]
    except (ValueError, KeyError, TypeError, StopIteration) as error:
        raise CleanupError("cleanup_anthropic_bad_response") from error
    if not isinstance(cues, list):
        raise CleanupError("cleanup_anthropic_bad_response")
    return cues
