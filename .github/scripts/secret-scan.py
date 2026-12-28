#!/usr/bin/env python3
"""secret-scan — quét secret lộ trong file git đang theo dõi (hoặc phần đã stage).

Bộ mẫu lấy từ hook pre-commit của ECC (github.com/affaan-m/ECC, scripts/hooks/
pre-bash-commit-quality.js, MIT) + vài mẫu theo stack của Panda (URI Postgres có mật khẩu,
bot Telegram, private key).

NGUYÊN TẮC — đọc trước khi sửa:
  - KHÔNG BAO GIỜ in giá trị secret. Chỉ in `file:dòng: loại`. Output này đi vào transcript
    của agent; in giá trị = tự làm lộ (memory: lọc secret ở đầu ra).
  - Chỉ đọc. Không sửa file, không gọi mạng.
  - Dòng cố ý chứa mẫu giả (tài liệu, test) thì thêm chú thích `secret-scan: ignore`.

Dùng (tại gốc repo):
  python3 scripts/secret-scan.py            # mọi file git đang theo dõi
  python3 scripts/secret-scan.py --staged   # chỉ nội dung đã `git add`
  python3 scripts/secret-scan.py a.py b.env # file chỉ định
  python3 scripts/secret-scan.py --range origin/main...HEAD
                                            # CHỈ dòng mới thêm trong khoảng commit (CI, pre-push)
Bỏ qua theo repo: file `.secret-scan-ignore` ở gốc repo, mỗi dòng một glob đường dẫn (fnmatch,
`#` là chú thích), ví dụ `**/*.spec.ts`. Dùng cho fixture test — đừng nhét cả `.ai/**` vào đó.
Mã thoát: 0 sạch · 1 có phát hiện · 2 lỗi chạy (không phải repo git...).
"""
import argparse
import fnmatch
import re
import subprocess
import sys

MAX_BYTES = 2 * 1024 * 1024
IGNORE_MARK = "secret-scan: ignore"

