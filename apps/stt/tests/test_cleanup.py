from __future__ import annotations

import logging
import re
import unicodedata
from collections.abc import Callable
from typing import Any

import pytest

from hnca_stt.cleanup import BUDGET_SECONDS, CleanupError, CleanupStep, cleanup_cues, cleanup_stat_keys
from hnca_stt.vtt import OutCue

SECRET = "BÍ-MẬT-TIẾNG-LỚP"
VOCAB = ["AI", "landing page"]


def make_cues(count: int) -> list[OutCue]:
    return [
        OutCue(start=float(n), end=n + 0.9, speaker="Cô Lan" if n % 2 else "Anh Nam", text=f"đây là câu số {n} chưa chuẩn lắm")
        for n in range(count)
    ]


def fixed(text: str) -> str:
    return text.replace("chưa chuẩn lắm", "đã chuẩn rồi.")


def good(batch: list[dict[str, Any]], _vocab: list[str]) -> list[dict[str, Any]]:
    return [{"i": item["i"], "text": fixed(item["text"])} for item in batch]


def run(cues: list[OutCue], rewrite: Callable[..., Any], **options: Any):
    return cleanup_cues(cues, CleanupStep("gemini", rewrite), VOCAB, batch_size=40, **options)


def test_clean_text_replaces_text_only_and_counts_every_cue() -> None:
    cues = make_cues(90)

    result = run(cues, good)

    assert [c.text for c in result.cues] == [fixed(c.text) for c in cues]
    assert [(c.start, c.end, c.speaker) for c in result.cues] == [(c.start, c.end, c.speaker) for c in cues]
    assert dict(result.stats) == {"cleanup_cues_total": 90, "cleanup_cues_changed": 90, "cleanup_batches_failed": 0}


def test_batches_are_forty_cues_numbered_by_position_and_carry_only_i_and_text() -> None:
    seen: list[list[dict[str, Any]]] = []
    vocabs: list[list[str]] = []

    def spy(batch: list[dict[str, Any]], vocab: list[str]) -> list[dict[str, Any]]:
        seen.append(batch)
        vocabs.append(vocab)
        return good(batch, vocab)

    run(make_cues(90), spy)

    assert [len(b) for b in seen] == [40, 40, 10]
    assert [item["i"] for b in seen for item in b] == list(range(90))
    assert all(set(item) == {"i", "text"} for b in seen for item in b)
    assert vocabs[0] == VOCAB


def test_a_forged_start_end_or_speaker_in_the_reply_never_reaches_the_cue() -> None:
    cues = make_cues(5)

    def forging(batch: list[dict[str, Any]], _vocab: list[str]) -> list[dict[str, Any]]:
        return [
            {"i": it["i"], "text": fixed(it["text"]), "start": 999.0, "end": 1000.0, "speaker": "Kẻ Giả Mạo", "v": "x"}
            for it in batch
        ]

    result = run(cues, forging)

    assert [(c.start, c.end, c.speaker) for c in result.cues] == [(c.start, c.end, c.speaker) for c in cues]
    assert [c.text for c in result.cues] == [fixed(c.text) for c in cues]


def test_a_reply_in_another_order_is_matched_by_index_not_position() -> None:
    cues = make_cues(4)

    def shuffled(batch: list[dict[str, Any]], vocab: list[str]) -> list[dict[str, Any]]:
        return list(reversed(good(batch, vocab)))

    result = run(cues, shuffled)

    assert [c.text for c in result.cues] == [fixed(c.text) for c in cues]


def _drop_one(batch: list[dict[str, Any]], vocab: list[str]) -> list[dict[str, Any]]:
    return good(batch, vocab)[:-1]


def _extra_index(batch: list[dict[str, Any]], vocab: list[str]) -> list[dict[str, Any]]:
    return [*good(batch, vocab), {"i": 10_000, "text": "một câu thừa hoàn toàn mới"}]


def _duplicate_index(batch: list[dict[str, Any]], vocab: list[str]) -> list[dict[str, Any]]:
    return [*good(batch, vocab), {"i": batch[0]["i"], "text": "một bản trùng chỉ số của cue đầu lô"}]


