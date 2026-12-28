"""Gọi `POST /v1/stt/jobs/*` của hnca-api bằng token dịch vụ. Không nối DB, không log token, khoá R2 hay lỗi tự do."""

from __future__ import annotations

import logging
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

import httpx

log = logging.getLogger(__name__)

RETRY_STATUSES = {429, 500, 502, 503, 504}
MAX_ATTEMPTS = 5
BACKOFF_BASE_SECONDS = 2.0
BACKOFF_CAP_SECONDS = 60.0
REQUEST_TIMEOUT_SECONDS = 60.0


class ApiError(Exception):
    """API trả lỗi không thử lại được hoặc đã hết lượt thử. `code`: `api_http_<status>` hoặc `api_network`."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


class LeaseLost(Exception):
    """API trả 409 `LEASE_LOST`: việc không còn `running` với mã giành việc này (bị giành lại hoặc đã xong). Bỏ việc."""


LEASE_LOST_CODE = "LEASE_LOST"
# Mã 409 khác API có thể trả và tên enum ngắn tương ứng để báo `fail`; 409 không nhận ra thì thành `api_http_409`.
CONFLICT_CODES = {"STT_OUTPUT_NOT_ON_STORAGE": "stt_output_not_on_storage"}


@dataclass(frozen=True, slots=True)
class Job:
    job_id: str
    lease_token: str
    audio_r2_key: str
    zoom_vtt_r2_key: str | None
    output_prefix: str
    # Việc của video (không phải buổi học): id bài viết; `None` với việc của buổi học.
    bai_viet_id: str | None = None


class ApiClient:
    def __init__(
        self,
        base_url: str,
        token: str,
        client: httpx.Client | None = None,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self._client = client or httpx.Client(timeout=REQUEST_TIMEOUT_SECONDS)
        self._base_url = base_url.rstrip("/")
        self._headers = {"Authorization": f"Bearer {token}"}
        self._sleep = sleep

    def claim(self) -> Job | None:
        response = self._post("/v1/stt/jobs/claim", None)  # hợp đồng: claim không có body
        if response.status_code == 204:
            return None
        body = response.json()
        return Job(
            job_id=str(body["job_id"]),
            lease_token=body["lease_token"],
            audio_r2_key=body["audio_r2_key"],
            zoom_vtt_r2_key=body.get("zoom_vtt_r2_key"),
            output_prefix=body["output_prefix"],
            bai_viet_id=str(body["bai_viet_id"]) if body.get("bai_viet_id") is not None else None,
        )

    def heartbeat(self, job: Job) -> None:
        self._post(f"/v1/stt/jobs/{job.job_id}/heartbeat", {"lease_token": job.lease_token})

    def complete(self, job: Job, vtt_keys: dict[str, str], stats: dict[str, int | float]) -> None:
        self._post(
            f"/v1/stt/jobs/{job.job_id}/complete",
            {"lease_token": job.lease_token, "vtt": vtt_keys, "stats": stats},
        )

    def chapters(self, job: Job, chapters: list[tuple[int, str]]) -> None:
        """Nộp chương AI gợi ý (chờ staff duyệt) cho việc của video. Gọi TRƯỚC `complete`, khi còn lease."""
        self._post(
            f"/v1/stt/jobs/{job.job_id}/chapters",
            {"lease_token": job.lease_token, "chapters": [{"start_sec": start, "title": title} for start, title in chapters]},
        )

    def fail(self, job: Job, error_code: str) -> None:
        self._post(f"/v1/stt/jobs/{job.job_id}/fail", {"lease_token": job.lease_token, "error_code": error_code})

    def _post(self, path: str, body: dict[str, Any] | None) -> httpx.Response:
        last_code = "api_network"
        for attempt in range(MAX_ATTEMPTS):
            if attempt:
                self._sleep(min(BACKOFF_CAP_SECONDS, BACKOFF_BASE_SECONDS * 2 ** (attempt - 1)))
            try:
                if body is None:
                    response = self._client.post(f"{self._base_url}{path}", headers=self._headers)
                else:
                    response = self._client.post(f"{self._base_url}{path}", json=body, headers=self._headers)
            except httpx.TransportError:
                last_code = "api_network"
                continue
            if response.status_code == 409:
                raise _conflict_of(response)
            if response.status_code in RETRY_STATUSES:
                last_code = f"api_http_{response.status_code}"
                continue
            if response.status_code >= 400:
                raise ApiError(f"api_http_{response.status_code}")
            return response
        log.warning("api call gave up op=%s code=%s", path.rsplit("/", 1)[-1], last_code)
        raise ApiError(last_code)


def _conflict_of(response: httpx.Response) -> Exception:
    """409 phân theo mã trong body: chỉ `LEASE_LOST` là mất việc; mã khác (vd `STT_OUTPUT_NOT_ON_STORAGE`) hay 409 lạ là lỗi."""
    code = _error_code_of(response)
    if code == LEASE_LOST_CODE:
        return LeaseLost()
    return ApiError(CONFLICT_CODES.get(code or "", "api_http_409"))


def _error_code_of(response: httpx.Response) -> str | None:
    try:
        body = response.json()
    except ValueError:
        return None
    error = body.get("error") if isinstance(body, dict) else None
    code = error.get("code") if isinstance(error, dict) else None
    return code if isinstance(code, str) else None
