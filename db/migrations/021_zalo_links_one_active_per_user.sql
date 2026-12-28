-- =============================================================================
-- HNCA — Migration 021: Mỗi học viên chỉ có một Zalo đang hoạt động,
-- mỗi Zalo chỉ có một yêu cầu liên kết đang chờ
-- =============================================================================

BEGIN;

CREATE UNIQUE INDEX IF NOT EXISTS uq_zalo_links_active_user_id
  ON he_thong.zalo_links (user_id)
  WHERE unlinked_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_zalo_link_requests_pending_zalo_user_id
  ON he_thong.zalo_link_requests (zalo_user_id)
  WHERE status = 'pending';

COMMENT ON INDEX he_thong.uq_zalo_links_active_user_id IS
  'Chặn ở tầng DB: một học viên không thể có hai liên kết Zalo cùng hoạt động, kể cả khi hai '
  'yêu cầu ghép cùng SĐT tới đồng thời từ hai zalo_user_id khác nhau (check-then-insert không '
  'khoá được ca này, chỉ index mới khoá).';

COMMENT ON INDEX he_thong.uq_zalo_link_requests_pending_zalo_user_id IS
  'Một zalo_user_id chỉ có tối đa một yêu cầu liên kết đang pending — hỏi lại nhiều lần cập '
  'nhật cùng một dòng thay vì đẻ thêm dòng.';

COMMIT;
