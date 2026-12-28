-- =============================================================================
-- HNCA — Migration 067: nhắc lịch cho người đứng lớp (giảng viên chính, trợ giảng, kỹ thuật viên)
-- =============================================================================
-- Chỉ thêm mới; không thu quyền hiện có của bất cứ role nào.
-- Nhắc 2 giờ trước giờ học chạy thêm một tập người nhận là `lop_hoc.session_staff`:
--   - worker (`apps/worker/src/modules/session-reminder`) xếp event `session.staff_reminder_due`: đọc `session_staff`
--     và địa điểm của buổi (`location_name`, `location_address`);
--   - bot Zalo (`apps/zalo-bot/src/session-reminder.ts`) nhắn riêng người đứng lớp đã liên kết Zalo: đọc ba cột của
--     `session_staff`, múi giờ của lớp và địa điểm của buổi.
-- Cùng nội dung ở `db/grants/hnca_worker_user.sql` (worker).
--
-- Idempotent: chạy lại an toàn (runner chạy lại mọi file mỗi lần).
-- =============================================================================

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_worker_user') THEN
    GRANT SELECT ON lop_hoc.session_staff TO hnca_worker_user;
    GRANT SELECT (location_name, location_address) ON lop_hoc.cohort_sessions TO hnca_worker_user;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user') THEN
    GRANT USAGE ON SCHEMA lop_hoc TO hnca_zalobot_user;
    REVOKE ALL ON lop_hoc.session_staff FROM hnca_zalobot_user;
    GRANT SELECT (cohort_session_id, user_id, role) ON lop_hoc.session_staff TO hnca_zalobot_user;
    GRANT SELECT (timezone) ON lop_hoc.cohorts TO hnca_zalobot_user;
    GRANT SELECT (location_name, location_address) ON lop_hoc.cohort_sessions TO hnca_zalobot_user;
  END IF;
END
$$;

COMMIT;
