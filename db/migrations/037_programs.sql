-- =============================================================================
-- HNCA — Migration 037: chương trình học gom các khoá
-- =============================================================================
-- `lop_hoc.programs` là tầng nhóm phía trên courses. Một course có thể chưa
-- thuộc program để giữ tương thích với đường tạo course hiện có.
-- =============================================================================

BEGIN;

CREATE TABLE lop_hoc.programs (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slug         TEXT NOT NULL UNIQUE,
  title        TEXT NOT NULL,
  description  TEXT,
  is_published BOOLEAN NOT NULL DEFAULT TRUE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE lop_hoc.courses
  ADD COLUMN program_id BIGINT REFERENCES lop_hoc.programs(id),
  ADD COLUMN sort_order INT NOT NULL DEFAULT 0;

CREATE INDEX idx_courses_program_sort_order
  ON lop_hoc.courses (program_id, sort_order, id);

INSERT INTO lop_hoc.programs (slug, title)
VALUES ('hung-nghiep-cung-ai', 'Hưng nghiệp cùng AI');

UPDATE lop_hoc.courses
SET program_id = (
  SELECT id FROM lop_hoc.programs WHERE slug = 'hung-nghiep-cung-ai'
);

REVOKE ALL ON lop_hoc.programs FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    GRANT SELECT, INSERT, UPDATE ON lop_hoc.programs TO hnca_api_user;
  ELSE
    RAISE NOTICE 'Migration 037: role hnca_api_user chưa tồn tại — chạy lại GRANT sau khi tạo role.';
  END IF;
END $$;

COMMIT;
