-- =============================================================================
-- HNCA — Migration 039: published curriculum snapshots and cohort reference access
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS lop_hoc.cohort_curriculum_access (
  cohort_id              BIGINT NOT NULL REFERENCES lop_hoc.cohorts(id) ON DELETE CASCADE,
  curriculum_version_id  BIGINT NOT NULL REFERENCES lop_hoc.curriculum_versions(id) ON DELETE RESTRICT,
  granted_by             BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  granted_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (cohort_id, curriculum_version_id)
);

CREATE INDEX IF NOT EXISTS idx_cohort_curriculum_access_version
  ON lop_hoc.cohort_curriculum_access (curriculum_version_id);

CREATE OR REPLACE FUNCTION lop_hoc.reject_published_curriculum_write()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  target_version_id BIGINT;
  prior_version_id BIGINT;
  target_status TEXT;
  prior_status TEXT;
BEGIN
  IF TG_TABLE_NAME = 'lessons' THEN
    target_version_id := NEW.curriculum_version_id;
    IF TG_OP = 'UPDATE' THEN
      prior_version_id := OLD.curriculum_version_id;
    END IF;
  ELSIF TG_TABLE_NAME = 'assignments' THEN
    SELECT l.curriculum_version_id INTO target_version_id
    FROM lop_hoc.lessons l
    WHERE l.id = NEW.lesson_id;
    IF TG_OP = 'UPDATE' THEN
      SELECT l.curriculum_version_id INTO prior_version_id
      FROM lop_hoc.lessons l
      WHERE l.id = OLD.lesson_id;
    END IF;
  ELSIF TG_TABLE_NAME = 'lesson_resources' THEN
    SELECT l.curriculum_version_id INTO target_version_id
    FROM lop_hoc.lessons l
    WHERE l.id = NEW.lesson_id;
    IF TG_OP = 'UPDATE' THEN
      SELECT l.curriculum_version_id INTO prior_version_id
      FROM lop_hoc.lessons l
      WHERE l.id = OLD.lesson_id;
    END IF;
  ELSE
    RAISE EXCEPTION 'Unsupported curriculum snapshot table: %', TG_TABLE_NAME;
  END IF;

  SELECT status INTO target_status
  FROM lop_hoc.curriculum_versions
  WHERE id = target_version_id
  FOR SHARE;

  SELECT status INTO prior_status
  FROM lop_hoc.curriculum_versions
  WHERE id = prior_version_id
  FOR SHARE;

  IF target_status IN ('published', 'archived') OR prior_status IN ('published', 'archived') THEN
    RAISE EXCEPTION 'Curriculum version % is immutable while %',
      COALESCE(prior_version_id, target_version_id), COALESCE(prior_status, target_status)
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER lessons_reject_published_curriculum_write
BEFORE INSERT OR UPDATE ON lop_hoc.lessons
FOR EACH ROW EXECUTE FUNCTION lop_hoc.reject_published_curriculum_write();

CREATE OR REPLACE TRIGGER assignments_reject_published_curriculum_write
BEFORE INSERT OR UPDATE ON lop_hoc.assignments
FOR EACH ROW EXECUTE FUNCTION lop_hoc.reject_published_curriculum_write();

CREATE OR REPLACE TRIGGER lesson_resources_reject_published_curriculum_write
BEFORE INSERT OR UPDATE ON lop_hoc.lesson_resources
FOR EACH ROW EXECUTE FUNCTION lop_hoc.reject_published_curriculum_write();

CREATE OR REPLACE FUNCTION lop_hoc.validate_cohort_curriculum_access()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  cohort_course_id BIGINT;
  cohort_pinned_version_id BIGINT;
  version_course_id BIGINT;
  version_status TEXT;
BEGIN
  SELECT course_id, curriculum_version_id INTO cohort_course_id, cohort_pinned_version_id
  FROM lop_hoc.cohorts
  WHERE id = NEW.cohort_id
  FOR SHARE;

  SELECT course_id, status INTO version_course_id, version_status
  FROM lop_hoc.curriculum_versions
  WHERE id = NEW.curriculum_version_id
  FOR SHARE;

  IF cohort_course_id IS NULL OR version_course_id IS NULL THEN
    RAISE EXCEPTION 'Cohort curriculum access requires existing cohort and curriculum version'
      USING ERRCODE = '23503';
  END IF;

  IF cohort_course_id <> version_course_id OR version_status <> 'published' THEN
    RAISE EXCEPTION 'Curriculum version % is not a published version of cohort % course',
      NEW.curriculum_version_id, NEW.cohort_id
      USING ERRCODE = 'P0001';
  END IF;

  -- "Newer" is creation order (`curriculum_versions.id` is an identity column). The pinned version
  -- and older ones are not reference material: granting them would expose lessons the cohort has not
  -- released yet through the granted-version read path.
  IF NEW.curriculum_version_id <= cohort_pinned_version_id THEN
    RAISE EXCEPTION 'Curriculum version % is not newer than the pinned version of cohort %',
      NEW.curriculum_version_id, NEW.cohort_id
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER cohort_curriculum_access_validate
BEFORE INSERT OR UPDATE ON lop_hoc.cohort_curriculum_access
FOR EACH ROW EXECUTE FUNCTION lop_hoc.validate_cohort_curriculum_access();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    GRANT SELECT, INSERT, DELETE ON lop_hoc.cohort_curriculum_access TO hnca_api_user;
    REVOKE UPDATE ON lop_hoc.cohort_curriculum_access FROM hnca_api_user;
  ELSE
    RAISE NOTICE 'Migration 039: role hnca_api_user chưa tồn tại — chạy lại GRANT sau khi tạo role.';
  END IF;
END $$;

COMMIT;
