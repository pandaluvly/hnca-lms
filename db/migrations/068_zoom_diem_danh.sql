-- =============================================================================
-- HNCA — Migration 068: Zoom T5 — job đối soát điểm danh theo Report Zoom
-- =============================================================================
-- Job `zoom_attendance` của worker gọi Report participants sau `meeting.ended` + 5 phút, thay các khoảng có mặt
-- bằng bản `report`, tính trạng thái từng ghi danh, ghi `attendance_records` (`source = 'zoom_webhook'`) và chốt
-- `cohort_sessions.attendance_status`. Lỗi thì thử lại theo backoff; sau 24 giờ lỗi liên tiếp, chốt `provisional`
-- từ khoảng webhook và báo staff.
--
--   * `attendance_sync_attempts`: số lần đối soát lỗi liên tiếp; về 0 khi chốt.
--   * `attendance_sync_next_at`: chưa tới giờ này job không thử lại buổi.
--   * `attendance_sync_first_failed_at`: lần lỗi đầu của chuỗi lỗi hiện tại; mốc đếm 24 giờ.
--   * `attendance_sync_last_error_code`: mã ngắn do code đặt (enum + số), không bao giờ là chữ của Zoom.
--   * `attendance_alerted_at`: lúc đã báo staff buổi này phải chốt `provisional`.
--
-- Quyền của `hnca_worker_user` (khớp `db/grants/hnca_worker_user.sql`, nguồn sự thật):
--   * `attendance_records`: SELECT/INSERT/UPDATE THEO CỘT (không DELETE).
--   * `lesson_progress`: SELECT/INSERT/UPDATE THEO CỘT, để tính lại tiến độ bài học như đường check-in QR.
--   * `assignment_submissions`: thêm SELECT `status` (tín hiệu hoàn thành bài học).
--   * `zoom_participant_intervals`: thêm SELECT `enrollment_id` + `assigned_by`, INSERT `leave_at`, và DELETE mức bảng (thay các khoảng
--     webhook/report của buổi bằng bản Report; khoảng staff đã gán tay `assigned_by` được giữ lại).
--   * `cohort_sessions`: thêm SELECT/UPDATE các cột trạng thái đối soát và UPDATE `attendance_finalized_at`.
--
-- Idempotent: chạy lại an toàn (runner chạy lại mọi file mỗi lần).
-- =============================================================================

BEGIN;

ALTER TABLE lop_hoc.cohort_sessions
  ADD COLUMN IF NOT EXISTS attendance_sync_attempts INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS attendance_sync_next_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS attendance_sync_first_failed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS attendance_sync_last_error_code TEXT,
  ADD COLUMN IF NOT EXISTS attendance_alerted_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'lop_hoc.cohort_sessions'::regclass AND conname = 'chk_cohort_sessions_attendance_sync_attempts'
  ) THEN
    ALTER TABLE lop_hoc.cohort_sessions
      ADD CONSTRAINT chk_cohort_sessions_attendance_sync_attempts CHECK (attendance_sync_attempts >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'lop_hoc.cohort_sessions'::regclass AND conname = 'chk_cohort_sessions_attendance_sync_error_code'
  ) THEN
    ALTER TABLE lop_hoc.cohort_sessions
      ADD CONSTRAINT chk_cohort_sessions_attendance_sync_error_code
      CHECK (attendance_sync_last_error_code IS NULL OR attendance_sync_last_error_code ~ '^[A-Za-z0-9_.:-]{1,64}$');
  END IF;
END
$$;

COMMENT ON COLUMN lop_hoc.cohort_sessions.attendance_sync_attempts IS
  'Số lần đối soát điểm danh với Report Zoom lỗi liên tiếp; về 0 khi chốt.';
COMMENT ON COLUMN lop_hoc.cohort_sessions.attendance_sync_next_at IS
  'Job điểm danh chưa thử lại buổi này trước thời điểm này (backoff theo lỗi).';
COMMENT ON COLUMN lop_hoc.cohort_sessions.attendance_sync_first_failed_at IS
  'Lần đối soát lỗi đầu tiên của chuỗi lỗi hiện tại; quá 24 giờ thì chốt provisional.';
COMMENT ON COLUMN lop_hoc.cohort_sessions.attendance_sync_last_error_code IS
  'Mã lỗi ngắn của lần đối soát điểm danh gần nhất (enum + số, không có chữ tự do của Zoom).';
COMMENT ON COLUMN lop_hoc.cohort_sessions.attendance_alerted_at IS
  'Lúc đã báo staff buổi này chốt provisional vì không đối soát được với Report Zoom.';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_worker_user') THEN
    GRANT SELECT (attendance_sync_attempts, attendance_sync_next_at, attendance_sync_first_failed_at, attendance_alerted_at)
      ON lop_hoc.cohort_sessions TO hnca_worker_user;
    GRANT UPDATE (attendance_finalized_at, attendance_sync_attempts, attendance_sync_next_at, attendance_sync_first_failed_at,
      attendance_sync_last_error_code, attendance_alerted_at) ON lop_hoc.cohort_sessions TO hnca_worker_user;

    REVOKE ALL ON lop_hoc.attendance_records FROM hnca_worker_user;
    GRANT SELECT (enrollment_id, cohort_session_id, status, attendance_minutes, source) ON lop_hoc.attendance_records TO hnca_worker_user;
    GRANT INSERT (enrollment_id, cohort_session_id, status, attendance_minutes, source) ON lop_hoc.attendance_records TO hnca_worker_user;
    GRANT UPDATE (status, attendance_minutes, updated_at) ON lop_hoc.attendance_records TO hnca_worker_user;

    REVOKE ALL ON lop_hoc.lesson_progress FROM hnca_worker_user;
    GRANT SELECT (id, enrollment_id, lesson_id, status, video_percent, completed_at) ON lop_hoc.lesson_progress TO hnca_worker_user;
    GRANT INSERT (enrollment_id, lesson_id) ON lop_hoc.lesson_progress TO hnca_worker_user;
    GRANT UPDATE (status, completed_at, last_accessed_at) ON lop_hoc.lesson_progress TO hnca_worker_user;

    GRANT SELECT (status) ON lop_hoc.assignment_submissions TO hnca_worker_user;

    GRANT SELECT (enrollment_id, assigned_by) ON lop_hoc.zoom_participant_intervals TO hnca_worker_user;
    GRANT INSERT (leave_at) ON lop_hoc.zoom_participant_intervals TO hnca_worker_user;
    GRANT DELETE ON lop_hoc.zoom_participant_intervals TO hnca_worker_user;
  ELSE
    RAISE NOTICE 'Migration 068: role hnca_worker_user chưa tồn tại — chạy lại GRANT sau khi tạo role.';
  END IF;
END
$$;

COMMIT;
