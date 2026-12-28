BEGIN;

CREATE OR REPLACE VIEW he_thong.zalo_display_names (zalo_user_id, display_name) AS
  SELECT DISTINCT ON (event.from_id)
    event.from_id AS zalo_user_id,
    event.from_display_name AS display_name
  FROM he_thong.zalo_inbox_events AS event
  WHERE event.chat_type = 'PRIVATE'
    AND event.is_bot = FALSE
    AND event.from_id IS NOT NULL
    AND NULLIF(btrim(event.from_display_name), '') IS NOT NULL
  ORDER BY event.from_id, event.received_at DESC, event.id DESC;

REVOKE ALL ON he_thong.zalo_display_names FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    GRANT USAGE ON SCHEMA he_thong TO hnca_api_user;
    REVOKE ALL ON he_thong.zalo_display_names FROM hnca_api_user;
    GRANT SELECT ON he_thong.zalo_display_names TO hnca_api_user;
  END IF;
END
$$;

COMMIT;
