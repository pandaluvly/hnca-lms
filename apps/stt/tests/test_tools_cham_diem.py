"""Bộ chấm `tools/cham_diem.py`: fixture tổng hợp do người viết test tự nghĩ ra, không có dữ liệu học viên."""

from __future__ import annotations

import unicodedata
from pathlib import Path

import pytest

from hnca_stt.vtt import OutCue, render_vtt
from tools import cham_diem
from tools.cham_diem import Word, cham, doc_tu, tach_tu

REFERENCE = "xin chào các bạn hôm nay chúng ta học bài"
# 2 thay (chào, hôm), 1 mất (học), 1 thêm (rất)
CANDIDATE = "xin chao các bạn hom nay rất chúng ta bài"


def words(text: str, speaker: str | None = None) -> list[Word]:
    return [Word(w, speaker) for w in tach_tu(text)]


def test_two_replaced_one_missing_one_extra_is_thirty_percent_and_extra_is_not_counted() -> None:
    score = cham(words(REFERENCE), words(CANDIDATE))

    assert (score.tong, score.thay, score.mat, score.them, score.khop) == (10, 2, 1, 1, 7)
    assert score.sai == 3
    assert score.ty_le == pytest.approx(0.3)


def test_extra_words_alone_never_make_an_error() -> None:
    score = cham(words(REFERENCE), words("ừ " + REFERENCE + " dạ vâng"))

    assert (score.sai, score.them, score.khop) == (0, 3, 10)


def test_replace_block_of_unequal_size_splits_into_replaced_and_missing_or_extra() -> None:
    longer_reference = cham(words("a1 b2 c3 d4 e5"), words("a1 x9 e5"))
    longer_candidate = cham(words("a1 b2 e5"), words("a1 x8 y9 e5"))

    assert (longer_reference.thay, longer_reference.mat, longer_reference.them) == (1, 2, 0)
    assert (longer_candidate.thay, longer_candidate.mat, longer_candidate.them) == (1, 0, 1)


def test_a_very_common_word_still_counts_as_matched_in_a_long_text() -> None:
    filler = " ".join(f"w{i} ừ" for i in range(120))

    score = cham(words(f"{filler} a1 ừ b2"), words(f"{filler} x1 ừ x2"))

    assert (score.thay, score.mat, score.them, score.khop) == (2, 0, 0, 241)


def test_tokenizing_composes_to_nfc_lowercases_and_strips_edge_punctuation() -> None:
    decomposed = unicodedata.normalize("NFD", "Tiếng Việt")

    assert tach_tu(decomposed) == ["tiếng", "việt"]
    assert tach_tu("…Mình, “làm” (thế) nào?! — ok.") == ["mình", "làm", "thế", "nào", "ok"]
    assert tach_tu("e-mail 12/10") == ["e-mail", "12/10"]


def test_reference_drops_the_title_before_the_first_speaker_label_and_the_labels_themselves() -> None:
    text = "Buổi học — phút 30:00–35:00\nBản ghép thử. Sửa thẳng vào đây.\n\nCô Lan: Xin chào các bạn.\n\nAnh Huy: Chào cô ạ.\n"

    assert doc_tu(text) == [
        Word("xin", "Cô Lan"),
        Word("chào", "Cô Lan"),
        Word("các", "Cô Lan"),
        Word("bạn", "Cô Lan"),
        Word("chào", "Anh Huy"),
        Word("cô", "Anh Huy"),
        Word("ạ", "Anh Huy"),
    ]


def test_text_without_any_label_is_all_words_with_no_speaker() -> None:
    assert doc_tu("Mình làm thế nào đó.\nrồi xong") == [Word(w, None) for w in ["mình", "làm", "thế", "nào", "đó", "rồi", "xong"]]


def test_a_colon_deep_in_a_sentence_is_not_a_speaker_label() -> None:
    sentence = "hôm nay chúng ta học ba ý lớn như sau: một là cách hỏi"

    assert [w.speaker for w in doc_tu(sentence)] == [None] * len(tach_tu(sentence))


