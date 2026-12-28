BEGIN;

CREATE TABLE IF NOT EXISTS he_thong.zalo_group_cohorts (
  zalo_chat_id TEXT PRIMARY KEY,
  cohort_id    BIGINT NOT NULL REFERENCES lop_hoc.cohorts(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by   BIGINT REFERENCES he_thong.nguoi_dung(id)
);

CREATE TABLE IF NOT EXISTS he_thong.zalo_outbound_messages (
  id      BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  thang   TEXT NOT NULL CHECK (thang ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  chat_id TEXT NOT NULL,
  loai    TEXT NOT NULL CHECK (loai IN ('reply', 'group_reply', 'notice', 'echo', 'notification')),
  sent_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_zalo_outbound_messages_thang
  ON he_thong.zalo_outbound_messages(thang);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    GRANT USAGE ON SCHEMA he_thong TO hnca_api_user;
    REVOKE ALL ON he_thong.zalo_group_cohorts FROM hnca_api_user;
    REVOKE ALL ON he_thong.zalo_outbound_messages FROM hnca_api_user;
    GRANT SELECT ON he_thong.zalo_group_cohorts TO hnca_api_user;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user') THEN
    GRANT USAGE ON SCHEMA he_thong TO hnca_zalobot_user;
    REVOKE ALL ON he_thong.zalo_group_cohorts FROM hnca_zalobot_user;
    REVOKE ALL ON he_thong.zalo_outbound_messages FROM hnca_zalobot_user;
    GRANT SELECT, INSERT ON he_thong.zalo_outbound_messages TO hnca_zalobot_user;
    GRANT USAGE, SELECT ON SEQUENCE he_thong.zalo_outbound_messages_id_seq TO hnca_zalobot_user;
  END IF;
END
$$;

COMMIT;
