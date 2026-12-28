-- =============================================================================
-- HNCA — Migration 064: job chép bản ghi cloud Zoom sang R2 (`zoom-recording-copy`)
-- =============================================================================
-- Job `zoom-recording-copy` của hnca-worker (`apps/worker/src/modules/zoom-recording-copy/`) nhận dòng
-- `zoom_recording_files` đang chờ, tải file từ Zoom theo luồng, đẩy lên R2, rồi ghi kết quả.
--
--   * `next_attempt_at`  : mốc sớm nhất job được thử lại dòng `failed`. NULL ở dòng `failed` = lỗi cuối
--                          (Zoom báo bản ghi đã xoá), không bao giờ được nhận lại.
--   * `file_size`        : số byte Zoom khai cho file; sau khi đẩy, R2 phải khớp đúng số này.
--   * `recording_type`   : loại hình của file MP4 (`shared_screen_with_speaker_view`, ...), chọn bản ưu tiên.
--   * `recording_start`  : mốc bắt đầu của file theo Zoom, xếp thứ tự các phần của một buổi.
--   * `staff_alerted_at` : đã báo staff dòng này chép lỗi quá 24 giờ; mỗi file báo một lần.
--
--   Quyền `hnca_worker_user` (khai báo cùng nội dung ở `db/grants/hnca_worker_user.sql`):
--       zoom_recording_files   SELECT, INSERT, UPDATE (mười hai cột job chép ghi) -- INSERT do job áp webhook.
--     Không DELETE, không TRUNCATE: dòng chép không bao giờ bị xoá. `hnca_api_user` giữ nguyên như 058.
--
-- Idempotent: db/run-migrations.mjs replay TẤT CẢ file .sql mỗi lần chạy, không có ledger.
-- =============================================================================

BEGIN;

ALTER TABLE lop_hoc.zoom_recording_files
  ADD COLUMN IF NOT EXISTS next_attempt_at  TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS file_size        BIGINT,
  ADD COLUMN IF NOT EXISTS recording_type   TEXT,
  ADD COLUMN IF NOT EXISTS recording_start  TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS staff_alerted_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_zoom_recording_files_file_size'
  ) THEN
    ALTER TABLE lop_hoc.zoom_recording_files
      ADD CONSTRAINT chk_zoom_recording_files_file_size CHECK (file_size IS NULL OR file_size >= 0);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_zoom_recording_files_recording_type'
  ) THEN
    ALTER TABLE lop_hoc.zoom_recording_files
      ADD CONSTRAINT chk_zoom_recording_files_recording_type
      CHECK (recording_type IS NULL OR recording_type ~ '^[a-z0-9_]{1,64}$');
  END IF;
END
$$;

COMMENT ON COLUMN lop_hoc.zoom_recording_files.next_attempt_at IS
  'Mốc sớm nhất job chép được thử lại dòng failed. NULL ở dòng failed: lỗi cuối (bản ghi đã xoá), không thử lại.';
COMMENT ON COLUMN lop_hoc.zoom_recording_files.file_size IS
  'Số byte Zoom khai cho file; object R2 sau khi đẩy phải có ContentLength đúng bằng số này.';
COMMENT ON COLUMN lop_hoc.zoom_recording_files.recording_type IS
  'recording_type của Zoom (chữ thường, gạch dưới) như shared_screen_with_speaker_view; chọn bản MP4 ưu tiên của buổi.';
COMMENT ON COLUMN lop_hoc.zoom_recording_files.recording_start IS
  'recording_start của file theo Zoom; xếp thứ tự các phần khi một buổi có nhiều meeting_uuid.';
COMMENT ON COLUMN lop_hoc.zoom_recording_files.staff_alerted_at IS
  'Lúc đã báo staff dòng này chép lỗi quá 24 giờ. Không NULL ⇒ không báo lại.';

-- Dòng còn việc để job quét theo mốc thử lại.
CREATE INDEX IF NOT EXISTS idx_zoom_recording_files_next_attempt
  ON lop_hoc.zoom_recording_files (next_attempt_at)
  WHERE status IN ('pending', 'failed');

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_worker_user') THEN
    -- UPDATE chỉ trên đúng các cột job chép ghi. REVOKE mức bảng trước: gỡ cả quyền cấp rộng lần trước và mọi quyền
    -- cột cũ, để GRANT cột bên dưới là danh sách duy nhất còn lại (chạy lại bao nhiêu lần cũng ra cùng kết quả).
    REVOKE UPDATE ON lop_hoc.zoom_recording_files FROM hnca_worker_user;
    GRANT SELECT, INSERT ON lop_hoc.zoom_recording_files TO hnca_worker_user;
    GRANT UPDATE (status, r2_key, copied_at, attempts, last_error_code, first_failed_at, next_attempt_at, file_size, recording_type, recording_start, staff_alerted_at, updated_at) ON lop_hoc.zoom_recording_files TO hnca_worker_user;
  ELSE
    RAISE NOTICE 'Migration 064: role hnca_worker_user chưa tồn tại — chạy lại GRANT sau khi tạo role.';
  END IF;
END $$;

COMMIT;
