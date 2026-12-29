-- =============================================================================
-- HNCA — Migration 084: nới auth.account.issuer, nhận diện tài khoản theo (providerId, accountId)
-- =============================================================================
-- Better Auth từ 1.7.3 không ghi cột `issuer` và tìm tài khoản theo `("providerId", "accountId")`. Cột bắt buộc mà nó
-- không ghi làm mọi request auth lỗi `SCHEMA_MISMATCH`. Hướng dẫn gốc:
-- https://www.better-auth.com/docs/guides/1-7-upgrade-guide
--
--   * `issuer` cho phép NULL. Giữ cột và giá trị đang có: bản 1.7.2 vẫn đọc/ghi được trong lúc chuyển và khi phải lùi.
--   * UNIQUE `("providerId", "accountId")`: Better Auth từ chối đăng nhập khi khoá này khớp nhiều hơn một dòng, mà nó không
--     tự khai unique. Hai lượt đăng nhập đầu tiên chạy đồng thời không được tạo hai dòng. Bảng đang có cặp trùng thì câu
--     CREATE UNIQUE INDEX dừng cả migration, không đổi gì.
--   * Bỏ UNIQUE `("issuer", "accountId")` của 013.
--
-- Lùi api về 1.7.2 sau khi bản mới đã ghi dòng: 1.7.2 tìm theo `issuer`, nên phải điền trước:
--   UPDATE auth."account" SET "issuer" = 'https://accounts.google.com' WHERE "issuer" IS NULL AND "providerId" = 'google';
--
-- Chạy trên PROD TRƯỚC khi deploy api dùng Better Auth >= 1.7.3.
-- Idempotent: db/run-migrations.mjs replay TẤT CẢ file .sql mỗi lần chạy. 013 dựng lại index cũ, file này bỏ lại;
-- 013 không đụng NOT NULL khi cột đã có.
-- =============================================================================

BEGIN;

ALTER TABLE auth."account" ALTER COLUMN "issuer" DROP NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "account_providerId_accountId_uq" ON auth."account"("providerId", "accountId");
DROP INDEX IF EXISTS auth."account_issuer_accountId_uq";

COMMENT ON COLUMN auth."account"."issuer" IS
  'Better Auth 1.7.0–1.7.2 ghi cột này; từ 1.7.3 không đọc, không ghi (dòng mới NULL). Khoá nhận diện là ("providerId", "accountId").';

COMMIT;