def test_vtt_candidate_reads_voice_tags_unescapes_entities_and_ignores_timing_lines() -> None:
    vtt = (
        "WEBVTT\n\n"
        "1\n00:30:00.000 --> 00:30:04.060\n<v Anh Huy>Mình &amp; bạn\nlàm thế nào\n\n"
        "2\n00:30:04.060 --> 00:30:06.700\nkhông có tên\n"
    )

    assert doc_tu(vtt) == [
        Word("mình", "Anh Huy"),
        Word("&", "Anh Huy"),
        Word("bạn", "Anh Huy"),
        Word("làm", "Anh Huy"),
        Word("thế", "Anh Huy"),
        Word("nào", "Anh Huy"),
        Word("không", None),
        Word("có", None),
        Word("tên", None),
    ]


def test_vtt_written_by_the_service_is_read_back_word_for_word() -> None:
    cues = [OutCue(0.0, 2.0, "Cô Lan <A>", "xin chào & các bạn"), OutCue(2.0, 4.0, None, "hôm nay học bài")]

    assert doc_tu(render_vtt(cues)) == [
        *[Word(w, "Cô Lan <A>") for w in ["xin", "chào", "&", "các", "bạn"]],
        *[Word(w, None) for w in ["hôm", "nay", "học", "bài"]],
    ]


def test_speaker_is_compared_by_last_name_token_on_matched_words_only() -> None:
    reference = words("một hai", "Anh Huy") + words("ba bốn", "Anh Lực") + words("năm sáu", "Anh Dũng")
    candidate = (
        words("một hai", "Huy")  # họ/tên cuối trùng ⇒ đúng
        + words("ba x4", "Anh Dũng")  # "ba" khớp nhưng sai người; "bốn" bị thay nên không vào mẫu số
        + words("năm sáu", None)  # có chữ khớp nhưng không có tên ⇒ sai
        + words("rồi", "Anh Dũng")  # từ thêm không vào mẫu số
    )

    score = cham(reference, candidate)

    assert (score.khop, score.khop_nguoi_noi) == (5, 2)
    assert score.co_nguoi_noi is True


def test_candidate_with_no_speaker_at_all_is_marked_so() -> None:
    assert cham(words("a1 b2", "Cô Lan"), words("a1 b2")).co_nguoi_noi is False


def test_empty_reference_is_not_scorable() -> None:
    with pytest.raises(ValueError, match="tham chiếu"):
        cham([], words("a1"))


def test_cli_prints_counts_and_percentage_and_writes_nothing_else(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    reference = tmp_path / "ref.txt"
    reference.write_text("Tiêu đề\n\nCô Lan: " + REFERENCE + "\n", encoding="utf-8")
    candidate = tmp_path / "ban.vtt"
    candidate.write_text(render_vtt([OutCue(0.0, 5.0, "Cô Lan", CANDIDATE)]), encoding="utf-8")

    assert cham_diem.main([str(reference), str(candidate)]) == 0

    out = capsys.readouterr().out
    assert "sai/thiếu: 3 / 10 (30,0%) = 2 thay + 1 mất" in out
    assert "thêm (không tính): 1" in out
    assert "người nói: 7/7" in out
    assert "hôm" not in out and "chào" not in out


def test_cli_says_when_the_candidate_has_no_speakers(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    reference = tmp_path / "ref.txt"
    reference.write_text("Cô Lan: a1 b2 c3\n", encoding="utf-8")
    candidate = tmp_path / "ban.txt"
    candidate.write_text("a1 b2 c3\n", encoding="utf-8")

    assert cham_diem.main([str(reference), str(candidate)]) == 0
    assert "người nói: không có" in capsys.readouterr().out


def test_cli_reports_unreadable_input_without_a_traceback(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    empty = tmp_path / "empty.txt"
    empty.write_text("", encoding="utf-8")

    assert cham_diem.main([str(empty), str(empty)]) == 1
    assert cham_diem.main([str(tmp_path / "missing.txt"), str(empty)]) == 1
    assert "cham_diem:" in capsys.readouterr().err
