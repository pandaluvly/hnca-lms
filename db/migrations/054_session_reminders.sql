BEGIN;

CREATE TABLE IF NOT EXISTS he_thong.zalo_session_reminders (
  id                   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  session_id           BIGINT NOT NULL REFERENCES lop_hoc.cohort_sessions(id),
  session_date_at_send TIMESTAMPTZ NOT NULL,
  zalo_chat_id         TEXT NOT NULL,
  status               TEXT NOT NULL DEFAULT 'pending'
                       CHECK (status IN ('pending', 'sent', 'failed')),
  failure_reason       TEXT CHECK (failure_reason IN ('send_failed', 'cap', 'cap_reserved_for_group')),
  claimed_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at              TIMESTAMPTZ,
  failed_at            TIMESTAMPTZ,
  CONSTRAINT zalo_session_reminders_state_check CHECK (
    (status = 'pending' AND failure_reason IS NULL AND sent_at IS NULL AND failed_at IS NULL)
    OR (status = 'sent' AND failure_reason IS NULL AND sent_at IS NOT NULL AND failed_at IS NULL)
    OR (status = 'failed' AND failure_reason IS NOT NULL AND sent_at IS NULL AND failed_at IS NOT NULL)
  ),
  UNIQUE (session_id, session_date_at_send, zalo_chat_id)
);

CREATE INDEX IF NOT EXISTS idx_zalo_session_reminders_session_date
  ON he_thong.zalo_session_reminders (session_id, session_date_at_send);

DO $$
DECLARE
  constraint_row RECORD;
BEGIN
  FOR constraint_row IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'he_thong.zalo_outbound_messages'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%loai%'
  LOOP
    EXECUTE format('ALTER TABLE he_thong.zalo_outbound_messages DROP CONSTRAINT %I', constraint_row.conname);
  END LOOP;

  ALTER TABLE he_thong.zalo_outbound_messages
    ADD CONSTRAINT zalo_outbound_messages_loai_check
    CHECK (loai IN ('reply', 'group_reply', 'notice', 'echo', 'notification', 'typing', 'session_reminder'));
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user') THEN
    GRANT USAGE ON SCHEMA he_thong, lop_hoc TO hnca_zalobot_user;

    REVOKE ALL ON he_thong.zalo_session_reminders FROM hnca_zalobot_user;
    GRANT SELECT, INSERT, UPDATE (status, failure_reason, sent_at, failed_at)
      ON he_thong.zalo_session_reminders TO hnca_zalobot_user;
    GRANT USAGE, SELECT ON SEQUENCE he_thong.zalo_session_reminders_id_seq TO hnca_zalobot_user;

    GRANT SELECT (zalo_chat_id, cohort_id) ON he_thong.zalo_group_cohorts TO hnca_zalobot_user;
    GRANT SELECT (user_id, zalo_user_id, unlinked_at) ON he_thong.zalo_links TO hnca_zalobot_user;
    GRANT SELECT (id, ho_ten, danh_xung) ON he_thong.nguoi_dung TO hnca_zalobot_user;

    GRANT SELECT (id, code, status) ON lop_hoc.cohorts TO hnca_zalobot_user;
    GRANT SELECT (id, cohort_id, lesson_id, session_date, status) ON lop_hoc.cohort_sessions TO hnca_zalobot_user;
    GRANT SELECT (cohort_id, user_id, status) ON lop_hoc.enrollments TO hnca_zalobot_user;
    GRANT SELECT (id, title) ON lop_hoc.lessons TO hnca_zalobot_user;
  END IF;
END
$$;

COMMIT;
