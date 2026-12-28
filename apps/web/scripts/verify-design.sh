#!/usr/bin/env bash
# Kiểm các bất biến của `.ai/DESIGN-TOKENS.md` (V-*) và `.ai/DESIGN-SYSTEM.md` (S-*).
#
# VÌ SAO LÀ SCRIPT CHỨ KHÔNG PHẢI DANH SÁCH LỆNH TRONG TÀI LIỆU:
# bản đầu ghi lệnh grep thẳng vào spec, và khi chạy thật thì 3/11 check ĐỎ vì
# bắt trúng chữ trong COMMENT (comment ghi "CẤM hardcode https://api...", "không
# đọc Date.now()"). Check kêu nhầm thì lần sau không ai chạy nữa — tệ hơn không
# có check. Nên phần lọc comment phải nằm trong code, chạy được, sửa được.
#
# Chạy: bash scripts/verify-design.sh   (từ `apps/web`)

set -uo pipefail
cd "$(dirname "$0")/.."

SRC=(app components lib)
FAILED=0

# Bỏ dòng comment và dòng trống.
#
# ⚠️ Đầu ra của `grep -rn` mang tiền tố `đường/dẫn.ts:12:` TRƯỚC nội dung dòng.
# Bản đầu của hàm này neo `^\s*\*` nên KHÔNG khớp gì cả — mọi comment lọt lưới
# và 4/12 check đỏ giả ngay lần chạy đầu. Phải cho phép tiền tố đó.
#
# Không phải parser thật — đủ để tách "luật viết trong văn bản" khỏi "code chạy".
# Dùng `awk` (thoát 0 kể cả khi không còn dòng nào) thay `grep -v` (thoát 1 khi rỗng).
strip_comments() {
  awk '!/^[^:]*:[0-9]+:[[:space:]]*(\/\/|\*|\/\*)/ && !/^[[:space:]]*$/'
}

# Chạy `grep` và PHÂN BIỆT hai kiểu "không có dòng nào": exit 1 = không khớp (bình thường, in rỗng, trả 0);
# exit >= 2 = grep LỖI THẬT (thư mục/file không tồn tại, mẫu hỏng, không đọc được) → in một dòng báo lỗi, trả 2.
# Mọi check dùng hàm này, không dùng `grep ... 2>/dev/null || true`: lỗi bị nuốt thành "0 hit" là PASS giả.
ggrep() {
  local out err rc
  err=$(mktemp)
  out=$(grep "$@" 2>"$err"); rc=$?
  if [ "$rc" -ge 2 ]; then
    printf 'LỖI CHẠY CHECK: grep thoát %s: %s\n' "$rc" "$(head -3 "$err" | tr '\n' ' ')"
    rm -f "$err"
    return 2
  fi
  rm -f "$err"
  [ -n "$out" ] && printf '%s\n' "$out"
  return 0
}

# Mọi đường dẫn check sắp soi phải có thật. Cần riêng bước này vì `grep -r ... --include=` của BSD grep (macOS)
# bỏ qua im lặng một đường dẫn không tồn tại khi có `--include` (thoát 0, không một dòng lỗi), tức `ggrep` một mình
# không bắt được thư mục gõ sai.
phai_co() {
  local p
  for p in "$@"; do
    [ -e "$p" ] || { printf 'LỖI CHẠY CHECK: không có đường dẫn %s\n' "$p"; return 2; }
  done
}

# In kết quả một check: `$3` rỗng ⇒ đạt; có nội dung ⇒ đỏ và in từng dòng.  Dòng "LỖI CHẠY CHECK" (từ `ggrep`/`find`/`perl`) cũng là nội dung nên làm check đỏ, không bao giờ PASS.
ket_qua() {
  local id="$1" desc="$2" hits="$3"
  if [ -z "$hits" ]; then
    printf '  %-5s %-50s ✅\n' "$id" "$desc"
  else
    printf '  %-5s %-50s ❌\n' "$id" "$desc"
    printf '%s\n' "$hits" | sed 's/^/          /'
    FAILED=1
  fi
}

# Bỏ hit thuộc các file liệt kê trong biến `SKIP_PATHS` (đường dẫn đủ, cách nhau
# bằng dấu cách). Dùng cho miễn trừ đích danh từng file, không nới mẫu.
skip_paths() {
  local out p
  out=$(cat)
  for p in ${SKIP_PATHS:-}; do
    out=$(printf '%s\n' "$out" | awk -v pre="$p:" 'index($0, pre) != 1')
  done
  [ -n "$out" ] && printf '%s\n' "$out"
  return 0
}

