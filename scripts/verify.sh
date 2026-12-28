#!/usr/bin/env bash
# L4 — MỘT lệnh verify cho hnca. Cổng push (panda-os/push-gate), CI và agent gọi ĐÚNG lệnh này.
#
# PHẠM VI CÓ CHỦ Ý: verify này chạy RÀO (L1/L2/L2b/L3) + typecheck, **KHÔNG** chạy lại
# lint/test/build của 6 app — CI (`.github/workflows/ci.yml`, lọc `dorny/paths-filter` cấp
# job từ CI-0) đã làm việc đó, kèm Postgres + Qdrant + chaos test mà máy Panda không dựng
# nổi trong một lượt push. Chạy trùng chỉ tốn 5–10 phút mỗi lần push mà không bắt thêm gì.
#
# NGOẠI LỆ DUY NHẤT: Web test:clock-shift. Một time-bomb dùng mốc thời gian tuyệt đối không
# lộ ra trong một lượt test bình thường — nó chỉ nổ khi đồng hồ dịch tới tương lai, và verify
# ở đây là chặng cuối trước khi code chạm `main` đỏ. Vì vậy riêng rail này chạy lại ở cổng
# push, không đợi CI.
# Đổi ý thì sửa ở ĐÂY, có diff, có người thấy.
set -uo pipefail
cd "$(git rev-parse --show-toplevel)"
# Cần Node >= major trong .nvmrc; thấp hơn thì dừng ngay, không chạy bước nào.
NODE_YEU_CAU="$(tr -d '[:space:]v' < .nvmrc 2>/dev/null)"
NODE_YEU_CAU="${NODE_YEU_CAU%%.*}"
NODE_HIEN_TAI="$(node -v 2>/dev/null || echo 'không có node')"
printf 'node %s\n' "$NODE_HIEN_TAI"
NODE_MAJOR="${NODE_HIEN_TAI#v}"
NODE_MAJOR="${NODE_MAJOR%%.*}"
if [[ ! "$NODE_YEU_CAU" =~ ^[0-9]+$ ]]; then
  printf '❌ Không đọc được số Node yêu cầu từ .nvmrc.\n'
  exit 1
fi
if [[ ! "$NODE_MAJOR" =~ ^[0-9]+$ ]] || (( NODE_MAJOR < NODE_YEU_CAU )); then
  printf '❌ verify cần Node >= %s (đang là %s). Thử: PATH=/opt/homebrew/opt/node@%s/bin:$PATH bash scripts/verify.sh\n' "$NODE_YEU_CAU" "$NODE_HIEN_TAI" "$NODE_YEU_CAU"
  exit 1
fi
BASE="${BASE_REF:-origin/main}"
rc=0
pnpm() {
  local arg
  for arg in "$@"; do
    case "$arg" in
      --filter|--filter=*|-F|-F?*|-[!F]*F*)
        printf '❌ pnpm không được nhận cờ lọc workspace: %s\n' "$arg" >&2
        return 1
        ;;
    esac
  done
  command pnpm "$@"
}
buoc() { # $1=tên  $2..=lệnh
  local ten="$1"; shift
  printf '\n▶ %s\n' "$ten"
  if "$@"; then printf '  ✅ %s\n' "$ten"; else printf '  ❌ %s ĐỎ\n' "$ten"; rc=1; return 1; fi
}
STEPS=(
  "Typecheck api|apps/api|typecheck"
  "Web test:clock-shift|apps/web|test:clock-shift"
)
chay_buoc() {
  local ten thu_muc script
  IFS='|' read -r ten thu_muc script <<< "$1"
  buoc "$ten" pnpm -C "$thu_muc" run "$script"
}