def _empty_text(batch: list[dict[str, Any]], vocab: list[str]) -> list[dict[str, Any]]:
    out = good(batch, vocab)
    out[3] = {**out[3], "text": "   "}
    return out


def _three_times_longer(batch: list[dict[str, Any]], vocab: list[str]) -> list[dict[str, Any]]:
    out = good(batch, vocab)
    out[3] = {**out[3], "text": out[3]["text"] * 3}
    return out


def _far_shorter(batch: list[dict[str, Any]], vocab: list[str]) -> list[dict[str, Any]]:
    out = good(batch, vocab)
    out[3] = {**out[3], "text": "câu"}
    return out


def _text_not_string(batch: list[dict[str, Any]], vocab: list[str]) -> list[dict[str, Any]]:
    out = good(batch, vocab)
    out[3] = {**out[3], "text": 42}
    return out


def _index_not_integer(batch: list[dict[str, Any]], vocab: list[str]) -> list[dict[str, Any]]:
    out = good(batch, vocab)
    out[3] = {**out[3], "i": str(out[3]["i"])}
    return out


def _item_not_object(batch: list[dict[str, Any]], vocab: list[str]) -> list[dict[str, Any]]:
    out: list[Any] = good(batch, vocab)
    out[3] = "một chuỗi"
    return out


def _not_a_list(batch: list[dict[str, Any]], vocab: list[str]) -> Any:
    return {"cues": good(batch, vocab)}


def _smuggled_cue_break(batch: list[dict[str, Any]], vocab: list[str]) -> list[dict[str, Any]]:
    out = good(batch, vocab)
    out[3] = {**out[3], "text": out[3]["text"] + " -->"}
    return out


@pytest.mark.parametrize(
    "bad",
    [
        _drop_one,
        _extra_index,
        _duplicate_index,
        _empty_text,
        _three_times_longer,
        _far_shorter,
        _text_not_string,
        _index_not_integer,
        _item_not_object,
        _not_a_list,
        _smuggled_cue_break,
    ],
)
def test_a_reply_that_looks_fine_but_breaks_the_contract_sends_only_that_batch_back_to_raw(bad: Callable[..., Any]) -> None:
    cues = make_cues(120)

    def second_batch_bad(batch: list[dict[str, Any]], vocab: list[str]) -> list[dict[str, Any]]:
        return bad(batch, vocab) if batch[0]["i"] == 40 else good(batch, vocab)

    result = run(cues, second_batch_bad)

    texts = [c.text for c in result.cues]
    assert texts[:40] == [fixed(c.text) for c in cues[:40]]
    assert texts[40:80] == [c.text for c in cues[40:80]]
    assert texts[80:] == [fixed(c.text) for c in cues[80:]]
    assert result.stats["cleanup_batches_failed"] == 1
    assert result.stats["cleanup_gemini_invalid"] == 1
    assert result.stats["cleanup_cues_changed"] == 80


def test_a_boolean_is_not_accepted_as_the_index_even_though_true_equals_one() -> None:
    cues = make_cues(3)

    def boolean_index(batch: list[dict[str, Any]], vocab: list[str]) -> list[dict[str, Any]]:
        out = good(batch, vocab)
        out[1] = {**out[1], "i": True}
        return out

    result = run(cues, boolean_index)

    assert result.cues == cues and result.stats["cleanup_gemini_invalid"] == 1


def test_short_cues_are_exempt_from_the_length_window() -> None:
    cues = [OutCue(0.0, 1.0, None, "Dạ"), OutCue(1.0, 2.0, None, "Vâng ạ")]

    def grows(batch: list[dict[str, Any]], _vocab: list[str]) -> list[dict[str, Any]]:
        return [{"i": it["i"], "text": it["text"] + ", em hiểu rồi ạ."} for it in batch]

    result = run(cues, grows)

    assert [c.text for c in result.cues] == ["Dạ, em hiểu rồi ạ.", "Vâng ạ, em hiểu rồi ạ."]
    assert result.stats["cleanup_batches_failed"] == 0


