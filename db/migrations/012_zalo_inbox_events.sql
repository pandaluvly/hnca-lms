-- =============================================================================
-- HNCA — Migration 012: Zalo Inbox Events (bảng he_thong.zalo_inbox_events)
-- =============================================================================
-- Nguồn sự thật : .ai/DR-zalo-bot-webhook.md (§DDL chuẩn, 2026-09-02)
--                 .ai/PLAN-zalo-bot-webhook.md (Task 1, Panda duyệt 2026-09-02)
--
-- Vì sao        : Nhận tin đến từ Zalo Bot qua webhook và ghi bền trước khi trả 200.
--                 Chống trùng tin bằng khoá kép (chat_id, message_id).
--                 Lưu nguyên vẹn raw_payload JSONB để không mất metadata.
--
-- Ràng buộc bắt buộc (đo thật 2026-09-02, không suy đoán):
--   - Mọi cột id là TEXT, KHÔNG phải BIGINT (chat_id 1-1 hex, nhóm zgr-...,
--     message_id hex; ép sang số hỏng hoàn toàn).
--   - UNIQUE (chat_id, message_id) — khoá kép chống trùng.
--   - raw_payload JSONB NOT NULL.
--   - CHECK (chat_type IN ('PRIVATE','GROUP')).
--   - Index partial cho row chưa xử lý (WHERE processed_at IS NULL) trên received_at.
--
-- Idempotent    : CREATE TABLE IF NOT EXISTS / CREATE INDEX IF NOT EXISTS.
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS he_thong.zalo_inbox_events (
  id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  chat_id           TEXT NOT NULL,
  message_id        TEXT NOT NULL,
  chat_type         TEXT NOT NULL,
  event_name        TEXT,
  from_id           TEXT,
  from_display_name TEXT,
  text              TEXT,
  is_bot            BOOLEAN NOT NULL DEFAULT FALSE,
  zalo_date_ms      BIGINT,
  raw_payload       JSONB NOT NULL,
  received_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at      TIMESTAMPTZ,
  CONSTRAINT uq_zalo_inbox_events_chat_message UNIQUE (chat_id, message_id),
  CONSTRAINT chk_zalo_inbox_events_chat_type CHECK (chat_type IN ('PRIVATE', 'GROUP'))
);

CREATE INDEX IF NOT EXISTS idx_zalo_inbox_events_unprocessed
  ON he_thong.zalo_inbox_events (received_at)
  WHERE processed_at IS NULL;

COMMENT ON TABLE he_thong.zalo_inbox_events IS
  'Hàng đợi nhận webhook Zalo Bot. Ghi bền trước khi trả 200 cho Zalo. '
  'Chống trùng bằng khoá kép (chat_id, message_id). Mọi id là TEXT.';

COMMENT ON COLUMN he_thong.zalo_inbox_events.chat_id IS
  'ID cuộc trò chuyện (hex với 1-1, zgr-... với group). CẤM ép BIGINT.';

COMMENT ON COLUMN he_thong.zalo_inbox_events.message_id IS
  'ID tin nhắn từ Zalo Bot (chuỗi hex). Cùng chat_id tạo khoá kép chống trùng.';

COMMENT ON COLUMN he_thong.zalo_inbox_events.chat_type IS
  'Loại chat: PRIVATE hoặc GROUP. Chặn giá trị lạ bằng CHECK constraint.';

COMMENT ON COLUMN he_thong.zalo_inbox_events.event_name IS
  'Tên event Zalo, vd message.text.received.';

COMMENT ON COLUMN he_thong.zalo_inbox_events.from_id IS
  'ID người gửi từ Zalo.';

COMMENT ON COLUMN he_thong.zalo_inbox_events.from_display_name IS
  'Display name người gửi (cần cho echo @Tên).';

COMMENT ON COLUMN he_thong.zalo_inbox_events.text IS
  'Nội dung tin nhắn text. NULL với ảnh/sticker/voice/event không có text.';

COMMENT ON COLUMN he_thong.zalo_inbox_events.is_bot IS
  'Người gửi có phải bot không. Phục vụ guard chặn bot tự trả lời chính mình.';

COMMENT ON COLUMN he_thong.zalo_inbox_events.zalo_date_ms IS
  'Epoch mili-giây từ payload Zalo.';

COMMENT ON COLUMN he_thong.zalo_inbox_events.raw_payload IS
  'Toàn bộ webhook payload nguyên bản từ Zalo (JSONB). Bắt buộc có để đối soát.';

COMMENT ON COLUMN he_thong.zalo_inbox_events.received_at IS
  'Thời điểm webhook receiver nhận và lưu tin vào DB (tên chuẩn là received_at).';

COMMENT ON COLUMN he_thong.zalo_inbox_events.processed_at IS
  'Thời điểm consumer/bot logic xử lý xong event. NULL = chưa xử lý (được index partial).';

COMMIT;
