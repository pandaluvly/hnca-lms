-- =============================================================================
-- HNCA — Migration 010: audit_logs — immutability (§7.6 SPEC-security, "Lô 3c-bis")
-- =============================================================================
-- Nguồn sự thật : .ai/PLAN-audit-trail-phase3c-bis.md (8 vòng review độc lập, v8 PASS,
--                 job `5e10aefeff74`) — Panda chốt §2.1 (chiến lược grant "Cách A") 2026-08-28.
-- Bối cảnh      :
--   §7.6 đề xuất gốc (2026-08-24) bị BLOCKED vì `hnca_worker_user` chưa tồn tại thật lúc đó.
--   Blocker đã hết: role được Panda tạo tay trên production 2026-08-27 (`.ai/INFRA-vps.md` §1).
--   Migration này REVOKE quyền ghi trên `audit_logs` cho `hnca_worker_user` (đã tồn tại) và
--   `hnca_api_user` (sẽ tạo tay sau, theo runbook PLAN §2.3 — không qua migration, xem lý do
--   dưới), cộng 2 trigger chặn UPDATE/DELETE/TRUNCATE trên chính bảng.
--
--   SỬA so với đề xuất gốc §7.6: bản gốc chỉ "REVOKE UPDATE, DELETE... worker chỉ cần INSERT"
--   — giả định worker tự ghi audit_logs. Sai: `AuditWriterService` (ghi audit_logs thật) chạy
--   trong `apps/api`, không phải `apps/worker`. Grep `apps/worker/src` xác nhận 0 tham chiếu
--   audit_logs. Worker không cần bất kỳ quyền ghi nào trên bảng này — REVOKE cả INSERT.
--
--   Phát hiện quan trọng nhất (PLAN §0.2, §0.9): Postgres superuser bypass ACL/RLS nhưng
--   KHÔNG bypass trigger — một trigger đúng cách chặn UPDATE/DELETE/TRUNCATE cho MỌI kết nối,
--   kể cả `postgres`. Nhưng `postgres` cũng là OWNER của `audit_logs` (tạo ở migration 001) nên
--   có thể tự `ALTER TABLE ... DISABLE TRIGGER`/`DROP TRIGGER` trước khi mutate — vì vậy migration
--   này (Pha A) chỉ chống mutation VÔ Ý (app bug), CHƯA đóng hẳn §7.6 (threat model credential
--   `hnca-api` bị compromise) cho tới khi Pha B xong (đổi DATABASE_URL của `hnca-api` sang
--   `hnca_api_user`, không phải owner/superuser — xem PLAN §2.5).
--
-- Vì sao KHÔNG CREATE ROLE trong migration này (PLAN §0.4): `db/run-migrations.mjs` dùng
--   driver `pg` (node), không phải `psql`, nên `\password` (meta-command psql) không chạy
--   được qua đường này; hardcode password plaintext vào file .sql thì password nằm trong git
--   history vĩnh viễn. Role LUÔN tạo tay ngoài migration (đúng tiền lệ `hnca_worker_user`,
--   xem `.ai/INFRA-vps.md` §1) — migration này CHỈ có GRANT/REVOKE/trigger, có guard
--   `IF EXISTS (SELECT FROM pg_roles ...)` để an toàn dù role có tồn tại ở môi trường này hay
--   không (production đã có `hnca_worker_user`, CHƯA có `hnca_api_user` cho tới khi runbook
--   PLAN §2.3 chạy tay — migration này vẫn áp dụng được ngay bây giờ mà không lỗi).
--
-- Idempotent CÓ CHỦ ĐÍCH (khác quy ước "chạy đúng 1 lần" của 001-009 — xem PLAN §2.2): role có
--   thể tồn tại ở môi trường này nhưng chưa tồn tại ở môi trường khác (production vs CI vs máy
--   khác), và bất kỳ lần nào sau này có ai chạy lại GRANT ALL PRIVILEGES rộng trên schema
--   `he_thong` cho 1 trong 2 role (vd để cấp quyền cho bảng mới) sẽ ÂM THẦM CẤP LẠI toàn bộ
--   quyền migration này REVOKE — BẮT BUỘC CHẠY LẠI MIGRATION NÀY ngay sau bất kỳ lần GRANT ALL
--   nào (TABLES hoặc SEQUENCES, cho role nào cũng vậy). An toàn để chạy lại nhiều lần.
--
-- Áp dụng lên production: KHÔNG dùng `node db/run-migrations.mjs` (replay non-idempotent
--   001-009, lỗi ngay ở CREATE TABLE đã tồn tại) — dùng trực tiếp:
--     psql -v ON_ERROR_STOP=1 "$ADMIN_DATABASE_URL" -f db/migrations/010_audit_logs_immutability.sql
--   ($ADMIN_DATABASE_URL = connection owner/superuser `postgres`, KHÔNG PHẢI DATABASE_URL
--   runtime của hnca-api — sau Pha B, DATABASE_URL của hnca-api là hnca_api_user, role không sở
--   hữu schema he_thong nên không tự CREATE OR REPLACE FUNCTION/DROP TRIGGER được).
--
-- Phụ thuộc     : 001 (he_thong.audit_logs), role hnca_worker_user (đã tạo tay 2026-08-27),
--                 role hnca_api_user (tạo tay theo runbook PLAN §2.3, có thể SAU migration này).
-- Rủi ro        : 🔴 theo RULES §E8 (quyền Postgres production) — REVOKE quyền ghi + 2 trigger
--                 trên 1 bảng, KHÔNG đổi cột/kiểu dữ liệu/index/quyền role khác ngoài audit_logs.
--                 `REVOKE ALL ON audit_logs FROM PUBLIC` (dòng đầu BEGIN) về lý thuyết cũng gỡ
--                 SELECT của PUBLIC — nhưng PUBLIC chưa từng được GRANT SELECT trên bảng này
--                 (không role nào kết nối app bằng PUBLIC), nên đây là no-op trên thực tế, không
--                 phải một thay đổi hành vi SELECT thật.
-- Giới hạn thật (không overclaim — PLAN §2.2 "Giới hạn thật"): trigger chặn được MỌI kết nối
--   KHÔNG PHẢI owner bảng. KHÔNG chặn được owner (`postgres`) chủ động DISABLE/DROP TRIGGER
--   trước khi mutate — đây là giới hạn cố hữu của mọi hệ thống permission, không phải bug.
--   `LOCK TABLE` vẫn khả thi với role có SELECT (DoS tạm thời) — ngoài phạm vi §7.6
--   (immutability dữ liệu, không phải availability), chấp nhận là rủi ro residual.
-- =============================================================================

