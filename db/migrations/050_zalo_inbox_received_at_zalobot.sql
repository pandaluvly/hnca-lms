-- =============================================================================
-- HNCA — Migration 050: zalo-bot đọc được `received_at` của hộp tin đến
-- =============================================================================
-- Monitor "Zalo im lặng" của `apps/zalo-bot` (`src/inbound-silence.ts`) đọc
-- `max(received_at)` của `he_thong.zalo_inbox_events` mỗi nhịp. Migration 014 chỉ cấp cho
-- `hnca_zalobot_user` SELECT (id, chat_id, message_id) ⇒ thiếu cột này thì mọi nhịp lỗi quyền,
-- monitor không bao giờ đẩy và đỏ vĩnh viễn.
--
-- Chỉ thêm MỘT cột thời gian; cột nội dung (text, from_display_name, raw_payload...) vẫn không đọc
-- được. Migration 014 chạy lại sẽ `REVOKE ALL` bảng này khỏi role ⇒ chạy lại 050 sau 014.
--
-- Idempotent: GRANT có guard role, chạy lại an toàn.
-- =============================================================================

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user') THEN
    GRANT SELECT (received_at) ON he_thong.zalo_inbox_events TO hnca_zalobot_user;
  ELSE
    RAISE NOTICE 'Bo qua GRANT: role hnca_zalobot_user chua ton tai o moi truong nay.';
  END IF;
END
$$;

COMMIT;
