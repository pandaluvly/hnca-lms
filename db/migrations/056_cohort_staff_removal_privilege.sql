-- HNCA — Migration 056: quyền tối thiểu để gỡ nhân sự khỏi lớp.
BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    GRANT DELETE ON lop_hoc.trainer_assignments TO hnca_api_user;
    REVOKE TRUNCATE ON lop_hoc.trainer_assignments FROM hnca_api_user;
  END IF;
END
$$;

COMMIT;
