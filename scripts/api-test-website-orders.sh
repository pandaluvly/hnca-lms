#!/usr/bin/env bash
# Dựng dữ liệu giả và chạy API local cho hợp đồng đơn đã thanh toán từ website.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

port="${PORT:-3901}"
if ! [[ "$port" =~ ^[1-9][0-9]{0,4}$ ]] || ((port > 65535)); then
  printf 'PORT phải là số trong khoảng 1..65535.\n' >&2
  exit 1
fi

smoke_only=0
case "${1:-}" in
  '') ;;
  --smoke) smoke_only=1 ;;
  *)
    printf 'Cách dùng: %s [--smoke]\n' "${BASH_SOURCE[0]}" >&2
    exit 2
    ;;
esac

database_name="hnca_contract_test"
database_url=""
secret_directory="$HOME/.config/hnca"
secret_file="$secret_directory/website-orders-test.env"
api_log="/tmp/hnca-contract-test-api-${port}.log"
api_pid=""

cleanup() {
  if [[ -n "$api_pid" ]] && kill -0 "$api_pid" 2>/dev/null; then
    kill "$api_pid" 2>/dev/null || true
    wait "$api_pid" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

read_webhook_secret() {
  local secret_lines
  secret_lines="$(sed -nE 's/^WEBSITE_WEBHOOK_SECRET=([^[:space:]]+)$/\1/p' "$secret_file")"
  if [[ "$secret_lines" == *$'\n'* ]] || ((${#secret_lines} < 32)); then
    printf 'File secret không có đúng một WEBSITE_WEBHOOK_SECRET dài ít nhất 32 ký tự: %s\n' "$secret_file" >&2
    exit 1
  fi
  secret="$secret_lines"
}

run_smoke() {
  local endpoint="$1"

  node --input-type=module - "$secret_file" "$endpoint" <<'NODE'
import { createHmac, randomInt, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

const [secretFile, endpoint] = process.argv.slice(2);
const secret = readFileSync(secretFile, 'utf8').match(/^WEBSITE_WEBHOOK_SECRET=([^\s]+)$/m)?.[1];
if (!secret) {
  throw new Error('Missing WEBSITE_WEBHOOK_SECRET');
}
const testId = `${Date.now()}-${randomUUID().slice(0, 8)}`;
let failed = false;

function payload(overrides = {}) {
  return {
    ma_don_hang: `smoke-${testId}-${randomUUID().slice(0, 8)}`,
    trang_thai: 'da_thanh_toan',
    ma_lop: 'CB-TEST',
    gia_niem_yet: 3500000,
    giam_gia: 500000,
    so_tien_da_thanh_toan: 3000000,
    phuong_thuc_thanh_toan: 'chuyen_khoan',
    thoi_diem_thanh_toan: '2026-10-05T10:00:00+07:00',
    ho_ten: 'Nguoi Mua Smoke Test',
    email: `website.orders.smoke.${testId}@gmail.com`,
    sdt: `09${randomInt(10_000_000, 100_000_000)}`,
    dong_y_xu_ly_du_lieu: true,
    ...overrides,
  };
}

function signature(timestamp, rawBody, key = secret) {
  return createHmac('sha256', key).update(`${timestamp}.${rawBody}`).digest('hex');
}

async function send(rawBody, signatureOverride) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Hnca-Timestamp': timestamp,
      'X-Hnca-Signature': signatureOverride ?? signature(timestamp, rawBody),
    },
    body: rawBody,
  });
  return response.status;
}

function check(name, status, expected) {
  const passed = status === expected;
  console.log(`${passed ? 'PASS' : 'FAIL'} ${name}: ${status} (mong doi ${expected})`);
  failed ||= !passed;
}

try {
  const accepted = JSON.stringify(payload());
  check('tao don moi', await send(accepted), 201);
  check('gui lai cung don', await send(accepted), 200);

  check('chu ky sai', await send(JSON.stringify(payload()), '0'.repeat(64)), 401);
  check('email khong phai Gmail', await send(JSON.stringify(payload({ email: `website.orders.smoke.${testId}@example.com` }))), 422);

  const missingCohort = payload();
  delete missingCohort.ma_lop;
  check('thieu ma_lop', await send(JSON.stringify(missingCohort)), 422);
} catch {
  console.error('FAIL smoke: khong gui duoc request den API local.');
  process.exitCode = 1;
}

if (failed) {
  process.exitCode = 1;
}
NODE
}

for command in curl node; do
  if ! command -v "$command" >/dev/null 2>&1; then
    printf 'Thiếu lệnh bắt buộc: %s\n' "$command" >&2
    exit 1
  fi
done

if ((smoke_only)); then
  if [[ ! -f "$secret_file" ]]; then
    printf 'Chưa có file secret test: %s. Chạy script không có --smoke trước.\n' "$secret_file" >&2
    exit 1
  fi
  read_webhook_secret

  if ! curl --fail --silent --show-error --max-time 2 "http://localhost:${port}/health/ready" >/dev/null; then
    printf 'API local chưa sẵn sàng ở cổng %s. Chạy script không có --smoke trước.\n' "$port" >&2
    exit 1
  fi

  run_smoke "http://localhost:${port}/v1/integrations/website/orders"
  exit $?
fi

for command in psql createdb pnpm; do
  if ! command -v "$command" >/dev/null 2>&1; then
    printf 'Thiếu lệnh bắt buộc: %s\n' "$command" >&2
    exit 1
  fi
done

if [[ -z "${PGPASSWORD:-}" ]]; then
  printf 'Đặt PGPASSWORD cho Postgres local trước khi chạy API test.\n' >&2
  exit 1
fi

database_password_encoded="$(node -e 'process.stdout.write(encodeURIComponent(process.argv[1]))' "$PGPASSWORD")"
database_url="postgresql://postgres:${database_password_encoded}@127.0.0.1:55432/${database_name}"

umask 077
mkdir -p "$secret_directory"
if [[ ! -f "$secret_file" ]]; then
  secret="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("base64url"))')"
  printf 'WEBSITE_WEBHOOK_SECRET=%s\n' "$secret" >"$secret_file"
fi
chmod 600 "$secret_file"

read_webhook_secret

runtime_secret() {
  node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("base64url"))'
}

