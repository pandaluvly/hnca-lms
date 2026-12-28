-- =============================================================================
-- HNCA — Migration 034: số lượt nộp bài tập mặc định là 10
-- =============================================================================
-- `lop_hoc.assignments.max_attempts` mặc định 10. Bài tập đang có ít hơn 10 lượt được nâng lên 10;
-- bài từ 10 lượt trở lên giữ nguyên.
--
-- Idempotent: chạy lại thì SET DEFAULT không đổi gì và UPDATE không khớp dòng nào.
-- Không đổi quyền: cột có sẵn, không GRANT/REVOKE.

BEGIN;

ALTER TABLE lop_hoc.assignments ALTER COLUMN max_attempts SET DEFAULT 10;

UPDATE lop_hoc.assignments SET max_attempts = 10 WHERE max_attempts < 10;

COMMIT;
