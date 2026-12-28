"""Gemini: Files API (tải khúc lên) rồi Interactions API (chuyển chữ). File trên Gemini bị xoá ngay sau khi nhận chữ."""

from __future__ import annotations

import json
import logging
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx

from .cloud_openai import CloudError, retry_delay

log = logging.getLogger(__name__)

GEMINI_BASE_URL = "https://generativelanguage.googleapis.com"
RETRY_STATUSES = {429, 500, 502, 503, 504}
MAX_ATTEMPTS = 5
POLL_SECONDS = 2.0
MAX_POLLS = 150
REQUEST_TIMEOUT_SECONDS = 600.0
# Gemini từ chối (400) khi mime_type của lời gọi chuyển chữ khác MIME đã khai lúc tải file lên: hai chỗ phải dùng chung hằng này.
MP3_MIME = "audio/mpeg"


class GeminiTranscriber:
    def __init__(
        self,
        api_key: str,
        model: str,
        vocabulary: list[str],
        client: httpx.Client | None = None,
        sleep: Callable[[float], None] = time.sleep,
        base_url: str = GEMINI_BASE_URL,
    ) -> None:
        self._headers = {"x-goog-api-key": api_key}
        self._model = model
        self._vocabulary = vocabulary
        self._client = client or httpx.Client(timeout=REQUEST_TIMEOUT_SECONDS)
        self._sleep = sleep
        self._base = base_url
        self.files_left_behind = 0

    def transcribe(self, mp3: Path) -> str:
        audio = mp3.read_bytes()
        uploaded = self._upload(mp3.name, audio)
        try:
            uploaded = self._wait_until_active(uploaded)
            text = self._interact(uploaded["uri"])
        except BaseException:
            self._delete(uploaded["name"], must_succeed=False)  # lỗi gốc đã làm hỏng khúc; giữ nguyên mã của nó
            raise
        self._delete(uploaded["name"], must_succeed=True)
        return text

    def _upload(self, display_name: str, audio: bytes) -> dict[str, Any]:
        start = self._send(
            "POST",
            f"{self._base}/upload/v1beta/files",
            headers={
                "X-Goog-Upload-Protocol": "resumable",
                "X-Goog-Upload-Command": "start",
                "X-Goog-Upload-Header-Content-Length": str(len(audio)),
                "X-Goog-Upload-Header-Content-Type": MP3_MIME,
                "Content-Type": "application/json",
            },
            content=json.dumps({"file": {"display_name": display_name}}),
        )
        upload_url = start.headers.get("x-goog-upload-url")
        if not upload_url:
            raise CloudError("gemini_bad_response")
        finished = self._send(
            "POST",
            upload_url,
            headers={"X-Goog-Upload-Offset": "0", "X-Goog-Upload-Command": "upload, finalize"},
            content=audio,
        )
        return _file_of(finished)

    def _wait_until_active(self, uploaded: dict[str, Any]) -> dict[str, Any]:
        current = uploaded
        for _ in range(MAX_POLLS):
            state = current.get("state", "ACTIVE")
            if state == "ACTIVE":
                return current
            if state != "PROCESSING":
                raise CloudError("gemini_file_failed")
            self._sleep(POLL_SECONDS)
            current = {**current, **_json_of(self._send("GET", f"{self._base}/v1beta/{current['name']}"))}
        raise CloudError("gemini_file_timeout")

    def _interact(self, file_uri: str) -> str:
        body = {
            "model": self._model,
            "input": [{"type": "audio", "uri": file_uri, "mime_type": MP3_MIME}],
            "generation_config": {"transcription_config": {"language_codes": ["vi-VN"], "custom_vocabulary": self._vocabulary}},
        }
        response = self._send(
            "POST",
            f"{self._base}/v1beta/interactions",
            headers={"Content-Type": "application/json"},
            content=json.dumps(body),
        )
        return _text_of(_json_of(response))

    def _delete(self, name: str, *, must_succeed: bool) -> None:
        """Xoá file khỏi Gemini. File còn lại là tiếng lớp nằm ngoài tầm kiểm soát ⇒ khi khúc đã chuyển xong mà xoá
        lỗi, khúc (và cả việc) hỏng với `gemini_delete_failed`. File đã không còn (404) coi như đã xoá."""
        try:
            self._send("DELETE", f"{self._base}/v1beta/{name}")
        except CloudError as error:
            if error.code == "gemini_http_404":
                return
            self.files_left_behind += 1
            log.warning("gemini file delete failed code=%s", error.code)
            if must_succeed:
                raise CloudError("gemini_delete_failed") from error

    def _send(
        self, method: str, url: str, headers: dict[str, str] | None = None, content: bytes | str | None = None
    ) -> httpx.Response:
        last_code = "gemini_network"
        response: httpx.Response | None = None
        for attempt in range(MAX_ATTEMPTS):
            if attempt:
                self._sleep(retry_delay(attempt, response))
            response = None
            try:
                response = self._client.request(method, url, headers={**self._headers, **(headers or {})}, content=content)
            except httpx.TransportError:
                last_code = "gemini_network"
                continue
            if response.status_code in RETRY_STATUSES:
                last_code = f"gemini_http_{response.status_code}"
                continue
            if response.status_code >= 400:
                raise CloudError(f"gemini_http_{response.status_code}")
            return response
        raise CloudError(last_code)


def _json_of(response: httpx.Response) -> dict[str, Any]:
    try:
        body = response.json()
    except ValueError as error:
        raise CloudError("gemini_bad_response") from error
    if not isinstance(body, dict):
        raise CloudError("gemini_bad_response")
    return body


def _file_of(response: httpx.Response) -> dict[str, Any]:
    file = _json_of(response).get("file")
    if not isinstance(file, dict) or "name" not in file or "uri" not in file:
        raise CloudError("gemini_bad_response")
    return file


def _text_of(body: dict[str, Any]) -> str:
    """Gộp mọi đoạn chữ của bước `model_output` trong phản hồi Interactions."""
    pieces = [
        item["text"]
        for step in body.get("steps", [])
        if isinstance(step, dict) and step.get("type") == "model_output"
        for item in step.get("content", [])
        if isinstance(item, dict) and item.get("type") == "text" and isinstance(item.get("text"), str)
    ]
    if not pieces:
        raise CloudError("gemini_bad_response")
    return " ".join(pieces)
