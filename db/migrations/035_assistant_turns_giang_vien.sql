-- =============================================================================
-- HNCA — Migration 035: luồng lịch sử Bé Thông của workspace giảng viên trên web
-- =============================================================================
-- `pham_vi = 'giang_vien'`: luồng của một người dùng khi hỏi Bé Thông trong trang giảng viên
-- (`kenh = 'web_staff'`). Tách khỏi luồng `rieng` của cùng người đó (học viên web + Zalo riêng):
-- lượt staff không vào lịch sử học viên và ngược lại. Không đính kèm tệp.
-- Hàm quét 12 tháng xoá luồng `giang_vien` theo user_id, cùng luật luồng `rieng`.
--
-- Không đổi quyền bảng: `hnca_api_user` giữ SELECT, INSERT, DELETE (migration 028).
-- Idempotent: ràng buộc được drop theo tên rồi tạo lại; index IF NOT EXISTS; hàm CREATE OR REPLACE.
-- =============================================================================

BEGIN;

ALTER TABLE he_thong.assistant_turns
  DROP CONSTRAINT IF EXISTS assistant_turns_pham_vi_check,
  DROP CONSTRAINT IF EXISTS assistant_turns_kenh_check,
  DROP CONSTRAINT IF EXISTS assistant_turns_giang_vien_check,
  DROP CONSTRAINT IF EXISTS assistant_turns_giang_vien_kenh_check;

ALTER TABLE he_thong.assistant_turns
  ADD CONSTRAINT assistant_turns_pham_vi_check
    CHECK (pham_vi IN ('rieng', 'nhom', 'noi_bo', 'giang_vien')),
  ADD CONSTRAINT assistant_turns_kenh_check
    CHECK (kenh IN ('web', 'zalo', 'zalo_group', 'zalo_staff_group', 'web_staff')),
  ADD CONSTRAINT assistant_turns_giang_vien_check
    CHECK (pham_vi <> 'giang_vien' OR (user_id IS NOT NULL AND cohort_id IS NULL AND zalo_chat_id IS NULL AND nguoi_hoi_id IS NULL AND tep_key IS NULL)),
  ADD CONSTRAINT assistant_turns_giang_vien_kenh_check
    CHECK ((pham_vi = 'giang_vien') = (kenh = 'web_staff'));

CREATE INDEX IF NOT EXISTS idx_assistant_turns_giang_vien
  ON he_thong.assistant_turns (user_id, created_at) WHERE pham_vi = 'giang_vien';

COMMENT ON TABLE he_thong.assistant_turns IS
  'Câu hỏi và câu trả lời cuối của Bé Thông, theo luồng rieng, nhom, noi_bo hoặc giang_vien. Không lưu kết quả tool.';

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
    DELETE FROM he_thong.assistant_turns AS t
    USING (
      SELECT pham_vi, user_id
      FROM he_thong.assistant_turns
      WHERE pham_vi IN ('rieng', 'giang_vien')
      GROUP BY pham_vi, user_id
      HAVING max(created_at) < now() - interval '12 months'
    ) AS stream
    WHERE t.pham_vi = stream.pham_vi
      AND t.user_id = stream.user_id
    RETURNING t.pham_vi, t.user_id
  )
  SELECT count(DISTINCT (pham_vi, user_id)) INTO dem FROM qua_han;
  so_luong := so_luong + dem;

  WITH qua_han AS (
    DELETE FROM he_thong.assistant_turns AS t
    USING (
      SELECT cohort_id, nguoi_hoi_id
      FROM he_thong.assistant_turns
      WHERE pham_vi = 'nhom'
      GROUP BY cohort_id, nguoi_hoi_id
      HAVING max(created_at) < now() - interval '12 months'
    ) AS stream
    WHERE t.pham_vi = 'nhom'
      AND (t.cohort_id, t.nguoi_hoi_id) = (stream.cohort_id, stream.nguoi_hoi_id)
    RETURNING t.cohort_id, t.nguoi_hoi_id
  )
  SELECT count(DISTINCT (cohort_id, nguoi_hoi_id)) INTO dem FROM qua_han;
  so_luong := so_luong + dem;

  WITH qua_han AS (
    DELETE FROM he_thong.assistant_turns AS t
    USING (
      SELECT zalo_chat_id, nguoi_hoi_id
      FROM he_thong.assistant_turns
      WHERE pham_vi = 'noi_bo'
      GROUP BY zalo_chat_id, nguoi_hoi_id
      HAVING max(created_at) < now() - interval '12 months'
    ) AS stream
    WHERE t.pham_vi = 'noi_bo'
      AND (t.zalo_chat_id, t.nguoi_hoi_id) = (stream.zalo_chat_id, stream.nguoi_hoi_id)
    RETURNING t.zalo_chat_id, t.nguoi_hoi_id
  )
  SELECT count(DISTINCT (zalo_chat_id, nguoi_hoi_id)) INTO dem FROM qua_han;
  so_luong := so_luong + dem;

  RETURN so_luong;
END
$fn$;

COMMENT ON FUNCTION he_thong.xoa_lich_su_tro_ly_qua_han() IS
  'Xoá luồng lịch sử trợ lý có lượt cuối cũ hơn 12 tháng; rieng và giang_vien theo người dùng, nhóm theo người hỏi; chỉ worker gọi.';

DO $$
BEGIN
  REVOKE ALL ON FUNCTION he_thong.xoa_lich_su_tro_ly_qua_han() FROM PUBLIC;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_worker_user') THEN
    REVOKE ALL ON FUNCTION he_thong.xoa_lich_su_tro_ly_qua_han() FROM hnca_worker_user;
    GRANT EXECUTE ON FUNCTION he_thong.xoa_lich_su_tro_ly_qua_han() TO hnca_worker_user;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    REVOKE ALL ON FUNCTION he_thong.xoa_lich_su_tro_ly_qua_han() FROM hnca_api_user;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user') THEN
    REVOKE ALL ON FUNCTION he_thong.xoa_lich_su_tro_ly_qua_han() FROM hnca_zalobot_user;
  END IF;
END
$$;

COMMIT;
