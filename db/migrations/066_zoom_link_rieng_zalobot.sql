-- =============================================================================
-- HNCA — Migration 066: bot Zalo đọc link vào lớp riêng của từng học viên để nhắn riêng
-- =============================================================================
-- Chỉ thêm mới; không thu quyền hiện có của bất cứ role nào.
-- Tin nhắc lịch nhắn riêng (`apps/zalo-bot/src/session-reminder.ts`) kèm `join_url` của registrant Zoom
-- `created` thuộc đúng ghi danh của người nhận, kèm Meeting ID + passcode của buổi làm đường vào dự phòng. Bot chỉ đọc
-- bốn cột của `zoom_registrants`, không ghi gì, và đọc thêm `release_policy`, `meeting_provider`, `meeting_id`,
-- `meeting_passcode` của buổi (không gửi link/ID của buổi đang khoá).
--
-- Idempotent: chạy lại an toàn (runner chạy lại mọi file mỗi lần).
-- =============================================================================

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user') THEN
    GRANT USAGE ON SCHEMA lop_hoc TO hnca_zalobot_user;
    REVOKE ALL ON lop_hoc.zoom_registrants FROM hnca_zalobot_user;
    GRANT SELECT (cohort_session_id, enrollment_id, join_url, status) ON lop_hoc.zoom_registrants TO hnca_zalobot_user;
    GRANT SELECT (release_policy, meeting_provider, meeting_id, meeting_passcode) ON lop_hoc.cohort_sessions TO hnca_zalobot_user;
  END IF;
END
$$;

COMMIT;
