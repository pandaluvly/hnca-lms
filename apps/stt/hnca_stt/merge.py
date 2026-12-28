"""Ghép ba nguồn thành transcript có tên người nói (hợp đồng ghép của `.ai/DC-zoom-buoc-1.md` T9).

PhoWhisper giữ khung chính (chữ tiếng Việt và mốc giờ), đám mây (OpenAI hoặc Gemini) cho chữ và dấu câu tốt hơn,
transcript Zoom làm trọng tài khi hai bên lệch và cho tên người nói. Mọi mốc là giây từ đầu file bản ghi của phần.
"""

from __future__ import annotations

import re
import unicodedata
from bisect import bisect_left, bisect_right
from collections import Counter
from dataclasses import dataclass, replace
from difflib import SequenceMatcher

from .vtt import OutCue, ZoomCue

PUNCT = ".,!?…:;\"'“”()[]-–—"
SENTENCE_END = (".", "?", "!")
CLAUSE_END = (",", ";", ":")

ZOOM_WINDOW_PAD = 2.0
ARBITER_MARGIN = 0.15
PHO_LOW_CONFIDENCE = 0.7
INSERT_KEEP_SUPPORT = 0.5
PHO_ONLY_MIN_WORDS = 4
PHO_ONLY_DROP_SUPPORT = 0.2
SPEAKER_NEAREST_CUE_SECONDS = 1.5
SPEAKER_SENTENCE_SHARE = 0.7
CUE_MAX_GAP = 1.2
CUE_MAX_SECONDS = 8.0
CUE_MAX_WORDS = 18
CUE_SENTENCE_MIN_SECONDS = 1.5
CUE_CLAUSE_MIN_SECONDS = 4.0
CUE_MIN_LENGTH = 0.5
_CUE_NEIGHBOURS = 3
_CUE_LOOKBACK = 16


@dataclass(slots=True)
class Word:
    """Một từ có mốc giờ. `p`: xác suất PhoWhisper (chỉ từ của PhoWhisper có). `v`: tên người nói."""

    w: str
    s: float
    e: float
    p: float | None = None
    v: str | None = None


def _nfc(text: str) -> str:
    return unicodedata.normalize("NFC", text)


def norm_key(token: str) -> str:
    """Khoá để so: NFC, chữ thường, bỏ dấu câu đầu/cuối từ, GIỮ dấu thanh tiếng Việt."""
    return _nfc(token).strip(PUNCT).lower()


def is_english(token: str, vocabulary: frozenset[str] = frozenset()) -> bool:
    """Từ có vẻ là tiếng Anh/thuật ngữ: chữ Latin không dấu mà không giống âm tiết Việt thường gặp, hoặc có trong từ điển."""
    key = norm_key(token)
    if not key:
        return False
    if key in vocabulary:
        return True
    if not re.fullmatch(r"[a-z0-9]+", key):
        return False
    return (
        bool(re.search(r"[fjwz]|[bcdghklmnpqrstvx]{3}|^[a-z]*[bdghklmpqrstvx]$", key))
        or len(key) > 7
        or token.strip(PUNCT).isupper()
    )


class ZoomEvidence:
    """Chữ Zoom theo từ, mốc chia đều trong cue; trả về tỉ lệ từ của một bản có mặt trong cửa sổ giờ."""

    def __init__(self, cues: list[ZoomCue]) -> None:
        points: list[tuple[float, str]] = []
        for cue in cues:
            tokens = cue.text.split()
            for index, token in enumerate(tokens):
                key = norm_key(token)
                points.append((cue.start + (cue.end - cue.start) * (index + 0.5) / max(len(tokens), 1), key))
        points.sort()
        self._times = [t for t, _ in points]
        self._keys = [k for _, k in points]

    def support(self, tokens: list[str], start: float, end: float, pad: float = ZOOM_WINDOW_PAD) -> float:
        lo = bisect_left(self._times, start - pad)
        hi = bisect_right(self._times, end + pad)
        window = set(self._keys[lo:hi])
        keys = [k for k in (norm_key(t) for t in tokens) if k]
        return sum(k in window for k in keys) / len(keys) if keys else 0.0


def _spread(tokens: list[str], start: float, end: float) -> list[Word]:
    """Chia đều mốc của `tokens` trong [start, end]."""
    count = len(tokens)
    return [
        Word(w=t, s=start + (end - start) * k / count, e=start + (end - start) * (k + 1) / count) for k, t in enumerate(tokens)
    ]


