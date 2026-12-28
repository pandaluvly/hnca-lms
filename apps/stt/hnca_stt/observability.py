"""GlitchTip (giao thức Sentry) cho hnca-stt — RULES §V9.

Kuma #56 chỉ biết một lượt chạy đêm xong hay không; GlitchTip cho stack trace và tần suất của từng việc hỏng. `SENTRY_DSN`
vắng ⇒ không init, cảnh báo một lần, mọi hàm ở đây là no-op.

Sự kiện gửi đi không mang dữ liệu học viên: không PII, không biến cục bộ, chuỗi lỗi bị thay bằng `<redacted>` (lỗi từ đám
mây/R2/ffmpeg có thể chứa URL ký sẵn hoặc chữ chuyển được), breadcrumb chỉ giữ dòng log của chính app (log app chỉ có id,
mã enum và số đếm — xem `runner.py`), bỏ breadcrumb HTTP vì URL Kuma và API có token.

Dòng log ERROR không thành sự kiện riêng: việc hỏng được gửi một lần qua `capture_job_error` (có stack trace); lỗi API khi
giành việc đã làm lượt chạy báo `down` lên Kuma; lỗi không bắt được do SDK tự gửi.
"""

from __future__ import annotations

import logging
from typing import Any

import sentry_sdk
from sentry_sdk.integrations.logging import LoggingIntegration

log = logging.getLogger("hnca_stt")

REDACTED = "<redacted>"
KEPT_BREADCRUMB_CATEGORY_PREFIX = "hnca_stt"


def scrub_event(event: dict[str, Any], _hint: dict[str, Any] | None = None) -> dict[str, Any]:
    """Gọt sự kiện trước khi gửi: chuỗi lỗi, request, user, extra, breadcrumb ngoài log của app."""
    for value in (event.get("exception") or {}).get("values") or []:
        if value.get("value"):
            value["value"] = REDACTED
        for frame in (value.get("stacktrace") or {}).get("frames") or []:
            frame.pop("vars", None)
    for key in ("request", "user", "extra"):
        event.pop(key, None)
    crumbs = event.get("breadcrumbs")
    if isinstance(crumbs, dict):
        crumbs["values"] = [
            crumb
            for crumb in crumbs.get("values") or []
            if str(crumb.get("category") or "").startswith(KEPT_BREADCRUMB_CATEGORY_PREFIX)
        ]
    return event


def build_sentry_options(dsn: str, release: str | None) -> dict[str, Any]:
    return {
        "dsn": dsn,
        "release": release,
        "environment": "production",
        "traces_sample_rate": 0,
        "send_default_pii": False,
        "include_local_variables": False,
        "max_request_body_size": "never",
        "before_send": scrub_event,
        "integrations": [LoggingIntegration(level=logging.INFO, event_level=None)],
    }


def init_observability(dsn: str | None, release: str | None) -> bool:
    """Bật GlitchTip khi có DSN. Trả `True` khi đã init."""
    if not dsn:
        log.warning("SENTRY_DSN is not set: errors will not reach GlitchTip")
        return False
    sentry_sdk.init(**build_sentry_options(dsn, release))
    return True


def capture_job_error(error: BaseException, code: str) -> None:
    """Gửi lỗi của một việc kèm mã enum. Chưa init ⇒ SDK bỏ qua."""
    with sentry_sdk.new_scope() as scope:
        scope.set_tag("error_code", code)
        sentry_sdk.capture_exception(error)


def capture_cleanup_incomplete(batches_failed: int, cues_total: int) -> None:
    """Báo một việc xong mà còn lô dọn chữ giữ bản thô. Chỉ gửi số đếm, không gửi chữ. Chưa init ⇒ SDK bỏ qua."""
    with sentry_sdk.new_scope() as scope:
        scope.set_tag("error_code", "cleanup_incomplete")
        scope.set_tag("cleanup_batches_failed", str(batches_failed))
        scope.set_tag("cleanup_cues_total", str(cues_total))
        sentry_sdk.capture_message("cleanup_incomplete", level="warning")
