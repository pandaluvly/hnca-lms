#!/usr/bin/env bash
# Dựng cụm Postgres "giống prod": ba role ứng dụng mang bộ quyền cột mà production nhận
# (DR `.ai/DR-rao-tien-du-lieu-hoc-vien.md` mục 4). Dùng cho `PRODLIKE_DATABASE_URL`; test `db-*` khác
# KHÔNG đọc cụm này — role Postgres là đối tượng cấp CỤM, nên cụm riêng là cách duy nhất để việc
# CREATE/DROP ROLE của các test kia không đổi quyền ta đo.
#
# Dùng:  bash db/prodlike/setup.sh <DSN superuser dạng URI>      (hoặc đặt PRODLIKE_DATABASE_URL)
#   DSN phải là role `postgres`, trỏ một DB THẬT SỰ TRỐNG hoặc một DB đã mang dấu của chính script này.
#   Mật khẩu ba role lấy từ PRODLIKE_ROLE_PASSWORD, mặc định `ci-only-not-a-secret` (chỉ dùng cho CI/local).
#
# DB đã mang dấu của script này (đã dựng xong hoặc dựng dở) bị XOÁ và TẠO LẠI trước khi dựng: quyền cấp thêm
# bằng tay chỉ sống trong DB, và việc áp lại grants/migration chỉ siết được những gì chúng REVOKE — không
# trả cụm về đúng trạng thái dựng mới. DB không có dấu chỉ được dựng lần đầu khi thật sự trống: không schema nào
# ngoài `pg_*`, `information_schema`, `public`, và `public` không có quan hệ nào; ngược lại script từ chối, thoát mã 1,
# chưa ghi gì (chưa dấu, chưa role).
# Script chỉ báo sẵn sàng sau khi dựng xong VÀ ba role không mang thuộc tính hay thành viên nào ngoài LOGIN.
#
# Thứ tự (khớp cách prod nhận quyền):
#   1. Tạo ba role LOGIN TRƯỚC migration — role luôn tạo tay ngoài migration, và các khối
#      `IF EXISTS (pg_roles)` trong migration chỉ GRANT/REVOKE khi role đã có.
#   2. `node db/run-migrations.mjs` một lần trên DB mới (các migration đầu không chạy lại được). COMMENT của
#      database là dấu: `hnca-prodlike-building` suốt lúc dựng, `hnca-prodlike: ready …` chỉ khi mọi bước xong
#      (test quyền cột từ chối DB không mang dấu `hnca-prodlike:`).
#   3. Áp `db/grants/*.sql` bằng role `postgres`, theo thứ tự tên file.
#   4. Áp lại, theo số thứ tự, mọi migration có nhắc tên role (trừ các file ở `khong-ap-lai.txt`) —
#      các file grants ở bước 3 GRANT rộng nên phải có bước siết lại. Tập này là tập CHA của những gì header
#      grants và `db/migrations/README.md` đòi (xem A6).
#   Không GRANT ALL cho role nào ngoài những gì chính các file trên làm.
#
# GIẢ ĐỊNH về prod (không đo được từ đây). r86 chỉ so quyền 3 role × 18 bảng của DR mục 4 trên PROD với số đo
# của cụm này: giả định nào sai mà làm lệch 54 ô đó thì r86 thấy; phần còn lại của giả định r86 không đo.
#   A1. Prod nhận quyền bằng đúng chuỗi trên: migration lần lượt khi ship (role đã có), rồi grants file chạy tay
#       bằng `postgres`, rồi migration siết quyền chạy lại. Trạng thái đo ở đây là điểm cố định sau khi
#       MỌI migration có khối quyền đã được áp lại một lượt — prod chỉ chạy lại các migration mà header yêu
#       cầu, nên lệch ở đây = prod thiếu một lần áp lại (phạm vi lệch: A6).
#   A2. Quyền của `hnca_worker_user` đến từ `db/grants/hnca_worker_user.sql` (thu mọi quyền bảng rồi cấp lại: SELECT theo bảng, theo cột
#       ở bảng học viên, `chung_nhan`, `zoom_participant_intervals`, `payment_provider_events`, `cohort_sessions`,
#       `submission_upload_links`, `zoom_webhook_events`; quyền ghi theo bảng hoặc cột; không quyền sequence; default privileges không
#       cấp gì cho bảng/sequence mới) cộng các GRANT của migration 046 (`submission_upload_links`), 062 (`zoom_webhook_events`,
#       `zoom_recording_files`), 063, 064, 080 (`zoom_recording_rieng`), 083 (`zoom_recording_quet`). Migration 046, 057 và 062 cấp cho bảng của chúng đúng danh sách cột của file grants, nên
#       bước 4 (áp lại sau grants) không nới chúng. Không có cấu hình nào khác. Prod đã áp bản grants cũ phải áp lại bản này mới khớp.
#   A3. Các migration liệt kê ở `db/prodlike/khong-ap-lai.txt` (hiện 029, 037: ADD CONSTRAINT/CREATE TABLE
#       không IF NOT EXISTS) không áp lại được; quyền của chúng đã nằm trong grants file nên bỏ qua không mất
#       quyền. Migration mới nhắc tên role phải áp lại được hoặc vào danh sách đó —
#       `tests/invariants/db-migration-role-reapply.test.mjs` canh điều này.
#   A4. `hnca_zalobot_user` không có file grants riêng; quyền của nó chỉ đến từ migration (014, 022, 026,
#       045, 050, 051, 052, 054, 055, 063…).
#   A5. Chủ bảng là `postgres` (mọi `ALTER DEFAULT PRIVILEGES FOR ROLE postgres` trong grants file có tác dụng).
#   A6. Tập migration áp lại ở bước 4 là tập cha của tập mà header grants + `db/migrations/README.md` đòi. Trên 54 ô
#       của DR (3 role × 18 bảng) hai tập cho số đo giống hệt; chúng chỉ khác trên đối tượng ngoài DR (reviewer đo:
#       zalo_group_cohorts, zalo_outbound_messages, be_thong_tat_hoi_da_bao, zoom_transcript_jobs_id_seq) —
#       r86 không đo những đối tượng đó (`.ai/KNOWN-DEBT-rao-cung.md` mục 7).
set -euo pipefail
cd "$(dirname "$0")/../.."

