from __future__ import annotations

from pathlib import Path

import httpx
import pytest

from hnca_stt.cloud_openai import CloudError, OpenAITranscriber, build_prompt, retry_delay

KEY = "sk-test-key-" + "k" * 20


def transcriber(handler, sleeps: list[float] | None = None) -> OpenAITranscriber:
    return OpenAITranscriber(
        KEY,
        "gpt-transcribe",
        build_prompt(["AI", "landing page"]),
        client=httpx.Client(transport=httpx.MockTransport(handler)),
        sleep=(sleeps.append if sleeps is not None else (lambda _s: None)),
    )


@pytest.fixture
def mp3(tmp_path: Path) -> Path:
    path = tmp_path / "chunk-0.mp3"
    path.write_bytes(b"fake-mp3-bytes")
    return path


def test_request_has_bearer_key_model_language_json_format_prompt_and_the_file(mp3: Path) -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"text": "Xin chào các bạn."})

    text = transcriber(handler).transcribe(mp3)

    assert text == "Xin chào các bạn."
    request = seen[0]
    assert str(request.url) == "https://api.openai.com/v1/audio/transcriptions"
    assert request.headers["authorization"] == f"Bearer {KEY}"
    body = request.content.decode("utf-8", errors="replace")
    for expected in (
        'name="model"',
        "gpt-transcribe",
        'name="language"',
        "vi",
        'name="response_format"',
        "json",
        "Thuật ngữ: AI, landing page.",
        "fake-mp3-bytes",
    ):
        assert expected in body


def test_429_and_5xx_are_retried_with_backoff_then_succeed(mp3: Path) -> None:
    replies = iter([httpx.Response(429), httpx.Response(500), httpx.Response(200, json={"text": "ok"})])
    sleeps: list[float] = []

    assert transcriber(lambda _r: next(replies), sleeps).transcribe(mp3) == "ok"
    assert sleeps == [4.0, 8.0]


def test_retry_after_header_is_honoured_up_to_the_cap() -> None:
    assert retry_delay(1, httpx.Response(429, headers={"retry-after": "17"})) == 17.0
    assert retry_delay(1, httpx.Response(429, headers={"retry-after": "9999"})) == 120.0
    assert retry_delay(3, httpx.Response(500)) == 16.0
    assert retry_delay(1, None) == 4.0


def test_a_chunk_that_keeps_failing_raises_cloud_error_with_the_last_status(mp3: Path) -> None:
    hits: list[int] = []

    def handler(_r: httpx.Request) -> httpx.Response:
        hits.append(1)
        return httpx.Response(503)

    with pytest.raises(CloudError) as caught:
        transcriber(handler).transcribe(mp3)

    assert caught.value.code == "openai_http_503" and len(hits) == 5


def test_network_failure_gives_openai_network(mp3: Path) -> None:
    def handler(_r: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timeout details")

    with pytest.raises(CloudError) as caught:
        transcriber(handler).transcribe(mp3)

    assert caught.value.code == "openai_network"


@pytest.mark.parametrize("status", [400, 401, 413])
def test_other_client_errors_are_not_retried(mp3: Path, status: int) -> None:
    hits: list[int] = []

    def handler(_r: httpx.Request) -> httpx.Response:
        hits.append(1)
        return httpx.Response(status, json={"error": {"message": "chữ tự do của bên ngoài"}})

    with pytest.raises(CloudError) as caught:
        transcriber(handler).transcribe(mp3)

    assert caught.value.code == f"openai_http_{status}" and len(hits) == 1
    assert "chữ tự do" not in str(caught.value)


@pytest.mark.parametrize("body", [b"not json", b'{"nope": 1}', b'{"text": 5}', b"[]"])
def test_a_200_without_text_is_a_bad_response(mp3: Path, body: bytes) -> None:
    with pytest.raises(CloudError) as caught:
        transcriber(lambda _r: httpx.Response(200, content=body)).transcribe(mp3)

    assert caught.value.code == "openai_bad_response"
