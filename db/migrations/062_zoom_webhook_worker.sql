-- =============================================================================
-- HNCA — Migration 062: worker xử lý webhook Zoom (`zoom_webhook_events`)
-- =============================================================================
-- Job `zoom_webhook` của hnca-worker (`apps/worker/src/modules/zoom-webhook/`) đọc event thô do API
-- ghi (058), áp vào buổi học / khoảng có mặt / file bản ghi, rồi dọn event quá 90 ngày.
--
--   * `zoom_webhook_events.next_attempt_at`: mốc sớm nhất worker được thử lại event lỗi (backoff có
--     jitter theo `runtime/retry.ts`). NULL = thử ngay. Event chưa bao giờ lỗi giữ NULL.
--   * Quyền `hnca_worker_user` (khai báo cùng nội dung ở `db/grants/hnca_worker_user.sql`):
--       zoom_webhook_events         SELECT, UPDATE, DELETE   -- THEO CỘT: SELECT 8 cột (không `dedupe_key`,
--                                                            -- `last_error_code`), UPDATE processed_at /
--                                                            -- process_attempts / last_error_code /
--                                                            -- next_attempt_at; DELETE mức bảng: chỉ job dọn
--                                                            -- dòng quá 90 ngày (received_at < now() - 90 ngày).
--       zoom_participant_intervals  SELECT, INSERT, UPDATE   -- THEO CỘT: INSERT khoảng `source = 'webhook'`,
--                                                            -- UPDATE (leave_at) đóng khoảng; SELECT đúng
--                                                            -- 7 cột câu chèn/đóng khoảng đọc.
--       zoom_recording_files        SELECT, INSERT           -- một dòng `pending` mỗi file, không sửa.
--     Không TRUNCATE. `hnca_api_user` giữ nguyên như 058 (không DELETE).
--
-- Idempotent: db/run-migrations.mjs replay TẤT CẢ file .sql mỗi lần chạy, không có ledger.
-- =============================================================================

BEGIN;

ALTER TABLE lop_hoc.zoom_webhook_events
  ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ;

COMMENT ON COLUMN lop_hoc.zoom_webhook_events.next_attempt_at IS
  'Mốc sớm nhất worker được xử lý lại event lỗi (backoff). NULL: xử lý ngay.';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_worker_user') THEN
    -- zoom_webhook_events theo cột, cùng danh sách ở `db/grants/hnca_worker_user.sql`; REVOKE mức bảng trước như bảng dưới.
    REVOKE ALL ON lop_hoc.zoom_webhook_events FROM hnca_worker_user;
    GRANT SELECT (id, event_type, event_ts, received_at, payload, processed_at, process_attempts, next_attempt_at) ON lop_hoc.zoom_webhook_events TO hnca_worker_user;
    GRANT UPDATE (processed_at, process_attempts, last_error_code, next_attempt_at) ON lop_hoc.zoom_webhook_events TO hnca_worker_user;
    GRANT DELETE ON lop_hoc.zoom_webhook_events TO hnca_worker_user;
    -- Theo cột, cùng danh sách ở `db/grants/hnca_worker_user.sql`. REVOKE mức bảng trước: chạy lại sau file grants
    -- không được nới quyền cột đó về mức bảng, và gỡ quyền mức bảng đang có (CI `GRANT ALL`).
    REVOKE ALL ON lop_hoc.zoom_participant_intervals FROM hnca_worker_user;
    GRANT SELECT (id, cohort_session_id, meeting_uuid, participant_key, source, join_at, leave_at) ON lop_hoc.zoom_participant_intervals TO hnca_worker_user;
    GRANT INSERT (cohort_session_id, meeting_uuid, enrollment_id, registrant_id, participant_key, display_name, join_at, source) ON lop_hoc.zoom_participant_intervals TO hnca_worker_user;
    GRANT UPDATE (leave_at) ON lop_hoc.zoom_participant_intervals TO hnca_worker_user;
    GRANT SELECT, INSERT ON lop_hoc.zoom_recording_files TO hnca_worker_user;
  ELSE
    RAISE NOTICE 'Migration 062: role hnca_worker_user chưa tồn tại — chạy lại GRANT sau khi tạo role.';
  END IF;
END $$;

COMMIT;
