-- =============================================================================
-- HNCA — Migration 020: Số điện thoại chuẩn hoá cho so khớp học viên
-- =============================================================================

BEGIN;

ALTER TABLE he_thong.nguoi_dung
  ADD COLUMN IF NOT EXISTS sdt_chuan TEXT GENERATED ALWAYS AS (
    CASE
      WHEN sdt IS NULL THEN NULL
      WHEN NULLIF(regexp_replace(sdt, '[^0-9]', '', 'g'), '') IS NULL THEN NULL
      WHEN regexp_replace(sdt, '[^0-9]', '', 'g') ~ '^84[0-9]{9}$'
        THEN '0' || substr(regexp_replace(sdt, '[^0-9]', '', 'g'), 3)
      ELSE regexp_replace(sdt, '[^0-9]', '', 'g')
    END
  ) STORED;

CREATE UNIQUE INDEX IF NOT EXISTS uq_nguoi_dung_sdt_chuan_present
  ON he_thong.nguoi_dung (sdt_chuan)
  WHERE sdt_chuan IS NOT NULL;

COMMENT ON COLUMN he_thong.nguoi_dung.sdt_chuan IS
  'Số điện thoại chỉ gồm chữ số; dạng 84 với đúng chín chữ số phía sau đổi sang dạng 0.';

COMMIT;
