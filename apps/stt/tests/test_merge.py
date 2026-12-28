"""Mỗi luật của hợp đồng ghép một ca nhỏ tự viết (`.ai/DC-zoom-buoc-1.md` T9, "Hợp đồng ghép")."""

from __future__ import annotations

import unicodedata

from hnca_stt.merge import (
    Word,
    ZoomEvidence,
    align_chunk,
    assign_speakers,
    build_cues,
    is_english,
    merge_transcript,
    norm_key,
    words_in_chunk,
)
from hnca_stt.vtt import render_vtt

from .helpers import words, zoom_cue

NO_ZOOM = ZoomEvidence([])


def texts(ws: list[Word]) -> list[str]:
    return [w.w for w in ws]


# ---- chuẩn hoá để so ----------------------------------------------------------------------------------------------------


def test_norm_key_is_nfc_lowercase_without_edge_punctuation_but_keeps_tone_marks() -> None:
    decomposed = unicodedata.normalize("NFD", "Việt")

    assert norm_key(decomposed) == "việt"
    assert norm_key("“Chào,") == "chào"
    assert norm_key("chao") != norm_key("chào")
    assert norm_key("...") == ""


# ---- căn: khớp ⇒ chữ của đám mây + mốc của PhoWhisper -------------------------------------------------------------------


def test_match_takes_cloud_spelling_and_punctuation_with_phowhisper_timing() -> None:
    pho = words("xin chào các bạn")

    merged, stats = align_chunk(pho, "Xin chào, các bạn.", NO_ZOOM)

    assert texts(merged) == ["Xin", "chào,", "các", "bạn."]
    assert [(w.s, w.e) for w in merged] == [(w.s, w.e) for w in pho]
    assert stats["equal"] == 4


def test_decomposed_and_composed_unicode_count_as_the_same_word() -> None:
    pho = [Word(unicodedata.normalize("NFD", "việt"), 0.0, 0.4, 0.9)]

    merged, stats = align_chunk(pho, "Việt", NO_ZOOM)

    assert stats["equal"] == 1
    assert texts(merged) == [unicodedata.normalize("NFC", "Việt")]


# ---- lệch (thay thế) ⇒ trọng tài Zoom ------------------------------------------------------------------------------------


def test_replacement_goes_to_cloud_when_zoom_supports_it_by_more_than_0_15() -> None:
    pho = words("tôi thích uy tín")  # 0 – 1.6 s
    zoom = ZoomEvidence([zoom_cue("tôi thích IT", 0.0, 1.6)])

    merged, stats = align_chunk(pho, "tôi thích IT", zoom)

    assert texts(merged) == ["tôi", "thích", "IT"]
    assert stats["cloud"] == 1
    # từ của đám mây chia đều mốc trong khoảng của đoạn PhoWhisper bị thay (0.8 – 1.6)
    assert (merged[2].s, merged[2].e) == (0.8, 1.6)


def test_replacement_stays_with_phowhisper_when_zoom_supports_it_more() -> None:
    pho = words("tôi thích uy tín")
    zoom = ZoomEvidence([zoom_cue("tôi thích uy tín", 0.0, 1.6)])

    merged, stats = align_chunk(pho, "tôi thích IT", zoom)

    assert texts(merged) == ["tôi", "thích", "uy", "tín"]
    assert stats["pho"] == 2


def test_replacement_defaults_to_phowhisper_when_zoom_cannot_decide_and_cloud_word_is_not_a_term() -> None:
    pho = words("tôi thích nào", prob=0.3)

    merged, _ = align_chunk(pho, "tôi thích nhau", NO_ZOOM)

    assert texts(merged) == ["tôi", "thích", "nào"]


def test_arbiter_window_is_two_seconds_around_the_span() -> None:
    pho = words("tôi thích uy tín")  # span 0.8 – 1.6 → window [-1.2, 3.6]
    inside = ZoomEvidence([zoom_cue("IT", 3.4, 3.5)])  # 3.45 s: bên trong cửa sổ
    outside = ZoomEvidence([zoom_cue("IT", 3.7, 3.8)])  # 3.75 s: bên ngoài

    assert texts(align_chunk(pho, "tôi thích IT", inside)[0])[-1] == "IT"
    assert texts(align_chunk(pho, "tôi thích IT", outside)[0])[-2:] == ["uy", "tín"]


def test_technical_term_rule_prefers_cloud_when_zoom_is_even_and_phowhisper_is_unsure() -> None:
    unsure = words("mác kết", prob=0.5)
    sure = words("mác kết", prob=0.9)

    merged_unsure, _ = align_chunk(unsure, "marketing.", NO_ZOOM)
    merged_sure, _ = align_chunk(sure, "marketing.", NO_ZOOM)

    assert texts(merged_unsure) == ["marketing."]
    # PhoWhisper chắc chắn ⇒ giữ PhoWhisper, nhưng lấy dấu câu cuối của đám mây
    assert texts(merged_sure) == ["mác", "kết."]


