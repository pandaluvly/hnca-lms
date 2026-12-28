from __future__ import annotations

import json
from pathlib import Path

import httpx
import pytest

from hnca_stt.cloud_gemini import GeminiTranscriber
from hnca_stt.cloud_openai import CloudError

KEY = "gemini-test-key-" + "g" * 16
FILE = {"name": "files/abc123", "uri": "https://files.example.test/abc123", "state": "ACTIVE"}


class FakeGemini:
    """Máy chủ Gemini giả ghi lại mọi lời gọi; hành vi chỉnh qua thuộc tính."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, str]] = []
        self.states = ["ACTIVE"]
        self.interaction: httpx.Response | None = None
        self.delete_status = 200
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        path = request.url.path
        self.calls.append((request.method, path))
        if request.method == "POST" and path == "/upload/v1beta/files":
            return httpx.Response(200, headers={"x-goog-upload-url": "https://upload.example.test/session/1"})
        if request.method == "POST" and request.url.host == "upload.example.test":
            return httpx.Response(200, json={"file": {**FILE, "state": self.states[0]}})
        if request.method == "GET" and path == "/v1beta/files/abc123":
            self.states = self.states[1:] or ["ACTIVE"]
            return httpx.Response(200, json={"state": self.states[0]})
        if request.method == "POST" and path == "/v1beta/interactions":
            return self.interaction or httpx.Response(
                200,
                json={
                    "steps": [
                        {"type": "user_input"},
                        {"type": "model_output", "content": [{"type": "text", "text": "Xin chào các bạn."}]},
                    ]
                },
            )
        if request.method == "DELETE":
            return httpx.Response(self.delete_status)
        return httpx.Response(404)

    @property
    def deletes(self) -> int:
        return sum(1 for method, _ in self.calls if method == "DELETE")


def transcriber(server: FakeGemini, sleeps: list[float] | None = None) -> GeminiTranscriber:
    return GeminiTranscriber(
        KEY,
        "gemini-3.5-transcribe",
        ["AI", "landing page"],
        client=httpx.Client(transport=httpx.MockTransport(server)),
        sleep=(sleeps.append if sleeps is not None else (lambda _s: None)),
        base_url="https://gemini.example.test",
    )


@pytest.fixture
def mp3(tmp_path: Path) -> Path:
    path = tmp_path / "chunk-0.mp3"
    path.write_bytes(b"fake-mp3")
    return path


def test_flow_uploads_asks_for_vietnamese_with_the_vocabulary_and_deletes_the_file(mp3: Path) -> None:
    server = FakeGemini()

    text = transcriber(server).transcribe(mp3)

    assert text == "Xin chào các bạn."
    assert server.calls == [
        ("POST", "/upload/v1beta/files"),
        ("POST", "/session/1"),
        ("POST", "/v1beta/interactions"),
        ("DELETE", "/v1beta/files/abc123"),
    ]
    interaction = next(r for r in server.requests if r.url.path == "/v1beta/interactions")
    body = json.loads(interaction.content)
    assert body["model"] == "gemini-3.5-transcribe"
    assert body["input"] == [{"type": "audio", "uri": FILE["uri"], "mime_type": "audio/mpeg"}]
    start = next(r for r in server.requests if r.url.path == "/upload/v1beta/files")
    assert body["input"][0]["mime_type"] == start.headers["X-Goog-Upload-Header-Content-Type"]
    assert body["generation_config"] == {
        "transcription_config": {"language_codes": ["vi-VN"], "custom_vocabulary": ["AI", "landing page"]}
    }
    assert all(r.headers["x-goog-api-key"] == KEY for r in server.requests)


def test_waits_while_the_file_is_processing_then_proceeds(mp3: Path) -> None:
    server = FakeGemini()
    server.states = ["PROCESSING", "PROCESSING", "ACTIVE"]
    sleeps: list[float] = []

    assert transcriber(server, sleeps).transcribe(mp3) == "Xin chào các bạn."
    assert sleeps == [2.0, 2.0]


def test_file_is_deleted_even_when_the_transcription_fails(mp3: Path) -> None:
    server = FakeGemini()
    server.interaction = httpx.Response(400, json={"error": "chữ tự do"})

    with pytest.raises(CloudError) as caught:
        transcriber(server).transcribe(mp3)

    assert caught.value.code == "gemini_http_400"
    assert server.deletes == 1


def test_file_is_deleted_when_it_never_becomes_active(mp3: Path) -> None:
    server = FakeGemini()
    server.states = ["PROCESSING", "FAILED"]

    with pytest.raises(CloudError) as caught:
        transcriber(server).transcribe(mp3)

    assert caught.value.code == "gemini_file_failed"
    assert server.deletes == 1


def test_a_failed_delete_after_a_good_transcription_fails_the_chunk_so_the_job_cannot_complete(mp3: Path) -> None:
    server = FakeGemini()
    server.delete_status = 403
    gemini = transcriber(server)

    with pytest.raises(CloudError) as caught:
        gemini.transcribe(mp3)

    assert caught.value.code == "gemini_delete_failed"
    assert gemini.files_left_behind == 1
    assert server.deletes == 1


def test_a_transient_delete_error_is_retried_and_then_the_chunk_succeeds(mp3: Path) -> None:
    server = FakeGemini()
    statuses = iter([503, 200])
    original = server.__call__

    def flaky(request: httpx.Request) -> httpx.Response:
        if request.method == "DELETE":
            server.calls.append((request.method, request.url.path))
            return httpx.Response(next(statuses))
        return original(request)

    gemini = GeminiTranscriber(
        KEY,
        "gemini-3.5-transcribe",
        [],
        client=httpx.Client(transport=httpx.MockTransport(flaky)),
        sleep=lambda _s: None,
        base_url="https://gemini.example.test",
    )

    assert gemini.transcribe(mp3) == "Xin chào các bạn."
    assert server.deletes == 2 and gemini.files_left_behind == 0


def test_a_file_that_is_already_gone_when_deleted_counts_as_deleted(mp3: Path) -> None:
    server = FakeGemini()
    server.delete_status = 404
    gemini = transcriber(server)

    assert gemini.transcribe(mp3) == "Xin chào các bạn."
    assert gemini.files_left_behind == 0


def test_when_transcription_and_delete_both_fail_the_transcription_error_code_is_kept(mp3: Path) -> None:
    server = FakeGemini()
    server.states = ["FAILED"]
    server.delete_status = 403
    gemini = transcriber(server)

    with pytest.raises(CloudError) as caught:
        gemini.transcribe(mp3)

    assert caught.value.code == "gemini_file_failed"
    assert gemini.files_left_behind == 1


def test_the_delete_failure_log_carries_a_code_only(mp3: Path, caplog: pytest.LogCaptureFixture) -> None:
    server = FakeGemini()
    server.delete_status = 403
    with caplog.at_level("DEBUG"), pytest.raises(CloudError):
        transcriber(server).transcribe(mp3)

    # httpx/httpcore ghi URL ở INFO nhưng `__main__` đặt chúng ở WARNING; ở đây chỉ xét log của chính dịch vụ.
    logged = "\n".join(r.getMessage() for r in caplog.records if r.name.startswith("hnca_stt"))
    assert "gemini file delete failed code=gemini_http_403" in logged
    assert "Xin chào" not in logged and "files/abc123" not in logged and KEY not in logged


def test_retries_429_on_the_interaction_and_still_deletes_once(mp3: Path) -> None:
    server = FakeGemini()
    answers = iter([httpx.Response(429), httpx.Response(503), None])
    original = server.__call__

    def flaky(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1beta/interactions":
            nxt = next(answers)
            if nxt is not None:
                server.calls.append((request.method, request.url.path))
                return nxt
        return original(request)

    gemini = GeminiTranscriber(
        KEY,
        "m",
        [],
        client=httpx.Client(transport=httpx.MockTransport(flaky)),
        sleep=lambda _s: None,
        base_url="https://gemini.example.test",
    )

    assert gemini.transcribe(mp3) == "Xin chào các bạn."
    assert server.deletes == 1


@pytest.mark.parametrize(
    "interaction",
    [
        httpx.Response(200, json={"steps": []}),
        httpx.Response(200, json={"steps": [{"type": "model_output", "content": [{"type": "image"}]}]}),
        httpx.Response(200, content=b"not json"),
        httpx.Response(200, json=[1]),
    ],
)
def test_a_response_without_text_is_a_bad_response_and_the_file_is_still_deleted(mp3: Path, interaction: httpx.Response) -> None:
    server = FakeGemini()
    server.interaction = interaction

    with pytest.raises(CloudError) as caught:
        transcriber(server).transcribe(mp3)

    assert caught.value.code == "gemini_bad_response"
    assert server.deletes == 1


def test_text_of_several_model_output_pieces_is_joined(mp3: Path) -> None:
    server = FakeGemini()
    server.interaction = httpx.Response(
        200,
        json={"steps": [{"type": "model_output", "content": [{"type": "text", "text": "một"}, {"type": "text", "text": "hai"}]}]},
    )

    assert transcriber(server).transcribe(mp3) == "một hai"