def test_line_breaks_in_the_reply_are_folded_so_they_cannot_split_a_vtt_cue() -> None:
    cues = [OutCue(0.0, 1.0, "Cô Lan", "đây là câu thứ nhất và câu thứ hai")]

    def breaks(batch: list[dict[str, Any]], _vocab: list[str]) -> list[dict[str, Any]]:
        return [{"i": batch[0]["i"], "text": "Đây là câu thứ nhất\n\nvà câu thứ hai.\r\n"}]

    result = run(cues, breaks)

    assert result.cues[0].text == "Đây là câu thứ nhất và câu thứ hai."


def test_reply_text_is_normalised_to_nfc() -> None:
    cues = [OutCue(0.0, 1.0, None, "tiếng việt chưa có dấu chuẩn")]
    decomposed = unicodedata.normalize("NFD", "Tiếng Việt đã có dấu chuẩn.")

    result = run(cues, lambda batch, _v: [{"i": batch[0]["i"], "text": decomposed}])

    assert result.cues[0].text == unicodedata.normalize("NFC", decomposed)


def test_unchanged_text_is_not_counted_as_changed() -> None:
    result = run(make_cues(3), lambda batch, _v: [dict(it) for it in batch])

    assert result.stats["cleanup_cues_total"] == 3 and result.stats["cleanup_cues_changed"] == 0
    assert result.stats["cleanup_batches_failed"] == 0


def test_a_provider_error_keeps_the_raw_cues_and_counts_its_code_per_batch() -> None:
    cues = make_cues(90)

    def times_out(_batch: list[dict[str, Any]], _vocab: list[str]) -> list[dict[str, Any]]:
        raise CleanupError("cleanup_gemini_timeout")

    result = run(cues, times_out)

    assert result.cues == cues
    assert result.stats["cleanup_batches_failed"] == 3 and result.stats["cleanup_gemini_timeout"] == 3
    assert result.stats["cleanup_cues_changed"] == 0 and result.stats["cleanup_cues_total"] == 90


def test_one_failed_batch_does_not_stop_the_batches_after_it() -> None:
    cues = make_cues(90)

    def first_fails(batch: list[dict[str, Any]], vocab: list[str]) -> list[dict[str, Any]]:
        if batch[0]["i"] == 0:
            raise CleanupError("cleanup_gemini_http_503")
        return good(batch, vocab)

    result = run(cues, first_fails)

    assert [c.text for c in result.cues[:40]] == [c.text for c in cues[:40]]
    assert [c.text for c in result.cues[40:]] == [fixed(c.text) for c in cues[40:]]
    assert result.stats["cleanup_cues_changed"] == 50
    assert result.stats["cleanup_gemini_http_503"] == 1


def test_an_unexpected_exception_is_contained_logged_by_type_only_and_counted(caplog: pytest.LogCaptureFixture) -> None:
    cues = make_cues(3)

    def explodes(_batch: list[dict[str, Any]], _vocab: list[str]) -> list[dict[str, Any]]:
        raise ValueError(f"lỗi có {SECRET}")

    with caplog.at_level(logging.DEBUG):
        result = run(cues, explodes)

    assert result.cues == cues
    assert result.stats["cleanup_batches_failed"] == 1 and result.stats["cleanup_gemini_error"] == 1
    logs = caplog.text
    assert "cleanup batch failed" in logs and "ValueError" in logs and SECRET not in logs


def test_failures_and_rejections_never_log_cue_text_or_reply_text(caplog: pytest.LogCaptureFixture) -> None:
    cues = [OutCue(0.0, 1.0, "Cô Lan", f"đây là chữ {SECRET} của học viên")]

    def leaks(batch: list[dict[str, Any]], _vocab: list[str]) -> list[dict[str, Any]]:
        return [{"i": batch[0]["i"], "text": f"{SECRET} " * 30}]

    with caplog.at_level(logging.DEBUG):
        run(cues, leaks)

    assert "cleanup batch failed" in caplog.text
    assert SECRET not in caplog.text and "Cô Lan" not in caplog.text


def test_batches_after_the_time_budget_stay_raw_and_are_counted() -> None:
    cues = make_cues(120)
    now = [0.0]
    calls: list[int] = []

    def slow(batch: list[dict[str, Any]], vocab: list[str]) -> list[dict[str, Any]]:
        calls.append(batch[0]["i"])
        now[0] += 400.0
        return good(batch, vocab)

    result = run(cues, slow, budget_seconds=600.0, clock=lambda: now[0])

    assert calls == [0, 40]
    assert [c.text for c in result.cues[:80]] == [fixed(c.text) for c in cues[:80]]
    assert [c.text for c in result.cues[80:]] == [c.text for c in cues[80:]]
    assert result.stats["cleanup_batches_failed"] == 1 and result.stats["cleanup_gemini_budget"] == 1


