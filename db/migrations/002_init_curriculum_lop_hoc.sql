-- =============================================================================
-- HNCA — Migration 002: Curriculum & Versioning Engine (schema `lop_hoc`)
-- =============================================================================
-- Nguồn sự thật : SPEC-web.md v4.8 §3.2
-- Owner service : hnca-api (worker chỉ READ)
-- Phụ thuộc     : 001 (he_thong.nguoi_dung)
-- =============================================================================
-- INVARIANT NGHIỆP VỤ ĐƯỢC ENFORCE Ở ĐÂY:
--   INV-002: curriculum_version đã `published` là BẤT BIẾN. Không sửa lesson/assignment.
--            (enforce ở application layer — DB không chặn được vì cần cho phép archive)
--   INV-003: không publish version rỗng (>= 1 lesson). Enforce ở application layer.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 5. Khoá học (Course) — container dài hạn
-- -----------------------------------------------------------------------------
CREATE TABLE lop_hoc.courses (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slug                TEXT NOT NULL UNIQUE,
  title               TEXT NOT NULL,
  description         TEXT,
  thumbnail_key       TEXT,
  is_published        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- -----------------------------------------------------------------------------
-- 6. Phiên bản giáo trình (Curriculum Versions) — bất biến sau khi published
-- -----------------------------------------------------------------------------
CREATE TABLE lop_hoc.curriculum_versions (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  course_id           BIGINT NOT NULL REFERENCES lop_hoc.courses(id),
  version_code        TEXT NOT NULL,
  title               TEXT NOT NULL,
  status              TEXT NOT NULL DEFAULT 'draft'
                      CHECK (status IN ('draft', 'published', 'archived')),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(course_id, version_code)
);

CREATE INDEX idx_curriculum_versions_course_id ON lop_hoc.curriculum_versions(course_id);

COMMENT ON TABLE lop_hoc.curriculum_versions IS
  'INV-002: version `published` là bất biến. Muốn sửa nội dung -> clone sang version draft mới.';

-- -----------------------------------------------------------------------------
-- 7. Bài học (Lessons)
-- -----------------------------------------------------------------------------
CREATE TABLE lop_hoc.lessons (
  id                    BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  curriculum_version_id BIGINT NOT NULL REFERENCES lop_hoc.curriculum_versions(id),
  order_index           INT NOT NULL,
  title                 TEXT NOT NULL,
  description           TEXT,
  video_provider        TEXT DEFAULT 'youtube'
                        CHECK (video_provider IN ('youtube', 'cloudflare_stream')),
  video_id              TEXT,
  completion_policy     TEXT NOT NULL DEFAULT 'video_and_submission'
                        CHECK (completion_policy IN (
                          'video_only', 'video_and_submission', 'submission_passed', 'manual'
                        )),
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Thứ tự bài học phải duy nhất trong một version (chống hiển thị sai thứ tự).
  UNIQUE(curriculum_version_id, order_index)
);

CREATE INDEX idx_lessons_curriculum_version_id ON lop_hoc.lessons(curriculum_version_id);

-- -----------------------------------------------------------------------------
-- 8. Bài tập về nhà (Assignments) — 1-1 với lesson
-- -----------------------------------------------------------------------------
CREATE TABLE lop_hoc.assignments (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  lesson_id           BIGINT NOT NULL UNIQUE REFERENCES lop_hoc.lessons(id),
  title               TEXT NOT NULL,
  prompt_markdown     TEXT NOT NULL,
  max_score           NUMERIC(4,2) NOT NULL DEFAULT 10.0 CHECK (max_score > 0),
  passing_score       NUMERIC(4,2) NOT NULL DEFAULT 5.0 CHECK (passing_score >= 0),
  max_attempts        INT NOT NULL DEFAULT 3 CHECK (max_attempts > 0),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_passing_le_max CHECK (passing_score <= max_score)
);

-- -----------------------------------------------------------------------------
-- 9. Học liệu (Lesson Resources)
-- -----------------------------------------------------------------------------
CREATE TABLE lop_hoc.lesson_resources (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  lesson_id           BIGINT NOT NULL REFERENCES lop_hoc.lessons(id),
  title               TEXT NOT NULL,
  -- CONTRA-13 (đóng): vocabulary chuẩn là `template_file`, KHÔNG phải `json_template`.
  -- API-BOT-21 phải trả đúng literal này, không dịch sang tên khác.
  resource_type       TEXT NOT NULL
                      CHECK (resource_type IN ('slide_pdf', 'template_file', 'external_link')),
  storage_key         TEXT,
  external_url        TEXT,
  file_size_bytes     BIGINT CHECK (file_size_bytes IS NULL OR file_size_bytes >= 0),
  -- Resource lưu trên R2 phải có storage_key; resource link ngoài phải có external_url.
  CONSTRAINT chk_resource_location CHECK (
    (resource_type = 'external_link' AND external_url IS NOT NULL)
    OR (resource_type <> 'external_link' AND storage_key IS NOT NULL)
  )
);

CREATE INDEX idx_lesson_resources_lesson ON lop_hoc.lesson_resources(lesson_id);

COMMENT ON COLUMN lop_hoc.lesson_resources.storage_key IS
  'Khoá object trên R2. TUYỆT ĐỐI KHÔNG expose ra client — chỉ trả presigned GET URL.';

COMMIT;
