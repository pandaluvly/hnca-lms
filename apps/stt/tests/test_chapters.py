from __future__ import annotations

import json
from typing import Any

import httpx
import pytest

from hnca_stt.chapters import (
    MAX_CHAPTERS,
    MAX_OUTLINE_CHARS,
    MAX_TITLE_CHARS,
    Chapter,
    ChapterError,
    GeminiChapterSuggester,
    build_outline,
    clean_title,
    normalize_chapters,
)
from hnca_stt.vtt import OutCue

KEY = "gemini-test-key-" + "g" * 16
MODEL = "gemini-3.8-flash"
PATH = f"/v1beta/models/{MODEL}:generateContent"
SECRET = "BÍ-MẬT-TIẾNG-LỚP"


def cue(start: float, text: str) -> OutCue:
    return OutCue(start=start, end=start + 5, speaker=None, text=text)


CUES = [cue(0, "Xin chào các bạn"), cue(30, "hôm nay học landing page"), cue(300, f"{SECRET} phần hai"), cue(3600, "kết thúc")]


def reply(items: Any) -> httpx.Response:
    return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": json.dumps(items, ensure_ascii=False)}]}}]})


class Server:
    def __init__(self, *responses: httpx.Response | Exception) -> None:
        self.responses = list(responses)
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        nxt = self.responses.pop(0) if len(self.responses) > 1 else self.responses[0]
        if isinstance(nxt, Exception):
            raise nxt
        return nxt


def suggester(server: Server, sleeps: list[float] | None = None) -> GeminiChapterSuggester:
    return GeminiChapterSuggester(
        KEY,
        MODEL,
        client=httpx.Client(transport=httpx.MockTransport(server)),
        sleep=(sleeps.append if sleeps is not None else lambda _s: None),
    )


# ---- đầu vào -----------------------------------------------------------------------------------------------------------------


def test_outline_groups_cues_by_minute_with_a_timestamp_prefix() -> None:
    outline = build_outline(CUES)

    assert outline.split("\n") == [
        "[00:00] Xin chào các bạn hôm nay học landing page",
        f"[05:00] {SECRET} phần hai",
        "[60:00] kết thúc",
    ]


def test_outline_is_capped_per_minute_and_in_total() -> None:
    long = [cue(i * 60, "x" * 5000) for i in range(2000)]

    outline = build_outline(long)

    assert len(outline) <= MAX_OUTLINE_CHARS
    assert all(len(line) <= len("[00:00] ") + 500 + 3 for line in outline.split("\n"))
    assert build_outline([cue(0, "   ")]) == ""


# ---- chuẩn hoá ---------------------------------------------------------------------------------------------------------------


def test_clean_title_strips_control_chars_collapses_spaces_and_cuts() -> None:
    assert clean_title("  Mở \u200b đầu\n\tbài  ") == "Mở đầu bài"
    assert clean_title("x" * 500) == "x" * MAX_TITLE_CHARS
    assert clean_title("   ") is None and clean_title(None) is None and clean_title(5) is None


def test_normalize_keeps_valid_sorted_chapters_and_drops_the_rest() -> None:
    raw = [
        {"start_sec": 600, "title": "Phần ba"},
        {"start_sec": 0, "title": "Mở đầu"},
        {"start_sec": 300, "title": "Phần hai"},
        {"start_sec": 310, "title": "Quá sát chương trước"},
        {"start_sec": -5, "title": "Âm"},
        {"start_sec": 99999, "title": "Quá thời lượng"},
        {"start_sec": 1.5, "title": "Không nguyên"},
        {"start_sec": True, "title": "bool"},
        {"start_sec": "900", "title": "chuỗi"},
        {"start_sec": 900, "title": "  "},
        {"start_sec": 1200},
        "rác",
        {"start_sec": 0, "title": "Trùng giây 0"},
    ]

    assert normalize_chapters(raw, 1800) == [Chapter(0, "Mở đầu"), Chapter(300, "Phần hai"), Chapter(600, "Phần ba")]


def test_normalize_accepts_integer_valued_floats_and_caps_the_count() -> None:
    assert normalize_chapters([{"start_sec": 0.0, "title": "a"}, {"start_sec": 200.0, "title": "b"}], 600) == [
        Chapter(0, "a"),
        Chapter(200, "b"),
    ]
    many = [{"start_sec": i * 100, "title": f"c{i}"} for i in range(MAX_CHAPTERS + 20)]
    assert len(normalize_chapters(many, 100000)) == MAX_CHAPTERS


@pytest.mark.parametrize(
    "raw",
    [
        None,
        {},
        "x",
        [],
        [{"start_sec": 0, "title": "chỉ một chương"}],
        [{"start_sec": 0, "title": "a"}, {"start_sec": 10, "title": "b"}],
    ],
)
def test_fewer_than_two_usable_chapters_means_no_suggestion(raw: Any) -> None:
    assert normalize_chapters(raw, 1800) == []


# ---- gọi Gemini --------------------------------------------------------------------------------------------------------------


def test_suggest_sends_the_outline_with_the_schema_and_returns_normalized_chapters() -> None:
    server = Server(reply([{"start_sec": 0, "title": "Mở đầu"}, {"start_sec": 300, "title": "Phần hai"}]))

    chapters = suggester(server)(CUES, 3700.0)

    assert chapters == [Chapter(0, "Mở đầu"), Chapter(300, "Phần hai")]
    request = server.requests[0]
    assert request.url.path == PATH and request.headers["x-goog-api-key"] == KEY
    body = json.loads(request.content)
    assert body["generationConfig"]["responseMimeType"] == "application/json"
    assert "start_sec" in json.dumps(body["generationConfig"]["responseSchema"])
    assert body["contents"][0]["parts"][0]["text"] == build_outline(CUES)


def test_no_text_means_no_call() -> None:
    server = Server(reply([]))

    assert suggester(server)([cue(0, "  ")], 100.0) == []
    assert server.requests == []


def test_retriable_statuses_are_retried_then_succeed() -> None:
    sleeps: list[float] = []
    server = Server(httpx.Response(503), reply([{"start_sec": 0, "title": "a"}, {"start_sec": 200, "title": "b"}]))

    assert len(suggester(server, sleeps)(CUES, 3700.0)) == 2
    assert len(server.requests) == 2 and len(sleeps) == 1


@pytest.mark.parametrize(
    ("responses", "code"),
    [
        ([httpx.Response(400)], "chapters_gemini_http_400"),
        ([httpx.Response(429)], "chapters_gemini_http_429"),
        ([httpx.TimeoutException("t")], "chapters_gemini_timeout"),
        ([httpx.ConnectError("c")], "chapters_gemini_network"),
        ([httpx.Response(200, json={"candidates": []})], "chapters_gemini_bad_reply"),
        (
            [httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": "không phải json"}]}}]})],
            "chapters_gemini_bad_reply",
        ),
    ],
)
def test_failures_carry_a_short_code_and_never_the_transcript(responses: list[Any], code: str) -> None:
    with pytest.raises(ChapterError) as caught:
        suggester(Server(*responses))(CUES, 3700.0)

    assert caught.value.code == code
    assert SECRET not in str(caught.value) and KEY not in str(caught.value)
