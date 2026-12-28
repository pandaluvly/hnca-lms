-- =============================================================================
-- HNCA — Migration 013: schema `auth` — 4 bảng của Better Auth
-- =============================================================================
-- Nguồn sự thật : .ai/DR-auth-google-bootstrap.md (D1 Google-only, Panda duyệt 2026-09-03)
--                 .ai/PLAN-auth-google-oauth.md   (Q3 schema riêng, Q3b pg adapter)
--
-- Vì sao schema `auth` RIÊNG, không nhét vào `he_thong`:
--   `apps/api/src/modules/auth/session-verifier.port.ts` (viết từ Phase 1) hứa rõ:
--   Better Auth "tự quản lý schema của nó" và "KHÔNG nằm trong 66 bảng canonical".
--   Để 4 bảng này trong `he_thong` là phá bất biến đó — đếm bảng nghiệp vụ sẽ ra 70,
--   và người sau phải tự đoán 4 bảng lạ từ đâu ra.
--
-- Vì sao KHÔNG có FK sang he_thong.nguoi_dung — CỐ Ý, không phải bỏ sót:
--   Better Auth sở hữu DANH TÍNH (ai đăng nhập được), `nguoi_dung` sở hữu NGHIỆP VỤ
--   (ai là học viên lớp nào). Nối bằng `nguoi_dung.auth_user_id = auth."user".id`,
--   gắn ở tầng ứng dụng bởi `UsersService.claimUserAccount` (Account Claim).
--   Thêm FK cấp DB sẽ:
--     - buộc thứ tự tạo row (Better Auth phải chạy trước mọi INSERT nguoi_dung),
--       mà luồng thật là NGƯỢC LẠI: nguoi_dung tạo trước khi khách từng đăng nhập
--       (`auth_user_id = NULL`, xem comment migration 001) — DR D2;
--     - buộc mọi thao tác xoá/khôi phục phải điều phối qua 2 chủ sở hữu schema.
--
-- Hình dạng DDL: KHÔNG tự soạn. Sinh bằng `@better-auth/cli generate` chạy thật
--   trên Postgres 16 tạm (2026-09-03) với đúng `auth.config.ts` của dự án, rồi
--   chép sang đây và bổ sung tính idempotent + schema qualifier.
--   Đổi cấu hình Better Auth (thêm plugin, bật emailAndPassword...) ⇒ PHẢI sinh
--   lại và so, không sửa tay theo trí nhớ.
--
-- ⚠️ Tên bảng/cột giữ NGUYÊN VĂN kể cả `"user"` (từ khoá SQL) và camelCase —
--   Better Auth sinh câu lệnh Kysely bám đúng các định danh này. Đổi tên = hỏng.
--   Mọi tham chiếu phải trong ngoặc kép.
--
-- Idempotent : db/run-migrations.mjs replay TẤT CẢ file .sql mỗi lần chạy, không
--              có ledger ⇒ file này phải chạy lại được mà không vỡ.
-- =============================================================================

BEGIN;

CREATE SCHEMA IF NOT EXISTS auth;

COMMENT ON SCHEMA auth IS
  'Sở hữu bởi Better Auth (credentials/OAuth/session). KHÔNG thuộc 66 bảng nghiệp vụ '
  'canonical. Nối sang he_thong.nguoi_dung qua auth_user_id ở tầng ứng dụng, không FK.';