def test_arbiter_margin_counts_a_gap_of_ten_points_as_a_tie_but_twenty_points_as_a_win() -> None:
    pho_text = "ba bốn năm sáu bảy tám chín mười một hai"
    cloud_text = "marketing xe xi xo xu xà xá xả xã xạ"

    def merged_with(zoom_text: str) -> list[str]:
        zoom = ZoomEvidence([zoom_cue(zoom_text, 0.0, 6.0)])
        return texts(align_chunk(words(pho_text, prob=0.5), cloud_text, zoom)[0])

    # PhoWhisper 5/10 so với đám mây 4/10: chênh 0,1 ≤ 0,15 ⇒ hoà; thuật ngữ + PhoWhisper không chắc ⇒ lấy đám mây
    assert merged_with("ba bốn năm sáu bảy marketing xe xi xo") == cloud_text.split()
    # PhoWhisper 6/10 so với đám mây 4/10: chênh 0,2 > 0,15 ⇒ Zoom ủng hộ PhoWhisper rõ ràng, giữ PhoWhisper
    assert merged_with("ba bốn năm sáu bảy tám marketing xe xi xo") == pho_text.split()


def test_technical_term_rule_does_not_apply_when_zoom_clearly_backs_phowhisper() -> None:
    pho = words("mác kết", prob=0.5)
    zoom = ZoomEvidence([zoom_cue("mác kết", 0.0, 0.8)])

    merged, _ = align_chunk(pho, "marketing", zoom)

    assert texts(merged) == ["mác", "kết"]


# ---- chỉ đám mây có (chèn) ------------------------------------------------------------------------------------------------


def test_insertion_is_kept_for_an_english_term_and_interpolated_between_neighbours() -> None:
    pho = words("xin chào")  # 0 – 0.8

    merged, stats = align_chunk(pho, "xin workflow chào", NO_ZOOM)

    assert texts(merged) == ["xin", "workflow", "chào"]
    assert stats["cloud_ins"] == 1
    # nội suy giữa cuối từ trước (0.4) và đầu từ sau (0.4): khoảng rỗng, từ chèn đứng đúng chỗ
    assert merged[1].s == merged[0].e == 0.4
    assert merged[1].e <= merged[2].s


def test_insertion_is_kept_when_zoom_has_it_nearby_and_dropped_otherwise() -> None:
    pho = words("xin chào")
    with_zoom = ZoomEvidence([zoom_cue("xin ừm chào", 0.0, 0.8)])

    kept, _ = align_chunk(pho, "xin ừm chào", with_zoom)
    dropped, stats = align_chunk(pho, "xin ừm chào", NO_ZOOM)

    assert texts(kept) == ["xin", "ừm", "chào"]
    assert texts(dropped) == ["xin", "chào"]
    assert stats["cloud_ins"] == 0


def test_insertion_at_the_start_of_a_chunk_starts_at_the_chunk_boundary_or_next_word() -> None:
    pho = words("chào", start=10.0)

    merged, _ = align_chunk(pho, "workflow chào", NO_ZOOM, chunk_start=9.0)

    assert (merged[0].w, merged[0].s) == ("workflow", 10.0)


# ---- chỉ PhoWhisper có (xoá) -----------------------------------------------------------------------------------------------


def test_phowhisper_only_span_of_four_words_without_zoom_support_is_dropped() -> None:
    pho = words("một hai ba bốn năm sáu")

    merged, stats = align_chunk(pho, "một sáu", NO_ZOOM)

    assert texts(merged) == ["một", "sáu"]
    assert stats["pho_only_drop"] == 4


def test_phowhisper_only_span_is_kept_when_shorter_than_four_words_or_zoom_supports_it() -> None:
    pho = words("một hai ba bốn năm sáu")
    supported = ZoomEvidence([zoom_cue("hai ba bốn năm", 0.4, 2.0)])

    short, _ = align_chunk(words("một hai ba bốn năm"), "một năm", NO_ZOOM)  # đoạn xoá chỉ 3 từ
    long_with_zoom, stats = align_chunk(pho, "một sáu", supported)

    assert texts(short) == ["một", "hai", "ba", "bốn", "năm"]
    assert texts(long_with_zoom) == texts(pho)
    assert stats["pho_only_keep"] == 4


def test_without_zoom_every_support_is_zero_and_no_speaker_name_appears() -> None:
    pho = words("xin chào các bạn")

    result = merge_transcript(pho, [(0.0, 1.6)], ["Xin chào, các bạn."], [])

    assert {w.v for w in result.words} == {None}
    assert "<v " not in render_vtt(result.cues)


