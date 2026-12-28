from __future__ import annotations

from hnca_stt.chunking import Segment, plan_chunks
from hnca_stt.merge import Word

from .helpers import segment_of, words


def speech(start: float, end: float, step: float = 0.5) -> Segment:
    """Một segment nói liên tục từ `start` tới `end`, từ cách đều `step` giây."""
    count = int((end - start) / step)
    return segment_of([Word(f"w{i}", start + i * step, start + (i + 1) * step, 0.9) for i in range(count)])


def inside_a_word(point: float, segments: list[Segment]) -> bool:
    return any(w.s < point < w.e for s in segments for w in s.words)


def test_short_audio_is_a_single_chunk() -> None:
    assert plan_chunks([speech(0, 100)], 100.0) == [(0.0, 100.0)]
    assert plan_chunks([speech(0, 440)], 440.0) == [(0.0, 440.0)]


def test_empty_audio_has_no_chunks() -> None:
    assert plan_chunks([], 0.0) == []


def test_cuts_at_the_silence_between_segments_nearest_to_three_hundred_seconds() -> None:
    # khoảng lặng ở 296–298 (trung điểm 297, cách mốc 3 s) và 306–309 (trung điểm 307.5, cách 7.5 s)
    segments = [speech(0, 296), speech(298, 306), speech(309, 700)]

    chunks = plan_chunks(segments, 700.0)

    assert chunks == [(0.0, 297.0), (297.0, 700.0)]


def test_cut_is_never_inside_a_word() -> None:
    segments = [speech(0, 297.25, step=0.75), speech(301.5, 1000, step=0.75)]

    chunks = plan_chunks(segments, 1000.0)

    cuts = [end for _, end in chunks[:-1]]
    assert cuts and not any(inside_a_word(c, segments) for c in cuts)


def test_continuous_speech_without_segment_gaps_cuts_between_two_words() -> None:
    one_long = speech(0, 1000, step=0.7)  # một segment duy nhất, từ nối tiếp nhau
    gaps_inside = Segment(0.0, 1000.0, [Word(f"w{i}", i * 0.7 + 0.05 * (i % 2), i * 0.7 + 0.6, 0.9) for i in range(1428)])

    for segment in (one_long, gaps_inside):
        chunks = plan_chunks([segment], 1000.0)
        cuts = [end for _, end in chunks[:-1]]
        assert cuts, "phải có ít nhất một điểm cắt"
        assert not any(inside_a_word(c, [segment]) for c in cuts)
        assert all(abs((cut - start) - 300) <= 120 for (start, cut) in chunks[:-1])


def test_chunks_cover_the_whole_audio_without_gaps_or_overlaps() -> None:
    segments = [speech(i * 100, i * 100 + 98) for i in range(30)]  # 3000 s, lặng 2 s mỗi 100 s

    chunks = plan_chunks(segments, 3000.0)

    assert chunks[0][0] == 0.0 and chunks[-1][1] == 3000.0
    assert all(a_end == b_start for (_, a_end), (b_start, _) in zip(chunks, chunks[1:], strict=False))
    assert all(start < end for start, end in chunks)
    assert all(cut_end % 100 == 99.0 for _, cut_end in chunks[:-1])  # luôn cắt giữa khoảng lặng 98–100


def test_chunk_lengths_stay_near_the_target() -> None:
    segments = [speech(i * 10, i * 10 + 9) for i in range(300)]  # 3000 s, lặng 1 s mỗi 10 s

    chunks = plan_chunks(segments, 3000.0)

    lengths = [end - start for start, end in chunks]
    assert all(250 <= length <= 450 for length in lengths), lengths


def test_a_window_with_no_speech_is_cut_at_the_ideal_point() -> None:
    segments = [speech(0, 100), speech(900, 1000)]  # 100–900 không có tiếng

    chunks = plan_chunks(segments, 1000.0)

    # 100–900 không có tiếng: cửa sổ đầu không có khoảng lặng nào ⇒ cắt đúng mốc 300;
    # cửa sổ sau thấy khoảng lặng 100–900, rồi khoảng giữa hai từ đầu tiên của đoạn nói cuối
    assert chunks == [(0.0, 300.0), (300.0, 500.0), (500.0, 900.5), (900.5, 1000.0)]


def test_a_word_spanning_the_ideal_point_pushes_the_cut_to_its_end() -> None:
    long_word = Segment(0.0, 400.0, [Word("kéo-dài", 100.0, 420.0, 0.9)])  # từ bao trùm mốc 300 và mọi khoảng lặng

    chunks = plan_chunks([long_word], 800.0)

    assert chunks[0][1] == 420.0


def test_helpers_build_the_expected_words() -> None:
    assert [w.w for w in words("a b")] == ["a", "b"]