better_auth_secret="$(runtime_secret)"
google_client_secret="$(runtime_secret)"
bot_service_secret="$(runtime_secret)"
zalo_bot_service_secret="$(runtime_secret)"
r2_secret_access_key="$(runtime_secret)"
gemini_api_key="$(runtime_secret)"
zalo_unlink_token_secret="$(runtime_secret)"

postgres=(psql -w -h 127.0.0.1 -p 55432 -U postgres -d postgres -v ON_ERROR_STOP=1)
test_db=(psql -w "$database_url" -v ON_ERROR_STOP=1)
database_created=0

if ! "${postgres[@]}" -Atqc 'SELECT 1' >/dev/null; then
  printf 'Không kết nối được Postgres local. Đặt PGPASSWORD hoặc PGPASSFILE cho user postgres rồi chạy lại.\n' >&2
  exit 1
fi

if ! "${postgres[@]}" -Atqc "SELECT 1 FROM pg_database WHERE datname = '${database_name}'" | grep -qx '1'; then
  if createdb -w -h 127.0.0.1 -p 55432 -U postgres "$database_name"; then
    database_created=1
  elif ! "${postgres[@]}" -Atqc "SELECT 1 FROM pg_database WHERE datname = '${database_name}'" | grep -qx '1'; then
    printf 'Không thể tạo database local %s.\n' "$database_name" >&2
    exit 1
  fi
fi

if ((database_created)); then
  DATABASE_URL="$database_url" node db/run-migrations.mjs
