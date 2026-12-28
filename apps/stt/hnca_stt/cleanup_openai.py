"""OpenAI Chat Completions cho bước dọn chữ: một lô `{i, text}` vào, `{"cues": [{i, text}]}` (JSON schema) ra. Chỉ có chữ."""

from __future__ import annotations

import json
import time
from collections.abc import Callable
from typing import Any

import httpx

from .cleanup import CleanupError, build_instructions
from .cloud_openai import OPENAI_BASE_URL, RETRY_STATUSES, retry_delay

MAX_ATTEMPTS = 3
REQUEST_TIMEOUT_SECONDS = 60.0
REPLY_SCHEMA = {
    "type": "object",
    "properties": {
        "cues": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {"i": {"type": "integer"}, "text": {"type": "string"}},
                "required": ["i", "text"],
                "additionalProperties": False,
            },
        }
    },
    "required": ["cues"],
    "additionalProperties": False,
}


class OpenAICleaner:
    def __init__(
        self,
        api_key: str,
        model: str,
        client: httpx.Client | None = None,
        sleep: Callable[[float], None] = time.sleep,
        base_url: str = OPENAI_BASE_URL,
    ) -> None:
        self._headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
        self._model = model
        self._client = client or httpx.Client(timeout=REQUEST_TIMEOUT_SECONDS)
        self._sleep = sleep
        self._url = f"{base_url}/v1/chat/completions"

    def rewrite(self, batch: list[dict[str, Any]], vocabulary: list[str]) -> list[dict[str, Any]]:
        body = {
            "model": self._model,
            "messages": [
                {"role": "system", "content": build_instructions(vocabulary)},
                {"role": "user", "content": json.dumps(batch, ensure_ascii=False)},
            ],
            "response_format": {
                "type": "json_schema",
                "json_schema": {"name": "cues", "strict": True, "schema": REPLY_SCHEMA},
            },
        }
        return _reply_of(self._send(json.dumps(body)))

    def _send(self, content: str) -> httpx.Response:
        last_code = "cleanup_openai_network"
        response: httpx.Response | None = None
        for attempt in range(MAX_ATTEMPTS):
            if attempt:
                self._sleep(retry_delay(attempt, response))
            response = None
            try:
                response = self._client.post(self._url, headers=self._headers, content=content)
            except httpx.TimeoutException:
                last_code = "cleanup_openai_timeout"
                continue
            except httpx.TransportError:
                last_code = "cleanup_openai_network"
                continue
            if response.status_code in RETRY_STATUSES:
                last_code = f"cleanup_openai_http_{response.status_code}"
                continue
            if not response.is_success:
                raise CleanupError(f"cleanup_openai_http_{response.status_code}")
            return response
        raise CleanupError(last_code)


def _reply_of(response: httpx.Response) -> list[dict[str, Any]]:
    """Đọc `choices[0].message.content` thành `{"cues": [...]}` và trả danh sách `cues`. Bị cắt (`length`) hay từ chối ⇒ hỏng."""
    try:
        choice = response.json()["choices"][0]
        if choice["finish_reason"] != "stop":
            raise ValueError
        cues = json.loads(choice["message"]["content"])["cues"]
    except (ValueError, KeyError, IndexError, TypeError) as error:
        raise CleanupError("cleanup_openai_bad_response") from error
    if not isinstance(cues, list):
        raise CleanupError("cleanup_openai_bad_response")
    return cues
