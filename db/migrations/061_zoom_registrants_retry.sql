-- =============================================================================
-- HNCA — Migration 061: thời điểm thử lại của registrant Zoom
-- =============================================================================
-- Job `zoom_registrant_sync` của worker đối soát `zoom_registrants` với ghi danh mỗi phút. Dòng lỗi
-- (Zoom 5xx, thiếu trong phản hồi lô, từ chối terminal) phải chờ backoff chứ không bị gọi lại mỗi phút:
-- API đổi trạng thái registrant còn có hạn mức riêng theo từng registrant trong 24 giờ.
--
--   * `next_attempt_at`: NULL hoặc đã qua ⇒ job được xử lý dòng; còn ở tương lai ⇒ job bỏ qua dòng.
--
-- Idempotent: chạy lại an toàn (runner chạy lại mọi file mỗi lần). Quyền ghi của `hnca_worker_user` trên
-- `zoom_registrants` khai ở `db/grants/hnca_worker_user.sql`.
-- =============================================================================

BEGIN;

ALTER TABLE lop_hoc.zoom_registrants
  ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ;

COMMENT ON COLUMN lop_hoc.zoom_registrants.next_attempt_at IS
  'Job Zoom chưa xử lý dòng này trước thời điểm này (backoff sau lỗi). NULL: xử lý ngay.';

COMMIT;
