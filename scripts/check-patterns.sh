#!/usr/bin/env bash
# L2 — pattern cấm, RÚT TỪ FAIL CỦA CHÍNH HNCA (S10 có đủ dữ liệu ở repo này).
#
# Nguồn số: panda-os `docs/research/review-fail-clusters-2026-09.md` §3 — hnca là repo nhiều
# dữ liệu nhất hệ: **444 review / 325 FAIL (73%)**. Ba cụm lặp nhiều nhất:
#   doc/spec lệch code 169 (52% số FAIL của repo)  -> scripts/doc-drift.sh (rào riêng)
#   auth / phân quyền  109 (37%)                   -> rule dưới đây + tests/invariants/auth-guard
#   thiếu test         68  (21%)                   -> rule dưới đây (cảnh báo) + L3
#
# Quét trên DIFF: nợ cũ không phải việc của cổng này (bật trên cả repo thì đỏ sẵn, mà cổng
# đỏ sẵn thì không ai đọc nữa).
# Dùng: bash scripts/check-patterns.sh [base_ref]
set -uo pipefail
# `LC_ALL=C.UTF-8` (không phải `LC_ALL=C`) — CI hoặc máy đặt `LANG=C`/`LC_ALL=C` khiến
# `grep -Ei` không nhận chữ hoa có dấu tiếng Việt là biến thể của chữ thường cùng chữ
# ("TRƯỚC ĐÂY" lọt qua rule dưới). `C.UTF-8` vẫn hiểu UTF-8 nên không đổi các so khớp khác.
# Fallback-safe: hệ không có locale này thì lệnh dưới không làm script dừng (không dùng `set -e`).
export LC_ALL=C.UTF-8
BASE="${1:-origin/main}"

# BASE trỏ đúng HEAD (push thẳng lên main, hoặc `before` rỗng trên CI) ⇒ diff RỖNG ⇒ cổng
# xanh mà chẳng quét gì. Tụt HEAD~1 và nói to.
if [[ -z "${BASE//0/}" ]]; then BASE="HEAD~1"; fi
if git rev-parse --verify -q "$BASE" >/dev/null && \
   [[ "$(git rev-parse "$BASE")" == "$(git rev-parse HEAD)" ]]; then
  if git rev-parse --verify -q HEAD~1 >/dev/null; then
    echo "⚠️  '$BASE' CHÍNH LÀ HEAD ⇒ diff rỗng. Tụt về HEAD~1 để còn quét được gì đó."
    BASE="HEAD~1"
  else
    echo "❌ '$BASE' là HEAD và không có HEAD~1 ⇒ KHÔNG quét được gì."
    echo "   KHÔNG báo là sạch khi chưa quét được gì — fail-closed."
    exit 1
  fi
fi
if ! git rev-parse --verify -q "$BASE" >/dev/null; then
  if git rev-parse --verify -q HEAD~1 >/dev/null; then
    echo "⚠️  Không thấy '$BASE' (shallow clone?) ⇒ so với HEAD~1. Phạm vi HẸP HƠN bình thường."
    BASE="HEAD~1"
  else
    echo "❌ Không thấy '$BASE' lẫn HEAD~1 ⇒ KHÔNG quét được gì (CI cần fetch-depth 0)."
    echo "   KHÔNG báo là sạch khi chưa quét được gì — fail-closed."
    exit 1
  fi
fi

# Dòng THÊM MỚI (đã commit + đang sửa dở + FILE CHƯA TRACK), kèm tên file.
#
# Vì sao phải kể cả file chưa track: `git diff` KHÔNG thấy file mới chưa `git add`, nên một
# file mới toanh chứa guard câm/secret sẽ lọt hoàn toàn khi chạy verify ở máy. Ca phá của
# chính tôi đã trượt đúng vì lý do này (2026-09-15). `--no-index /dev/null <file>` cho ra
# diff "thêm mới toàn bộ" của file chưa track.
# CỜ DÙNG CHUNG cho "lệnh git hỏng". Vì sao FILE chứ không phải biến hay `exit`:
# `added()` chạy trong `{ … } | awk`, tức trong subshell của pipeline — `exit` ở đó chỉ giết
# subshell, biến gán ở đó không thấy ở shell cha, và `true` ở cuối nhóm còn nuốt luôn `pipefail`.
# Hệ quả trước bản này: git diff lỗi ⇒ danh sách rỗng ⇒ MỌI rule in "ok" ⇒ cổng xanh giả. Công cụ
# L6 (`panda-os/entry-templates/constraint-kit/L6-kiem-chung`) tự tìm ra lỗ này ở hnca 2026-09-16.
GIT_LOI="$(mktemp "${TMPDIR:-/tmp}/l2-git-loi.XXXXXX")" || {
  echo "❌ L2: không tạo được file cờ (TMPDIR hỏng/đĩa đầy) ⇒ KHÔNG tự tin báo sạch."
  exit 1
}
trap 'rm -f "$GIT_LOI"' EXIT

