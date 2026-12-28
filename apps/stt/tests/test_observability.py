from __future__ import annotations

import json
import logging
from pathlib import Path
from typing import Any

import pytest
import sentry_sdk
from sentry_sdk.envelope import Envelope
from sentry_sdk.integrations.logging import LoggingIntegration
from sentry_sdk.transport import Transport

from hnca_stt import observability
from hnca_stt.cleanup import CleanupError
from hnca_stt.cloud_openai import CloudError
from hnca_stt.config import load_config
from hnca_stt.observability import REDACTED, build_sentry_options, init_observability, scrub_event
from hnca_stt.runner import process_job

from .fakes import SECRET_MARKER, FakeApi, FakeCloud, make_job
from .test_config import BASE
from .test_runner import OPENAI_TEXTS, build, cleaning, failing_with

DSN = "https://publickey@errors.example.invalid/9"
VOCAB = Path(__file__).resolve().parent.parent / "vocabulary.txt"


class CaptureTransport(Transport):
    def __init__(self, options: dict[str, Any] | None = None) -> None:
        super().__init__(options)
        self.events: list[dict[str, Any]] = []

    def capture_envelope(self, envelope: Envelope) -> None:
        for item in envelope.items:
            if item.type == "event":
                self.events.append(json.loads(item.payload.get_bytes()))


@pytest.fixture
def transport() -> Any:
    capture = CaptureTransport()
    sentry_sdk.init(**build_sentry_options(DSN, "abc123"), transport=capture, default_integrations=False)
    yield capture
    sentry_sdk.get_client().close()
    sentry_sdk.init()


def test_options_turn_off_pii_tracing_and_locals_and_wire_the_scrubber() -> None:
    options = build_sentry_options(DSN, "abc123")

    assert options["send_default_pii"] is False
    assert options["traces_sample_rate"] == 0
    assert options["include_local_variables"] is False
    assert options["before_send"] is scrub_event
    [logging_integration] = options["integrations"]
    assert isinstance(logging_integration, LoggingIntegration)
    assert logging_integration._handler is None


def test_without_dsn_nothing_is_initialised_and_a_warning_names_the_variable(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    calls: list[dict[str, Any]] = []
    monkeypatch.setattr(observability.sentry_sdk, "init", lambda **kwargs: calls.append(kwargs))

    with caplog.at_level(logging.WARNING, logger="hnca_stt"):
        assert init_observability(None, "abc123") is False

    assert calls == []
    assert "SENTRY_DSN" in caplog.text


def test_with_dsn_init_receives_exactly_the_built_options(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[dict[str, Any]] = []
    monkeypatch.setattr(observability.sentry_sdk, "init", lambda **kwargs: calls.append(kwargs))

    assert init_observability(DSN, "abc123") is True

    [kwargs] = calls
    assert kwargs["dsn"] == DSN and kwargs["release"] == "abc123"
    assert kwargs["before_send"] is scrub_event and kwargs["send_default_pii"] is False


def test_sentry_dsn_is_read_from_the_environment_and_optional() -> None:
    assert load_config(BASE, VOCAB).sentry_dsn is None
    assert load_config({**BASE, "SENTRY_DSN": f" {DSN} "}, VOCAB).sentry_dsn == DSN


def test_scrub_removes_error_text_locals_request_user_extra_and_foreign_breadcrumbs() -> None:
    event = {
        "exception": {"values": [{"type": "CloudError", "value": SECRET_MARKER, "stacktrace": {"frames": [{"vars": {"k": 1}}]}}]},
        "request": {"url": "x"},
        "user": {"id": "1"},
        "extra": {"sys.argv": ["x"]},
        "breadcrumbs": {
            "values": [
                {"category": "hnca_stt", "message": "job done id=1"},
                {"category": "httplib", "data": {"url": "https://status.example/api/push/TOKEN"}},
            ]
        },
    }

    scrubbed = scrub_event(event)

    [value] = scrubbed["exception"]["values"]
    assert value["value"] == REDACTED and value["type"] == "CloudError"
    assert "vars" not in value["stacktrace"]["frames"][0]
    assert not {"request", "user", "extra"} & scrubbed.keys()
    assert [crumb["category"] for crumb in scrubbed["breadcrumbs"]["values"]] == ["hnca_stt"]


def test_a_failed_job_sends_one_event_with_its_code_and_no_error_text(tmp_path: Path, transport: CaptureTransport) -> None:
    api = FakeApi()
    broken = FakeCloud(OPENAI_TEXTS, fail_chunk=1, error=CloudError("openai_http_503"))

    assert process_job(make_job(), build(tmp_path, api=api, cloud={"openai": broken})) == "failed"
    sentry_sdk.flush()

    [event] = transport.events
    assert event["tags"]["error_code"] == "openai_http_503"
    [value] = event["exception"]["values"]
    assert value["type"] == "CloudError" and value["value"] == REDACTED
    assert value["stacktrace"]["frames"]
    assert SECRET_MARKER not in json.dumps(event)


def test_a_job_done_with_raw_cleanup_batches_sends_one_warning_with_counts_only(
    tmp_path: Path, transport: CaptureTransport
) -> None:
    api = FakeApi()
    deps = build(tmp_path, api=api, cleanup=failing_with(CleanupError("cleanup_gemini_timeout")))

    assert process_job(make_job(), deps) == "done"
    sentry_sdk.flush()

    [event] = transport.events
    assert event["level"] == "warning" and event["message"] == "cleanup_incomplete"
    assert event["tags"]["error_code"] == "cleanup_incomplete"
    assert event["tags"]["cleanup_batches_failed"] == "1" and event["tags"]["cleanup_cues_total"] == "2"
    assert SECRET_MARKER not in json.dumps(event)


def test_a_fully_cleaned_job_sends_no_event(tmp_path: Path, transport: CaptureTransport) -> None:
    assert process_job(make_job(), build(tmp_path, cleanup=cleaning())) == "done"
    sentry_sdk.flush()

    assert transport.events == []


def test_an_alert_that_cannot_be_sent_does_not_turn_a_completed_job_into_failed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from hnca_stt import runner as runner_module

    def broken(*_args: object) -> None:
        raise RuntimeError("sdk down")

    monkeypatch.setattr(runner_module, "capture_cleanup_incomplete", broken)
    api = FakeApi()
    deps = build(tmp_path, api=api, cleanup=failing_with(CleanupError("cleanup_gemini_timeout")))

    assert process_job(make_job(), deps) == "done"
    assert len(api.completed) == 1 and api.failed == []
