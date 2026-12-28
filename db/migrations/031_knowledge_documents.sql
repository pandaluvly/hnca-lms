-- Tài liệu cho Bé Thông theo phạm vi khoá hoặc lớp (`.ai/DC-be-thong-tai-lieu-khoa-lop.md` §3.1).
--
-- Mỗi dòng là một tệp trên R2 thuộc ĐÚNG MỘT phạm vi: `course` (mọi lớp của khoá tra được) hoặc
-- `cohort` (chỉ lớp đó). `apps/ingestion` đọc dòng chưa nạp, ghi chunk vào Qdrant với payload
-- `scope`/`course_id`/`cohort_id`; `apps/api` lọc theo phạm vi của học viên TRONG lệnh query.
--
-- Quyền:
--   hnca_api_user    SELECT, INSERT, UPDATE — không DELETE (xoá là soft delete qua `deleted_at`).
--   hnca_worker_user không có quyền nào.
--   hnca_zalobot_user không có quyền nào.
--   hnca_ingestion_user (`apps/ingestion`, env `INGESTION_DATABASE_URL`): USAGE schema lop_hoc,
--     SELECT trên đúng 4 bảng ingestion đọc (curriculum_versions, lessons, lesson_resources,
--     knowledge_documents) và UPDATE theo cột (ingest_status, ingested_at) trên
--     knowledge_documents. Không INSERT/DELETE, không bảng nào khác.
--
-- Role tạo tay ngoài migration (giống 014): `db/run-migrations.mjs` không đặt được mật khẩu an
-- toàn. Mọi GRANT/REVOKE có guard `IF EXISTS`; tạo role xong thì chạy lại file này.
BEGIN;

CREATE TABLE IF NOT EXISTS lop_hoc.knowledge_documents (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  scope           TEXT NOT NULL CHECK (scope IN ('course', 'cohort')),
  course_id       BIGINT REFERENCES lop_hoc.courses(id),
  cohort_id       BIGINT REFERENCES lop_hoc.cohorts(id),
  title           TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  storage_key     TEXT NOT NULL,
  mime_type       TEXT NOT NULL,
  file_size_bytes BIGINT NOT NULL CHECK (file_size_bytes > 0 AND file_size_bytes <= 20971520),
  uploaded_by     BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  ingest_status   TEXT NOT NULL DEFAULT 'pending' CHECK (ingest_status IN ('pending', 'ingested', 'failed')),
  ingested_at     TIMESTAMPTZ,
  deleted_at      TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_kd_scope CHECK (
    (scope = 'course' AND course_id IS NOT NULL AND cohort_id IS NULL) OR
    (scope = 'cohort' AND cohort_id IS NOT NULL AND course_id IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_knowledge_documents_course
  ON lop_hoc.knowledge_documents (course_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_knowledge_documents_cohort
  ON lop_hoc.knowledge_documents (cohort_id) WHERE deleted_at IS NULL;

COMMENT ON TABLE lop_hoc.knowledge_documents IS
  'Tài liệu Bé Thông tra theo khoá (scope=course) hoặc lớp (scope=cohort). Xoá mềm qua deleted_at.';

REVOKE ALL ON lop_hoc.knowledge_documents FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    REVOKE ALL ON lop_hoc.knowledge_documents FROM hnca_api_user;
    GRANT SELECT, INSERT, UPDATE ON lop_hoc.knowledge_documents TO hnca_api_user;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_worker_user') THEN
    REVOKE ALL ON lop_hoc.knowledge_documents FROM hnca_worker_user;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user') THEN
    REVOKE ALL ON lop_hoc.knowledge_documents FROM hnca_zalobot_user;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_ingestion_user') THEN
    GRANT USAGE ON SCHEMA lop_hoc TO hnca_ingestion_user;
    REVOKE ALL ON lop_hoc.curriculum_versions, lop_hoc.lessons, lop_hoc.lesson_resources,
      lop_hoc.knowledge_documents FROM hnca_ingestion_user;
    GRANT SELECT ON lop_hoc.curriculum_versions, lop_hoc.lessons, lop_hoc.lesson_resources,
      lop_hoc.knowledge_documents TO hnca_ingestion_user;
    GRANT UPDATE (ingest_status, ingested_at) ON lop_hoc.knowledge_documents TO hnca_ingestion_user;
  END IF;
END
$$;

COMMIT;