# Rào ĐÃ rải ⇒ thiếu file là ĐỎ, KHÔNG phải "bỏ qua". Nhánh bỏ-qua-khi-thiếu-file biến
# `rm scripts/check-patterns.sh` thành cách tắt rào mà verify vẫn XANH.
for f in scripts/check-patterns.sh scripts/doc-drift.sh scripts/check-boundaries.sh \
         apps/web/scripts/verify-design.sh \
         tests/invariants/auth-guard.test.mjs tests/invariants/db-least-privilege.test.mjs \
         tests/invariants/code-delete-allowlist.test.mjs \
         tests/invariants/verify-single-runner.test.mjs \
         tests/invariants/db-money-types.test.mjs \
         tests/invariants/db-pii-column-grants.test.mjs \
         tests/invariants/db-migration-role-reapply.test.mjs; do
  if [[ ! -f "$f" ]]; then
    printf '\n❌ THIẾU %s — rào này đã được rải, mất file nghĩa là có người gỡ rào.\n' "$f"
    exit 1
  fi
done
# `node --test tests/invariants/*.test.mjs` với thư mục RỖNG sẽ nở thành literal và chạy 0
# test mà vẫn exit 0 ⇒ xoá hết test là verify vẫn XANH (reviewer bắt 2026-09-15). Đếm trước.
so_test="$(ls tests/invariants/*.test.mjs 2>/dev/null | wc -l | tr -d ' ')"
if [[ "$so_test" -lt 1 ]]; then
  printf '\n❌ KHÔNG còn file test bất biến nào trong tests/invariants/ — rào L3 đã bị gỡ.\n'
  exit 1
fi

# L3-DB (`tests/invariants/db-least-privilege.test.mjs`) đọc quyền THẬT trên Postgres, không
# quét mã nguồn — cần `DATABASE_URL` trỏ một DB test đã dựng đúng bộ quyền CI (xem
# `.ai/RAO-CUNG.md` mục "DB test local — quyền tối thiểu"). Ngoài `DATABASE_URL`, `db-zoom-058`/`db-zoom-065`
# còn đòi `TEST_HNCA_API_USER_URL` và `TEST_HNCA_WORKER_USER_URL` (kết nối bằng hnca_api_user / hnca_worker_user,
# mật khẩu `ci-only-not-a-secret`); thiếu thì chúng THROW. Không phải máy/phiên nào cũng có
# sẵn DB đó. Quy tắc: BẮT BUỘC có DB khi phần diff sắp push có thể đổi quyền Postgres — mọi
# trường hợp khác bỏ qua CÓ TIẾNG, không bỏ qua ÊM (verify vẫn phải nói rõ nó chưa canh cái gì).
CHANGED_PATHS="$(
  { git diff --name-only "$BASE"...HEAD -- . 2>/dev/null
    git diff --name-only -- .
    git diff --name-only --cached -- .
    git ls-files --others --exclude-standard -- .
  } | sort -u
)"
can_l3_db_bat_buoc() {
  printf '%s\n' "$CHANGED_PATHS" | grep -qE '^db/|^\.github/workflows/ci\.yml$|^tests/invariants/db-'
}

