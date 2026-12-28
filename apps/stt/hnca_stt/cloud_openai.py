"""OpenAI `/v1/audio/transcriptions` cho một khúc mp3. Thử lại có lùi khi 429/5xx/mất mạng; khúc hỏng hẳn ⇒ `CloudError`."""

from __future__ import annotations

import time
from collections.abc import Callable
from pathlib import Path

import httpx

OPENAI_BASE_URL = "https://api.openai.com"
RETRY_STATUSES = {429, 500, 502, 503, 504}
MAX_ATTEMPTS = 5
BACKOFF_BASE_SECONDS = 4.0
BACKOFF_CAP_SECONDS = 120.0
REQUEST_TIMEOUT_SECONDS = 600.0


class CloudError(Exception):
    """Một khúc không chuyển được sau khi thử lại. `code` là chuỗi ngắn như `openai_http_429`; không mang nội dung phản hồi."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def build_prompt(vocabulary: list[str]) -> str:
    return "Buổi học tiếng Việt về ứng dụng AI cho kinh doanh. Thuật ngữ: " + ", ".join(vocabulary) + "."


def retry_delay(attempt: int, response: httpx.Response | None) -> float:
    """Giây chờ trước lần thử `attempt` (từ 1). Tôn trọng `Retry-After` (giây) nếu có, nhưng không quá trần."""
    if response is not None:
        raw = response.headers.get("retry-after", "")
        if raw.isdigit():
            return min(BACKOFF_CAP_SECONDS, float(raw))
    return min(BACKOFF_CAP_SECONDS, BACKOFF_BASE_SECONDS * 2 ** (attempt - 1))


class OpenAITranscriber:
    def __init__(
        self,
        api_key: str,
        model: str,
        prompt: str,
        client: httpx.Client | None = None,
        sleep: Callable[[float], None] = time.sleep,
        base_url: str = OPENAI_BASE_URL,
    ) -> None:
        self._headers = {"Authorization": f"Bearer {api_key}"}
        self._model = model
        self._prompt = prompt
        self._client = client or httpx.Client(timeout=REQUEST_TIMEOUT_SECONDS)
        self._sleep = sleep
        self._url = f"{base_url}/v1/audio/transcriptions"

    def transcribe(self, mp3: Path) -> str:
        data = {"model": self._model, "language": "vi", "response_format": "json", "prompt": self._prompt}
        audio = mp3.read_bytes()
        last_code = "openai_network"
        response: httpx.Response | None = None
        for attempt in range(MAX_ATTEMPTS):
            if attempt:
                self._sleep(retry_delay(attempt, response))
            response = None
            try:
                response = self._client.post(
                    self._url, headers=self._headers, data=data, files={"file": (mp3.name, audio, "audio/mpeg")}
                )
            except httpx.TransportError:
                last_code = "openai_network"
                continue
            if response.status_code in RETRY_STATUSES:
                last_code = f"openai_http_{response.status_code}"
                continue
            if response.status_code != 200:
                raise CloudError(f"openai_http_{response.status_code}")
            return _text_of(response)
        raise CloudError(last_code)


def _text_of(response: httpx.Response) -> str:
    try:
        text = response.json()["text"]
    except (ValueError, KeyError, TypeError) as error:
        raise CloudError("openai_bad_response") from error
    if not isinstance(text, str):
        raise CloudError("openai_bad_response")
    return text
