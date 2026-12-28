from __future__ import annotations

import threading
from pathlib import Path
from urllib.parse import parse_qs

import httpx
import pytest

from hnca_stt import __main__ as entry
from hnca_stt.config import EXIT_INVALID_ENV, EXIT_MISSING_ENV, Config, load_config
from hnca_stt.healthz import HealthState
from hnca_stt.runner import BatchResult

from .fakes import FakeApi, FakeAsr, FakeCloud, FakeFfmpeg, FakeStore, make_job
from .test_config import BASE

VOCAB = Path(__file__).resolve().parent.parent / "vocabulary.txt"


def clear_env(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in list(BASE) + ["GEMINI_API_KEY", "STT_KUMA_PUSH_URL", "STT_HEALTH_PORT", "STT_WORK_DIR"]:
        monkeypatch.delenv(name, raising=False)


def test_missing_env_exits_78_naming_only_the_variables(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    clear_env(monkeypatch)
    for name, value in BASE.items():
        if name not in ("STT_SERVICE_TOKEN", "R2_SECRET_ACCESS_KEY"):
            monkeypatch.setenv(name, value)
    monkeypatch.setenv("STT_SERVICE_TOKEN", "")

    code = entry.main(["--once"])

    err = capsys.readouterr().err
    assert code == EXIT_MISSING_ENV == 78
    assert "STT_SERVICE_TOKEN" in err and "R2_SECRET_ACCESS_KEY" in err
    for value in BASE.values():
        assert value not in err


def test_invalid_env_exits_64_without_echoing_the_value(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    clear_env(monkeypatch)
    for name, value in BASE.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setenv("STT_SERVICE_TOKEN", "short-but-secret")

    code = entry.main(["--once"])

    err = capsys.readouterr().err
    assert code == EXIT_INVALID_ENV == 64
    assert "STT_SERVICE_TOKEN" in err and "short-but-secret" not in err


def test_nothing_is_started_when_the_config_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    clear_env(monkeypatch)
    started: list[str] = []
    monkeypatch.setattr(entry, "serve_health", lambda *a, **k: started.append("health"))
    monkeypatch.setattr(entry, "build_deps", lambda *a, **k: started.append("deps"))

    assert entry.main(["--once"]) == EXIT_MISSING_ENV
    assert started == []


# ---- kuma_push ---------------------------------------------------------------------------------------------------------------


def kuma_client(status_code: int = 200, error: Exception | None = None) -> tuple[httpx.Client, list[httpx.Request]]:
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if error:
            raise error
        return httpx.Response(status_code)

    return httpx.Client(transport=httpx.MockTransport(handler)), requests


def test_kuma_push_reports_up_with_counts_only() -> None:
    client, requests = kuma_client()

    entry.kuma_push("https://kuma.example.test/api/push/tok123?status=up&msg=OK&ping=", BatchResult(done=2), client)

    query = parse_qs(requests[0].url.query.decode())
    assert requests[0].url.path == "/api/push/tok123"
    assert query == {"status": ["up"], "msg": ["done=2 failed=0 lost=0 api_error=0"]}


@pytest.mark.parametrize("result", [BatchResult(failed=1), BatchResult(api_error=True)])
def test_kuma_push_reports_down_when_a_job_failed_or_the_api_was_unreachable(result: BatchResult) -> None:
    client, requests = kuma_client()

    entry.kuma_push("https://kuma.example.test/api/push/tok123", result, client)

    assert parse_qs(requests[0].url.query.decode())["status"] == ["down"]


def test_kuma_push_failure_is_logged_without_the_url(caplog: pytest.LogCaptureFixture) -> None:
    client, _ = kuma_client(error=httpx.ConnectError("boom tok123"))

    entry.kuma_push("https://kuma.example.test/api/push/tok123", BatchResult(), client)

    warnings = [r for r in caplog.records if r.levelname == "WARNING"]
    assert [w.getMessage() for w in warnings] == ["kuma push failed"]
    assert "tok123" not in caplog.text and "kuma.example.test" not in caplog.text


@pytest.mark.parametrize("status_code", [403, 500])
def test_kuma_push_logs_a_warning_with_the_status_code_when_the_response_is_not_2xx(
    caplog: pytest.LogCaptureFixture, status_code: int
) -> None:
    client, _ = kuma_client(status_code)

    entry.kuma_push("https://kuma.example.test/api/push/tok123", BatchResult(), client)

    warnings = [r for r in caplog.records if r.levelname == "WARNING"]
    assert len(warnings) == 1
    assert str(status_code) in warnings[0].getMessage()
    assert "tok123" not in caplog.text and "kuma.example.test" not in caplog.text


def test_kuma_push_is_silent_when_the_response_is_2xx(caplog: pytest.LogCaptureFixture) -> None:
    client, _ = kuma_client(200)

    entry.kuma_push("https://kuma.example.test/api/push/tok123", BatchResult(), client)

    assert caplog.records == []


def test_kuma_push_leaves_an_injected_client_open() -> None:
    client, _ = kuma_client()

    entry.kuma_push("https://kuma.example.test/api/push/tok123", BatchResult(), client)

    assert not client.is_closed


def test_kuma_push_builds_its_own_client_with_the_timeout_when_none_is_injected(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    built: list[dict[str, object]] = []
    requests: list[httpx.Request] = []
    real_client = httpx.Client

    def fake_client(**kwargs: object) -> httpx.Client:
        built.append(kwargs)
        return real_client(transport=httpx.MockTransport(lambda r: requests.append(r) or httpx.Response(200)))

    monkeypatch.setattr(entry.httpx, "Client", fake_client)

    entry.kuma_push("https://kuma.example.test/api/push/tok123", BatchResult())

    assert built == [{"timeout": entry.KUMA_TIMEOUT_SECONDS}]
    assert len(requests) == 1


# ---- serve --------------------------------------------------------------------------------------------------------------------


def make_config(**changes: object) -> Config:
    env = {k: v for k, v in BASE.items()}
    config = load_config(env, VOCAB)
    from dataclasses import replace

    return replace(config, **changes)  # type: ignore[arg-type]


def test_serve_once_runs_one_batch_pushes_to_kuma_and_returns(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    from hnca_stt.runner import Deps

    requests: list[httpx.Request] = []
    real_client = httpx.Client
    monkeypatch.setattr(
        entry.httpx,
        "Client",
        lambda **_kwargs: real_client(transport=httpx.MockTransport(lambda r: requests.append(r) or httpx.Response(200))),
    )
    api = FakeApi([make_job("1")])
    deps = Deps(
        api=api,  # type: ignore[arg-type]
        store=FakeStore(api),  # type: ignore[arg-type]
        asr=FakeAsr(),  # type: ignore[arg-type]
        cloud={"openai": FakeCloud(["a", "b"])},
        vocabulary=[],
        work_dir=str(tmp_path),
        run=FakeFfmpeg(),
    )
    health = HealthState()

    entry.serve(make_config(kuma_push_url="https://kuma.example.test/api/push/t"), deps, health, threading.Event(), once=True)

    assert len(api.completed) == 1
    assert parse_qs(requests[0].url.query.decode())["status"] == ["up"]


def test_serve_returns_without_running_when_stopped_during_the_wait(monkeypatch: pytest.MonkeyPatch) -> None:
    ran: list[int] = []
    monkeypatch.setattr(entry, "run_batch", lambda *a, **k: ran.append(1))
    stop = threading.Event()
    stop.set()

    entry.serve(make_config(), None, HealthState(), stop, once=False)  # type: ignore[arg-type]

    assert ran == []


# ---- build_deps: bước dọn chữ ------------------------------------------------------------------------------------------------


def deps_for(monkeypatch: pytest.MonkeyPatch, **changes: str) -> entry.Deps:
    monkeypatch.setattr(entry.R2Store, "from_config", classmethod(lambda cls, config: object()))
    return entry.build_deps(load_config({**BASE, **changes}, VOCAB))


def test_build_deps_has_no_cleanup_step_unless_one_is_chosen(monkeypatch: pytest.MonkeyPatch) -> None:
    assert deps_for(monkeypatch).cleanup is None


def test_build_deps_wires_the_gemini_cleanup_with_the_configured_model_and_key(monkeypatch: pytest.MonkeyPatch) -> None:
    deps = deps_for(monkeypatch, STT_CLEANUP_PROVIDER="gemini", GEMINI_API_KEY="g-fake-key", STT_CLEANUP_MODEL="gemini-x")

    assert deps.cleanup is not None and deps.cleanup.provider == "gemini"
    cleaner = deps.cleanup.rewrite.__self__  # type: ignore[attr-defined]
    assert (cleaner._model, cleaner._headers["x-goog-api-key"]) == ("gemini-x", "g-fake-key")
    assert deps.cloud.keys() == {"openai"}


@pytest.mark.parametrize(
    ("provider", "key_env", "header", "value"),
    [
        ("openai", "OPENAI_API_KEY", "Authorization", "Bearer sk-clean-key"),
        ("anthropic", "ANTHROPIC_API_KEY", "x-api-key", "sk-clean-key"),
    ],
)
def test_build_deps_wires_the_openai_and_anthropic_cleanup_with_env_model_and_key(
    monkeypatch: pytest.MonkeyPatch, provider: str, key_env: str, header: str, value: str
) -> None:
    deps = deps_for(monkeypatch, STT_CLEANUP_PROVIDER=provider, STT_CLEANUP_MODEL="model-env", **{key_env: "sk-clean-key"})

    assert deps.cleanup is not None and deps.cleanup.provider == provider
    cleaner = deps.cleanup.rewrite.__self__  # type: ignore[attr-defined]
    assert (cleaner._model, cleaner._headers[header]) == ("model-env", value)