# Chạy một lệnh git, đánh dấu vào cờ nếu nó hỏng. In stdout ra như thường.
git_hoac_danh_dau() {
  local out rc
  out="$(command git "$@" 2>&1)"; rc=$?
  if [[ $rc -ne 0 ]]; then
    echo "❌ git $* thất bại (rc=$rc): $out" >&2
    echo "loi" >> "$GIT_LOI"
    return 0        # không làm vỡ pipeline; cờ mới là thứ quyết định
  fi
  printf '%s\n' "$out"
}

added() {
  { git_hoac_danh_dau diff -U0 "$BASE"...HEAD -- "$@"
    git_hoac_danh_dau diff -U0 -- "$@"
    git_hoac_danh_dau diff -U0 --cached -- "$@"
    # `if ... fi` chứ không phải `[[ -f ]] && ...`: dạng sau trả exit 1 khi điều kiện sai và
    # dưới `pipefail` có thể làm cả added() fail (reviewer bắt 2026-09-15).
    git_hoac_danh_dau ls-files --others --exclude-standard -- "$@" | while IFS= read -r f; do
      if [[ -f "$f" ]]; then
        # `--no-index` trả rc=1 khi CÓ khác biệt — đó là ca BÌNH THƯỜNG ở đây (file chưa track
        # luôn khác /dev/null). Chỉ rc>1 mới là hỏng thật, nên KHÔNG dùng git_hoac_danh_dau.
        local o r
        o="$(command git diff -U0 --no-index -- /dev/null "$f" 2>&1)"; r=$?
        if [[ $r -gt 1 ]]; then
          echo "❌ git diff --no-index '$f' thất bại (rc=$r): $o" >&2
          echo "loi" >> "$GIT_LOI"
        else
          printf '%s\n' "$o"
        fi
      fi
    done
    true
  } | awk '/^\+\+\+ b\//{f=substr($0,7)} /^\+[^+]/{print f": "substr($0,2)}'
}
fail=0
check() { # $1=tên  $2=regex  $3=vì sao  $4..=đường dẫn
  local ten="$1" re="$2" vi_sao="$3"; shift 3
  local hit; hit="$(added "$@" | grep -E "$re" || true)"
  if [[ -n "$hit" ]]; then printf '\n❌ %s\n   %s\n%s\n' "$ten" "$vi_sao" "$hit"; fail=1; fi
}