CREATE TABLE IF NOT EXISTS auth."user" (
  "id"            TEXT NOT NULL PRIMARY KEY,
  "name"          TEXT NOT NULL,
  "email"         TEXT NOT NULL UNIQUE,
  "emailVerified" BOOLEAN NOT NULL,
  "image"         TEXT,
  "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"     TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS auth."session" (
  "id"        TEXT NOT NULL PRIMARY KEY,
  "expiresAt" TIMESTAMPTZ NOT NULL,
  "token"     TEXT NOT NULL UNIQUE,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ NOT NULL,
  "ipAddress" TEXT,
  "userAgent" TEXT,
  "userId"    TEXT NOT NULL REFERENCES auth."user"("id") ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS auth."account" (
  "id"                    TEXT NOT NULL PRIMARY KEY,
  "accountId"             TEXT NOT NULL,
  "providerId"            TEXT NOT NULL,
  -- BẮT BUỘC với better-auth >= 1.7 (kiểm bằng `getAuthTables()` của chính bản
  -- 1.7.2 đang cài, 2026-09-04: field `issuer`, required=true, không default).
  -- Sự cố production 2026-09-04. Luồng thật, đọc từ chính dist đang cài:
  -- `link-account.mjs:20` gọi `internalAdapter.findAccountOwnerByKey({issuer, accountId})`
  -- NGAY ĐẦU callback, TRƯỚC mọi transaction; `internal-adapter.mjs:543` build query
  -- `findOne` lọc theo `field: "issuer"`. Thiếu cột ⇒ query lỗi ⇒ `.catch` ở
  -- `link-account.mjs:23-25` log rồi `redirectOnError(..., "internal_server_error")`.
  -- Hệ quả: 3 bảng `auth` rỗng vì chưa từng chạy tới bước tạo user — KHÔNG phải do
  -- rollback. Luồng này cũng không đi qua nhánh rethrow của `callback.mjs:242`.
  "issuer"                TEXT NOT NULL,
  "userId"                TEXT NOT NULL REFERENCES auth."user"("id") ON DELETE CASCADE,
  "accessToken"           TEXT,
  "refreshToken"          TEXT,
  "idToken"               TEXT,
  "accessTokenExpiresAt"  TIMESTAMPTZ,
  "refreshTokenExpiresAt" TIMESTAMPTZ,
  "scope"                 TEXT,
  "password"              TEXT,
  "createdAt"             TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"             TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS auth."verification" (
  "id"         TEXT NOT NULL PRIMARY KEY,
  "identifier" TEXT NOT NULL,
  "value"      TEXT NOT NULL,
  "expiresAt"  TIMESTAMPTZ NOT NULL,
  "createdAt"  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- DB đã chạy bản 013 CŨ (thiếu `issuer`) thì `CREATE TABLE IF NOT EXISTS` ở trên
-- KHÔNG sửa gì cả — phải vá bằng ALTER.
--
-- KHÔNG dùng `DEFAULT ''` để lách NOT NULL: bảng có sẵn row thì cách đó sẽ ÂM THẦM
-- backfill `issuer = ''` — một giá trị KHÔNG hợp lệ mà Better Auth không bao giờ ghi
-- (nó ghi issuer thật, vd `https://accounts.google.com`), lại còn phá unique
-- (issuer, accountId) ở dưới. Rác kiểu này không bao giờ tự lộ ra.
-- ⇒ Bảng còn row mà thiếu cột thì DỪNG HẲN, để người chạy tự backfill issuer thật
--   rồi chạy lại. Review độc lập bắt 2026-09-04.
DO $$
DECLARE n bigint;
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema='auth' AND table_name='account' AND column_name='issuer') THEN
    RETURN;
  END IF;
  EXECUTE 'SELECT count(*) FROM auth."account"' INTO n;
  IF n > 0 THEN
    RAISE EXCEPTION 'Migration 013: auth."account" có % row nhưng thiếu cột "issuer". KHÔNG tự backfill vì mọi giá trị đoán ra đều sai. Hãy thêm cột NULLABLE, điền issuer thật cho từng row (Google = https://accounts.google.com), rồi SET NOT NULL và chạy lại migration.', n;
  END IF;
  EXECUTE 'ALTER TABLE auth."account" ADD COLUMN "issuer" TEXT NOT NULL';
END
$$;

CREATE INDEX IF NOT EXISTS "session_userId_idx"            ON auth."session"("userId");
CREATE INDEX IF NOT EXISTS "account_userId_idx"            ON auth."account"("userId");
-- Better Auth 1.7.2 khai báo `indexes: ["issuer","accountId"], unique: true` cho model
-- `account` (đọc bằng `getAuthTables()` trên chính bản đang cài). Thiếu ràng buộc này
-- thì cùng một tài khoản Google có thể tạo NHIỀU dòng account — hỏng âm thầm, chỉ lộ
-- khi dữ liệu đã bẩn. Review độc lập bắt 2026-09-04.
CREATE UNIQUE INDEX IF NOT EXISTS "account_issuer_accountId_uq" ON auth."account"("issuer", "accountId");
CREATE INDEX IF NOT EXISTS "verification_identifier_idx"   ON auth."verification"("identifier");

COMMENT ON COLUMN auth."user"."email" IS
  'Email Google đã verify. Đây là KHOÁ NỐI sang he_thong.nguoi_dung.email trong '
  'Account Claim — lệch email giữa 2 bảng ⇒ học viên đăng nhập được nhưng không có '
  'lớp nào (xem DR §5 rủi ro Google-only).';

COMMENT ON COLUMN auth."account"."password" IS
  'NULL chừng nào `emailAndPassword` còn tắt (D1 chốt chỉ Google OAuth). Bật lại '
  'provider mật khẩu thì cột này sẽ có hash — đừng đọc là bất biến. '
  'Cột do Better Auth sinh, giữ nguyên để không lệch hình dạng nó mong đợi.';

-- -----------------------------------------------------------------------------
-- Quyền cho role runtime của hnca-api
-- -----------------------------------------------------------------------------
-- BẮT BUỘC, và là lỗi CHỈ LỘ TRÊN PRODUCTION nếu thiếu (review độc lập bắt
-- 2026-09-03, vòng 5):
--   Sau Pha B, `DATABASE_URL` của hnca-api là role `hnca_api_user`, KHÔNG phải
--   owner/superuser (`010_audit_logs_immutability.sql:46`). Role đó không tự
--   động có quyền trên schema mới ⇒ Better Auth sẽ ném
--   `permission denied for schema auth` ngay lần đăng nhập đầu tiên.
--   Mọi phép thử local chạy bằng `postgres` (owner) nên KHÔNG bao giờ thấy.
--
-- Better Auth cần CRUD đầy đủ trên cả 4 bảng: tạo/xoá session mỗi lần đăng
-- nhập-đăng xuất, cập nhật token OAuth, dọn `verification` hết hạn.
-- KHÔNG cần quyền sequence — mọi khoá chính là TEXT do ứng dụng sinh.
--
-- Dùng khuôn có điều kiện của migration 010: role được tạo TAY theo runbook,
-- có thể chưa tồn tại lúc chạy migration lần đầu. Không silent-skip — RAISE
-- NOTICE để người chạy thấy rõ, tránh tưởng nhầm là đã cấp quyền.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA auth TO hnca_api_user';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA auth TO hnca_api_user';
    -- Bảng Better Auth thêm sau này (bật plugin mới) tự có quyền — NHƯNG chỉ
    -- trong đúng phạm vi sau, đọc kỹ trước khi tin (review độc lập vòng 6 chỉ
    -- ra bản trước ghi rộng hơn thực tế):
    --   `ALTER DEFAULT PRIVILEGES` KHÔNG có `FOR ROLE` ⇒ chỉ áp cho bảng do
    --   CHÍNH role đang chạy câu lệnh này tạo ra. Ở đây là role chạy migration
    --   (`postgres`, xem `.ai/INFRA-vps.md:32`). Bảng do role KHÁC tạo — ví dụ
    --   ai đó chạy `@better-auth/cli migrate` bằng credential riêng — sẽ KHÔNG
    --   được phủ, và Better Auth lại `permission denied` đúng kiểu chỉ lộ trên
    --   production.
    -- ⇒ Quy ước: mọi thay đổi schema `auth` phải đi qua file migration này,
    --   chạy bằng cùng role chạy các migration khác. Thêm bảng bằng đường khác
    --   thì PHẢI chạy lại migration này sau đó.
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA auth GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO hnca_api_user';
  ELSE
    RAISE NOTICE 'Migration 013: role hnca_api_user chưa tồn tại — bỏ qua GRANT trên schema auth. PHẢI chạy lại migration này SAU khi tạo role, nếu không Better Auth sẽ permission denied trên production.';
  END IF;
END
$$;

COMMIT;
