"""`GET /healthz` nhỏ cho Kuma/Coolify: trạng thái nhịp gần nhất, không có nội dung việc nào."""

from __future__ import annotations

import json
import threading
from datetime import UTC, datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class HealthState:
    """Trạng thái chia sẻ giữa vòng chạy và máy chủ health. Chỉ chứa enum, số đếm và mốc giờ."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._data: dict[str, object] = {
            "status": "starting",
            "current_job": None,
            "last_run_finished_at": None,
            "last_run": None,
            "next_run_at": None,
        }

    def _set(self, **changes: object) -> None:
        with self._lock:
            self._data.update(changes)

    def set_sleeping(self, next_run_at: datetime) -> None:
        self._set(status="sleeping", current_job=None, next_run_at=next_run_at.astimezone(UTC).isoformat())

    def set_running(self, job_id: str | None = None) -> None:
        self._set(status="running", current_job=job_id)

    def set_run_finished(self, done: int, failed: int, lost: int, api_error: bool) -> None:
        self._set(
            status="idle",
            current_job=None,
            last_run_finished_at=datetime.now(UTC).isoformat(),
            last_run={"done": done, "failed": failed, "lost": lost, "api_error": api_error},
        )

    def snapshot(self) -> dict[str, object]:
        with self._lock:
            return dict(self._data)


def serve_health(state: HealthState, port: int) -> ThreadingHTTPServer:
    """Mở máy chủ health ở luồng nền (daemon). Trả server để test hoặc tắt máy gọi `shutdown()`."""

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802 - tên do http.server quy định
            if self.path.split("?", 1)[0] != "/healthz":
                self.send_response(404)
                self.end_headers()
                return
            body = json.dumps({"ok": True, **state.snapshot()}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, format: str, *args: object) -> None:  # noqa: A002 - chữ ký do http.server quy định
            return

    server = ThreadingHTTPServer(("0.0.0.0", port), Handler)  # noqa: S104 - trong container, Coolify/Kuma cần đọc từ ngoài
    threading.Thread(target=server.serve_forever, daemon=True, name="stt-healthz").start()
    return server
