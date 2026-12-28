#!/usr/bin/env bash
# L2b — doc/spec lệch code: **cụm FAIL SỐ MỘT của chính hnca — 169/325 lượt, 52% số FAIL**
# (panda-os `docs/research/review-fail-clusters-2026-09.md` §3). Reviewer hnca tốn hơn một
# nửa số lần chấm chỉ để nói "spec ghi một đằng, code làm một nẻo".
#
# Luật máy đọc được: diff chạm code trong một vùng CÓ SPEC ⇒ phải chạm luôn file spec của
# vùng đó. Không bắt được nội dung có khớp không — nhưng bắt được việc QUÊN HẲN, và đó
# chính là dạng lọt nhiều nhất.
#
# WARN_ONLY=1 (mặc định) trong tuần đầu: chỉ nhắc, không chặn (plan §11 — bật chế độ nhắc
# trước khi chặn, để không biến cổng mới thành thứ ai cũng tìm cách vượt). Đổi thành 0 khi
# repo đã quen; ngày đổi ghi vào .ai/RAO-CUNG.md.
set -uo pipefail
BASE="${1:-origin/main}"; WARN_ONLY="${WARN_ONLY:-1}"

if [[ -z "${BASE//0/}" ]]; then BASE="HEAD~1"; fi
if git rev-parse --verify -q "$BASE" >/dev/null && \
   [[ "$(git rev-parse "$BASE")" == "$(git rev-parse HEAD)" ]]; then
  if git rev-parse --verify -q HEAD~1 >/dev/null; then
    echo "⚠️  '$BASE' CHÍNH LÀ HEAD ⇒ diff rỗng. Tụt về HEAD~1."
    BASE="HEAD~1"
  else
    echo "❌ '$BASE' là HEAD và không có HEAD~1 ⇒ không đối chiếu được gì."
    echo "   Fail-closed: exit 1 KỂ CẢ khi WARN_ONLY — đây là 'không chạy được', không phải 'thấy ổn'."
    exit 1
  fi
fi
if ! git rev-parse --verify -q "$BASE" >/dev/null; then
  if git rev-parse --verify -q HEAD~1 >/dev/null; then
    echo "⚠️  Không thấy '$BASE' ⇒ so với HEAD~1. Phạm vi HẸP HƠN bình thường."; BASE="HEAD~1"
  else
    echo "❌ Không thấy '$BASE' lẫn HEAD~1 ⇒ không đối chiếu được gì (CI cần fetch-depth 0)."
    echo "   Fail-closed: exit 1 KỂ CẢ khi WARN_ONLY."
    exit 1
  fi
fi

# `git diff` lỗi ⇒ `files` rỗng ⇒ mọi đối chiếu rỗng ⇒ in "không thấy lệch": xanh giả y hệt ca
# base sai. Gom 3 lệnh lại và kiểm từng cái, thay vì nuốt im lặng trong nhóm.
_gd() { command git diff --name-only "$@" 2>&1; }
files=""
for _bo in "$BASE...HEAD" "" "--cached"; do
  # shellcheck disable=SC2086
  if ! _out="$(_gd $_bo)"; then
    echo "❌ git diff --name-only $_bo thất bại: $_out"
    echo "   KHÔNG đối chiếu được doc/spec ⇒ KHÔNG nói là sạch."
    exit 1   # cả khi WARN_ONLY: đây là "không chạy được", không phải "chạy xong thấy ổn"
  fi
  files="$files$_out"$'\n'
done
files="$(printf '%s' "$files" | sort -u)"

