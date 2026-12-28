-- =============================================================================
-- HNCA — Migration 038: công tắc hiện course trên trang "Khóa học" của học viên
-- =============================================================================
-- `.ai/DC-khoa-hoc-danh-muc.md`. Mặc định TẮT: course chỉ hiện khi quản trị bật. Khác
-- `is_published` (mặc định TRUE, không ai đặt được qua API).
-- Không đổi quyền bảng. Idempotent.
-- =============================================================================

BEGIN;

ALTER TABLE lop_hoc.courses
  ADD COLUMN IF NOT EXISTS hien_tren_danh_muc BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN lop_hoc.courses.hien_tren_danh_muc IS
  'TRUE = hiện trên trang Khóa học của học viên (/khoa-hoc). Quản trị bật/tắt.';

COMMIT;
