-- =============================================================================
-- HNCA — Migration 028: luồng lịch sử nhóm riêng theo người hỏi
-- =============================================================================
-- `nhom` = (cohort_id, nguoi_hoi_id), `noi_bo` = (zalo_chat_id, nguoi_hoi_id).
-- Lịch sử cũ được ghép theo cặp đã ghi liên tiếp trong cùng phien_id; hàng không
-- ghép được bị xoá vì không còn xác định được chủ luồng.
-- =============================================================================

BEGIN;

ALTER TABLE he_thong.assistant_turns
  ADD COLUMN IF NOT EXISTS nguoi_hoi_id BIGINT REFERENCES he_thong.nguoi_dung(id) ON DELETE CASCADE;

UPDATE he_thong.assistant_turns
SET nguoi_hoi_id = user_id
WHERE pham_vi IN ('nhom', 'noi_bo')
  AND vai = 'hoc_vien'
  AND nguoi_hoi_id IS NULL
  AND user_id IS NOT NULL;

WITH ordered_turns AS (
  SELECT
    id,
    vai,
    nguoi_hoi_id,
    lag(vai) OVER stream_order AS previous_vai,
    lag(nguoi_hoi_id) OVER stream_order AS previous_nguoi_hoi_id
  FROM he_thong.assistant_turns
  WHERE pham_vi IN ('nhom', 'noi_bo')
  WINDOW stream_order AS (PARTITION BY pham_vi, phien_id ORDER BY created_at, id)
), paired_replies AS (
  SELECT id, previous_nguoi_hoi_id AS nguoi_hoi_id
  FROM ordered_turns
  WHERE vai = 'be_thong'
    AND nguoi_hoi_id IS NULL
    AND previous_vai = 'hoc_vien'
    AND previous_nguoi_hoi_id IS NOT NULL
)
UPDATE he_thong.assistant_turns AS reply
SET nguoi_hoi_id = paired_replies.nguoi_hoi_id
FROM paired_replies
WHERE reply.id = paired_replies.id;

DELETE FROM he_thong.assistant_turns
WHERE pham_vi IN ('nhom', 'noi_bo')
  AND nguoi_hoi_id IS NULL;

DO $$
DECLARE
  constraint_name TEXT;
BEGIN
  FOR constraint_name IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'he_thong.assistant_turns'::regclass
      AND contype = 'c'
      AND (
        conname IN ('assistant_turns_rieng_check', 'assistant_turns_nhom_check', 'assistant_turns_noi_bo_check')
        OR pg_get_constraintdef(oid) LIKE '%nguoi_hoi_id%'
      )
  LOOP
    EXECUTE format('ALTER TABLE he_thong.assistant_turns DROP CONSTRAINT %I', constraint_name);
  END LOOP;

  ALTER TABLE he_thong.assistant_turns
    ADD CONSTRAINT assistant_turns_rieng_check
      CHECK (pham_vi <> 'rieng' OR (user_id IS NOT NULL AND cohort_id IS NULL AND zalo_chat_id IS NULL AND nguoi_hoi_id IS NULL)),
    ADD CONSTRAINT assistant_turns_nhom_check
      CHECK (pham_vi <> 'nhom' OR (cohort_id IS NOT NULL AND zalo_chat_id IS NULL AND nguoi_hoi_id IS NOT NULL)),
    ADD CONSTRAINT assistant_turns_noi_bo_check
      CHECK (pham_vi <> 'noi_bo' OR (cohort_id IS NULL AND zalo_chat_id IS NOT NULL AND nguoi_hoi_id IS NOT NULL));
END
$$;

DROP INDEX IF EXISTS he_thong.idx_assistant_turns_nhom;
DROP INDEX IF EXISTS he_thong.idx_assistant_turns_noi_bo;
CREATE INDEX IF NOT EXISTS idx_assistant_turns_nhom_nguoi_hoi
  ON he_thong.assistant_turns (cohort_id, nguoi_hoi_id, created_at) WHERE pham_vi = 'nhom';
CREATE INDEX IF NOT EXISTS idx_assistant_turns_noi_bo_nguoi_hoi
  ON he_thong.assistant_turns (zalo_chat_id, nguoi_hoi_id, created_at) WHERE pham_vi = 'noi_bo';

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

COMMENT ON COLUMN he_thong.assistant_turns.nguoi_hoi_id IS
  'Chủ luồng nhóm: cùng một người hỏi trên cả lượt hoc_vien và be_thong; NULL cho luồng rieng.';
COMMENT ON FUNCTION he_thong.xoa_lich_su_tro_ly_qua_han() IS
  'Xoá luồng lịch sử trợ lý có lượt cuối cũ hơn 12 tháng; luồng nhóm khoá theo người hỏi; chỉ worker gọi.';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    REVOKE ALL ON he_thong.assistant_turns FROM hnca_api_user;
    GRANT SELECT, INSERT, DELETE ON he_thong.assistant_turns TO hnca_api_user;
    REVOKE ALL ON SEQUENCE he_thong.assistant_turns_id_seq FROM hnca_api_user;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_worker_user') THEN
    REVOKE ALL ON he_thong.assistant_turns FROM hnca_worker_user;
    REVOKE ALL ON SEQUENCE he_thong.assistant_turns_id_seq FROM hnca_worker_user;
    REVOKE ALL ON FUNCTION he_thong.xoa_lich_su_tro_ly_qua_han() FROM hnca_worker_user;
    GRANT EXECUTE ON FUNCTION he_thong.xoa_lich_su_tro_ly_qua_han() TO hnca_worker_user;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user') THEN
    REVOKE ALL ON he_thong.assistant_turns FROM hnca_zalobot_user;
    REVOKE ALL ON SEQUENCE he_thong.assistant_turns_id_seq FROM hnca_zalobot_user;
    REVOKE ALL ON FUNCTION he_thong.xoa_lich_su_tro_ly_qua_han() FROM hnca_zalobot_user;
  END IF;
END
$$;

COMMIT;