scan() {
  local id="$1" desc="$2" pattern="$3" raw hits
  shift 3
  raw=$(phai_co "${SRC[@]}" && ggrep -rnE "$pattern" "${SRC[@]}" "$@") || { ket_qua "$id" "$desc" "$raw"; return; }
  hits=$(printf '%s\n' "$raw" | strip_comments | skip_paths)
  ket_qua "$id" "$desc" "$hits"
}

echo "Verify design invariants — apps/web"
echo

# BB-1. Ngoại lệ DUY NHẤT là `app/globals.css`: đó là chỗ khai báo `:root`, tức
# là chỗ hex ĐƯỢC PHÉP sống. Mọi nơi khác có hex nghĩa là lần đổi bảng màu sau
# sẽ sót đúng chỗ đó — mà bảng màu đang là TẠM (logo chưa chốt).
#
# ⚠️ Mẫu GIỮ NGUYÊN như `main` — review remediation B-T1-rem bác bản thu hẹp
# `["'[]#[0-9a-fA-F]{3,8}\b` (chỉ bắt hex đứng ngay sau `[`/`"`/`'`): bản đó
# BỎ LỌT `color: #fff` trong CSS và `` `color: #0F5F66` `` trong template
# string — hex đứng sau khoảng trắng/dấu `:` thì lọt lưới, tức V-1 báo PASS
# GIẢ cho đúng loại vi phạm nó phải bắt. Sửa đúng chỗ là sửa FIXTURE gây đỏ
# giả (`app/giang-vien/giang-vien.spec.tsx`, xem comment tại chỗ), không phải
# nới mẫu — mẫu là nguồn xác định bất biến, nới nó là nới bất biến.
#
# Miễn trừ V-1, chỉ ba file:
# - `components/brand/GoogleLogo.tsx`: bốn màu logo Google do Google quy định,
#   không thuộc bảng màu HNCA, không đổi theo token.
# - `app/dang-nhap/page.spec.tsx`: test khẳng định đúng bốn màu logo đó.
# - `app/manifest.ts`: Web App Manifest là JSON tĩnh, `theme_color` /
#   `background_color` không đọc được biến CSS nên buộc phải là hex.
SKIP_PATHS="components/brand/GoogleLogo.tsx app/dang-nhap/page.spec.tsx app/manifest.ts" \
  scan V-1 "không hex hardcode ngoài globals.css (BB-1)" '#[0-9a-fA-F]{3,8}\b' --exclude=globals.css --exclude=tokens.generated.css
# Loại `tokens.generated.css` như V-1: file sinh từ thư viện có token màu DỮ LIỆU `data/violet`, `data/grape` (tím được dùng làm màu dữ liệu,
# Panda chốt 24/11/2026); BB-5 cấm tím ở màu nhấn, nút, gradient trong code UI.
scan V-2 "không tím (BB-5)"                            'violet|purple|fuchsia' --exclude=tokens.generated.css
scan V-3 "không outline:none (DESIGN-TOKENS §5)"                  'outline:\s*none|outline-none'
# V-4. Trạng thái tắt = `opacity-[var(--opacity-disabled)]` (token thư viện 0,4), không số rời: cả dạng thang (`opacity-50`)
# lẫn dạng ngoặc vuông chứa số (0.5, .4, 40%). Chỉ opacity-0, opacity-100 và dạng ngoặc vuông chứa var(--token) được.
# Đừng chép nguyên một lớp Tailwind có ngoặc vào comment ở đây: Tailwind quét cả file này để sinh CSS.
scan V-4 "không opacity số rời (token --opacity-disabled)" '(^|[^-a-zA-Z0-9])opacity-(([1-9][0-9]?([^0-9]|$))|\[[^v])'
scan V-5 "không Lora/serif (§3)"                       'Lora|font-serif'
scan V-6 "không số thời lượng viết cứng (§1)"          'setInterval\([^,]+,\s*(200|320|1000)\)'
# S-1 chặn API qua URL tuyệt đối: host `api` ở mọi đường dẫn, hoặc origin HNCA
# có `/v1`. `metadataBase` là origin web bắt buộc của Next, không phải URL API.
scan S-1 "không URL API tuyệt đối (§5.4)"              'https?://(api\.hungnghiepcungai\.[[:alnum:].-]+|([[:alnum:].-]+\.)?hungnghiepcungai\.[[:alnum:].-]+/v1([/?#]|$))'
scan S-2 "không NEXT_PUBLIC_API (§5.4)"                'NEXT_PUBLIC_API'
scan S-5 "chỉ một bộ icon — lucide (DESIGN-TOKENS §5.1)"              '@tabler|phosphor|heroicons|react-icons'