def align_chunk(
    pho: list[Word],
    cloud_text: str,
    zoom: ZoomEvidence,
    *,
    chunk_start: float = 0.0,
    vocabulary: frozenset[str] = frozenset(),
) -> tuple[list[Word], Counter[str]]:
    """Căn chữ đám mây vào các từ PhoWhisper cùng khúc, áp luật trọng tài. Trả các từ đã ghép (chưa có người nói) và số đếm."""
    cloud = [_nfc(t) for t in cloud_text.split()]
    stats: Counter[str] = Counter()
    matcher = SequenceMatcher(None, [norm_key(w.w) for w in pho], [norm_key(t) for t in cloud], autojunk=False)
    out: list[Word] = []

    for op, a, b, c, d in matcher.get_opcodes():
        if op == "equal":
            for i, j in zip(range(a, b), range(c, d), strict=True):
                out.append(replace(pho[i], w=cloud[j]))
            stats["equal"] += b - a
        elif op == "replace":
            _resolve_replacement(pho[a:b], cloud[c:d], zoom, vocabulary, out, stats)
        elif op == "insert":
            _resolve_insertion(pho[a] if a < len(pho) else None, cloud[c:d], zoom, vocabulary, out, stats, chunk_start)
        else:
            _resolve_pho_only(pho[a:b], zoom, out, stats)
    return out, stats


def _resolve_replacement(
    pho_span: list[Word],
    cloud_span: list[str],
    zoom: ZoomEvidence,
    vocabulary: frozenset[str],
    out: list[Word],
    stats: Counter[str],
) -> None:
    start, end = pho_span[0].s, pho_span[-1].e
    pho_support = zoom.support([w.w for w in pho_span], start, end)
    cloud_support = zoom.support(cloud_span, start, end)
    pho_mean = sum(w.p or 0.0 for w in pho_span) / len(pho_span)
    cloud_wins = cloud_support > pho_support + ARBITER_MARGIN or (
        abs(cloud_support - pho_support) <= ARBITER_MARGIN
        and any(is_english(t, vocabulary) for t in cloud_span)
        and pho_mean < PHO_LOW_CONFIDENCE
    )
    if cloud_wins:
        stats["cloud"] += len(cloud_span)
        out.extend(_spread(cloud_span, start, end))
        return
    stats["pho"] += len(pho_span)
    kept = [replace(w) for w in pho_span]
    tail = cloud_span[-1][len(cloud_span[-1].rstrip(PUNCT)) :]
    if tail and not kept[-1].w.endswith(tuple(PUNCT)):
        kept[-1].w += tail
    out.extend(kept)


def _resolve_insertion(
    next_pho: Word | None,
    cloud_span: list[str],
    zoom: ZoomEvidence,
    vocabulary: frozenset[str],
    out: list[Word],
    stats: Counter[str],
    chunk_start: float,
) -> None:
    start = out[-1].e if out else (next_pho.s if next_pho else chunk_start)
    end = next_pho.s if next_pho else start + 0.3 * len(cloud_span)
    end = max(end, start)
    if any(is_english(t, vocabulary) for t in cloud_span) or zoom.support(cloud_span, start, end) >= INSERT_KEEP_SUPPORT:
        stats["cloud_ins"] += len(cloud_span)
        out.extend(_spread(cloud_span, start, end))


def _resolve_pho_only(pho_span: list[Word], zoom: ZoomEvidence, out: list[Word], stats: Counter[str]) -> None:
    support = zoom.support([w.w for w in pho_span], pho_span[0].s, pho_span[-1].e)
    if len(pho_span) >= PHO_ONLY_MIN_WORDS and support < PHO_ONLY_DROP_SUPPORT:
        stats["pho_only_drop"] += len(pho_span)
        return
    stats["pho_only_keep"] += len(pho_span)
    out.extend(replace(w) for w in pho_span)


class _SpeakerIndex:
    """Tra tên người nói theo giờ trên các cue Zoom đã sắp theo giờ bắt đầu."""

    def __init__(self, cues: list[ZoomCue]) -> None:
        self._cues = sorted((c for c in cues if c.speaker), key=lambda c: c.start)
        self._starts = [c.start for c in self._cues]

    def at(self, t: float) -> str | None:
        if not self._cues:
            return None
        index = bisect_right(self._starts, t) - 1
        for cue in reversed(self._cues[max(0, index - _CUE_LOOKBACK) : index + 1]):
            if cue.start <= t <= cue.end:
                return cue.speaker
        lo, hi = max(0, index - _CUE_NEIGHBOURS), index + _CUE_NEIGHBOURS + 1
        nearest = min(self._cues[lo:hi], key=lambda c: min(abs(c.start - t), abs(c.end - t)))
        return nearest.speaker if min(abs(nearest.start - t), abs(nearest.end - t)) <= SPEAKER_NEAREST_CUE_SECONDS else None


