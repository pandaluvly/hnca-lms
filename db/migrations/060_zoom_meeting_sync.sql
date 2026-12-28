-- =============================================================================
-- HNCA — Migration 060: trạng thái đồng bộ meeting Zoom của buổi học
-- =============================================================================
-- Job `zoom_meeting_sync` của worker so `calendar_sequence` (api tăng mỗi lần dời buổi) với
-- `zoom_synced_sequence` (bản đã đẩy lên Zoom) để biết buổi nào cần tạo hoặc cập nhật meeting.
--
--   * `zoom_synced_sequence`: NULL = job chưa tạo meeting cho buổi này (meeting nhập tay không bị job
--     đụng). Có giá trị ⇒ `calendar_sequence` của buổi tại lúc job gửi giờ lên Zoom. Có giá trị chỉ khi
--     buổi có `meeting_id`.
--   * `zoom_sync_attempts`: số lần lỗi liên tiếp kể từ lần đồng bộ thành công cuối; về 0 khi thành công.
--   * `zoom_sync_next_at`: chưa tới giờ này job không thử lại buổi.
--   * `zoom_sync_last_error_code`: mã ngắn do code đặt (enum + số), không bao giờ là chữ của Zoom.
--
-- Idempotent: chạy lại an toàn (runner chạy lại mọi file mỗi lần). Quyền ghi của `hnca_worker_user`
-- trên `cohort_sessions` đã khai ở `db/grants/hnca_worker_user.sql`; `hnca_api_user` giữ quyền sẵn có.
-- =============================================================================

BEGIN;

ALTER TABLE lop_hoc.cohort_sessions
  ADD COLUMN IF NOT EXISTS zoom_synced_sequence INT,
  ADD COLUMN IF NOT EXISTS zoom_sync_attempts INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS zoom_sync_next_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS zoom_sync_last_error_code TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'lop_hoc.cohort_sessions'::regclass AND conname = 'chk_cohort_sessions_zoom_sync_attempts'
  ) THEN
    ALTER TABLE lop_hoc.cohort_sessions
      ADD CONSTRAINT chk_cohort_sessions_zoom_sync_attempts CHECK (zoom_sync_attempts >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'lop_hoc.cohort_sessions'::regclass AND conname = 'chk_cohort_sessions_zoom_synced_sequence'
  ) THEN
    ALTER TABLE lop_hoc.cohort_sessions
      ADD CONSTRAINT chk_cohort_sessions_zoom_synced_sequence
      CHECK (zoom_synced_sequence IS NULL OR (zoom_synced_sequence >= 0 AND meeting_id IS NOT NULL));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'lop_hoc.cohort_sessions'::regclass AND conname = 'chk_cohort_sessions_zoom_sync_error_code'
  ) THEN
    ALTER TABLE lop_hoc.cohort_sessions
      ADD CONSTRAINT chk_cohort_sessions_zoom_sync_error_code
      CHECK (zoom_sync_last_error_code IS NULL OR zoom_sync_last_error_code ~ '^[A-Za-z0-9_.:-]{1,64}$');
  END IF;
END
$$;

COMMENT ON COLUMN lop_hoc.cohort_sessions.zoom_synced_sequence IS
  'calendar_sequence tại lúc job Zoom đẩy giờ buổi lên meeting. NULL: job chưa tạo meeting cho buổi (meeting nhập tay không bị job đụng).';
COMMENT ON COLUMN lop_hoc.cohort_sessions.zoom_sync_attempts IS
  'Số lần đồng bộ Zoom lỗi liên tiếp; về 0 khi thành công.';
COMMENT ON COLUMN lop_hoc.cohort_sessions.zoom_sync_next_at IS
  'Job Zoom chưa thử lại buổi này trước thời điểm này (backoff theo lỗi).';
COMMENT ON COLUMN lop_hoc.cohort_sessions.zoom_sync_last_error_code IS
  'Mã lỗi ngắn của lần đồng bộ Zoom gần nhất (enum + số, không có chữ tự do của Zoom).';

COMMIT;
