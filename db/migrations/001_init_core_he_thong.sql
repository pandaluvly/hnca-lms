-- =============================================================================
-- HNCA — Migration 001: Core Identity, Roles & Audit (schema `he_thong`)
-- =============================================================================
-- Nguồn sự thật : SPEC-web.md v4.8 §3.1
-- Thẩm quyền    : SPEC-cross-core-bot.md v3.3 §2 (Ownership Matrix)
-- Owner service : hnca-api
-- Idempotent    : KHÔNG. Migration chỉ chạy đúng một lần trên database sạch.
--                 Rollback = drop database, không có DOWN migration.
-- =============================================================================
-- LƯU Ý CHO CODING AGENT:
--   File này là PHYSICAL TRUTH. Prisma schema phải sinh ra từ đây (`prisma db pull`),
--   không phải ngược lại. Nếu Prisma model có cột không tồn tại ở đây → BUG ở Prisma.
--   Tuyệt đối không ALTER TABLE ngoài 7 file migration canonical.
-- =============================================================================

BEGIN;

-- Extension bắt buộc: gen_random_uuid() dùng ở 006/007 cho lease_token & idempotency.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- -----------------------------------------------------------------------------
-- Schemas (tạo một lần tại migration đầu tiên)
-- -----------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS he_thong;   -- Hệ thống: identity, outbox, notifications, telegram
CREATE SCHEMA IF NOT EXISTS lop_hoc;    -- Lớp học: curriculum, cohorts, enrollments, submissions
CREATE SCHEMA IF NOT EXISTS dang_ky;    -- Đăng ký: orders, payments, refunds, credits
CREATE SCHEMA IF NOT EXISTS ho_tro;     -- Hỗ trợ: escalation tickets & messages

COMMENT ON SCHEMA he_thong IS 'Identity, RBAC, audit, outbox, notifications, Telegram plumbing. Owner: hnca-api.';
COMMENT ON SCHEMA lop_hoc  IS 'Curriculum, cohorts, enrollments, submissions, forms. Owner: hnca-api.';
COMMENT ON SCHEMA dang_ky  IS 'Commercial: orders, payments ledger, allocations, refunds. Owner: hnca-api + hnca-worker.';
COMMENT ON SCHEMA ho_tro   IS 'Closed-loop escalation support. Owner: hnca-api.';

-- -----------------------------------------------------------------------------
-- 1. Tài khoản người dùng tập trung (case-insensitive email)
-- -----------------------------------------------------------------------------
CREATE TABLE he_thong.nguoi_dung (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  auth_user_id        TEXT UNIQUE,               -- NULL khi user được tạo qua Payment; gắn khi Account Claim
  email               TEXT NOT NULL,
  ho_ten              TEXT NOT NULL,
  avatar_url          TEXT,
  sdt                 TEXT,
  is_active           BOOLEAN NOT NULL DEFAULT TRUE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Expression index: chống trùng email khác hoa/thường/khoảng trắng.
-- API BẮT BUỘC lookup bằng `WHERE lower(trim(email)) = lower(trim($1))` để trúng index này.
-- Prisma không diễn tả được expression index -> phải giữ ở SQL (DB-07).
CREATE UNIQUE INDEX uq_users_email_normalized
  ON he_thong.nguoi_dung (lower(trim(email)));

COMMENT ON COLUMN he_thong.nguoi_dung.auth_user_id IS
  'ID từ Better Auth. NULL = user tạo từ luồng thanh toán, chưa claim tài khoản.';

-- -----------------------------------------------------------------------------
-- 2. RBAC
-- -----------------------------------------------------------------------------
CREATE TABLE he_thong.user_roles (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id             BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id) ON DELETE CASCADE,
  role                TEXT NOT NULL CHECK (role IN (
                        'student', 'trainer', 'mentor',
                        'academic_admin', 'finance_admin', 'super_admin'
                      )),
  granted_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(user_id, role)
);

CREATE INDEX idx_user_roles_user_id ON he_thong.user_roles(user_id);

-- -----------------------------------------------------------------------------
-- 3. Liên kết tài khoản Telegram (1-1 với user)
-- -----------------------------------------------------------------------------
CREATE TABLE he_thong.telegram_accounts (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- CONTRA-02 (đóng ở v4.8): UNIQUE(user_id) khoá cứng invariant 1-1 của cross-core §2.
  -- Thiếu ràng buộc này, một user link được nhiều Telegram account
  -- -> resolveBotActorContext trả về nhiều danh tính -> lỗ hổng mạo danh.
  user_id             BIGINT NOT NULL UNIQUE REFERENCES he_thong.nguoi_dung(id) ON DELETE CASCADE,
  telegram_user_id    BIGINT NOT NULL UNIQUE,
  telegram_username   TEXT,
  linked_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Lookup nóng nhất của hệ thống: mọi request Bot Class C đều đi qua đây.
CREATE INDEX idx_telegram_accounts_tg_user ON he_thong.telegram_accounts(telegram_user_id);

-- -----------------------------------------------------------------------------
-- 4. Audit log bất biến (append-only)
-- -----------------------------------------------------------------------------
CREATE TABLE he_thong.audit_logs (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id            BIGINT REFERENCES he_thong.nguoi_dung(id),
  action              TEXT NOT NULL,
  resource_type       TEXT NOT NULL,
  resource_id         BIGINT NOT NULL,
  before_state        JSONB,
  after_state         JSONB,
  reason              TEXT,
  ip_address          TEXT,
  user_agent          TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_audit_logs_resource ON he_thong.audit_logs(resource_type, resource_id, created_at DESC);
CREATE INDEX idx_audit_logs_actor    ON he_thong.audit_logs(actor_id, created_at DESC);

COMMENT ON TABLE he_thong.audit_logs IS
  'Append-only. KHÔNG UPDATE, KHÔNG DELETE. Zero Sensitive Data Invariant: before/after_state phải được redact trước khi ghi.';

COMMIT;
