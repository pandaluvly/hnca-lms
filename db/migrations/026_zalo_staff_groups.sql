BEGIN;

CREATE TABLE IF NOT EXISTS he_thong.zalo_staff_groups (
  id           BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,
  zalo_chat_id TEXT PRIMARY KEY,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by   BIGINT REFERENCES he_thong.nguoi_dung(id),
  removed_at   TIMESTAMPTZ,
  removed_by   BIGINT REFERENCES he_thong.nguoi_dung(id),
  CONSTRAINT zalo_staff_groups_removal_check
    CHECK ((removed_at IS NULL) = (removed_by IS NULL))
);

ALTER TABLE he_thong.zalo_staff_groups
  ADD COLUMN IF NOT EXISTS id BIGINT GENERATED ALWAYS AS IDENTITY;
CREATE UNIQUE INDEX IF NOT EXISTS uq_zalo_staff_groups_id ON he_thong.zalo_staff_groups (id);

CREATE OR REPLACE FUNCTION he_thong.enforce_zalo_group_assignment_exclusion()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(NEW.zalo_chat_id));
  IF TG_TABLE_NAME = 'zalo_group_cohorts' THEN
    IF EXISTS (SELECT 1 FROM he_thong.zalo_staff_groups WHERE zalo_chat_id = NEW.zalo_chat_id AND removed_at IS NULL) THEN
      RAISE EXCEPTION 'ZALO_GROUP_ASSIGNMENT_CONFLICT' USING ERRCODE = '23505';
    END IF;
  ELSIF NEW.removed_at IS NULL AND EXISTS (SELECT 1 FROM he_thong.zalo_group_cohorts WHERE zalo_chat_id = NEW.zalo_chat_id) THEN
    RAISE EXCEPTION 'ZALO_GROUP_ASSIGNMENT_CONFLICT' USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS trg_zalo_group_cohorts_assignment_exclusion ON he_thong.zalo_group_cohorts;
CREATE TRIGGER trg_zalo_group_cohorts_assignment_exclusion
BEFORE INSERT OR UPDATE OF zalo_chat_id ON he_thong.zalo_group_cohorts
FOR EACH ROW EXECUTE FUNCTION he_thong.enforce_zalo_group_assignment_exclusion();
DROP TRIGGER IF EXISTS trg_zalo_staff_groups_assignment_exclusion ON he_thong.zalo_staff_groups;
CREATE TRIGGER trg_zalo_staff_groups_assignment_exclusion
BEFORE INSERT OR UPDATE OF zalo_chat_id, removed_at ON he_thong.zalo_staff_groups
FOR EACH ROW EXECUTE FUNCTION he_thong.enforce_zalo_group_assignment_exclusion();

COMMENT ON TABLE he_thong.zalo_staff_groups IS
  'Nhóm Zalo nội bộ được gắn qua trang quản trị. Gỡ nhóm giữ hàng và ghi removed_at/removed_by.';

CREATE OR REPLACE VIEW he_thong.v_zalo_seen_groups (chat_id, last_seen, recent_sender_names) AS
WITH seen_groups AS (
  SELECT event.chat_id, max(event.received_at) AS last_seen
  FROM he_thong.zalo_inbox_events AS event
  WHERE event.chat_type = 'GROUP'
  GROUP BY event.chat_id
),
latest_senders AS (
  SELECT DISTINCT ON (event.chat_id, event.from_display_name)
    event.chat_id,
    event.from_display_name,
    event.received_at,
    event.id
  FROM he_thong.zalo_inbox_events AS event
  WHERE event.chat_type = 'GROUP'
    AND event.is_bot = FALSE
    AND NULLIF(btrim(event.from_display_name), '') IS NOT NULL
  ORDER BY event.chat_id, event.from_display_name, event.received_at DESC, event.id DESC
),
recent_senders AS (
  SELECT ranked.chat_id, array_agg(ranked.from_display_name ORDER BY ranked.received_at DESC, ranked.id DESC) AS names
  FROM (
    SELECT sender.*, row_number() OVER (
      PARTITION BY sender.chat_id ORDER BY sender.received_at DESC, sender.id DESC
    ) AS rank
    FROM latest_senders AS sender
  ) AS ranked
  WHERE ranked.rank <= 3
  GROUP BY ranked.chat_id
)
SELECT groups.chat_id, groups.last_seen, COALESCE(senders.names, ARRAY[]::TEXT[]) AS recent_sender_names
FROM seen_groups AS groups
LEFT JOIN recent_senders AS senders ON senders.chat_id = groups.chat_id;

