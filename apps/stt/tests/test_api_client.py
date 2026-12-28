from __future__ import annotations

import httpx
import pytest

from hnca_stt.api_client import ApiClient, ApiError, Job, LeaseLost

TOKEN = "api-token-" + "z" * 30
JOB = Job(
    job_id="7",
    lease_token="11111111-2222-3333-4444-555555555555",
    audio_r2_key="k/a.m4a",
    zoom_vtt_r2_key=None,
    output_prefix="k/",
)


def client_for(handler, sleeps: list[float] | None = None) -> ApiClient:
    return ApiClient(
        "https://api.example.test/",
        TOKEN,
        client=httpx.Client(transport=httpx.MockTransport(handler)),
        sleep=(sleeps.append if sleeps is not None else (lambda _s: None)),
    )


def test_claim_returns_none_on_204_and_sends_the_bearer_token() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(204)

    assert client_for(handler).claim() is None
    assert seen[0].method == "POST" and str(seen[0].url) == "https://api.example.test/v1/stt/jobs/claim"
    assert seen[0].headers["authorization"] == f"Bearer {TOKEN}"


def test_claim_parses_the_job() -> None:
    body = {
        "job_id": "7",
        "lease_token": JOB.lease_token,
        "audio_r2_key": "k/a.m4a",
        "zoom_vtt_r2_key": "k/z.vtt",
        "output_prefix": "k/",
    }

    job = client_for(lambda _r: httpx.Response(200, json=body)).claim()

    assert job == Job("7", JOB.lease_token, "k/a.m4a", "k/z.vtt", "k/")


def test_heartbeat_complete_and_fail_send_the_lease_token_and_payloads() -> None:
    calls: list[tuple[str, dict]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        import json

        calls.append((request.url.path, json.loads(request.content)))
        return httpx.Response(200, json={})

    api = client_for(handler)
    api.heartbeat(JOB)
    api.complete(JOB, {"openai": "k/transcript.openai.vtt"}, {"words": 10})
    api.fail(JOB, "cloud_http_500")

    assert calls == [
        ("/v1/stt/jobs/7/heartbeat", {"lease_token": JOB.lease_token}),
        (
            "/v1/stt/jobs/7/complete",
            {"lease_token": JOB.lease_token, "vtt": {"openai": "k/transcript.openai.vtt"}, "stats": {"words": 10}},
        ),
        ("/v1/stt/jobs/7/fail", {"lease_token": JOB.lease_token, "error_code": "cloud_http_500"}),
    ]


@pytest.mark.parametrize("call", ["heartbeat", "complete", "fail"])
def test_409_means_lease_lost_and_is_not_retried(call: str) -> None:
    hits: list[int] = []

    def handler(_r: httpx.Request) -> httpx.Response:
        hits.append(1)
        return httpx.Response(409, json={"error": {"code": "LEASE_LOST"}})

    api = client_for(handler)
    with pytest.raises(LeaseLost):
        {
            "heartbeat": lambda: api.heartbeat(JOB),
            "complete": lambda: api.complete(JOB, {"openai": "k"}, {}),
            "fail": lambda: api.fail(JOB, "x"),
        }[call]()

    assert len(hits) == 1


@pytest.mark.parametrize(
    ("body", "expected"),
    [
        ({"error": {"code": "STT_OUTPUT_NOT_ON_STORAGE"}}, "stt_output_not_on_storage"),
        ({"error": {"code": "SOMETHING_NEW", "message": "chữ tự do không được vào mã"}}, "api_http_409"),
        ({"error": {"code": 7}}, "api_http_409"),
        ({"success": False}, "api_http_409"),
        ("not json at all", "api_http_409"),
        (None, "api_http_409"),
    ],
)
def test_409_that_is_not_lease_lost_is_a_real_error_not_a_lost_job(body: object, expected: str) -> None:
    hits: list[int] = []

    def handler(_r: httpx.Request) -> httpx.Response:
        hits.append(1)
        if body is None:
            return httpx.Response(409)
        if isinstance(body, str):
            return httpx.Response(409, content=body)
        return httpx.Response(409, json=body)

    with pytest.raises(ApiError) as caught:
        client_for(handler).complete(JOB, {"openai": "k"}, {})

    assert caught.value.code == expected
    assert len(hits) == 1


def test_claim_sends_no_body_and_no_content_type() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(204)

    client_for(handler).claim()

    assert seen[0].content == b"" and "content-type" not in seen[0].headers


def test_server_errors_are_retried_with_growing_pauses_then_succeed() -> None:
    statuses = iter([503, 502, 429, 204])
    sleeps: list[float] = []

    result = client_for(lambda _r: httpx.Response(next(statuses)), sleeps).claim()

    assert result is None
    assert sleeps == [2.0, 4.0, 8.0]


def test_gives_up_after_five_attempts_with_a_short_code() -> None:
    hits: list[int] = []

    def handler(_r: httpx.Request) -> httpx.Response:
        hits.append(1)
        return httpx.Response(503)

    with pytest.raises(ApiError) as caught:
        client_for(handler).claim()

    assert caught.value.code == "api_http_503" and len(hits) == 5


def test_network_errors_are_retried_and_reported_as_api_network() -> None:
    def handler(_r: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("boom with details")

    with pytest.raises(ApiError) as caught:
        client_for(handler).claim()

    assert caught.value.code == "api_network"
    assert "boom" not in str(caught.value)


@pytest.mark.parametrize("status", [400, 401, 403, 404, 422])
def test_other_client_errors_fail_at_once(status: int) -> None:
    hits: list[int] = []

    def handler(_r: httpx.Request) -> httpx.Response:
        hits.append(1)
        return httpx.Response(status)

    with pytest.raises(ApiError) as caught:
        client_for(handler).claim()

    assert caught.value.code == f"api_http_{status}" and len(hits) == 1


def test_claim_parses_the_video_job_marker() -> None:
    body = {
        "job_id": "8",
        "lease_token": JOB.lease_token,
        "audio_r2_key": "k/a.mp4",
        "zoom_vtt_r2_key": None,
        "output_prefix": "k/",
        "bai_viet_id": "42",
    }

    job = client_for(lambda _r: httpx.Response(200, json=body)).claim()

    assert job is not None and job.bai_viet_id == "42"
    body.pop("bai_viet_id")
    session_job = client_for(lambda _r: httpx.Response(200, json=body)).claim()
    assert session_job is not None and session_job.bai_viet_id is None


def test_chapters_posts_the_lease_token_and_start_title_pairs() -> None:
    import json

    seen: list[tuple[str, dict]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((request.url.path, json.loads(request.content)))
        return httpx.Response(200, json={"inserted": 2})

    client_for(handler).chapters(JOB, [(0, "Mở đầu"), (300, "Phần hai")])

    assert seen == [
        (
            "/v1/stt/jobs/7/chapters",
            {
                "lease_token": JOB.lease_token,
                "chapters": [{"start_sec": 0, "title": "Mở đầu"}, {"start_sec": 300, "title": "Phần hai"}],
            },
        )
    ]


def test_chapters_409_lease_lost_is_lease_lost_and_422_is_an_api_error() -> None:
    lost = httpx.Response(409, json={"success": False, "error": {"code": "LEASE_LOST"}})
    with pytest.raises(LeaseLost):
        client_for(lambda _r: lost).chapters(JOB, [(0, "a"), (200, "b")])
    with pytest.raises(ApiError) as caught:
        client_for(lambda _r: httpx.Response(422, json={})).chapters(JOB, [(0, "a"), (200, "b")])
    assert caught.value.code == "api_http_422"
