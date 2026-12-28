"""Chia âm thanh thành khúc ~5 phút để gửi đám mây, luôn cắt ở khoảng lặng, không bao giờ giữa một từ."""

from __future__ import annotations

from dataclasses import dataclass

from .merge import Word

TARGET_SECONDS = 300.0
# Còn lại tối đa chừng này lần mục tiêu thì để làm một khúc cuối, không cắt thêm.
LAST_CHUNK_FACTOR = 1.5
# Điểm cắt chỉ được tìm trong khoảng [cursor + MIN_FACTOR × mục tiêu, cursor + MAX_FACTOR × mục tiêu].
MIN_FACTOR = 0.4
MAX_FACTOR = 1.6


@dataclass(frozen=True, slots=True)
class Segment:
    """Một đoạn nói của PhoWhisper cùng các từ của nó."""

    start: float
    end: float
    words: list[Word]


def _gap_midpoints(boundaries: list[tuple[float, float]]) -> list[float]:
    """Trung điểm của khoảng giữa hai đối tượng liền nhau (kết thúc đối tượng trước → bắt đầu đối tượng sau)."""
    return [
        (prev_end + next_start) / 2
        for (_, prev_end), (next_start, _) in zip(boundaries, boundaries[1:], strict=False)
        if next_start >= prev_end
    ]


def _nearest(candidates: list[float], ideal: float, low: float, high: float) -> float | None:
    in_window = [c for c in candidates if low <= c <= high]
    return min(in_window, key=lambda c: abs(c - ideal)) if in_window else None


def _outside_every_word(point: float, words: list[Word]) -> float:
    """Đưa `point` ra khỏi từ đang nói qua nó (về cuối từ đó); không có từ nào qua `point` thì giữ nguyên."""
    for word in words:
        if word.s < point < word.e:
            return word.e
    return point


def plan_chunks(
    segments: list[Segment],
    duration: float,
    target: float = TARGET_SECONDS,
) -> list[tuple[float, float]]:
    """Danh sách khúc `(đầu, cuối)` phủ kín [0, duration]. Mỗi điểm cắt là trung điểm khoảng lặng giữa hai segment PhoWhisper
    gần mốc `target` giây (tính từ điểm cắt trước) nhất; không có khoảng lặng giữa segment trong tầm thì dùng khoảng giữa
    hai từ."""
    if duration <= 0:
        return []
    words = [w for segment in segments for w in segment.words]
    segment_gaps = _gap_midpoints([(s.start, s.end) for s in segments])
    word_gaps = _gap_midpoints([(w.s, w.e) for w in words])

    cuts: list[float] = []
    cursor = 0.0
    while duration - cursor > target * LAST_CHUNK_FACTOR:
        ideal = cursor + target
        low, high = cursor + target * MIN_FACTOR, cursor + target * MAX_FACTOR
        cut = _nearest(segment_gaps, ideal, low, high)
        if cut is None:
            cut = _nearest(word_gaps, ideal, low, high)
        if cut is None:
            cut = _outside_every_word(ideal, words)
        cuts.append(cut)
        cursor = cut
    edges = [0.0, *cuts, duration]
    return list(zip(edges, edges[1:], strict=False))
