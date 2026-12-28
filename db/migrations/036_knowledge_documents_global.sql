-- =============================================================================
-- HNCA — Migration 036: tài liệu Bé Thông phạm vi `global` (kiến thức chung mọi khoá)
-- =============================================================================
-- `.ai/DC-tai-lieu-kien-thuc-chung.md`. Thêm phạm vi thứ ba cho `lop_hoc.knowledge_documents`:
-- `global` không gắn khoá cũng không gắn lớp (course_id NULL và cohort_id NULL). Nhánh course/cohort
-- giữ nguyên như migration 031.
--
-- Không đổi quyền bảng (031 đã cấp). Idempotent: ràng buộc drop theo tên rồi tạo lại; index
-- IF NOT EXISTS.
-- =============================================================================

BEGIN;

ALTER TABLE lop_hoc.knowledge_documents
  DROP CONSTRAINT IF EXISTS knowledge_documents_scope_check,
  DROP CONSTRAINT IF EXISTS chk_kd_scope;

ALTER TABLE lop_hoc.knowledge_documents
  ADD CONSTRAINT knowledge_documents_scope_check CHECK (scope IN ('course', 'cohort', 'global')),
  ADD CONSTRAINT chk_kd_scope CHECK (
    (scope = 'course' AND course_id IS NOT NULL AND cohort_id IS NULL) OR
    (scope = 'cohort' AND cohort_id IS NOT NULL AND course_id IS NULL) OR
    (scope = 'global' AND course_id IS NULL AND cohort_id IS NULL)
  );

CREATE INDEX IF NOT EXISTS idx_knowledge_documents_global
  ON lop_hoc.knowledge_documents (created_at) WHERE scope = 'global' AND deleted_at IS NULL;

COMMENT ON TABLE lop_hoc.knowledge_documents IS
  'Tài liệu Bé Thông theo phạm vi course | cohort | global (mọi khoá). Xoá mềm qua deleted_at.';

COMMIT;