# (tên, regex, nhóm chứa giá trị cần lọc placeholder hoặc None)
PATTERNS = [
    ("Anthropic API key", re.compile(r"sk-ant-[A-Za-z0-9_-]{20,}"), None),
    ("OpenAI API key", re.compile(r"\bsk-(?!ant-)(?:proj-)?[A-Za-z0-9_-]{20,}"), None),
    ("GitHub token", re.compile(r"\b(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{60,})"), None),
    ("AWS access key", re.compile(r"\bAKIA[A-Z0-9]{16}\b"), None),
    ("Google API key", re.compile(r"\bAIza[0-9A-Za-z_-]{35}\b"), None),
    ("Stripe live key", re.compile(r"\b[sr]k_live_[A-Za-z0-9]{20,}"), None),
    ("Slack token", re.compile(r"\bxox[abprs]-[A-Za-z0-9-]{10,}"), None),
    ("Telegram bot token", re.compile(r"\b\d{8,10}:AA[A-Za-z0-9_-]{33}\b"), None),
    ("Private key", re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY"), None),
    ("Mật khẩu trong URI DB",
     re.compile(r"\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis)://[^:\s/@]+:([^@\s]+)@"
                r"(?!(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?:[:/\s'\"`]|$))"), 1),
    ("API key", re.compile(r"""api[_-]?key\s*[=:]\s*['"]([^'"]+)['"]""", re.I), 1),
    ("API key", re.compile(r"""api[_-]?key\s*[=:]\s*(?!['"])((?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{12,})""", re.I), 1),
]

_PLACEHOLDER = re.compile(
    r"^(REPLACE_ME|CHANGE_?ME|YOUR[_-]?API[_-]?KEY|YOUR[_-]?KEY[_-]?HERE|API[_-]?KEY|SECRET|"
    r"TOKEN|KEY|TODO|TBD|FIXME|X{3,}|\*{3,}|PASSWORD|PASS|MAT_?KHAU)$", re.I)


def is_placeholder(value):
    """Giá trị RÕ RÀNG là chỗ trống (theo ECC isPlaceholderSecret + mẫu shell/URI)."""
    v = (value or "").strip()
    return (not v
            or bool(re.match(r"^process\.env\.[A-Za-z0-9_]+$", v))
            or bool(re.match(r"^\$\{[^}]*\}$|^\$[A-Za-z_][A-Za-z0-9_]*$", v))
            or bool(re.match(r"^<[^<>]*>$", v))
            # `sk-proj-xxxxx`: phần sau tiền tố CHỈ toàn x. `abc123xxxx` vẫn bị báo.
            or bool(re.match(r"^(?:[A-Za-z0-9]+[-_])*x{4,}$", v, re.I))
            # khoá giả trong test: `fake-api-key`, `test-key`, `dummy_token`…
            or bool(re.match(r"^(?:fake|test|dummy|mock|sample|example)[-_]", v, re.I))
            or bool(_PLACEHOLDER.match(v)))


def scan_text(text):
    """Trả list (số dòng, loại). Mỗi dòng báo mỗi loại tối đa một lần."""
    hits = []
    for n, line in enumerate(text.splitlines(), 1):
        if IGNORE_MARK in line:
            continue
        seen = set()
        for name, rx, grp in PATTERNS:
            if name in seen:
                continue
            for m in rx.finditer(line):
                if grp is not None and is_placeholder(m.group(grp)):
                    continue
                hits.append((n, name))
                seen.add(name)
                break
    return hits


SKIPPED = []  # (đường dẫn, lý do) — báo cuối lượt, không im lặng
BINARY = []   # file nhị phân: bình thường (ảnh, font) — chỉ đếm, không liệt kê


def _git(*args):
    return subprocess.run(["git", *args], capture_output=True, check=True).stdout


def _names(raw):
    return [n for n in raw.decode("utf-8", errors="surrogateescape").split("\0") if n]


def _decode(blob, path):
    if len(blob) > MAX_BYTES:
        SKIPPED.append((path, "lớn hơn 2MB"))
        return None
    if b"\0" in blob[:8192]:
        BINARY.append(path)
        return None
    return blob.decode("utf-8", errors="replace")


def _read(path):
    try:
        with open(path, "rb") as f:
            return _decode(f.read(MAX_BYTES + 1), path)
    except OSError as e:
        SKIPPED.append((path, e.strerror or "không đọc được"))
        return None


def load_ignore(path=".secret-scan-ignore"):
    try:
        with open(path, encoding="utf-8") as f:
            return [ln.strip() for ln in f if ln.strip() and not ln.lstrip().startswith("#")]
    except FileNotFoundError:
        return []


def ignored(path, globs):
    return any(fnmatch.fnmatch(path, g) or fnmatch.fnmatch(path, g.replace("**/", "")) for g in globs)


_C_ESC = {"n": 10, "t": 9, '"': 34, "\\": 92, "a": 7, "b": 8, "f": 12, "r": 13, "v": 11}


def _unquote_path(p):
    """Gỡ quote kiểu C của git (`"b/t\\303\\252n.py"`, `"b/a\\"q.py"`) ở mức BYTE rồi decode
    UTF-8 một lần — đúng cả khi tên vừa có chữ có dấu nguyên dạng vừa có `"`/`\\`."""
    if not (len(p) >= 2 and p[0] == '"' and p[-1] == '"'):
        return p
    s, out, i = p[1:-1], bytearray(), 0
    while i < len(s):
        if s[i] == "\\" and i + 1 < len(s):
            if re.fullmatch(r"[0-7]{3}", s[i + 1:i + 4]):
                out.append(int(s[i + 1:i + 4], 8))
                i += 4
                continue
            if s[i + 1] in _C_ESC:
                out.append(_C_ESC[s[i + 1]])
                i += 2
                continue
        out += s[i].encode("utf-8")
        i += 1
    return out.decode("utf-8", errors="replace")


def added_lines(rev_range):
    """`git diff -U0 <range>` -> {đường dẫn: [(số dòng mới, nội dung dòng thêm)]}.

    Đầu file (`+++ `) CHỈ được nhận trong vùng header — từ `diff --git` tới `@@` đầu tiên. Dòng
    nội dung bắt đầu bằng `++ ` (kể cả ngay sau một dòng xoá `-- `) không bị nhận nhầm.
    `core.quotePath=false` để tên tiếng Việt không bị quote; tên có `"`/`\\` vẫn quote ⇒ tự gỡ."""
    raw = _git("-c", "core.quotePath=false", "diff", "--unified=0", "--no-color",
               "--no-ext-diff", "--diff-filter=ACMR", rev_range).decode("utf-8", errors="replace")
    out, path, line_no, in_header = {}, None, 0, False
    for ln in raw.splitlines():
        if ln.startswith("diff --git "):
            in_header, path = True, None
            continue
        if in_header:
            if ln.startswith("+++ "):
                target = _unquote_path(ln[4:].rstrip("\t"))  # tên có dấu cách: git thêm \t cuối
                path = target[2:] if target.startswith("b/") else None
                continue
            if not ln.startswith("@@"):
                continue
            in_header = False
        m = re.match(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@", ln)
        if m:
            line_no = int(m.group(1))
            continue
        if path and ln.startswith("+"):
            out.setdefault(path, []).append((line_no, ln[1:]))
            line_no += 1
    return out


def scan_range(rev_range):
    found = []
    for path, lines in added_lines(rev_range).items():
        for (n, text) in lines:
            found += [(path, n, kind) for _, kind in scan_text(text)]
    return found


def iter_sources(args):
    """Sinh (đường dẫn, nội dung). Bỏ qua file nhị phân/quá lớn/không đọc được."""
    if args.staged:
        for p in _names(_git("diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z")):
            text = _decode(_git("show", f":{p}"), p)
            if text is not None:
                yield p, text
        return
    for p in args.paths or _names(_git("ls-files", "-z")):
        text = _read(p)
        if text is not None:
            yield p, text


def main(argv=None):
    ap = argparse.ArgumentParser(description="Quét secret lộ (chỉ in vị trí + loại).")
    ap.add_argument("--staged", action="store_true", help="chỉ quét nội dung đã git add")
    ap.add_argument("--range", dest="rev_range", metavar="A..B",
                    help="chỉ quét DÒNG THÊM trong khoảng commit (vd origin/main...HEAD)")
    ap.add_argument("paths", nargs="*", help="file chỉ định (mặc định: mọi file git theo dõi)")
    args = ap.parse_args(argv)
    try:
        globs = load_ignore()
        if args.rev_range:
            found = scan_range(args.rev_range)
        else:
            found = [(p, n, kind) for p, text in iter_sources(args) for n, kind in scan_text(text)]
        found = [h for h in found if not ignored(h[0], globs)]
    except (subprocess.CalledProcessError, FileNotFoundError) as e:
        why = (getattr(e, "stderr", None) or b"").decode(errors="replace").strip()[:300]
        print(f"[secret-scan] LỖI: không chạy được git ({why or e}). Có đang ở trong repo git "
              "không?", file=sys.stderr)
        return 2
    except Exception as e:  # lỗi bất ngờ: mã 2 (lỗi chạy), KHÔNG để rơi thành 1 = "có phát hiện"
        print(f"[secret-scan] LỖI không lường trước: {type(e).__name__}: {e}", file=sys.stderr)
        return 2
    if BINARY:
        print(f"[secret-scan] {len(BINARY)} file nhị phân không quét (ảnh/font… — bình thường).",
              file=sys.stderr)
    if SKIPPED:
        print(f"[secret-scan] bỏ qua {len(SKIPPED)} file KHÔNG quét được — kiểm tay nếu nghi:",
              file=sys.stderr)
        for p, why in SKIPPED[:20]:
            print(f"  {p}: {why}", file=sys.stderr)
    for p, n, kind in found:
        print(f"{p}:{n}: {kind}")
    if found:
        print(f"\n[secret-scan] {len(found)} phát hiện. Kiểm từng chỗ; secret thật ⇒ xoay khoá "
              f"(xoá khỏi git không đủ). Mẫu giả cố ý ⇒ thêm `{IGNORE_MARK}`.", file=sys.stderr)
        return 1
    print("[secret-scan] sạch" + (" (trừ các file bỏ qua ở trên)." if SKIPPED else "."),
          file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