COMMENT ON VIEW he_thong.v_zalo_seen_groups IS
  'Danh sách nhóm Zalo bot đã thấy, với lần cuối có tin và tối đa ba tên người gửi gần nhất.';

ALTER TABLE he_thong.assistant_turns ADD COLUMN IF NOT EXISTS zalo_chat_id TEXT;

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
        conname IN ('assistant_turns_pham_vi_check', 'assistant_turns_rieng_check', 'assistant_turns_nhom_check', 'assistant_turns_kenh_check')
        OR pg_get_constraintdef(oid) LIKE '%pham_vi%'
      )
  LOOP
    EXECUTE format('ALTER TABLE he_thong.assistant_turns DROP CONSTRAINT %I', constraint_name);
  END LOOP;

  ALTER TABLE he_thong.assistant_turns
    ADD CONSTRAINT assistant_turns_pham_vi_check
      CHECK (pham_vi IN ('rieng', 'nhom', 'noi_bo')),
    ADD CONSTRAINT assistant_turns_rieng_check
      CHECK (pham_vi <> 'rieng' OR (user_id IS NOT NULL AND cohort_id IS NULL AND zalo_chat_id IS NULL)),
    ADD CONSTRAINT assistant_turns_nhom_check
      CHECK (pham_vi <> 'nhom' OR (cohort_id IS NOT NULL AND zalo_chat_id IS NULL)),
    ADD CONSTRAINT assistant_turns_noi_bo_check
      CHECK (pham_vi <> 'noi_bo' OR (cohort_id IS NULL AND zalo_chat_id IS NOT NULL)),
    ADD CONSTRAINT assistant_turns_kenh_check
      CHECK (kenh IN ('web', 'zalo', 'zalo_group', 'zalo_staff_group'));
END
$$;

CREATE INDEX IF NOT EXISTS idx_assistant_turns_noi_bo
  ON he_thong.assistant_turns (zalo_chat_id, created_at) WHERE pham_vi = 'noi_bo';

COMMENT ON TABLE he_thong.assistant_turns IS
  'Câu hỏi và câu trả lời cuối của Bé Thông, theo luồng rieng, nhom hoặc noi_bo. Không lưu kết quả tool.';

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

  WITH qua_han AS (
    DELETE FROM he_thong.assistant_turns t
    WHERE t.pham_vi = 'noi_bo'
      AND t.zalo_chat_id IN (
        SELECT zalo_chat_id FROM he_thong.assistant_turns
        WHERE pham_vi = 'noi_bo'
        GROUP BY zalo_chat_id
        HAVING max(created_at) < now() - interval '12 months'
      )
    RETURNING t.zalo_chat_id
  )
  SELECT count(DISTINCT zalo_chat_id) INTO dem FROM qua_han;
  so_luong := so_luong + dem;

  RETURN so_luong;
END
$fn$;

REVOKE ALL ON he_thong.zalo_staff_groups FROM PUBLIC;
REVOKE ALL ON he_thong.v_zalo_seen_groups FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    GRANT USAGE ON SCHEMA he_thong TO hnca_api_user;
    REVOKE ALL ON he_thong.zalo_staff_groups FROM hnca_api_user;
    GRANT SELECT, INSERT, UPDATE ON he_thong.zalo_staff_groups TO hnca_api_user;
    REVOKE ALL ON he_thong.v_zalo_seen_groups FROM hnca_api_user;
    GRANT SELECT ON he_thong.v_zalo_seen_groups TO hnca_api_user;
    REVOKE ALL ON he_thong.zalo_inbox_events FROM hnca_api_user;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_worker_user') THEN
    REVOKE ALL ON he_thong.zalo_staff_groups FROM hnca_worker_user;
    REVOKE ALL ON he_thong.v_zalo_seen_groups FROM hnca_worker_user;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user') THEN
    REVOKE ALL ON he_thong.zalo_staff_groups FROM hnca_zalobot_user;
    REVOKE ALL ON he_thong.v_zalo_seen_groups FROM hnca_zalobot_user;
  END IF;
END
$$;

COMMIT;
