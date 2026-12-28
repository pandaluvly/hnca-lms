-- =============================================================================
-- HNCA — Migration 041: hộp nhận đơn đã thanh toán từ website đối tác
-- =============================================================================
-- `.ai/DR-website-paid-orders.md`. Mỗi đơn website gửi sang là một dòng, khoá theo
-- `ma_don_hang`; `payload` giữ nguyên mọi trường đối tác gửi (kể cả trường không có cột ở
-- `nguoi_dung`/`orders`). `needs_review` luôn kèm `ly_do_review`; trạng thái khác thì không.
-- `hnca_api_user`: SELECT/INSERT/UPDATE, không DELETE. Idempotent.
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS dang_ky.website_order_inbox (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ma_don_hang   TEXT NOT NULL,
  payload       JSONB NOT NULL,
  payload_hash  TEXT NOT NULL,
  trang_thai    TEXT NOT NULL DEFAULT 'received',
  ly_do_review  TEXT,
  order_id      BIGINT REFERENCES dang_ky.orders(id),
  received_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at  TIMESTAMPTZ,
  CONSTRAINT website_order_inbox_ma_don_hang_key UNIQUE (ma_don_hang),
  CONSTRAINT website_order_inbox_trang_thai_check
    CHECK (trang_thai IN ('received', 'processed', 'needs_review')),
  CONSTRAINT website_order_inbox_ly_do_review_check
    CHECK ((trang_thai = 'needs_review') = (ly_do_review IS NOT NULL))
);

COMMENT ON TABLE dang_ky.website_order_inbox IS
  'Đơn đã thanh toán website đối tác gửi qua POST /v1/integrations/website/orders. '
  'payload = nguyên văn mọi trường; payload_hash so lần gửi lại cùng ma_don_hang. '
  'needs_review = xung đột nghiệp vụ, chờ nhân viên xử lý, lý do ở ly_do_review.';

REVOKE ALL ON dang_ky.website_order_inbox FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    REVOKE ALL ON dang_ky.website_order_inbox FROM hnca_api_user;
    GRANT SELECT, INSERT, UPDATE ON dang_ky.website_order_inbox TO hnca_api_user;
  END IF;
END
$$;

COMMIT;