elif [[ "$("${test_db[@]}" -Atqc "SELECT to_regclass('dang_ky.website_order_inbox') IS NOT NULL")" != "t" ]]; then
  printf 'Database %s đã tồn tại nhưng chưa có schema hợp đồng website. Reset đúng DB này rồi chạy lại.\n' "$database_name" >&2
  exit 1
fi

"${test_db[@]}" -q <<'SQL'
BEGIN;

INSERT INTO lop_hoc.courses (slug, title, description, is_published)
VALUES (
  'contract-test-website-orders',
  'Dữ liệu giả: hợp đồng đơn website',
  'Chỉ dùng cho kiểm thử local POST /v1/integrations/website/orders.',
  TRUE
)
ON CONFLICT (slug) DO UPDATE
SET title = EXCLUDED.title,
    description = EXCLUDED.description,
    is_published = TRUE;

INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title, status)
SELECT id, 'contract-test-v1', 'Giáo trình giả hợp đồng website', 'draft'
FROM lop_hoc.courses
WHERE slug = 'contract-test-website-orders'
ON CONFLICT (course_id, version_code) DO NOTHING;

INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title, description, completion_policy)
SELECT version.id, fixture.order_index, fixture.title, fixture.description, 'manual'
FROM lop_hoc.curriculum_versions AS version
JOIN lop_hoc.courses AS course ON course.id = version.course_id
CROSS JOIN (
  VALUES
    (1, 'Buổi giả 1', 'Dữ liệu giả cho test hợp đồng.'),
    (2, 'Buổi giả 2', 'Dữ liệu giả cho test hợp đồng.'),
    (3, 'Buổi giả 3', 'Dữ liệu giả cho test hợp đồng.')
) AS fixture(order_index, title, description)
WHERE course.slug = 'contract-test-website-orders'
  AND version.version_code = 'contract-test-v1'
  AND version.status = 'draft'
ON CONFLICT (curriculum_version_id, order_index) DO NOTHING;

UPDATE lop_hoc.curriculum_versions AS version
SET status = 'published'
FROM lop_hoc.courses AS course
WHERE version.course_id = course.id
  AND course.slug = 'contract-test-website-orders'
  AND version.version_code = 'contract-test-v1'
  AND version.status = 'draft';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM lop_hoc.curriculum_versions AS version
    JOIN lop_hoc.courses AS course ON course.id = version.course_id
    WHERE course.slug = 'contract-test-website-orders'
      AND version.version_code = 'contract-test-v1'
      AND version.status = 'published'
  ) THEN
    RAISE EXCEPTION 'Curriculum version contract-test-v1 must be published';
  END IF;
END
$$;

INSERT INTO lop_hoc.cohorts (
  course_id,
  curriculum_version_id,
  code,
  title,
  capacity,
  start_date,
  end_date,
  timezone,
  status,
  delivery_mode
)
SELECT
  course.id,
  version.id,
  'CB-TEST',
  'Lớp Cơ Bản giả cho test hợp đồng',
  100,
  CURRENT_DATE + 7,
  CURRENT_DATE + 28,
  'Asia/Ho_Chi_Minh',
  'enrollment_open',
  'live'
FROM lop_hoc.courses AS course
JOIN lop_hoc.curriculum_versions AS version ON version.course_id = course.id
WHERE course.slug = 'contract-test-website-orders'
  AND version.version_code = 'contract-test-v1'
ON CONFLICT (code) DO UPDATE
SET title = EXCLUDED.title,
    capacity = EXCLUDED.capacity,
    start_date = EXCLUDED.start_date,
    end_date = EXCLUDED.end_date,
    timezone = EXCLUDED.timezone,
    status = EXCLUDED.status,
    delivery_mode = EXCLUDED.delivery_mode;