# ---- cụm AUTH (109 lượt) ----------------------------------------------------------------
# @Public() là cách DUY NHẤT để một route web đứng ngoài AuthGuard (xem auth.guard.ts §8.1).
# Route nào ĐƯỢC PHÉP @Public() là allowlist ĐÓNG, hand-maintained ở
# `tests/invariants/lib/public-routes-allowlist.mjs` (cùng tinh thần `MIEN_TRU` của
# `auth-guard.test.mjs`) — rule dưới đây KHÔNG cấm tuyệt đối mọi `@Public()` mới (route hợp lệ
# đã đăng ký vẫn qua được), chỉ chặn route CHƯA đăng ký. `scripts/check-public-routes.mjs` dùng
# CHUNG bộ soát route với L3 (`tests/invariants/lib/public-routes-scan.mjs`) — một cỗ máy soát
# duy nhất cho cả hai cổng, tránh lệch nhau dần theo thời gian.
check_public_routes() {
  # `mapfile`/`readarray` (bash 4+) KHÔNG có trên bash mặc định của macOS (3.2, vẫn là `bash`
  # local ở máy chạy verify này) — dùng vòng lặp `while read` di động thay vì đòi bash 4+.
  local -a pub_files=()
  local f
  while IFS= read -r f; do
    [[ -n "$f" ]] && pub_files+=("$f")
  done < <(added 'apps/api/*' \
    | grep -E '^[^:]*\.controller\.ts:[[:space:]]*@Public\(\)' \
    | cut -d: -f1 | sort -u)
  if [[ ${#pub_files[@]} -eq 0 ]]; then return; fi
  local out rc
  out="$(node scripts/check-public-routes.mjs "${pub_files[@]}" 2>&1)"
  rc=$?
  if [[ $rc -ne 0 ]]; then
    printf '\n❌ %s\n   %s\n%s\n' \
      "thêm @Public() — route chưa đăng ký trong allowlist đóng" \
      "Route công khai phải do người quyết: thêm entry (kèm lý do) vào tests/invariants/lib/public-routes-allowlist.mjs, hoặc gỡ @Public() nếu route không thật sự cần công khai." \
      "$out"
    fail=1
  fi
}
check_public_routes

# Guard bị vô hiệu hoá bằng cách trả true thẳng — đã từng là kiểu "sửa cho qua test".
# Phạm vi là CẢ apps/api: guard không chỉ nằm ở common/guards (ví dụ
# modules/bot-gateway/guards/). Khoá vào một thư mục là rào câm với mọi guard ngoài đó
# (reviewer bắt 2026-09-15).
check "guard trả true vô điều kiện" \
  'canActivate[^)]*\)[^{]*\{[[:space:]]*return[[:space:]]+true' \
  'Guard luôn cho qua = cổng auth câm. Nếu thật sự cần mở thì dùng @Public() có lý do.' \
  'apps/api/*'

# ---- cụm "thiếu test / test không khoá được gì" (68 lượt) -------------------------------
check "test bị tắt (.skip/.only/xit)" \
  '(describe|it|test)\.(skip|only)\(|^[^:]*:[[:space:]]*xit\(' \
  'Test tắt là test không tồn tại, nhưng CI vẫn xanh nên không ai biết. Xoá hẳn hoặc sửa cho chạy.' \
  'apps/*' 'packages/*'

check "assert.equal so phần tử DOM với null" \
  'assert\.(strict)?[Ee]qual\((screen|within\([^)]*\))\.query(All)?By[A-Za-z]+\(.*,[[:space:]]*null\)' \
  'Khi đỏ, node:assert in diff toàn bộ cây DOM — tiến trình treo/phình bộ nhớ thay vì báo lỗi. Dùng assert.ok(<query> === null, "<lý do>").' \
  'apps/*' 'packages/*'

# ---- UI: ô chọn gốc của trình duyệt --------------------------------------------------------
# DESIGN-TOKENS §4d: popup của ô chọn gốc trên macOS đặt dòng đang chọn đè lên chính ô. Mọi ô chọn
# một giá trị dùng components/ui/dropdown.tsx. Spec được miễn (dựng DOM thô để thử).
check "ô chọn gốc trong web (thẻ select)" \
  '<select([[:space:]>]|$)' \
  'Dùng components/ui/dropdown.tsx (DESIGN-TOKENS §4d): danh sách luôn mở xuống dưới ô, không đè lên ô.' \
  'apps/web/components/*' 'apps/web/app/*' ':!*.spec.*'

# ---- cụm "xử lý lỗi" ---------------------------------------------------------------------
check "catch rỗng / nuốt lỗi" \
  'catch[[:space:]]*(\([^)]*\))?[[:space:]]*\{[[:space:]]*\}' \
  'Nuốt lỗi im lặng. Muốn bỏ qua thì phải log lý do.' \
  'apps/*' 'packages/*' 'db/*' 'scripts/*'

# T0: provider mail chỉ được đi qua gateway. Dùng character classes để rule
# tự không khớp vào chính từ khoá nó kiểm tra.
mail_provider_re='[bB][rR][eE][vV][oO]'
mail_provider_hit="$(added 'apps/worker/src' | grep -E "$mail_provider_re" | grep -Ev '^apps/worker/src/modules/mail/|^apps/worker/src/config/env(\.spec)?\.ts:' || true)"
if [[ -n "$mail_provider_hit" ]]; then
  printf '\n❌ mail provider outside gateway\n   Provider mail chỉ được xuất hiện ở modules/mail hoặc worker env schema.\n%s\n' "$mail_provider_hit"
  fail=1
fi

# ---- secret ------------------------------------------------------------------------------
check "secret viết thẳng trong code" \
  "(BOT_TOKEN|API_KEY|SERVICE_KEY|DATABASE_URL|QDRANT_API_KEY|PASSWORD)[[:space:]]*[:=][[:space:]]*['\"][A-Za-z0-9_:/\.-]{12,}" \
  'Secret đi qua biến môi trường / secret store, không nằm trong git.' \
  'apps/*' 'packages/*' 'db/*' 'scripts/*'

# ---- dữ liệu học viên trong log ------------------------------------------------------------
# Soi theo TÊN trên MỘT dòng: dòng thêm vừa là lời gọi log (console.* · logger.* · Logger.* ·
# Python log.*/logging.*/print) vừa nhắc một định danh dữ liệu học viên. Định danh viết chữ
# thường/camel, đứng sau một ký tự không phải chữ-số-gạch dưới — mã enum viết hoa
# (`EMAIL_TAKEN`) không khớp. Không có đường miễn trừ trong dòng: muốn log thì log id hoặc mã enum.
# Giới hạn: lời gọi log trải nhiều dòng (định danh ở dòng sau), và giá trị đã gán qua biến trung
# gian (`const s = u.sdt; log(s)`) không bị bắt; tên trùng (`email_count`) bị bắt nhầm.
# Phạm vi: code chạy thật của apps/*/src, apps/stt/hnca_stt, packages/*/src; trừ spec/test.
# Một danh sách tên phương thức dùng chung cho mọi đối tượng log (TS và Python): log/info/warn/warning/
# error/exception/critical/fatal/debug/trace/verbose, cùng console.dir/table.
pii_log_method='(log|info|warn|warning|error|exception|critical|fatal|debug|trace|verbose|dir|table)'
pii_log_call="((console|[Ll]ogger|(^|[^A-Za-z0-9_])log|logging)\\.${pii_log_method}\\(|getLogger\\([^)]*\\)\\.${pii_log_method}\\(|(^|[^A-Za-z0-9_.])print\\()"
pii_ident='(^|[^A-Za-z0-9_])(sdt|sdt_chuan|phone|so_dien_thoai|email|ho_ten|hoTen|fullName|full_name|display_name|displayName|noi_dung|message_text|submission_text|text_value|raw_payload|zalo_user_id)'
runtime_code_paths=('apps/*/src/*' 'apps/stt/hnca_stt/*' 'packages/*/src/*'
  ':!*.spec.*' ':!*.test.*' ':!*/tests/*' ':!*/test/*' ':!*/__tests__/*' ':!*/test_*.py' ':!*/conftest.py')
check "log nhắc dữ liệu học viên (SĐT/email/tên/nội dung/zalo_user_id)" \
  "^[^:]*:.*${pii_log_call}.*${pii_ident}" \
  'Log chỉ ghi id hoặc mã enum cố định, không ghi SĐT, email, tên hay chữ tự do của học viên. Đổi sang id (vd user.id) hoặc số đếm.' \
  "${runtime_code_paths[@]}"

# ---- tiền kiểu float -----------------------------------------------------------------------
# (a) SQL: cột tiền là NUMERIC/BIGINT; kiểu REAL/DOUBLE PRECISION/FLOAT làm tròn sai tiền.
#     Bỏ qua dòng comment `--`; kiểu đứng sau ký tự không phải chữ-số-gạch dưới (`::float` cũng khớp).
# (b) TS/Python: ép định danh tiền qua float (`parseFloat(`/`Number(`/`float(`). `toFixed(` KHÔNG bị
#     bắt: `Prisma.Decimal#toFixed` là cách đúng để đổi tiền NUMERIC ra chuỗi.
money_ident='((^|[^A-Za-z0-9])(amount|price|so_tien|gia|hoc_phi|balance)([^a-z0-9]|$)|_amount|Amount)'
money_float_fn='(parseFloat\(|(^|[^A-Za-z0-9_.])Number\(|(^|[^A-Za-z0-9_.])float\()'
sql_float_hit="$(added 'db/*' \
  | grep -E '^[^:]*\.sql:' \
  | grep -Ev '^[^:]*\.sql:[[:space:]]*--' \
  | grep -Ei '^[^:]*\.sql:.*[^A-Za-z0-9_](real|double[[:space:]]+precision|float[48]?)([^A-Za-z0-9_]|$)' || true)"
if [[ -n "$sql_float_hit" ]]; then
  printf '\n❌ cột/kiểu float trong SQL (REAL / DOUBLE PRECISION / FLOAT)\n   %s\n%s\n' \
    'Tiền và số cần đúng tuyệt đối dùng NUMERIC(p,s) hoặc BIGINT (đơn vị nhỏ nhất). Float làm tròn sai.' \
    "$sql_float_hit"
  fail=1
fi
check "ép tiền qua float (parseFloat/Number/float lên amount/price/gia/hoc_phi/balance)" \
  "^[^:]*:.*(${money_float_fn}.*${money_ident}|${money_ident}.*${money_float_fn})" \
  'Tiền giữ nguyên dạng chuỗi NUMERIC từ DB hoặc số nguyên đơn vị nhỏ nhất; không ép qua số thực. Định dạng hiển thị thì làm ở lớp hiển thị, không ở logic tính.' \
  "${runtime_code_paths[@]}"

# ---- cụm "comment mô tả LỊCH SỬ thay vì code hiện tại" (§E23 LUẬT 3 — cụm FAIL số 1 của
# toàn hệ: 380 lượt / 8 repo, panda-os/docs/research/review-fail-clusters-2026-09.md) -------
# Chỉ soi DÒNG COMMENT: "//" / "/*" / dòng tiếp nối "* " của block comment (TS/JS/JSX/CSS/
# Prisma), "{/* ... */}" mở đầu dòng (JSX), "--" (.sql), "#" trong shell/YAML/Dockerfile — nhận
# diện bằng ký tự mở đầu dòng (sau khoảng trắng). KHÔNG soi chuỗi hay UI copy: apps/web có văn
# bản tiếng Việt hợp lệ kiểu "Buổi trước đây" (nhãn hiển thị) mà rule này không được báo oan.
# Từ ngữ chỉ so khớp trên PHẦN NỘI DUNG (sau "path: " mà added() chèn vào), KHÔNG so trên đường
# dẫn/tên file — nếu so cả path, một file mới tên có ngày (vd `backup-2026-09-16.sh`) sẽ tự đỏ
# dù nội dung không nói gì tới lịch sử.
# GIỚI HẠN CỦA HEURISTIC (không phải parser thật, viết đúng cách nó hoạt động):
#   - Nhận "là comment" bằng ký tự đầu dòng, không theo dõi trạng thái nhiều dòng của block
#     comment và không phân biệt "//"/"#" nằm bên trong một chuỗi ký tự trên cùng dòng.
#   - KHÔNG bắt comment cuối dòng (`const a = 1; // bản trước…`) — chỉ bắt comment mở đầu dòng
#     (sau khoảng trắng đầu dòng). Đây là giới hạn còn lại, chưa có kế hoạch vá.
#   - Chấp nhận bỏ sót vài ca hiếm (comment mở giữa dòng sau code, "//" bên trong chuỗi) để
#     đổi lấy việc không báo oan UI copy — ưu tiên đúng như LUẬT 3 yêu cầu: rule tự nó cũng
#     phải mô tả đúng trạng thái hiện tại, không hứa bắt được thứ nó không bắt.
#   - Loại trừ scripts/check-patterns.sh khỏi phạm vi quét: các từ khoá bên dưới NẰM TRONG
#     chính quy tắc này (vd "reviewer bắt") nên quét cả file này sẽ luôn tự khớp.
#   - Ngày dạng YYYY-MM-DD chỉ đỏ khi đi kèm một động từ lịch sử (sửa/thêm/đổi/chốt/bắt/đóng/
#     gỡ/xoá/xóa) trong cùng dòng nội dung, không kể thứ tự trước/sau — ngày đứng một mình (mốc
#     version spec, tên file trong đường dẫn, ngày nằm trong chuỗi mẫu/dữ liệu test) không bị bắt.
history_wording='(trước đây|bản trước|bản nháp trước|bản cũ|bản đầu|(CI chưa từng|chưa từng kiểm)|đã sửa|\[sửa |reviewer (bắt|chê)|review độc lập|bài học review|remediation (blocking|important|minor) #|(hoá|hóa) ra|trước kia|từng là([^[:alpha:]]|$)|vòng review)'
history_date_paired='((sửa|thêm|đổi|chốt|bắt|đóng|gỡ|xoá|xóa).*20[0-9]{2}-[0-9]{2}-[0-9]{2}|20[0-9]{2}-[0-9]{2}-[0-9]{2}.*(sửa|thêm|đổi|chốt|bắt|đóng|gỡ|xoá|xóa))'
filter_lich_su() { # đọc "path: content" trên stdin, in lại dòng nào có NỘI DUNG (sau ": ") khớp
  local line content
  while IFS= read -r line; do
    content="${line#*: }"
    if printf '%s' "$content" | grep -Eqi "$history_wording|$history_date_paired"; then
      printf '%s\n' "$line"
    fi
  done
}
check_lich_su_comment() { # $1..=đường dẫn
  local ten="comment thêm mới mô tả LỊCH SỬ thay vì code hiện tại"
  local vi_sao='Lịch sử ("trước đây…", "đã sửa ngày…", "reviewer bắt…") ghi vào commit message/ADR/TECHNICAL_NOTES.md — comment/doc trong code chỉ mô tả trạng thái ĐANG chạy (§E23 LUẬT 3).'
  local ma_hit sql_hit yaml_hit hit
  ma_hit="$(added "$@" \
    | grep -E '^[^:]*\.(ts|tsx|js|jsx|mjs|cjs|css|prisma):[[:space:]]*(//|/\*|\*([^/]|$)|\{[[:space:]]*/\*)' \
    | filter_lich_su || true)"
  sql_hit="$(added "$@" \
    | grep -E '^[^:]*\.sql:[[:space:]]*--' \
    | filter_lich_su || true)"
  yaml_hit="$(added "$@" \
    | grep -E '^[^:]*(\.(sh|ya?ml)|Dockerfile[^:]*):[[:space:]]*#' \
    | filter_lich_su || true)"
  hit="$(printf '%s\n%s\n%s\n' "$ma_hit" "$sql_hit" "$yaml_hit" | grep -v '^$' || true)"
  if [[ -n "$hit" ]]; then printf '\n❌ %s\n   %s\n%s\n' "$ten" "$vi_sao" "$hit"; fail=1; fi
}
check_lich_su_comment 'apps/*' 'packages/*' 'db/*' 'scripts/*' ':!scripts/check-patterns.sh' 'tests/*' '.github/*'

# ---- DR/PLAN kể trình tự review thay vì mô tả quyết định và bằng chứng hiện tại -----------
# `.ai/DR-*.md` là hợp đồng, `.ai/PLAN-*.md` là kế hoạch kèm bảng bằng chứng "mutation ⇒ test
# đỏ"; cả hai chỉ ghi trạng thái hiện tại. Quét mọi dòng thêm mới của hai loại file này (không
# chỉ comment). Không quét CHECKPOINT/BAN-GIAO — đó là nhật ký, kể trình tự là đúng chỗ.
doc_history_wording='(sau review|vá sau|vòng review|vòng [0-9]+|(reviewer|review) (bắt|chê)($|[^[:alpha:] ]| [^đ])|đã sửa|trước đây|trước kia|bản trước)'
check_lich_su_dr_plan() {
  local ten="DR/PLAN thêm mới kể trình tự review thay vì trạng thái hiện tại"
  local vi_sao='DR/PLAN chỉ ghi quyết định và bằng chứng đang đúng; trình tự ("sau review", "vòng 2", "đã sửa") ghi vào commit message hoặc CHECKPOINT (§E23 LUẬT 3).'
  local hit
  hit="$(added "$@" | while IFS= read -r line; do
    if printf '%s' "${line#*: }" | grep -Eqi "$doc_history_wording"; then printf '%s\n' "$line"; fi
  done)"
  if [[ -n "$hit" ]]; then printf '\n❌ %s\n   %s\n%s\n' "$ten" "$vi_sao" "$hit"; fail=1; fi
}
check_lich_su_dr_plan '.ai/DR-*.md' '.ai/PLAN-*.md'

# Chốt cờ TRƯỚC khi dám nói "sạch" — đây là chỗ biến thất bại trong subshell thành cổng đỏ.
if [[ -s "$GIT_LOI" ]]; then
  echo "❌ L2: có $(wc -l < "$GIT_LOI" | tr -d ' ') lần lệnh git thất bại ⇒ KHÔNG quét đủ, KHÔNG báo là sạch."
  echo "   Xem lỗi ở trên. CI cần fetch-depth: 0 và BASE_REF hợp lệ."
  exit 1
fi

[[ $fail -eq 0 ]] && echo "✅ L2: không thấy pattern cấm trong phần thêm mới."
exit $fail