def assign_speakers(words: list[Word], cues: list[ZoomCue]) -> None:
    """Gán `v` cho từng từ: cue Zoom chứa điểm giữa của từ; không có thì cue gần nhất trong 1,5 giây; không nữa thì người của từ
    trước. Rồi theo câu (tới `.?!`): một tên chiếm từ 70% số từ thì cả câu mang tên đó."""
    index = _SpeakerIndex(cues)
    previous: str | None = None
    for word in words:
        word.v = index.at((word.s + word.e) / 2) or previous
        previous = word.v

    sentence: list[Word] = []
    for word in words:
        sentence.append(word)
        if word.w.endswith(SENTENCE_END):
            _smooth_sentence(sentence)
            sentence = []
    _smooth_sentence(sentence)


def _smooth_sentence(sentence: list[Word]) -> None:
    if not sentence:
        return
    named = Counter(w.v for w in sentence if w.v is not None)
    if not named:
        return
    top, count = named.most_common(1)[0]
    if count >= SPEAKER_SENTENCE_SHARE * len(sentence):
        for word in sentence:
            word.v = top


def build_cues(words: list[Word]) -> list[OutCue]:
    """Chia từ thành cue VTT: cắt khi đổi người nói, lặng > 1,2 s, cue dài > 8 s hoặc > 18 từ, sau `.?!` khi cue ≥ 1,5 s,
    sau `,;:` khi cue ≥ 4 s."""
    blocks: list[list[Word]] = []
    current: list[Word] = []
    for word in words:
        if current and _starts_new_cue(current, word):
            blocks.append(current)
            current = []
        current.append(word)
    if current:
        blocks.append(current)
    return [
        OutCue(
            start=block[0].s,
            end=max(block[-1].e, block[0].s + CUE_MIN_LENGTH),
            speaker=block[0].v,
            text=" ".join(w.w for w in block),
        )
        for block in blocks
    ]


def _starts_new_cue(current: list[Word], word: Word) -> bool:
    last = current[-1]
    duration = last.e - current[0].s
    return (
        word.v != last.v
        or word.s - last.e > CUE_MAX_GAP
        or word.e - current[0].s > CUE_MAX_SECONDS
        or len(current) >= CUE_MAX_WORDS
        or (last.w.endswith(SENTENCE_END) and duration >= CUE_SENTENCE_MIN_SECONDS)
        or (last.w.endswith(CLAUSE_END) and duration >= CUE_CLAUSE_MIN_SECONDS)
    )


@dataclass(frozen=True, slots=True)
class MergeResult:
    cues: list[OutCue]
    words: list[Word]
    stats: dict[str, int]


def words_in_chunk(words: list[Word], start: float, end: float, *, last: bool) -> list[Word]:
    """Các từ có điểm giữa thuộc khúc [start, end); khúc cuối nhận mọi từ từ `start` trở đi."""
    return [w for w in words if start <= (w.s + w.e) / 2 and (last or (w.s + w.e) / 2 < end)]


def merge_transcript(
    pho_words: list[Word],
    chunks: list[tuple[float, float]],
    cloud_texts: list[str],
    zoom_cues: list[ZoomCue],
    *,
    vocabulary: frozenset[str] = frozenset(),
) -> MergeResult:
    """Ghép cả phần: khúc `chunks[i] = (đầu, cuối)` căn riêng với chữ đám mây `cloud_texts[i]`; sau đó gán người nói, chia cue."""
    if len(chunks) != len(cloud_texts):
        raise ValueError("chunks and cloud_texts must have the same length")
    zoom = ZoomEvidence(zoom_cues)
    words: list[Word] = []
    totals: Counter[str] = Counter()
    for index, ((start, end), cloud_text) in enumerate(zip(chunks, cloud_texts, strict=True)):
        last = index == len(chunks) - 1
        in_chunk = words_in_chunk(pho_words, start, end, last=last)
        merged, stats = align_chunk(in_chunk, cloud_text, zoom, chunk_start=start, vocabulary=vocabulary)
        words.extend(merged)
        totals.update(stats)
    assign_speakers(words, zoom_cues)
    cues = build_cues(words)
    totals["words"] = len(words)
    totals["cues"] = len(cues)
    return MergeResult(cues=cues, words=words, stats=dict(totals))