# S-3 chỉ soi `app/` (màn hình). `components/ui/` ĐƯỢC phép chứa class màu —
# đó là chỗ định nghĩa variant. Cấm là cấm MÀN HÌNH tự chọn màu nút.
S3_DIRS=(app)
if raw=$(phai_co "${S3_DIRS[@]}" && ggrep -rnE 'className=.*bg-(\[|teal|slate|zinc|gray|blue|emerald|amber)' "${S3_DIRS[@]}"); then
  hits=$(printf '%s\n' "$raw" | strip_comments)
else hits="$raw"; fi
ket_qua S-3 "màn hình không tự chọn màu nút (§4.2)" "$hits"

# S-4 chỉ soi ĐÚNG engine — `now` phải là tham số. Các file khác ĐƯỢC đọc đồng hồ
# (trang Home có `setInterval` để card tự đổi trạng thái). File engine biến mất ⇒ grep thoát 2 ⇒ đỏ.
# `grep -n` trên hai file in tiền tố `đường/dẫn:dòng:`, nên dùng chung `strip_comments`.
S4_FILES=(lib/jit-engine.ts lib/instructor-home.ts)
if raw=$(phai_co "${S4_FILES[@]}" && ggrep -nE 'Date\.now\(\)|new Date\(\)' "${S4_FILES[@]}"); then
  hits=$(printf '%s\n' "$raw" | strip_comments)
else hits="$raw"; fi
ket_qua S-4 "engine không tự đọc đồng hồ (§5.1)" "$hits"

# BB-7. Không emoji, không ký tự-icon trong UI (governance bất biến 4: ✓ ✔ ✗ ▲ ▼ ★ ℹ ⚠ → • và cả dải emoji, `ui-patterns-chung.md` §10).
# Emoji thuộc về tin nhắn bot (`VOICE-be-thong.md`), không thuộc về UI. Luật nằm ở MỘT chỗ: `scripts/check-ui-glyphs.mjs`
# (bản chép nguyên văn từ panda-os ADR-005, cũng là bước CI `pnpm check:ui-glyphs`), nên V-7 gọi đúng script đó ở gốc repo thay vì
# giữ một danh sách ký tự riêng. Script chặn THÊM mới: chỗ cũ ghi ở `.ui-glyphs-baseline.json`, chỉ giảm không tăng.
# Đầu ra `đường/dẫn:dòng:cột U+XXXX …` mỗi hit một dòng; mã thoát khác 0 (kể cả 2 = lỗi môi trường) đều làm V-7 đỏ.
v7_out=$(cd ../.. && node scripts/check-ui-glyphs.mjs 2>&1); v7_rc=$?
if [ "$v7_rc" -eq 0 ]; then hits=""
else hits="check-ui-glyphs thoát $v7_rc:"$'\n'"$v7_out"; fi
ket_qua V-7 "không emoji / ký tự-icon trong UI (BB-7)" "$hits"

