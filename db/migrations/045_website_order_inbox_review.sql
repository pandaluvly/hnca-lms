-- =============================================================================
-- HNCA — Migration 045: xử lý đơn website `needs_review` (báo nhóm nội bộ + màn quản trị)
-- =============================================================================
-- `.ai/DR-website-orders-needs-review.md`. Mở rộng `dang_ky.website_order_inbox` (migration 041):
--
--  * `ma_lop`            — cột sinh từ `payload->>'ma_lop'` (đã trim). Vòng báo Zalo cần mã lớp mà
--                          không được đọc `payload` (chứa họ tên, email, số điện thoại).
--  * `staff_notified_at` — lúc vòng báo của `apps/zalo-bot` gửi được ít nhất một nhóm nội bộ.
--                          NULL = chưa báo; `xu-ly-lai` vẫn còn xung đột thì đặt lại NULL.
--  * `staff_alert_attempted_at` — lần gần nhất vòng báo gửi mà không nhóm nào nhận. Vòng báo giành đơn
--                          theo cột này (NULL trước) rồi theo `id`, nên đơn gửi hỏng mãi xoay xuống
--                          cuối và không chặn đơn mới. `xu-ly-lai` vẫn còn xung đột thì đặt lại NULL.
--  * `resolved_at`, `resolved_by`, `ghi_chu_xu_ly` — nhân viên đánh dấu "đã xử lý ngoài hệ thống".
--
-- Ràng buộc:
--  * `trang_thai` ∈ received | processed | needs_review | resolved.
--  * `ly_do_review` có khi và chỉ khi `needs_review` hoặc `resolved` (giữ lý do gốc khi đóng đơn).
--  * `resolved` ⇔ `resolved_at`, `resolved_by` có và `ghi_chu_xu_ly` còn ký tự sau khi bỏ khoảng trắng
--    ASCII (≤ 1000 ký tự) — API trim mạnh hơn nên ghi chú API nhận luôn qua được CHECK này;
--    trạng thái khác thì cả ba NULL.
--
-- Quyền:
--  * `hnca_api_user`: không đổi (SELECT/INSERT/UPDATE cấp ở 041 phủ cả cột mới).
--  * `hnca_zalobot_user`: USAGE schema `dang_ky`; trên hộp nhận đơn chỉ SELECT
--    (id, ma_don_hang, ma_lop, trang_thai, ly_do_review, staff_notified_at, staff_alert_attempted_at)
--    và UPDATE (staff_notified_at, staff_alert_attempted_at) — không đọc `payload`, không
--    INSERT/DELETE. Trên
--    `he_thong.zalo_staff_groups` chỉ SELECT (zalo_chat_id, removed_at) để biết nhóm nào đang hoạt
--    động. Migration 026 chạy lại sẽ `REVOKE ALL` bảng nhóm nội bộ khỏi role này, kéo theo quyền theo
--    cột ở đây ⇒ chạy lại 045 sau 026.
--
-- Idempotent: cột `IF NOT EXISTS`, CHECK và index vòng báo dựng lại theo đúng định nghĩa dưới, quyền
-- REVOKE rồi GRANT.
-- =============================================================================

BEGIN;

ALTER TABLE dang_ky.website_order_inbox
  ADD COLUMN IF NOT EXISTS ma_lop TEXT GENERATED ALWAYS AS (NULLIF(btrim(payload ->> 'ma_lop'), '')) STORED,
  ADD COLUMN IF NOT EXISTS staff_notified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS resolved_by BIGINT REFERENCES he_thong.nguoi_dung(id),
  ADD COLUMN IF NOT EXISTS ghi_chu_xu_ly TEXT,
  ADD COLUMN IF NOT EXISTS staff_alert_attempted_at TIMESTAMPTZ;

ALTER TABLE dang_ky.website_order_inbox
  DROP CONSTRAINT IF EXISTS website_order_inbox_trang_thai_check,
  DROP CONSTRAINT IF EXISTS website_order_inbox_ly_do_review_check,
  DROP CONSTRAINT IF EXISTS website_order_inbox_resolved_check;

ALTER TABLE dang_ky.website_order_inbox
  ADD CONSTRAINT website_order_inbox_trang_thai_check
    CHECK (trang_thai IN ('received', 'processed', 'needs_review', 'resolved')),
  ADD CONSTRAINT website_order_inbox_ly_do_review_check
    CHECK ((trang_thai IN ('needs_review', 'resolved')) = (ly_do_review IS NOT NULL)),
  ADD CONSTRAINT website_order_inbox_resolved_check
    CHECK (
      CASE WHEN trang_thai = 'resolved'
        THEN resolved_at IS NOT NULL
         AND resolved_by IS NOT NULL
         AND ghi_chu_xu_ly IS NOT NULL
         AND btrim(ghi_chu_xu_ly, E' \t\n\r\f\v') <> ''
         AND char_length(ghi_chu_xu_ly) <= 1000
        ELSE resolved_at IS NULL AND resolved_by IS NULL AND ghi_chu_xu_ly IS NULL
      END
    );

DROP INDEX IF EXISTS dang_ky.idx_website_order_inbox_cho_bao;
CREATE INDEX idx_website_order_inbox_cho_bao
  ON dang_ky.website_order_inbox (staff_alert_attempted_at NULLS FIRST, id)
  WHERE trang_thai = 'needs_review' AND staff_notified_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_website_order_inbox_trang_thai_received
  ON dang_ky.website_order_inbox (trang_thai, received_at DESC, id DESC);

COMMENT ON COLUMN dang_ky.website_order_inbox.ma_lop IS
  'Sinh từ payload->>''ma_lop'' (trim). Vòng báo Zalo đọc cột này thay vì payload.';
COMMENT ON COLUMN dang_ky.website_order_inbox.staff_notified_at IS
  'Lúc apps/zalo-bot báo được ít nhất một nhóm nội bộ. NULL = chưa báo.';
COMMENT ON COLUMN dang_ky.website_order_inbox.staff_alert_attempted_at IS
  'Lần gần nhất apps/zalo-bot gửi báo mà không nhóm nào nhận. Vòng báo xếp NULL trước, cũ trước.';
COMMENT ON COLUMN dang_ky.website_order_inbox.ghi_chu_xu_ly IS
  'Ghi chú của nhân viên khi đánh dấu resolved (xử lý ngoài hệ thống).';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user') THEN
    GRANT USAGE ON SCHEMA dang_ky TO hnca_zalobot_user;
    REVOKE ALL ON dang_ky.website_order_inbox FROM hnca_zalobot_user;
    GRANT SELECT (id, ma_don_hang, ma_lop, trang_thai, ly_do_review, staff_notified_at, staff_alert_attempted_at)
      ON dang_ky.website_order_inbox TO hnca_zalobot_user;
    GRANT UPDATE (staff_notified_at, staff_alert_attempted_at) ON dang_ky.website_order_inbox TO hnca_zalobot_user;

    GRANT USAGE ON SCHEMA he_thong TO hnca_zalobot_user;
    REVOKE ALL ON he_thong.zalo_staff_groups FROM hnca_zalobot_user;
    GRANT SELECT (zalo_chat_id, removed_at) ON he_thong.zalo_staff_groups TO hnca_zalobot_user;
  END IF;
END
$$;

COMMIT;
