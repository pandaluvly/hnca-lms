from __future__ import annotations

import json
from datetime import UTC, datetime

import httpx

from hnca_stt.healthz import HealthState, serve_health


def test_healthz_reports_state_without_job_content_and_404s_elsewhere() -> None:
    state = HealthState()
    server = serve_health(state, 0)
    port = server.server_address[1]
    try:
        starting = httpx.get(f"http://127.0.0.1:{port}/healthz")
        state.set_running("42")
        running = httpx.get(f"http://127.0.0.1:{port}/healthz?x=1").json()
        state.set_run_finished(done=2, failed=1, lost=0, api_error=False)
        state.set_sleeping(datetime(2026, 10, 18, 18, 0, tzinfo=UTC))
        sleeping = httpx.get(f"http://127.0.0.1:{port}/healthz").json()
        other = httpx.get(f"http://127.0.0.1:{port}/jobs")
    finally:
        server.shutdown()

    assert starting.status_code == 200 and starting.json()["status"] == "starting"
    assert running["status"] == "running" and running["current_job"] == "42" and running["ok"] is True
    assert sleeping["status"] == "sleeping" and sleeping["current_job"] is None
    assert sleeping["last_run"] == {"done": 2, "failed": 1, "lost": 0, "api_error": False}
    assert sleeping["next_run_at"] == "2026-10-18T18:00:00+00:00"
    assert other.status_code == 404
    assert set(json.loads(starting.text)) == {"ok", "status", "current_job", "last_run_finished_at", "last_run", "next_run_at"}
