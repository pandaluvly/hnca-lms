-- =============================================================================
-- HNCA — Migration 053: phân công nhân sự theo lớp và theo buổi
-- =============================================================================
-- `trainer_assignments` ghi người thuộc lớp; `session_staff` ghi một người cho
-- mỗi vai trò của từng buổi. Ba cột mặc định trên `cohorts` để API điền nhân sự
-- cho các buổi chưa được phân công.
--
-- Idempotent: chạy lại an toàn.
-- =============================================================================

BEGIN;

ALTER TABLE lop_hoc.trainer_assignments
  DROP CONSTRAINT IF EXISTS trainer_assignments_role_check;

ALTER TABLE lop_hoc.trainer_assignments
  DROP CONSTRAINT IF EXISTS chk_trainer_assignments_role;

ALTER TABLE lop_hoc.trainer_assignments
  ADD CONSTRAINT chk_trainer_assignments_role
  CHECK (role IN ('lead_trainer', 'mentor', 'assistant', 'technician'));

ALTER TABLE lop_hoc.cohorts
  ADD COLUMN IF NOT EXISTS default_lead_id BIGINT REFERENCES he_thong.nguoi_dung(id),
  ADD COLUMN IF NOT EXISTS default_assistant_id BIGINT REFERENCES he_thong.nguoi_dung(id),
  ADD COLUMN IF NOT EXISTS default_technician_id BIGINT REFERENCES he_thong.nguoi_dung(id);

CREATE TABLE IF NOT EXISTS lop_hoc.session_staff (
  id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cohort_session_id BIGINT NOT NULL REFERENCES lop_hoc.cohort_sessions(id),
  user_id           BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  role              TEXT NOT NULL,
  assigned_by       BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  assigned_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_session_staff_role CHECK (role IN ('lead', 'assistant', 'technician')),
  CONSTRAINT uq_session_staff_session_role UNIQUE (cohort_session_id, role),
  CONSTRAINT uq_session_staff_session_user UNIQUE (cohort_session_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_session_staff_user_id
  ON lop_hoc.session_staff (user_id);

COMMENT ON TABLE lop_hoc.session_staff IS
  'Nhân sự được phân công cho một buổi: mỗi vai trò và mỗi người chỉ xuất hiện một lần trong cùng buổi.';

REVOKE ALL ON lop_hoc.session_staff FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON lop_hoc.session_staff TO hnca_api_user;
    REVOKE TRUNCATE ON lop_hoc.session_staff FROM hnca_api_user;
  END IF;
END
$$;

COMMIT;
