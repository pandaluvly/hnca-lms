-- =============================================================================
-- HNCA — Migration 059: bài tập bắt buộc theo buổi
-- =============================================================================
-- Chỉ thêm mới; không thu quyền hiện có của bất cứ role nào.
-- Mặc định mọi buổi đều bắt buộc; quản trị tắt từng buổi một.
-- =============================================================================

BEGIN;

ALTER TABLE lop_hoc.cohort_sessions
  ADD COLUMN IF NOT EXISTS bai_tap_bat_buoc BOOLEAN NOT NULL DEFAULT true;

COMMIT;
