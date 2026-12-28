-- =============================================================================
-- HNCA — Migration 051: cờ "cho phép hỏi Bé Thông" theo lớp + chặn hạn nộp trước giờ buổi
-- =============================================================================
-- 1. `lop_hoc.cohorts.cho_phep_hoi_be_thong`: quản trị bật/tắt việc học viên của lớp được hỏi
--    Bé Thông. DEFAULT TRUE ⇒ lớp đang có giữ nguyên hành vi.
-- 2. `chk_cohort_sessions_deadline_after_start`: hạn nộp bài (nếu có) không được trước giờ bắt
--    đầu buổi. Thêm `NOT VALID` rồi chỉ `VALIDATE` khi không còn dòng vi phạm — migration không tự
--    sửa dữ liệu; còn dòng vi phạm thì constraint giữ `NOT VALID` (vẫn chặn mọi ghi mới).
-- 3. `hnca_zalobot_user` đọc được cột cờ (cấp theo cột, cùng kiểu 050).
--
-- Idempotent: chạy lại an toàn.
-- =============================================================================

BEGIN;

ALTER TABLE lop_hoc.cohorts
  ADD COLUMN IF NOT EXISTS cho_phep_hoi_be_thong BOOLEAN NOT NULL DEFAULT TRUE;

COMMENT ON COLUMN lop_hoc.cohorts.cho_phep_hoi_be_thong IS
  'TRUE: học viên của lớp được hỏi Bé Thông. FALSE: lớp vẫn liên kết Zalo và nhận nhắc lịch, nhưng không được hỏi.';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_cohort_sessions_deadline_after_start'
      AND conrelid = 'lop_hoc.cohort_sessions'::regclass
  ) THEN
    ALTER TABLE lop_hoc.cohort_sessions
      ADD CONSTRAINT chk_cohort_sessions_deadline_after_start
      CHECK (assignment_deadline IS NULL OR assignment_deadline >= session_date)
      NOT VALID;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_cohort_sessions_deadline_after_start'
      AND conrelid = 'lop_hoc.cohort_sessions'::regclass
      AND NOT convalidated
  ) THEN
    IF EXISTS (
      SELECT 1 FROM lop_hoc.cohort_sessions
      WHERE assignment_deadline IS NOT NULL AND assignment_deadline < session_date
    ) THEN
      RAISE NOTICE 'Giu chk_cohort_sessions_deadline_after_start NOT VALID: con dong co han nop truoc gio buoi.';
    ELSE
      ALTER TABLE lop_hoc.cohort_sessions
        VALIDATE CONSTRAINT chk_cohort_sessions_deadline_after_start;
    END IF;
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user') THEN
    GRANT USAGE ON SCHEMA lop_hoc TO hnca_zalobot_user;
    GRANT SELECT (id, cho_phep_hoi_be_thong) ON lop_hoc.cohorts TO hnca_zalobot_user;
  ELSE
    RAISE NOTICE 'Bo qua GRANT: role hnca_zalobot_user chua ton tai o moi truong nay.';
  END IF;
END
$$;

COMMIT;
