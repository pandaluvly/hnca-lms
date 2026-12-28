-- HNCA — Migration 048: link mời nhóm Zalo của lớp cho email sau ghi danh.
BEGIN;

ALTER TABLE lop_hoc.cohorts
  ADD COLUMN IF NOT EXISTS zalo_group_invite_url TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_cohorts_zalo_group_invite_url'
      AND conrelid = 'lop_hoc.cohorts'::regclass
  ) THEN
    ALTER TABLE lop_hoc.cohorts
      ADD CONSTRAINT chk_cohorts_zalo_group_invite_url
      CHECK (
        zalo_group_invite_url IS NULL
        OR (char_length(zalo_group_invite_url) <= 300 AND zalo_group_invite_url ~ '^https://zalo[.]me/g/.+')
      );
  END IF;
END $$;

COMMIT;