def test_the_checkpoint_runs_after_every_batch_and_its_exception_is_not_swallowed() -> None:
    class Stop(Exception):
        pass

    seen: list[int] = []

    def checkpoint() -> None:
        seen.append(len(seen))
        if len(seen) == 2:
            raise Stop

    calls: list[int] = []

    def rewrite(batch: list[dict[str, Any]], vocab: list[str]) -> list[dict[str, Any]]:
        calls.append(batch[0]["i"])
        return good(batch, vocab)

    with pytest.raises(Stop):
        run(make_cues(120), rewrite, checkpoint=checkpoint)

    assert calls == [0, 40]


def test_no_cues_means_no_calls_and_zero_counts() -> None:
    def never(*_a: Any) -> Any:
        raise AssertionError("không được gọi")

    result = run([], never)

    assert result.cues == [] and dict(result.stats) == {
        "cleanup_cues_total": 0,
        "cleanup_cues_changed": 0,
        "cleanup_batches_failed": 0,
    }


def test_an_error_code_that_would_break_the_stats_key_format_is_replaced_by_the_generic_one() -> None:
    def odd(_batch: list[dict[str, Any]], _vocab: list[str]) -> list[dict[str, Any]]:
        raise CleanupError("Mã Lạ Có Dấu " + "x" * 60)

    result = run(make_cues(2), odd)

    assert result.stats["cleanup_gemini_error"] == 1
    assert all(re.fullmatch(r"[a-z0-9_]{1,40}", key) for key in result.stats)


def _hostile_code(call: int) -> str:
    """Mã lỗi khác nhau ở mỗi lời gọi: mọi mã HTTP 3 chữ số, cộng mã lạ đủ kiểu."""
    odd = ["cleanup_gemini_" + "x" * 40, "Mã Lạ", "cleanup_gemini_http_4xx", "cleanup_openai_timeout", "", "cleanup_gemini_http_"]
    return f"cleanup_gemini_http_{100 + call % 900}" if call % 7 else odd[call % len(odd)]


def test_the_number_of_stats_keys_is_bounded_whatever_the_codes_or_the_number_of_batches() -> None:
    calls = [0]

    def every_batch_fails_differently(_batch: list[dict[str, Any]], _vocab: list[str]) -> list[dict[str, Any]]:
        calls[0] += 1
        raise CleanupError(_hostile_code(calls[0]))

    result = cleanup_cues(make_cues(900), CleanupStep("gemini", every_batch_fails_differently), VOCAB, batch_size=1)

    assert calls[0] == 900 and result.stats["cleanup_batches_failed"] == 900
    assert set(result.stats) <= cleanup_stat_keys("gemini")
    assert len(cleanup_stat_keys("gemini")) <= 20
    assert all(re.fullmatch(r"[a-z0-9_]{1,40}", key) for key in cleanup_stat_keys("gemini"))
    assert sum(v for k, v in result.stats.items() if k not in ("cleanup_cues_total", "cleanup_cues_changed")) == 1800


def test_a_common_http_status_keeps_its_own_key_and_a_rare_one_goes_to_http_other() -> None:
    codes = iter(["cleanup_gemini_http_429", "cleanup_gemini_http_503", "cleanup_gemini_http_418", "cleanup_gemini_http_599"])

    def fails(_batch: list[dict[str, Any]], _vocab: list[str]) -> list[dict[str, Any]]:
        raise CleanupError(next(codes))

    result = cleanup_cues(make_cues(4), CleanupStep("gemini", fails), VOCAB, batch_size=1)

    assert result.stats["cleanup_gemini_http_429"] == 1 and result.stats["cleanup_gemini_http_503"] == 1
    assert result.stats["cleanup_gemini_http_other"] == 2
    assert "cleanup_gemini_http_418" not in result.stats


def test_the_default_time_budget_covers_a_four_hour_session() -> None:
    assert BUDGET_SECONDS == 3600.0