# BẢN ĐỒ vùng code ⇒ spec. Tên file spec lấy ĐÚNG như trong docs/spec/ của hnca (có số thứ tự và
# khoảng trắng — đừng "dọn" lại, khớp chuỗi là khớp nguyên văn).
#
# Định dạng một dòng:  <code_re>[!<loai_tru_re>]:<spec>[;<spec>…]
#   - code_re     regex (grep -E) khớp đường dẫn file đổi trong diff.
#   - loai_tru_re (tuỳ chọn, sau `!`) đường dẫn khớp code_re nhưng KHÔNG tính là vùng có spec.
#   - spec        file spec phải đi cùng; nhiều spec ngăn bằng `;` ⇒ chạm MỘT trong số đó là đủ.
#                 MỖI spec liệt kê phải tồn tại, thiếu cái nào là fail-closed (xem dưới).
declare -a MAP=(
  "^apps/api/:docs/spec/04. SPEC-api-v2.5.md"
  "^apps/worker/:docs/spec/05. SPEC-worker-v2.0.md"
  "^apps/ingestion/|^apps/api/src/modules/rag/:docs/spec/07. SPEC-rag.md"
  "^apps/api/src/common/guards/|^apps/api/src/modules/auth/:docs/spec/08. SPEC-security.md"
  "^db/!^db/prodlike/:docs/spec/09. SPEC-deployment.md"
  "^apps/web/!^apps/web/scripts/:docs/spec/SPEC-web.md;docs/spec/SPEC-web-ui.md"
  "^apps/bot/:docs/spec/SPEC-bot.md"
  "^apps/zalo-bot/:docs/spec/SPEC-zalo-bot.md"
  "^packages/:docs/spec/SPEC-packages.md"
)

miss=0
ban_do_hong=0
sep_spec="' hoặc '"
for entry in "${MAP[@]}"; do
  code_part="${entry%%:*}"; specs_raw="${entry#*:}"
  code_re="${code_part%%!*}"; loai_tru_re=""
  [[ "$code_part" == *'!'* ]] && loai_tru_re="${code_part#*!}"
  IFS=';' read -r -a specs <<<"$specs_raw"
  entry_hong=0
  for spec in "${specs[@]}"; do
    if [[ ! -f "$spec" ]]; then
      # Spec bị đổi tên/xoá ⇒ NÓI TO và fail-closed. Im lặng bỏ qua là cách rào này chết
      # dần mà không ai hay: chỉ cảnh báo rồi `continue` thì một MAP mất sạch spec vẫn in
      # "✅ spec và code đi cùng nhau" và trả 0, kể cả khi WARN_ONLY=0. Đây là trạng thái
      # "không đối chiếu được", không phải "đối chiếu xong thấy ổn".
      echo "❌ Bản đồ trỏ tới spec KHÔNG tồn tại: '$spec' — cập nhật MAP trong scripts/doc-drift.sh."
      ban_do_hong=$((ban_do_hong+1))
      entry_hong=1
    fi
  done
  [[ $entry_hong -eq 1 ]] && continue
  code_files="$(grep -E "$code_re" <<<"$files" || true)"
  if [[ -n "$loai_tru_re" ]]; then
    code_files="$(grep -vE "$loai_tru_re" <<<"$code_files" || true)"
  fi
  [[ -z "${code_files//[[:space:]]/}" ]] && continue
  da_cham_spec=0
  for spec in "${specs[@]}"; do
    grep -qxF "$spec" <<<"$files" && da_cham_spec=1
  done
  if [[ $da_cham_spec -eq 0 ]]; then
    echo "⚠️  Diff chạm code khớp '$code_re' nhưng KHÔNG chạm '${specs_raw//;/$sep_spec}'."
    echo "    Sửa spec cho khớp, hoặc nói rõ trong commit vì sao spec không đổi."
    miss=1
  fi
done

if [[ $ban_do_hong -gt 0 ]]; then
  echo "❌ L2b: $ban_do_hong mục trong MAP trỏ tới spec không tồn tại ⇒ KHÔNG đối chiếu đủ,"
  echo "   KHÔNG báo là sạch. Fail-closed KỂ CẢ khi WARN_ONLY."
  exit 1
fi

[[ $miss -eq 0 ]] && echo "✅ L2b: spec và code đi cùng nhau."
if [[ "$WARN_ONLY" == "1" ]]; then
  [[ $miss -eq 1 ]] && echo "   (WARN_ONLY=1 — nhắc thôi, chưa chặn. Chạy WARN_ONLY=0 để chặn thật.)"
  exit 0
fi
exit $miss
