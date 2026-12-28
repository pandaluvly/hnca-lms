-- =============================================================================
-- HNCA — Migration 029: tệp đính kèm riêng của lượt Bé Thông
-- =============================================================================

BEGIN;

ALTER TABLE he_thong.assistant_turns
  ADD COLUMN IF NOT EXISTS tep_key TEXT,
  ADD COLUMN IF NOT EXISTS tep_mime TEXT,
  ADD COLUMN IF NOT EXISTS tep_ten TEXT;

CREATE TABLE IF NOT EXISTS he_thong.tep_tro_ly_cho_xoa (
  tep_key TEXT PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DO $$
DECLARE
  constraint_name TEXT;
BEGIN
  FOR constraint_name IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'he_thong.assistant_turns'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%char_length(noi_dung)%'
  LOOP
    EXECUTE format('ALTER TABLE he_thong.assistant_turns DROP CONSTRAINT %I', constraint_name);
  END LOOP;

  ALTER TABLE he_thong.assistant_turns
    ADD CONSTRAINT assistant_turns_tep_all_or_none_check
      CHECK (
        (tep_key IS NULL AND tep_mime IS NULL AND tep_ten IS NULL)
        OR (tep_key IS NOT NULL AND tep_mime IS NOT NULL AND tep_ten IS NOT NULL)
      ),
    ADD CONSTRAINT assistant_turns_tep_mime_check
      CHECK (
        tep_mime IS NULL OR tep_mime IN (
          'image/jpeg',
          'image/png',
          'image/webp',
          'application/pdf',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'text/plain',
          'text/csv'
        )
      ),
    ADD CONSTRAINT assistant_turns_tep_ten_check
      CHECK (tep_ten IS NULL OR char_length(tep_ten) BETWEEN 1 AND 255),
    ADD CONSTRAINT assistant_turns_tep_hoc_vien_check
      CHECK (vai = 'hoc_vien' OR tep_key IS NULL),
    ADD CONSTRAINT assistant_turns_noi_dung_check
      CHECK (
        char_length(noi_dung) BETWEEN 1 AND 8000
        OR (noi_dung = '' AND tep_key IS NOT NULL)
      );
END
$$;

CREATE OR REPLACE FUNCTION he_thong.liet_ke_tep_tro_ly_cho_xoa()
RETURNS TABLE(tep_key TEXT)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT q.tep_key
  FROM he_thong.tep_tro_ly_cho_xoa AS q
$fn$;

CREATE OR REPLACE FUNCTION he_thong.chuyen_tep_tro_ly_qua_han_vao_hang_cho()
RETURNS TABLE(tep_key TEXT)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
  WITH moved AS (
    UPDATE he_thong.assistant_turns AS t
    SET tep_key = NULL, tep_mime = NULL, tep_ten = NULL
    FROM (
      SELECT id, tep_key AS moved_key
      FROM he_thong.assistant_turns
      WHERE tep_key IS NOT NULL
        AND created_at < now() - interval '90 days'
    ) AS candidates
    WHERE t.id = candidates.id
    RETURNING candidates.moved_key
  ), enqueued AS (
    INSERT INTO he_thong.tep_tro_ly_cho_xoa (tep_key)
    SELECT moved_key FROM moved
    ON CONFLICT (tep_key) DO NOTHING
  )
  SELECT moved_key AS tep_key FROM moved
$fn$;

CREATE OR REPLACE FUNCTION he_thong.xoa_tep_tro_ly_cho_xoa(tep_keys TEXT[])
RETURNS BIGINT
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
  WITH removed AS (
    DELETE FROM he_thong.tep_tro_ly_cho_xoa
    WHERE tep_key = ANY(tep_keys)
    RETURNING 1
  )
  SELECT count(*)::BIGINT FROM removed
$fn$;

REVOKE ALL ON he_thong.tep_tro_ly_cho_xoa FROM PUBLIC;
REVOKE ALL ON FUNCTION he_thong.liet_ke_tep_tro_ly_cho_xoa() FROM PUBLIC;
REVOKE ALL ON FUNCTION he_thong.chuyen_tep_tro_ly_qua_han_vao_hang_cho() FROM PUBLIC;
REVOKE ALL ON FUNCTION he_thong.xoa_tep_tro_ly_cho_xoa(TEXT[]) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    REVOKE ALL ON he_thong.tep_tro_ly_cho_xoa FROM hnca_api_user;
    GRANT SELECT (tep_key), INSERT, DELETE ON he_thong.tep_tro_ly_cho_xoa TO hnca_api_user;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_worker_user') THEN
    REVOKE ALL ON he_thong.tep_tro_ly_cho_xoa FROM hnca_worker_user;
    GRANT EXECUTE ON FUNCTION he_thong.liet_ke_tep_tro_ly_cho_xoa() TO hnca_worker_user;
    GRANT EXECUTE ON FUNCTION he_thong.chuyen_tep_tro_ly_qua_han_vao_hang_cho() TO hnca_worker_user;
    GRANT EXECUTE ON FUNCTION he_thong.xoa_tep_tro_ly_cho_xoa(TEXT[]) TO hnca_worker_user;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user') THEN
    REVOKE ALL ON he_thong.tep_tro_ly_cho_xoa FROM hnca_zalobot_user;
  END IF;
END
$$;

COMMIT;
