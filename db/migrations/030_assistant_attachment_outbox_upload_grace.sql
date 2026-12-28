-- Retry only attachments that have had time to finish their write-ahead upload.
BEGIN;

CREATE OR REPLACE FUNCTION he_thong.liet_ke_tep_tro_ly_cho_xoa()
RETURNS TABLE(tep_key TEXT)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT q.tep_key
  FROM he_thong.tep_tro_ly_cho_xoa AS q
  WHERE q.created_at < now() - interval '1 hour'
$fn$;

COMMIT;
