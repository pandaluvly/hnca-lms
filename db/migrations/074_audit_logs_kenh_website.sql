-- =============================================================================
-- HNCA — Migration 074: kênh `website` cho `he_thong.audit_logs.kenh`
-- =============================================================================
-- Lệnh đến từ server website bán khoá (`POST /v1/integrations/website/orders/:ma_don_hang/withdraw`,
-- ký HMAC, không có phiên người dùng) ghi audit với `kenh = 'website'`, `actor_id` NULL.
--
-- CHECK sau migration này: NULL hoặc một trong sáu kênh `web`, `bot`, `zalo`, `mcp`, `worker`,
-- `website`. Không backfill, không đổi quyền bảng, không đụng trigger của migration 010.
-- Idempotent: chạy lại thì dựng lại CHECK theo đúng định nghĩa dưới.
-- =============================================================================

BEGIN;

ALTER TABLE he_thong.audit_logs
  DROP CONSTRAINT IF EXISTS audit_logs_kenh_check;
ALTER TABLE he_thong.audit_logs
  ADD CONSTRAINT audit_logs_kenh_check
  CHECK (kenh IS NULL OR kenh IN ('web', 'bot', 'zalo', 'mcp', 'worker', 'website'));

COMMENT ON COLUMN he_thong.audit_logs.kenh IS
  'Kênh ghi dòng audit: web | bot | zalo | mcp | worker | website. NULL = dòng ghi trước migration 044.';

COMMIT;