BEGIN;

-- Đóng cho PUBLIC trước — REVOKE theo role không gỡ được quyền đã cấp cho PUBLIC.
REVOKE ALL ON he_thong.audit_logs FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    EXECUTE 'GRANT INSERT ON he_thong.audit_logs TO hnca_api_user';
    -- GRANT ALL PRIVILEGES (runbook PLAN §2.3) còn cấp quyền TRIGGER và REFERENCES trên
    -- audit_logs. Quyền TRIGGER cho phép role tự CREATE TRIGGER lên chính audit_logs — vd 1
    -- trigger BEFORE INSERT RETURN NULL để "nuốt câm" audit mới, né hoàn toàn REVOKE
    -- UPDATE/DELETE/TRUNCATE (không sửa/xoá dòng cũ, chỉ chặn dòng mới) — nguy hiểm hơn cả
    -- UPDATE/DELETE vì khó phát hiện. Phải REVOKE cả TRIGGER, REFERENCES — không chỉ 3 quyền DML.
    EXECUTE 'REVOKE UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES ON he_thong.audit_logs FROM hnca_api_user';
  ELSE
    -- Không silent-skip: role này thường CHƯA tồn tại lúc Pha A chạy lần đầu trên production
    -- (tạo tay sau, theo runbook PLAN §2.3) — NOTICE để người chạy `psql -f` thấy rõ, tránh
    -- tưởng nhầm là đã áp dụng REVOKE cho hnca_api_user.
    RAISE NOTICE 'Migration 010: role hnca_api_user chưa tồn tại — bỏ qua GRANT/REVOKE cho role này (bình thường ở Pha A, sẽ có hiệu lực sau khi tạo role + chạy lại migration này theo PLAN §2.3).';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_worker_user') THEN
    -- Worker không ghi audit_logs dưới bất kỳ hình thức nào (xem header) — revoke cả INSERT,
    -- khác đề xuất gốc §7.6 (chỉ revoke UPDATE/DELETE, giữ INSERT) vì giả định gốc sai.
    EXECUTE 'REVOKE INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES ON he_thong.audit_logs FROM hnca_worker_user';
  ELSE
    RAISE NOTICE 'Migration 010: role hnca_worker_user chưa tồn tại — bỏ qua REVOKE cho role này (không mong đợi trên production, role này đã tạo tay 2026-08-27 — kiểm tra lại nếu thấy NOTICE này ở đó).';
  END IF;
