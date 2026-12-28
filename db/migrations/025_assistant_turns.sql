-- =============================================================================
-- HNCA — Migration 025: lịch sử hội thoại của Bé Thông (assistant_turns)
-- =============================================================================
-- Nguồn: .ai/DR-assistant-lich-su-hoi-thoai.md §2a–§2e, .ai/PLAN-assistant-lich-su.md Task 1.
--
-- Bảng chứa nội dung chat của học viên (dữ liệu khách): chỉ hnca_api_user đọc/ghi/xoá.
-- Worker chỉ có EXECUTE hàm quét quá hạn; zalo-bot và staff không có quyền gì trên bảng.
--
-- Idempotent: mọi câu chạy lại được từng câu một (PROD áp tay từng statement).
-- Lưu ý sau bất kỳ lần `GRANT ALL`/`GRANT ... ON ALL TABLES` nào (CI baseline, file
-- db/grants/*): chạy lại file này để quyền về đúng.
-- =============================================================================

BEGIN;

-- 1. Bảng. Một luồng = (pham_vi 'rieng', user_id) hoặc (pham_vi 'nhom', cohort_id).
CREATE TABLE IF NOT EXISTS he_thong.assistant_turns (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    BIGINT REFERENCES he_thong.nguoi_dung(id) ON DELETE CASCADE,
  pham_vi    TEXT NOT NULL CHECK (pham_vi IN ('rieng', 'nhom')),
  cohort_id  BIGINT REFERENCES lop_hoc.cohorts(id) ON DELETE CASCADE,
  phien_id   UUID NOT NULL,
  vai        TEXT NOT NULL CHECK (vai IN ('hoc_vien', 'be_thong')),
  kenh       TEXT NOT NULL CHECK (kenh IN ('web', 'zalo', 'zalo_group')),
  noi_dung   TEXT NOT NULL CHECK (char_length(noi_dung) BETWEEN 1 AND 8000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT assistant_turns_rieng_check
    CHECK (pham_vi <> 'rieng' OR (user_id IS NOT NULL AND cohort_id IS NULL)),
  CONSTRAINT assistant_turns_nhom_check
    CHECK (pham_vi <> 'nhom' OR cohort_id IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_assistant_turns_rieng
  ON he_thong.assistant_turns (user_id, created_at) WHERE pham_vi = 'rieng';
CREATE INDEX IF NOT EXISTS idx_assistant_turns_nhom
  ON he_thong.assistant_turns (cohort_id, created_at) WHERE pham_vi = 'nhom';
CREATE INDEX IF NOT EXISTS idx_assistant_turns_phien
  ON he_thong.assistant_turns (phien_id);

COMMENT ON TABLE he_thong.assistant_turns IS
  'Câu hỏi và câu trả lời cuối của Bé Thông, theo luồng: rieng (web + Zalo riêng của một học viên) '
  'hoặc nhom (một nhóm lớp Zalo). KHÔNG lưu kết quả tool. Chỉ hnca_api_user đọc/ghi/xoá; '
  'không log nội dung.';
COMMENT ON COLUMN he_thong.assistant_turns.phien_id IS
  'Phiên = cụm lượt của một luồng cách nhau không quá 24 giờ; api gán khi ghi lượt mới.';
COMMENT ON COLUMN he_thong.assistant_turns.user_id IS
  'rieng: chủ luồng. nhom: người hỏi (lượt hoc_vien), NULL cho lượt be_thong.';

-- 2. Quét quá hạn: xoá mọi luồng có lượt cuối cũ hơn 12 tháng. Trả về số luồng đã xoá.
-- SECURITY DEFINER để worker không cần SELECT/DELETE bảng; search_path ghim để không bị đổi hướng.
CREATE OR REPLACE FUNCTION he_thong.xoa_lich_su_tro_ly_qua_han()
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  so_luong BIGINT := 0;
  dem BIGINT;
BEGIN
  WITH qua_han AS (
    DELETE FROM he_thong.assistant_turns t
    WHERE t.pham_vi = 'rieng'
      AND t.user_id IN (
        SELECT user_id FROM he_thong.assistant_turns
        WHERE pham_vi = 'rieng'
        GROUP BY user_id
        HAVING max(created_at) < now() - interval '12 months'
      )
    RETURNING t.user_id
  )
  SELECT count(DISTINCT user_id) INTO dem FROM qua_han;
  so_luong := so_luong + dem;

  WITH qua_han AS (
    DELETE FROM he_thong.assistant_turns t
    WHERE t.pham_vi = 'nhom'
      AND t.cohort_id IN (
        SELECT cohort_id FROM he_thong.assistant_turns
        WHERE pham_vi = 'nhom'
        GROUP BY cohort_id
        HAVING max(created_at) < now() - interval '12 months'
      )
    RETURNING t.cohort_id
  )
  SELECT count(DISTINCT cohort_id) INTO dem FROM qua_han;
  so_luong := so_luong + dem;

  RETURN so_luong;
END
$fn$;

COMMENT ON FUNCTION he_thong.xoa_lich_su_tro_ly_qua_han() IS
  'Xoá luồng lịch sử trợ lý có lượt cuối cũ hơn 12 tháng; trả số luồng đã xoá. Chỉ worker gọi.';

REVOKE ALL ON FUNCTION he_thong.xoa_lich_su_tro_ly_qua_han() FROM PUBLIC;

-- 3. Quyền.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    REVOKE ALL ON he_thong.assistant_turns FROM hnca_api_user;
    GRANT SELECT, INSERT, DELETE ON he_thong.assistant_turns TO hnca_api_user;
    -- Identity (GENERATED ALWAYS AS IDENTITY) không đòi quyền trên sequence nền để INSERT (đo thật trên
    -- DB test: INSERT bằng hnca_api_user thành công khi đã REVOKE ALL), nên không cấp lại gì.
    REVOKE ALL ON SEQUENCE he_thong.assistant_turns_id_seq FROM hnca_api_user;
  ELSE
    RAISE NOTICE 'Bo qua GRANT: role hnca_api_user chua ton tai o moi truong nay.';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_worker_user') THEN
    REVOKE ALL ON he_thong.assistant_turns FROM hnca_worker_user;
    REVOKE ALL ON SEQUENCE he_thong.assistant_turns_id_seq FROM hnca_worker_user;
    GRANT EXECUTE ON FUNCTION he_thong.xoa_lich_su_tro_ly_qua_han() TO hnca_worker_user;
  ELSE
    RAISE NOTICE 'Bo qua GRANT/REVOKE: role hnca_worker_user chua ton tai o moi truong nay.';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user') THEN
    REVOKE ALL ON he_thong.assistant_turns FROM hnca_zalobot_user;
    REVOKE ALL ON SEQUENCE he_thong.assistant_turns_id_seq FROM hnca_zalobot_user;
  END IF;
END
$$;

COMMIT;