INSERT INTO lop_hoc.cohort_sessions (
  cohort_id,
  lesson_id,
  session_date,
  duration_minutes,
  calendar_event_uid,
  release_policy,
  status
)
SELECT
  cohort.id,
  lesson.id,
  NOW() + INTERVAL '7 days' + (lesson.order_index - 1) * INTERVAL '7 days',
  120,
  format('contract-test-cb-test-%s', lesson.order_index),
  'scheduled',
  'scheduled'
FROM lop_hoc.cohorts AS cohort
JOIN lop_hoc.curriculum_versions AS version ON version.id = cohort.curriculum_version_id
JOIN lop_hoc.lessons AS lesson ON lesson.curriculum_version_id = version.id
WHERE cohort.code = 'CB-TEST'
  AND lesson.order_index BETWEEN 1 AND 3
ON CONFLICT (cohort_id, lesson_id) DO NOTHING;

COMMIT;
SQL

pnpm --filter @hnca/api build
if [[ ! -f apps/api/dist/main.js ]]; then
  pnpm --filter @hnca/api exec tsc -p tsconfig.build.json --incremental false
fi
if [[ ! -f apps/api/dist/main.js ]]; then
  printf 'API build không tạo apps/api/dist/main.js.\n' >&2
  exit 1
fi

if curl --fail --silent --show-error --max-time 1 "http://localhost:${port}/health/ready" >/dev/null 2>&1; then
  printf 'API local đã sẵn sàng: http://localhost:%s/v1/integrations/website/orders\n' "$port"
  printf 'Secret test: %s\n' "$secret_file"
  exit 0
fi

env -i \
  PATH="$PATH" \
  HOME="$HOME" \
  USER="${USER:-panda}" \
  NODE_ENV=development \
  PORT="$port" \
  TRUST_PROXY_HOPS=0 \
  DATABASE_URL="$database_url" \
  PGPASSWORD="${PGPASSWORD:-}" \
  BETTER_AUTH_SECRET="$better_auth_secret" \
  BETTER_AUTH_URL="http://localhost:${port}" \
  GOOGLE_CLIENT_ID='local-contract-test-google-client-id' \
  GOOGLE_CLIENT_SECRET="$google_client_secret" \
  BOT_SERVICE_SECRET="$bot_service_secret" \
  ZALO_BOT_SERVICE_SECRET="$zalo_bot_service_secret" \
  R2_ACCESS_KEY_ID='local-contract-test-r2-key' \
  R2_SECRET_ACCESS_KEY="$r2_secret_access_key" \
  R2_ENDPOINT='https://local-contract-test.invalid' \
  R2_BUCKET_NAME='hnca-contract-test' \
  GEMINI_API_KEY="$gemini_api_key" \
  QDRANT_URL='http://127.0.0.1:6333' \
  ZALO_UNLINK_TOKEN_SECRET="$zalo_unlink_token_secret" \
  HNCA_WEB_BASE_URL="http://localhost:${port}" \
  WEBSITE_WEBHOOK_SECRET="$secret" \
  pnpm --filter @hnca/api start >"$api_log" 2>&1 &
api_pid=$!

for _ in $(seq 1 120); do
  if curl --fail --silent --show-error --max-time 1 "http://localhost:${port}/health/ready" >/dev/null; then
    printf 'API local đang chạy: http://localhost:%s/v1/integrations/website/orders\n' "$port"
    printf 'Secret test: %s\n' "$secret_file"
    printf 'Log API: %s\n' "$api_log"
    printf 'Nhấn Ctrl-C để dừng API.\n'
    wait "$api_pid"
    exit $?
  fi

  if ! kill -0 "$api_pid" 2>/dev/null; then
    printf 'API không khởi động được. Log: %s\n' "$api_log" >&2
    cat "$api_log" >&2
    exit 1
  fi
  sleep 0.25
done

printf 'API không sẵn sàng sau 30 giây. Log: %s\n' "$api_log" >&2
exit 1
