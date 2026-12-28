-- =============================================================================
-- HNCA — Migration 032: cờ link bài nộp chưa kiểm được quyền truy cập
-- =============================================================================
-- `.ai/DC-nop-bai-qua-zalo.md` §2 C3: link học viên nộp qua Bé Thông mà server mở thử bị chặn
-- (429, chặn bot, lỗi khác) hoặc quá 5 s thì vẫn nhận, kèm cờ này để giảng viên biết link chưa
-- được xác nhận là mở công khai. Cờ chỉ bật được khi bài nộp có `external_url`.
--
-- Số 032: 031 đã dùng cho `031_knowledge_documents.sql` (PR #80).
-- Cột thêm vào bảng có sẵn nên kế thừa quyền cấp ở mức bảng cho `hnca_api_user`; không GRANT mới.

BEGIN;

ALTER TABLE lop_hoc.assignment_submissions
  ADD COLUMN IF NOT EXISTS link_access_unverified BOOLEAN NOT NULL DEFAULT false;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'assignment_submissions_link_unverified_has_url'
      AND conrelid = 'lop_hoc.assignment_submissions'::regclass
  ) THEN
    ALTER TABLE lop_hoc.assignment_submissions
      ADD CONSTRAINT assignment_submissions_link_unverified_has_url
      CHECK (NOT link_access_unverified OR external_url IS NOT NULL) NOT VALID;
  END IF;
END $$;

COMMIT;

-- VALIDATE ở transaction riêng, SAU khi COMMIT trên đã nhả khoá ACCESS EXCLUSIVE của ADD COLUMN/ADD
-- CONSTRAINT: lượt quét hàng cũ chỉ giữ SHARE UPDATE EXCLUSIVE, đọc/ghi bảng vẫn chạy. Runner
-- (`db/run-migrations.mjs`) gửi cả file bằng một `client.query` (simple query, không tự bọc
-- transaction) nên BEGIN/COMMIT trong file là ranh giới transaction thật. Chạy lại trên constraint đã
-- hợp lệ là no-op.
BEGIN;

ALTER TABLE lop_hoc.assignment_submissions
  VALIDATE CONSTRAINT assignment_submissions_link_unverified_has_url;

COMMIT;
