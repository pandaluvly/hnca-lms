-- =============================================================================
-- HNCA — Migration 052: chốt "đã báo Bé Thông tạm dừng hỏi đáp"
-- =============================================================================
-- Học viên của lớp tắt cờ `cho_phep_hoi_be_thong` (hoặc lớp đã kết thúc) hỏi Bé Thông trên Zalo thì
-- nhận đúng MỘT câu báo, sau đó im (`.ai/DC-lop-tat-hoi-be-thong.md` §3 T2):
--   - 1-1   : `kenh = 'zalo_1_1'`, `khoa = user_id`, tối đa 1 câu / 24 giờ cuộn.
--   - nhóm  : `kenh = 'zalo_nhom'`, `khoa = zalo_chat_id`, tối đa 1 câu / ngày lịch giờ VN.
-- API giành chỗ bằng MỘT câu `INSERT ... ON CONFLICT DO UPDATE ... WHERE bao_luc < mốc RETURNING`;
-- có hàng trả về ⇒ được báo. Không lưu nội dung tin nhắn.
--
-- Idempotent: chạy lại an toàn.
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS he_thong.be_thong_tat_hoi_da_bao (
  kenh TEXT NOT NULL CHECK (kenh IN ('zalo_1_1', 'zalo_nhom')),
  khoa TEXT NOT NULL,
  bao_luc TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (kenh, khoa)
);

COMMENT ON TABLE he_thong.be_thong_tat_hoi_da_bao IS
  'Lần cuối Bé Thông báo "tạm dừng hỏi đáp" theo kênh: zalo_1_1 khoá user_id, zalo_nhom khoá zalo_chat_id.';

REVOKE ALL ON he_thong.be_thong_tat_hoi_da_bao FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    REVOKE ALL ON he_thong.be_thong_tat_hoi_da_bao FROM hnca_api_user;
    GRANT SELECT, INSERT, UPDATE ON he_thong.be_thong_tat_hoi_da_bao TO hnca_api_user;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_worker_user') THEN
    REVOKE ALL ON he_thong.be_thong_tat_hoi_da_bao FROM hnca_worker_user;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user') THEN
    REVOKE ALL ON he_thong.be_thong_tat_hoi_da_bao FROM hnca_zalobot_user;
  END IF;
END
$$;

COMMIT;
