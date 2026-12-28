#!/usr/bin/env bash
# L1 — ranh giới tầng của monorepo hnca. Ranh giới ĐỌC TỪ CODE THẬT (2026-09-15), không bê
# từ repo khác:
#
#   apps/{api,bot,ingestion,web,worker,zalo-bot}  — 6 app độc lập, deploy riêng.
#   packages/{core,shared,telegram-gateway}       — thư viện dùng chung.
#
# Ba luật, mỗi luật một lý do cụ thể:
#   1. app KHÔNG import app khác. Hôm nay sạch (đã kiểm) — rào này giữ cho nó sạch. Một
#      `import ... from '../../api/src/...'` là hai app dính cứng nhau: deploy một cái vỡ
#      cái kia, và bundler kéo luôn phụ thuộc của app kia vào.
#   2. packages/ KHÔNG import ngược vào apps/. Thư viện phụ thuộc ứng dụng là vòng tròn,
#      và làm package không dùng lại được ở app khác.
#   3. apps/web (chạy trong TRÌNH DUYỆT) không được chạm Prisma/pg — đường rò chuỗi kết nối DB.
set -uo pipefail
cd "$(git rev-parse --show-toplevel)"
fail=0
bao() { printf '\n❌ %s\n%s\n' "$1" "$2"; fail=1; }

# Chỉ quét mã nguồn: bỏ node_modules, dist, build, .next, coverage.
nguon() { # $1 = thư mục gốc
  grep -rnE "(from|import|require)[[:space:]]*\(?[[:space:]]*['\"][^'\"]+['\"]" "$1" \
    --include=*.ts --include=*.tsx --include=*.js --include=*.jsx --include=*.mjs --include=*.cjs \
    --exclude-dir=node_modules --exclude-dir=dist --exclude-dir=build --exclude-dir=.next \
    --exclude-dir=coverage --exclude-dir=generated 2>/dev/null
}

APPS="api bot ingestion web worker zalo-bot"

# 1. app này ↛ app kia
for a in $APPS; do
  [[ -d "apps/$a" ]] || continue
  for b in $APPS; do
    [[ "$a" == "$b" ]] && continue
    # PHẢI bắt CẢ hai dạng: '.../apps/<b>/...' và dạng tương đối sát sườn '../../<b>/...'
    # (từ apps/<a>/src sang app anh em, chuỗi KHÔNG hề chứa "apps/"). Bản đầu chỉ bắt dạng
    # có "apps/" ⇒ ca phá `import '../../api/src/app.module'` trong apps/bot KHÔNG đỏ —
    # rào câm, tự bắt được khi chạy ca phá.
    hit="$(nguon "apps/$a" | grep -E "['\"][^'\"]*apps/$b/|['\"](\.\./)+$b/|['\"]@hnca/$b['\"]" || true)"
    [[ -n "$hit" ]] && bao "apps/$a import sang apps/$b — hai app phải độc lập, dùng chung thì qua packages/." "$hit"
  done
done

# 2. packages/ ↛ apps/
hit="$(nguon packages | grep -E "['\"][^'\"]*(\.\./)*apps/" || true)"
[[ -n "$hit" ]] && bao "packages/ import ngược vào apps/ — thư viện không được phụ thuộc ứng dụng." "$hit"

# 3. apps/web (trình duyệt) ↛ Prisma/pg
if [[ -d apps/web ]]; then
  hit="$(nguon apps/web | grep -E "['\"](pg|postgres|@prisma/client|prisma)['\"]" || true)"
  [[ -n "$hit" ]] && bao "apps/web import driver DB (pg/prisma) — code chạy trong trình duyệt, đây là đường rò chuỗi kết nối." "$hit"
fi

[[ $fail -eq 0 ]] && echo "✅ L1: 6 app còn độc lập, packages/ không phụ thuộc apps/, web không chạm DB."
exit $fail