DSN="${1:-${PRODLIKE_DATABASE_URL:-}}"
if [[ -z "$DSN" ]]; then
  echo "Dùng: bash db/prodlike/setup.sh <DSN superuser dạng URI>" >&2
  exit 2
fi
if [[ ! "$DSN" =~ ^postgres(ql)?:// ]]; then
  echo "❌ DSN phải ở dạng URI postgresql://… (script đổi tên DB trong URI để xoá và tạo lại DB)." >&2
  exit 2
fi
export PGOPTIONS="${PGOPTIONS:-} -c client_min_messages=warning"
PW="${PRODLIKE_ROLE_PASSWORD:-ci-only-not-a-secret}"
sql() { psql "$DSN" -X -q -v ON_ERROR_STOP=1 "$@"; }

nguoi_dung="$(sql -Atc "SELECT current_user || ':' || (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)::text")"
if [[ "$nguoi_dung" != "postgres:true" ]]; then
  echo "❌ DSN phải là role superuser tên 'postgres' (grants file khai ALTER DEFAULT PRIVILEGES FOR ROLE postgres); đang là '${nguoi_dung}'." >&2
  exit 1
fi

echo "▶ 0/4 DB mới"
ten_db="$(sql -Atc "SELECT current_database()")"
dau_cu="$(sql -Atc "SELECT coalesce(shobj_description(oid, 'pg_database'), '') FROM pg_database WHERE datname = current_database()")"
# Thật sự trống: không schema nào ngoài pg_*/information_schema/public, và public không có quan hệ nào.
khong_trong="$(sql -Atc "
  SELECT concat_ws('; ',
    (SELECT 'schema ' || string_agg(nspname, ', ' ORDER BY nspname) FROM pg_namespace
      WHERE nspname NOT LIKE 'pg\\_%' AND nspname NOT IN ('information_schema', 'public')),
    (SELECT count(*) || ' quan hệ trong public' FROM pg_class
      WHERE relnamespace = 'public'::regnamespace HAVING count(*) > 0))")"
if [[ "$dau_cu" == hnca-prodlike* ]]; then
  echo "  DB '${ten_db}' mang dấu '${dau_cu}' — xoá và tạo lại"
  db_quan_ly="postgres"
  [[ "$ten_db" == "postgres" ]] && db_quan_ly="template1"
  dsn_quan_ly="$(node -e 'const u = new URL(process.argv[1]); u.pathname = "/" + process.argv[2]; process.stdout.write(u.href)' "$DSN" "$db_quan_ly")"
  psql "$dsn_quan_ly" -X -q -v ON_ERROR_STOP=1 -v db="$ten_db" <<'SQL'
SELECT format('DROP DATABASE %I WITH (FORCE)', :'db')
\gexec
SELECT format('CREATE DATABASE %I', :'db')
\gexec
SQL
elif [[ -n "$khong_trong" ]]; then
  echo "❌ DB '${ten_db}' không trống (${khong_trong}) và không mang dấu của script này — không dựng đè, không xoá. Dùng một DB trống." >&2
  exit 1
else
  echo "  DB '${ten_db}' trống"
fi
sql -v dau="hnca-prodlike-building" <<'SQL'
SELECT format('COMMENT ON DATABASE %I IS %L', current_database(), :'dau')
\gexec
SQL

echo "▶ 1/4 tạo role (chỉ role còn thiếu)"
sql -v pw="$PW" <<'SQL'
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', r, :'pw')
FROM unnest(ARRAY['hnca_api_user', 'hnca_worker_user', 'hnca_zalobot_user']) AS r
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r)
\gexec
SQL

echo "▶ 2/4 migration"
DATABASE_URL="$DSN" node db/run-migrations.mjs

echo "▶ 3/4 db/grants/*.sql"
for f in db/grants/*.sql; do
  echo "  → $f"
  sql -f "$f"
done

echo "▶ 4/4 áp lại migration có khối quyền (trừ các file ở db/prodlike/khong-ap-lai.txt)"
if [[ ! -f db/prodlike/khong-ap-lai.txt ]]; then
  echo "❌ thiếu db/prodlike/khong-ap-lai.txt — không biết migration nào không áp lại được." >&2
  exit 1
fi
# Cùng cách đọc với tests/invariants/db-migration-role-reapply.test.mjs: bỏ \r, cắt khoảng trắng đầu/cuối dòng,
# bỏ dòng rỗng và dòng bắt đầu bằng #.
KHONG_AP_LAI="$(tr -d '\r' < db/prodlike/khong-ap-lai.txt | sed -E 's/^[[:space:]]+//; s/[[:space:]]+$//' | grep -v -E '^(#|$)' || true)"
while IFS= read -r f; do
  if grep -qxF "$(basename "$f")" <<<"$KHONG_AP_LAI"; then continue; fi
  echo "  → $f"
  sql -f "$f"
done < <(grep -l -E 'hnca_(api|worker|zalobot)_user' db/migrations/*.sql | sort)

# Role là đối tượng cấp CỤM nên sống sót qua việc xoá DB; thuộc tính hay tư cách thành viên cấp thêm bằng tay
# sẽ làm số đo khác prod mà không hiện trong DB.
echo "▶ kiểm role"
bat_thuong="$(sql -Atc "
  SELECT string_agg(rolname || ': ' || ly_do, '; ') FROM (
    SELECT r.rolname, 'thuộc tính ngoài LOGIN' AS ly_do FROM pg_roles r
     WHERE r.rolname IN ('hnca_api_user', 'hnca_worker_user', 'hnca_zalobot_user')
       AND (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls
            OR NOT r.rolcanlogin OR NOT r.rolinherit)
    UNION ALL
    SELECT r.rolname, 'có tư cách thành viên / có thành viên' FROM pg_roles r
     WHERE r.rolname IN ('hnca_api_user', 'hnca_worker_user', 'hnca_zalobot_user')
       AND EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = r.oid OR m.roleid = r.oid)
    UNION ALL
    SELECT r.rolname, 'có cấu hình riêng (ALTER ROLE … SET)' FROM pg_roles r
     WHERE r.rolname IN ('hnca_api_user', 'hnca_worker_user', 'hnca_zalobot_user')
       AND EXISTS (SELECT 1 FROM pg_db_role_setting s WHERE s.setrole = r.oid)
  ) x")"
if [[ -n "$bat_thuong" ]]; then
  echo "❌ role không ở trạng thái dựng mới — ${bat_thuong}. Xử lý (hoặc dùng cụm Postgres mới) rồi chạy lại." >&2
  exit 1
fi

sql -v dau="hnca-prodlike: ready (migrated through $(basename "$(ls db/migrations/*.sql | sort | tail -1)"))" <<'SQL'
SELECT format('COMMENT ON DATABASE %I IS %L', current_database(), :'dau')
\gexec
SQL
echo "✅ cụm giống prod sẵn sàng"
