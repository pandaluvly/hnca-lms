-- =============================================================================
-- HNCA — Migration 043: link tải file bài nộp dùng một lần (tool MCP `create_submission_upload_link`)
-- =============================================================================
-- Nguồn quyết định : .ai/DR-programs-va-mcp.md D3b · .ai/PLAN-programs-va-mcp.md Task 4
--
-- Client MCP không đẩy được byte file của học viên vào lời gọi tool, nên file đi qua trình duyệt:
-- tool cấp một link ngắn hạn tới trang `/nop-file?t=<token>`; học viên (đăng nhập bằng đúng tài
-- khoản đó) thả file, trang xin vé upload qua đường presigned R2 có sẵn.
--
-- Chỉ lưu SHA-256 của token (hex), không lưu token. Một dòng = một link:
--   * `user_id`      — người được cấp; trang chỉ nhận token từ đúng phiên của người này;
--   * `assignment_id`/`cohort_id` — bài và lớp đã qua cổng mở bài lúc cấp link;
--   * `expires_at`   — hạn dùng; `used_at` — lúc link đã đổi ra vé upload (dùng một lần).
--
-- Quyền `hnca_api_user`: SELECT, INSERT, UPDATE (đánh dấu đã dùng). Không DELETE.
--
-- Idempotent : db/run-migrations.mjs replay TẤT CẢ file .sql mỗi lần chạy, không có ledger.
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS lop_hoc.submission_upload_links (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  token_hash     TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  user_id        BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  assignment_id  BIGINT NOT NULL REFERENCES lop_hoc.assignments(id),
  cohort_id      BIGINT NOT NULL REFERENCES lop_hoc.cohorts(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at     TIMESTAMPTZ NOT NULL,
  used_at        TIMESTAMPTZ,
  CONSTRAINT chk_submission_upload_link_expiry CHECK (expires_at > created_at),
  CONSTRAINT chk_submission_upload_link_used CHECK (used_at IS NULL OR used_at >= created_at)
);

CREATE INDEX IF NOT EXISTS idx_submission_upload_links_user
  ON lop_hoc.submission_upload_links (user_id, created_at DESC);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    GRANT SELECT, INSERT, UPDATE ON lop_hoc.submission_upload_links TO hnca_api_user;
    REVOKE DELETE, TRUNCATE ON lop_hoc.submission_upload_links FROM hnca_api_user;
  ELSE
    RAISE NOTICE 'Migration 043: role hnca_api_user chưa tồn tại — chạy lại GRANT sau khi tạo role.';
  END IF;
END $$;

COMMIT;