END $$;

-- Trigger chặn UPDATE/DELETE theo dòng — fire cho MỌI role kết nối thực hiện UPDATE/DELETE bình
-- thường, kể cả superuser. KHÔNG chặn được owner bảng (hiện là `postgres`) nếu chủ động
-- `ALTER TABLE ... DISABLE TRIGGER`/`DROP TRIGGER` trước — đây là lý do Pha B (PLAN §2.5) bắt
-- buộc, migration này (Pha A) một mình KHÔNG đóng hẳn được §7.6.
CREATE OR REPLACE FUNCTION he_thong.reject_audit_logs_row_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'he_thong.audit_logs is append-only — % on a row is not permitted', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_logs_immutable_row ON he_thong.audit_logs;
CREATE TRIGGER trg_audit_logs_immutable_row
  BEFORE UPDATE OR DELETE ON he_thong.audit_logs
  FOR EACH ROW EXECUTE FUNCTION he_thong.reject_audit_logs_row_mutation();
ALTER TABLE he_thong.audit_logs ENABLE ALWAYS TRIGGER trg_audit_logs_immutable_row;

-- Trigger chặn TRUNCATE — cấp statement, event riêng, row trigger ở trên KHÔNG bắt được.
CREATE OR REPLACE FUNCTION he_thong.reject_audit_logs_truncate()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'he_thong.audit_logs is append-only — TRUNCATE is not permitted';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_logs_immutable_truncate ON he_thong.audit_logs;
CREATE TRIGGER trg_audit_logs_immutable_truncate
  BEFORE TRUNCATE ON he_thong.audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION he_thong.reject_audit_logs_truncate();
ALTER TABLE he_thong.audit_logs ENABLE ALWAYS TRIGGER trg_audit_logs_immutable_truncate;

-- Sequence riêng của cột id — cột thật là `BIGINT GENERATED ALWAYS AS IDENTITY`
-- (migration 001 dòng 95), KHÔNG phải SERIAL kiểu Prisma autoincrement — không đoán tên
-- sequence, dùng `pg_get_serial_sequence()` (đúng cho cả SERIAL lẫn IDENTITY) để tự tra tên
-- thật. GRANT ALL ON ALL SEQUENCES (runbook PLAN §2.3, CI §2.4) cấp UPDATE (setval) cho role —
-- setval() cho phép ép lại giá trị sequence, gây duplicate-key khi INSERT thật, một dạng
-- chặn-câm audit khác né được REVOKE ở trên. Áp dụng cho CẢ HAI role.
DO $$
DECLARE
  seq_name text := pg_get_serial_sequence('he_thong.audit_logs', 'id');
BEGIN
  IF seq_name IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
      EXECUTE format('REVOKE UPDATE ON %s FROM hnca_api_user', seq_name);
    ELSE
      RAISE NOTICE 'Migration 010: role hnca_api_user chưa tồn tại — bỏ qua REVOKE sequence cho role này.';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_worker_user') THEN
      EXECUTE format('REVOKE UPDATE ON %s FROM hnca_worker_user', seq_name);
    ELSE
      RAISE NOTICE 'Migration 010: role hnca_worker_user chưa tồn tại — bỏ qua REVOKE sequence cho role này.';
    END IF;
  END IF;
END $$;

COMMIT;
