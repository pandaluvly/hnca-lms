"""Chấm một bản chép với bản tham chiếu đã sửa tay.

    python tools/cham_diem.py <tham_chieu.txt> <ban.vtt|ban.txt>

Từ: NFC, chữ thường, bỏ dấu câu ở hai đầu. So bằng `difflib.SequenceMatcher` (autojunk tắt). Sai/thiếu = từ tham chiếu bị thay
+ từ tham chiếu bị mất; từ thừa trong bản chấm được đếm riêng và không tính vào tỷ lệ. Người nói: trên các từ khớp, so họ/tên
cuối (từ cuối của tên) của nhãn tham chiếu với người nói của cue chứa từ đó. Chỉ in số đếm, không in chữ.
"""

from __future__ import annotations

import re
import sys
import unicodedata
from dataclasses import dataclass
from difflib import SequenceMatcher
from pathlib import Path

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from tools.vtt_doc import is_vtt, parse_vtt  # noqa: E402

_EDGE_PUNCTUATION = ".,;:!?…\"'“”‘’()[]{}—–-"
_LABEL = re.compile(r"^([^:.,?!\n]{1,40}):\s+(\S.*)$")
_MAX_LABEL_WORDS = 6


@dataclass(frozen=True, slots=True)
class Word:
    text: str
    speaker: str | None


@dataclass(frozen=True, slots=True)
class Score:
    tong: int
    thay: int
    mat: int
    them: int
    khop: int
    khop_nguoi_noi: int
    co_nguoi_noi: bool

    @property
    def sai(self) -> int:
        return self.thay + self.mat

    @property
    def ty_le(self) -> float:
        return self.sai / self.tong


def tach_tu(text: str) -> list[str]:
    tokens = (token.strip(_EDGE_PUNCTUATION) for token in unicodedata.normalize("NFC", text).lower().split())
    return [token for token in tokens if token]


def _label(line: str) -> tuple[str, str] | None:
    match = _LABEL.match(line)
    if match is None or len(match.group(1).split()) > _MAX_LABEL_WORDS:
        return None
    return match.group(1).strip(), match.group(2)


def _from_labelled_text(text: str) -> list[Word]:
    """`Tên: lời` theo dòng; dòng trước nhãn đầu tiên là tiêu đề và bị bỏ; không có nhãn nào ⇒ toàn bộ là lời, không người nói."""
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    first_label = next((i for i, line in enumerate(lines) if _label(line)), None)
    if first_label is None:
        return [Word(token, None) for line in lines for token in tach_tu(line)]
    out: list[Word] = []
    speaker: str | None = None
    for line in lines[first_label:]:
        labelled = _label(line)
        if labelled:
            speaker, line_text = labelled
        else:
            line_text = line
        out.extend(Word(token, speaker) for token in tach_tu(line_text))
    return out


def doc_tu(text: str) -> list[Word]:
    """Các từ (kèm người nói nếu có) của một VTT hoặc một văn bản có nhãn `Tên:`."""
    if is_vtt(text):
        return [Word(token, cue.speaker) for cue in parse_vtt(text) for token in tach_tu(cue.text)]
    return _from_labelled_text(text)


def _last_name(speaker: str | None) -> str | None:
    tokens = tach_tu(speaker or "")
    return tokens[-1] if tokens else None


def cham(reference: list[Word], candidate: list[Word]) -> Score:
    if not reference:
        raise ValueError("bản tham chiếu không có từ nào")
    matcher = SequenceMatcher(None, [w.text for w in reference], [w.text for w in candidate], autojunk=False)
    replaced = missing = extra = matched = speaker_ok = 0
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        ref_len, cand_len = i2 - i1, j2 - j1
        if tag == "equal":
            matched += ref_len
            for ref_word, cand_word in zip(reference[i1:i2], candidate[j1:j2], strict=True):
                name = _last_name(ref_word.speaker)
                speaker_ok += name is not None and name == _last_name(cand_word.speaker)
        elif tag == "replace":
            replaced += min(ref_len, cand_len)
            missing += max(0, ref_len - cand_len)
            extra += max(0, cand_len - ref_len)
        elif tag == "delete":
            missing += ref_len
        else:
            extra += cand_len
    return Score(
        tong=len(reference),
        thay=replaced,
        mat=missing,
        them=extra,
        khop=matched,
        khop_nguoi_noi=speaker_ok,
        co_nguoi_noi=any(w.speaker for w in candidate),
    )


def _percent(ratio: float) -> str:
    return f"{ratio * 100:.1f}".replace(".", ",") + "%"


def format_score(score: Score) -> str:
    speaker = f"{score.khop_nguoi_noi}/{score.khop}" if score.co_nguoi_noi else "không có (bản chấm không ghi tên người nói)"
    return "\n".join(
        [
            f"sai/thiếu: {score.sai} / {score.tong} ({_percent(score.ty_le)}) = {score.thay} thay + {score.mat} mất",
            f"thêm (không tính): {score.them}",
            f"người nói: {speaker}",
        ]
    )


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    if len(args) != 2:
        print("cách dùng: cham_diem.py <tham_chieu.txt> <ban.vtt|ban.txt>", file=sys.stderr)
        return 2
    try:
        reference = doc_tu(Path(args[0]).read_text(encoding="utf-8"))
        candidate = doc_tu(Path(args[1]).read_text(encoding="utf-8"))
        score = cham(reference, candidate)
    except (OSError, UnicodeDecodeError, ValueError) as error:
        print(f"cham_diem: {type(error).__name__}", file=sys.stderr)
        return 1
    print(format_score(score))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
