-- =============================================================================
-- HNCA — Migration 024: danh xưng, log lần gửi SĐT, loai 'typing', rút quyền đọc của worker
-- =============================================================================
-- Nguồn: .ai/DR-zalo-T3b-va.md §2a (chặn dò SĐT), §2b (danh xưng), §2e (worker), §2g (typing).
--
-- Idempotent: mọi câu chạy lại được từng câu một (PROD áp tay từng statement).
-- Lưu ý sau bất kỳ lần `GRANT ALL`/`GRANT ... ON ALL TABLES` nào (CI baseline, file
-- db/grants/*): chạy lại file này để quyền về đúng.
-- =============================================================================

BEGIN;

-- 1. Danh xưng học viên tự chọn. Không phải giới tính, không bao giờ suy ra từ tên.
ALTER TABLE he_thong.nguoi_dung ADD COLUMN IF NOT EXISTS danh_xung TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'he_thong.nguoi_dung'::regclass
      AND conname = 'nguoi_dung_danh_xung_check'
  ) THEN
    ALTER TABLE he_thong.nguoi_dung
      ADD CONSTRAINT nguoi_dung_danh_xung_check CHECK (danh_xung IN ('anh', 'chi'));
  END IF;
END
$$;

COMMENT ON COLUMN he_thong.nguoi_dung.danh_xung IS
  'Cách học viên muốn được gọi: anh | chi. NULL = chưa chọn. Học viên tự chọn trên /ho-so; '
  'không phải giới tính và không bao giờ suy ra từ họ tên.';

-- 2. Log lần gửi SĐT qua bot, để giới hạn 5 lần / zalo_user_id / 24 giờ. Không chứa SĐT.
CREATE TABLE IF NOT EXISTS he_thong.zalo_link_phone_attempts (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  zalo_user_id TEXT NOT NULL,
  attempted_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_zalo_link_phone_attempts_user_time
  ON he_thong.zalo_link_phone_attempts (zalo_user_id, attempted_at);

COMMENT ON TABLE he_thong.zalo_link_phone_attempts IS
  'Mỗi dòng = một lần bot gửi SĐT hợp lệ của zalo_user_id lên api. Chỉ để đếm giới hạn dò SĐT; '
  'KHÔNG lưu SĐT hay kết quả khớp.';

-- 3. zalo_outbound_messages.loai thêm 'typing'. Tên constraint tra từ catalog, không đoán.
DO $$
DECLARE
  c RECORD;
BEGIN
  FOR c IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'he_thong.zalo_outbound_messages'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%loai%'
  LOOP
    EXECUTE format('ALTER TABLE he_thong.zalo_outbound_messages DROP CONSTRAINT %I', c.conname);
  END LOOP;

  ALTER TABLE he_thong.zalo_outbound_messages
    ADD CONSTRAINT zalo_outbound_messages_loai_check
    CHECK (loai IN ('reply', 'group_reply', 'notice', 'echo', 'notification', 'typing'));
END
$$;

-- 4. Quyền.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    GRANT USAGE ON SCHEMA he_thong TO hnca_api_user;
    REVOKE ALL ON he_thong.zalo_link_phone_attempts FROM hnca_api_user;
    GRANT SELECT, INSERT ON he_thong.zalo_link_phone_attempts TO hnca_api_user;
    GRANT USAGE, SELECT ON SEQUENCE he_thong.zalo_link_phone_attempts_id_seq TO hnca_api_user;
  ELSE
    RAISE NOTICE 'Bo qua GRANT: role hnca_api_user chua ton tai o moi truong nay.';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_worker_user') THEN
    REVOKE ALL ON he_thong.zalo_display_names FROM hnca_worker_user;
    REVOKE ALL ON he_thong.zalo_group_cohorts FROM hnca_worker_user;
    REVOKE ALL ON he_thong.zalo_outbound_messages FROM hnca_worker_user;
    REVOKE ALL ON he_thong.zalo_link_phone_attempts FROM hnca_worker_user;
  ELSE
    RAISE NOTICE 'Bo qua REVOKE: role hnca_worker_user chua ton tai o moi truong nay.';
  END IF;
END
$$;

COMMIT;
