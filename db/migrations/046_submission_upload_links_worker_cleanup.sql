-- =============================================================================
-- HNCA — Migration 046: worker dọn `lop_hoc.submission_upload_links`
-- =============================================================================
-- Job `submission_upload_link_cleanup` của hnca-worker
-- (`apps/worker/src/modules/submission/submission-upload-link-cleanup.repository.ts`) mỗi giờ xoá
-- link đã hết hạn hoặc đã dùng quá 24 giờ. Bảng chỉ giữ băm token; job không đụng bảng nào khác.
--
-- Quyền `hnca_worker_user` trên bảng này: SELECT THEO CỘT `id`, `expires_at`, `used_at` (điều kiện WHERE của câu DELETE
-- và `id` để xoá đúng dòng; không đọc `token_hash`) + DELETE. Không INSERT/UPDATE/TRUNCATE. Cùng danh sách với
-- `db/grants/hnca_worker_user.sql`. `hnca_api_user` giữ nguyên như 043 (không DELETE).
--
-- Idempotent : db/run-migrations.mjs replay TẤT CẢ file .sql mỗi lần chạy, không có ledger.
-- =============================================================================

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_worker_user') THEN
    -- REVOKE mức bảng trước: chạy lại sau file grants không được nới SELECT về mức bảng, và gỡ quyền mức bảng đang có.
    REVOKE ALL ON lop_hoc.submission_upload_links FROM hnca_worker_user;
    GRANT SELECT (id, expires_at, used_at) ON lop_hoc.submission_upload_links TO hnca_worker_user;
    GRANT DELETE ON lop_hoc.submission_upload_links TO hnca_worker_user;
  ELSE
    RAISE NOTICE 'Migration 046: role hnca_worker_user chưa tồn tại — chạy lại GRANT sau khi tạo role.';
  END IF;
END $$;

COMMIT;