L3_DB_SKIPPED=0
L3_FILES=(tests/invariants/*.test.mjs)
if [[ -z "${DATABASE_URL:-}" ]]; then
  if can_l3_db_bat_buoc; then
    printf '\n❌ Diff chạm db/**, .github/workflows/ci.yml, hoặc tests/invariants/db-* — L3-DB\n'
    printf '   (tests/invariants/db-least-privilege.test.mjs) BẮT BUỘC chạy ở đây, không được bỏ qua.\n'
    printf '   Dựng DB test rồi export DATABASE_URL — xem .ai/RAO-CUNG.md mục "DB test local — quyền tối thiểu".\n'
    exit 1
  fi
  printf '\n⚠️  ⚠️  ⚠️  L3-DB: BỎ QUA vì thiếu DATABASE_URL (diff không chạm db/**, ci.yml, tests/invariants/db-*).\n'
  printf '    Kết quả verify này KHÔNG canh được quyền Postgres của hnca_api_user — chỉ tin khi\n'
  printf '    CI (job `rao-cung`/`api`) đã chạy đủ trên PR/push này.\n'
  L3_DB_SKIPPED=1
  L3_FILES=()
  for f in tests/invariants/*.test.mjs; do
    case "$(basename "$f")" in
      db-*.test.mjs) continue ;;
    esac
    L3_FILES+=("$f")
  done
fi

# Test nào nhắc `PRODLIKE_DATABASE_URL` đọc cụm Postgres "giống prod" (`db/prodlike/setup.sh`), tách khỏi
# `DATABASE_URL` vì role Postgres là đối tượng cấp CỤM. Cùng quy tắc với L3-DB: diff có thể đổi quyền ⇒
# BẮT BUỘC có cụm đó; còn lại bỏ qua CÓ TIẾNG.
L3_PRODLIKE_SKIPPED=0
if [[ -z "${PRODLIKE_DATABASE_URL:-}" ]]; then
  if can_l3_db_bat_buoc; then
    printf '\n❌ Diff chạm db/**, .github/workflows/ci.yml, hoặc tests/invariants/db-* — các test L3 đọc quyền\n'
    printf '   trên cụm Postgres giống prod BẮT BUỘC chạy ở đây, không được bỏ qua.\n'
    printf '   Dựng cụm rồi export PRODLIKE_DATABASE_URL — xem .ai/RAO-CUNG.md mục "Cụm Postgres giống prod".\n'
    exit 1
  fi
  printf '\n⚠️  ⚠️  ⚠️  L3 cụm giống prod: BỎ QUA vì thiếu PRODLIKE_DATABASE_URL (diff không chạm db/**, ci.yml, tests/invariants/db-*).\n'
  printf '    Kết quả verify này KHÔNG canh được quyền cột của hnca_api_user/worker/zalobot.\n'
  L3_PRODLIKE_SKIPPED=1
  L3_CO_PRODLIKE=()
  for f in ${L3_FILES[@]+"${L3_FILES[@]}"}; do
    if grep -q 'PRODLIKE_DATABASE_URL' "$f"; then continue; fi
    L3_CO_PRODLIKE+=("$f")
  done
  L3_FILES=(${L3_CO_PRODLIKE[@]+"${L3_CO_PRODLIKE[@]}"})
  if [[ ${#L3_FILES[@]} -eq 0 ]]; then
    printf '\n❌ Không còn test bất biến nào để chạy sau khi bỏ qua test cụm giống prod.\n'
    exit 1
  fi
fi

buoc "L2 pattern cấm"        bash scripts/check-patterns.sh "$BASE"  || exit $rc
buoc "L2b doc/spec lệch code" bash scripts/doc-drift.sh "$BASE"      || exit $rc
buoc "L2c thiết kế web"       bash apps/web/scripts/verify-design.sh   || exit $rc
buoc "L1 ranh giới tầng"     bash scripts/check-boundaries.sh        || exit $rc
chay_buoc "${STEPS[0]}"                                           || exit $rc
# node --test, KHÔNG kéo jest/vitest: các bất biến này đọc MÃ NGUỒN bằng fs+regex — trừ
# `db-least-privilege.test.mjs`, đọc quyền thật trên Postgres (xem khối L3-DB phía trên).
buoc "L3 test bất biến"      bash scripts/run-l3-invariants.sh "${L3_FILES[@]}" || exit $rc
chay_buoc "${STEPS[1]}"                                           || exit $rc

if [[ $rc -ne 0 ]]; then
  printf '\n%s\n' '❌ verify ĐỎ'
elif [[ "$L3_DB_SKIPPED" -eq 1 || "$L3_PRODLIKE_SKIPPED" -eq 1 ]]; then
  printf '\n%s\n' '✅ XANH (thiếu L3-DB)'
else
  printf '\n%s\n' '✅ verify XANH'
fi
exit $rc