# V-8. (Đọc cả `@theme static` trong `app/tokens.generated.css`.) Utility màu phải trỏ tới màu Tailwind sinh được. Biến MÀU khai ở `:root` (giá trị `#…`, hàm
# màu CSS, `white`/`black`/`transparent`/`currentColor`, hoặc `var(--…)` trỏ qua bao nhiêu bước
# cũng được tới biến màu) mà `@theme` không có `--color-<tên>` thì class `text-<tên>`/`bg-<tên>`/
# `border-<tên>`… không được sinh ra: build vẫn xanh, test so chuỗi class vẫn xanh, còn trình duyệt
# rơi về màu kế thừa. Danh sách lấy từ `globals.css` mỗi lần chạy.
# Không quét `.css`: thuộc tính CSS thuần (`border-radius: …`) không phải utility.
GEN=app/tokens.generated.css
v8_root=$(awk '
  # File 1 = token sinh: mọi `--color-*` khai trong @theme static là biến màu hợp lệ để `var()` trỏ tới.
  FNR == NR { if (match($0, /--color-[a-z][a-z0-9-]*:/)) mau[substr($0, RSTART + 2, RLENGTH - 3)] = 1; next }
  /^:root[[:space:]]*\{/ { f = 1; next }
  f && /^\}/ { f = 0 }
  f && match($0, /--[a-z][a-z0-9-]*:/) {
    ten = substr($0, RSTART + 2, RLENGTH - 3)
    gt = tolower(substr($0, RSTART + RLENGTH))
    if (gt ~ /^[[:space:]]*(#[0-9a-fA-F]|(rgba?|hsla?|oklch|oklab|lab|lch|hwb|color|color-mix)\(|(white|black|transparent|currentcolor)[[:space:]]*(;|$))/) { mau[ten] = 1; rieng[ten] = 1; next }
    if (match(gt, /var\(--[a-z][a-z0-9-]*\)/)) { tro[ten] = substr(gt, RSTART + 6, RLENGTH - 7); rieng[ten] = 1 }
  }
  END {
    # `var()` có thể trỏ nhiều bước (`--muted: var(--surface-muted)`): lặp tới khi không thêm được tên.
    do { them = 0; for (t in tro) if (!(t in mau) && (tro[t] in mau)) { mau[t] = 1; them = 1 } } while (them)
    for (t in mau) if (t in rieng) print t
  }
' "$GEN" app/globals.css | sort -u)
v8_theme=$(cat "$GEN" app/globals.css | grep -oE -- '--color-[a-z][a-z0-9-]*:' | sed 's/^--color-//; s/:$//' | sort -u)
v8_thieu=$(comm -23 <(printf '%s\n' "$v8_root") <(printf '%s\n' "$v8_theme") | paste -sd'|' -)
if [ -z "$v8_root" ] || [ -z "$v8_theme" ]; then
  printf '  %-5s %-50s ❌\n' "V-8" "utility màu có trong @theme"; echo "          không đọc được biến màu :root / @theme của app/globals.css"; FAILED=1
elif [ -z "$v8_thieu" ]; then
  printf '  %-5s %-50s ✅\n' "V-8" "utility màu có trong @theme"
else
  scan V-8 "utility màu có trong @theme" "(^|[^a-z0-9-])(text|bg|border(-[trblxyse])?|ring|ring-offset|shadow|fill|stroke|divide|outline|decoration|placeholder|accent|caret|from|via|to)-($v8_thieu)([^a-z0-9-]|\$)" --exclude='*.css'
fi

# V-9. File token sinh phải khớp nguồn `design-tokens/` — sửa tay `app/tokens.generated.css` hay `lib/tokens.generated.ts`
# là đỏ. Cập nhật token = chép lại `design-tokens/` (xem `design-tokens/NGUON.md`) rồi `node scripts/gen-tokens.mjs`.
v9_out=$(node scripts/gen-tokens.mjs --check 2>&1); v9_rc=$?
if [ "$v9_rc" -eq 0 ]; then printf '  %-5s %-50s ✅\n' "V-9" "file token sinh khớp nguồn"
else printf '  %-5s %-50s ❌\n' "V-9" "file token sinh khớp nguồn"; printf '%s\n' "$v9_out" | sed 's/^/          /'; FAILED=1; fi

# V-10. Không tên token cũ của hnca quay lại: biến CSS cũ (`var(--bg)`, `--text-secondary`, `--border-hn`, `--shadow`, `--motion-base`, `--z-nav`…),
# lớp màu cũ (`text-success`, `bg-danger`, `bg-brand-navy`, `hover:bg-primary-hover`…), tám lớp chữ `hn-*` cũ, và `*-soft` mang nghĩa cũ
# (nền nhạt nay là `*-fill`; `--color-*-soft` của thư viện là bậc đậm hơn và KHÔNG được dùng nhầm thay chỗ cũ),
# và chữ/viền mượn token nền `surface-inverse` (chữ navy = `text-text-brand`, viền navy = `border-border-brand`; `bg-surface-inverse` là nền thật, được giữ).
scan V-10 "không tên token cũ của hnca" 'var\(--(bg|surface|surface-muted|text|text-secondary|text-tertiary|border-hn|border-strong|primary-hover|brand-navy|shadow|shadow-soft|motion-(fast|base|slow|ease)|z-(nav|header))\)|(^|[^-a-z])(text|bg|border|fill|stroke|divide)-(success|warning|danger|brand-navy|primary-hover)([^-a-z]|$)|hn-(tieu-de|so-chinh|noi-dung|nhan-nut|metadata|eyebrow)|(primary|success|warning|danger)-soft|(^|[^-a-z0-9])(text|border|border-[trblxyse]|divide|ring|ring-offset|outline|decoration|fill|stroke)-surface-inverse' --exclude=tokens.generated.css

# S-6: code chết. Mỗi thứ EXPORT ra phải được dùng thật ở đâu đó
# (`SPEC-web-ui §9.2`).
#
# ⚠️ LỊCH SỬ — đọc trước khi định "tối ưu" lại bằng grep. Khối này TỪNG là regex
# và đã đi qua BỐN bản, ba vòng review độc lập, vòng nào cũng bịt một kẽ rồi lộ
# kẽ khác:
#   1. grep tên trong toàn source        -> PASS GIẢ: comment/chuỗi chứa tên là đủ xanh.
#   2. lấy tên từ TÊN FILE               -> ĐỎ GIẢ: `badge.tsx` cho `badge`, component là `Badge`.
#   3. đọc tên export thật, blob thô     -> vẫn PASS GIẢ với `// <Foo />`, bỏ sót `export default`.
#   4. lọc comment + chuỗi + import type -> CÒN PASS GIẢ với template literal
#      `` `<Foo />` ``, block comment giữa dòng, `import { type Foo }`;
#      CÒN BỎ SÓT `export async function X` và export trải nhiều dòng.
#
# Nguyên nhân gốc không phải sơ suất: đó là dùng regex làm thay một trình phân
# tích cú pháp TypeScript. Panda chốt 2026-09-08: đổi sang `knip` (đọc AST +
# module graph), không viết regex vòng năm.
#
# ĐƯỢC THÊM so với bản regex — không chỉ là "sạch hơn":
#   - soi CẢ `app/` và `lib/`, trong khi bản regex chỉ quét `components/**/*.tsx`.
#     Ngay lần chạy đầu đã lòi 4 export chết ở `lib/` mà S-6 CHƯA TỪNG nhìn tới;
#   - hiểu re-export, barrel file, dynamic import, `export default`, `export async`;
#   - bắt luôn file chết và dependency chết, không riêng export chết.
#
# Cấu hình + lý do từng dòng: `knip.jsonc`.
knip_out=$(pnpm exec knip --no-progress 2>&1)
knip_rc=$?
if [ "$knip_rc" -eq 0 ]; then printf '  %-5s %-50s ✅\n' "S-6" "không code chết (§9.2, qua knip)";
else printf '  %-5s %-50s ❌\n' "S-6" "không code chết (§9.2, qua knip)"; printf '%s\n' "$knip_out" | sed 's/^/          /'; FAILED=1; fi

# V-11. Chữ trên màn hình chỉ đi qua các kiểu `kieu-*` (ứng text style Figma `text/<tên>`, `.ai/DESIGN-TOKENS.md`). Cấm cỡ chữ tự đặt:
# `text-[<số>px|rem|em]` và `text-xs|sm|base|md|lg|xl|2xl|3xl|4xl`, trong `app/` và `components/`
# (`.ts`, `.tsx`), kể cả `components/ui/`. Không còn ngoại lệ theo file.
#
# Một mẫu được chừa: `max-md:text-base` — ô nhập trên điện thoại phải đủ 16px, nhỏ hơn thì iOS Safari
# tự phóng to trang khi focus (cùng cách `components/ui/input.tsx` làm). Thang `--text-*` của hnca đã bỏ nên `text-base` = 16px mặc định Tailwind.
V11_SKIP=""
# Chỉ dùng `grep -E` (BSD grep trên macOS không có `-P`). Mẫu chừa `max-md:text-base` được che trước rồi mới soi lại.
V11_PAT='(^|[^a-zA-Z0-9_-])(text-\[[0-9.]+(px|rem|em)\]|text-(xs|sm|base|md|lg|xl|2xl|3xl|4xl)([^a-zA-Z0-9_-]|$))'
V11_DIRS=(app components)
if raw=$(phai_co "${V11_DIRS[@]}" && ggrep -rnE "$V11_PAT|max-md:text-base" "${V11_DIRS[@]}" --include='*.tsx' --include='*.ts'); then
  hits=$(printf '%s\n' "$raw" | sed 's/max-md:text-base/__DA_CHUA__/g' | grep -E "$V11_PAT" | strip_comments | SKIP_PATHS="$V11_SKIP" skip_paths) || true
else hits="$raw"; fi
ket_qua V-11 "chữ chỉ dùng kiểu kieu-* (M2)" "$hits"

echo
if [ "$FAILED" = "0" ]; then echo "TẤT CẢ ĐẠT."; else echo "CÓ MỤC KHÔNG ĐẠT — xem trên."; fi
exit "$FAILED"
