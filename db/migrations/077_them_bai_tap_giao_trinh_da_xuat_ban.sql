-- =============================================================================
-- HNCA — Migration 077: thêm bài tập vào bài học của giáo trình đã xuất bản
-- =============================================================================
-- Bài tập về nhà thường được soạn sau buổi học, khi giáo trình của lớp đã `published`.
-- Hàm `lop_hoc.reject_published_curriculum_write()` cho phép đúng một việc trên version `published`:
-- INSERT một dòng `lop_hoc.assignments` (bài học chưa có bài tập; `lesson_id` UNIQUE giữ quan hệ 1-1).
--
-- Vẫn bị chặn như cũ:
--   * UPDATE `assignments` khi version cũ hoặc mới là `published`/`archived` (bài đã giao không bị sửa ngầm);
--   * INSERT `assignments` vào version `archived`;
--   * mọi INSERT/UPDATE `lessons` và `lesson_resources` trên version `published`/`archived`.
--
-- Idempotent: CREATE OR REPLACE FUNCTION. Trigger của 039 trỏ tới hàm theo tên nên không phải tạo lại.
-- Runner chạy mọi file theo thứ tự tên nên thân hàm trong DB là bản của file này (077 đứng sau 039).
-- =============================================================================

BEGIN;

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

  -- Ngoại lệ duy nhất: thêm bài tập mới vào bài học của version `published`.
  IF TG_TABLE_NAME = 'assignments' AND TG_OP = 'INSERT' AND target_status = 'published' THEN
    RETURN NEW;
  END IF;

  IF target_status IN ('published', 'archived') OR prior_status IN ('published', 'archived') THEN
    RAISE EXCEPTION 'Curriculum version % is immutable while %',
      COALESCE(prior_version_id, target_version_id), COALESCE(prior_status, target_status)
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

COMMIT;