# ---- người nói --------------------------------------------------------------------------------------------------------------


def speakers_of(ws: list[Word]) -> list[str | None]:
    return [w.v for w in ws]


def test_speaker_is_the_cue_that_contains_the_word_midpoint() -> None:
    ws = words("a b c d", step=1.0)  # trung điểm 0.5 1.5 2.5 3.5
    cues = [zoom_cue("x", 0.0, 2.0, "An"), zoom_cue("y", 2.0, 4.0, "Bình")]

    assign_speakers(ws, cues)

    assert speakers_of(ws) == ["An", "An", "Bình", "Bình"]


def test_speaker_falls_back_to_the_nearest_cue_within_one_and_a_half_seconds_then_to_the_previous_word() -> None:
    ws = [Word("a", 0.0, 1.0), Word("b", 2.2, 2.3), Word("c", 9.9, 10.1)]  # trung điểm 0.5, 2.25, 10.0
    cues = [zoom_cue("x", 0.0, 1.0, "An"), zoom_cue("y", 3.0, 4.0, "Bình")]

    assign_speakers(ws, cues)

    # b cách cue Bình 0.75 s ⇒ Bình; c cách mọi cue > 1.5 s ⇒ giữ người của từ trước
    assert speakers_of(ws) == ["An", "Bình", "Bình"]


def test_first_word_with_no_cue_nearby_has_no_speaker() -> None:
    ws = [Word("a", 50.0, 50.2)]

    assign_speakers(ws, [zoom_cue("x", 0.0, 1.0, "An")])

    assert speakers_of(ws) == [None]


def test_a_speaker_holding_at_least_seventy_percent_of_a_sentence_takes_the_whole_sentence() -> None:
    ws = words("a b c d e f g h i j.", step=1.0)
    # 7 từ đầu thuộc An, 3 từ cuối thuộc Bình ⇒ cả câu về An
    assign_speakers(ws, [zoom_cue("x", 0.0, 7.0, "An"), zoom_cue("y", 7.0, 10.0, "Bình")])

    assert set(speakers_of(ws)) == {"An"}


def test_unknown_speaker_is_not_a_name_and_never_overwrites_a_real_one_even_at_seventy_percent() -> None:
    ws = words("a b c d e f g h i j.", step=1.0)
    # 7 từ đầu không có cue nào trong 1,5 s (không tên), 3 từ cuối thuộc Bình ⇒ Bình giữ nguyên, không bị xoá thành "không tên"
    assign_speakers(ws, [zoom_cue("y", 9.0, 10.0, "Bình")])

    assert speakers_of(ws) == [None] * 7 + ["Bình"] * 3


def test_a_word_without_a_name_takes_the_name_that_holds_the_sentence() -> None:
    ws = words("a b c d e f g h i j.", step=1.0)
    ws_start = ws[0]
    # từ đầu cách cue > 1,5 s ⇒ không tên; 9 từ còn lại thuộc An ⇒ cả câu về An, kể cả từ đầu
    assign_speakers(ws, [zoom_cue("x", 3.0, 10.0, "An")])

    assert ws_start.v == "An" and set(speakers_of(ws)) == {"An"}


def test_below_seventy_percent_each_word_keeps_its_own_speaker() -> None:
    ws = words("a b c d e f g h i j.", step=1.0)
    assign_speakers(ws, [zoom_cue("x", 0.0, 6.0, "An"), zoom_cue("y", 6.0, 10.0, "Bình")])

    assert speakers_of(ws) == ["An"] * 6 + ["Bình"] * 4


def test_sentence_smoothing_stops_at_sentence_ends() -> None:
    ws = words("a b c. d e f.", step=1.0)
    assign_speakers(ws, [zoom_cue("x", 0.0, 3.0, "An"), zoom_cue("y", 3.0, 6.0, "Bình")])

    assert speakers_of(ws) == ["An"] * 3 + ["Bình"] * 3


def test_a_name_that_only_appears_in_a_cue_without_speaker_is_never_assigned() -> None:
    ws = words("a b", step=1.0)

    assign_speakers(ws, [zoom_cue("x", 0.0, 2.0, None)])

    assert speakers_of(ws) == [None, None]


# ---- chia cue VTT: năm điều kiện, mỗi điều kiện một ca --------------------------------------------------------------------


def chain(specs: list[tuple[str, float, float, str | None]]) -> list[Word]:
    return [Word(w, s, e, None, v) for w, s, e, v in specs]


def cue_texts(ws: list[Word]) -> list[str]:
    return [c.text for c in build_cues(ws)]


def test_cue_splits_when_the_speaker_changes() -> None:
    ws = chain([("a", 0.0, 0.3, "An"), ("b", 0.3, 0.6, "Bình"), ("c", 0.6, 0.9, "Bình")])

    assert cue_texts(ws) == ["a", "b c"]


def test_cue_splits_on_silence_longer_than_1_2_seconds_but_not_exactly_1_2() -> None:
    longer = chain([("a", 0.0, 0.3, "An"), ("b", 1.55, 1.8, "An")])  # lặng 1.25
    exact = chain([("a", 0.0, 0.3, "An"), ("b", 1.5, 1.8, "An")])  # lặng 1.2

    assert cue_texts(longer) == ["a", "b"]
    assert cue_texts(exact) == ["a b"]


def test_cue_splits_before_a_word_that_would_take_it_past_eight_seconds() -> None:
    ws = [Word(f"w{i}", i * 1.0, i * 1.0 + 1.0, None, "An") for i in range(10)]  # mỗi từ 1 s

    assert cue_texts(ws) == ["w0 w1 w2 w3 w4 w5 w6 w7", "w8 w9"]


def test_cue_splits_after_eighteen_words() -> None:
    ws = [Word(f"w{i}", i * 0.1, i * 0.1 + 0.1, None, "An") for i in range(20)]

    cues = cue_texts(ws)

    assert [len(c.split()) for c in cues] == [18, 2]


def test_cue_splits_after_sentence_end_only_when_the_cue_is_at_least_1_5_seconds() -> None:
    long_enough = chain([("a.", 0.0, 1.5, "An"), ("b", 1.5, 1.8, "An")])
    too_short = chain([("a.", 0.0, 1.4, "An"), ("b", 1.4, 1.8, "An")])

    assert cue_texts(long_enough) == ["a.", "b"]
    assert cue_texts(too_short) == ["a. b"]


def test_cue_splits_after_a_comma_only_when_the_cue_is_at_least_four_seconds() -> None:
    long_enough = chain([("a,", 0.0, 4.0, "An"), ("b", 4.0, 4.3, "An")])
    too_short = chain([("a,", 0.0, 3.9, "An"), ("b", 3.9, 4.3, "An")])

    assert cue_texts(long_enough) == ["a,", "b"]
    assert cue_texts(too_short) == ["a, b"]


def test_cue_carries_first_word_speaker_and_has_a_minimum_length() -> None:
    cues = build_cues(chain([("a", 2.0, 2.1, "An")]))

    assert (cues[0].start, cues[0].end, cues[0].speaker) == (2.0, 2.5, "An")


# ---- từ điển thuật ngữ ----------------------------------------------------------------------------------------------------


def test_is_english_flags_foreign_looking_tokens_and_vocabulary_terms_only() -> None:
    assert is_english("marketing")
    assert is_english("AI")
    assert is_english("workflow,")
    assert not is_english("chiến")
    assert not is_english("nhau")
    assert not is_english("")
    assert is_english("nhau", frozenset({"nhau"}))


def test_words_in_chunk_goes_by_midpoint_and_only_the_last_chunk_takes_everything_after_its_start() -> None:
    ws = words("a b c d", step=1.0)  # điểm giữa 0,5 · 1,5 · 2,5 · 3,5

    assert texts(words_in_chunk(ws, 0.0, 2.0, last=False)) == ["a", "b"]
    assert texts(words_in_chunk(ws, 2.0, 3.0, last=False)) == ["c"]
    assert texts(words_in_chunk(ws, 2.0, 3.0, last=True)) == ["c", "d"]


# ---- ghép nhiều khúc ------------------------------------------------------------------------------------------------------


def test_merge_transcript_aligns_each_chunk_only_with_its_own_cloud_text() -> None:
    first = words("xin chào các bạn", start=0.0)  # 0 – 1.6
    second = words("hôm nay học bài", start=10.0)  # 10 – 12
    cues = [zoom_cue("xin chào các bạn", 0.0, 1.6, "Cô Lan"), zoom_cue("hôm nay học bài", 10.0, 12.0, "Cô Lan")]

    result = merge_transcript(first + second, [(0.0, 5.0), (5.0, 12.0)], ["Xin chào, các bạn.", "Hôm nay học bài."], cues)

    assert [w.w for w in result.words] == ["Xin", "chào,", "các", "bạn.", "Hôm", "nay", "học", "bài."]
    assert result.stats["equal"] == 8
    assert result.stats["words"] == 8
    assert [c.text for c in result.cues] == ["Xin chào, các bạn.", "Hôm nay học bài."]
    assert {c.speaker for c in result.cues} == {"Cô Lan"}


def test_merge_transcript_rejects_mismatched_chunk_and_text_counts() -> None:
    import pytest

    with pytest.raises(ValueError, match="same length"):
        merge_transcript(words("a b"), [(0.0, 1.0)], [], [])
