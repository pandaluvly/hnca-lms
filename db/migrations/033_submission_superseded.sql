-- =============================================================================
-- HNCA — Migration 033: bài nộp bị thay bằng bản nộp lại khi đang chờ chấm
-- =============================================================================
-- `.ai/DC-nop-lai-khi-cho-cham.md`: lượt đang `submitted` được học viên nộp lại ⇒ bản bị thay chuyển
-- `superseded` (giữ nguyên nội dung, upload, lịch sử), bản mới mang CÙNG `attempt_no`.
--   - `status` thêm giá trị `superseded`; cột `superseded_at` có giá trị khi và chỉ khi
--     `status = 'superseded'`.
--   - UNIQUE `(enrollment_id, assignment_id, attempt_no)` chỉ còn áp cho bản chưa bị thay (partial
--     index `uq_submissions_live_attempt`), để bản bị thay và bản thay nó cùng số lượt.
--   - `idx_submissions_pending_review` (`WHERE status = 'submitted'`) giữ nguyên: bản `superseded`
--     không bao giờ vào hàng đợi chấm.
--
-- Số 033: 031 thuộc PR #80, 032 thuộc PR #86. Không phụ thuộc hai migration đó.
-- Cột thêm vào bảng có sẵn nên kế thừa quyền UPDATE cấp ở mức bảng cho `hnca_api_user`; không GRANT
-- mới.
--
-- `CREATE UNIQUE INDEX` không dùng CONCURRENTLY: runner (`db/run-migrations.mjs`) gửi cả file bằng
-- một `client.query`, CONCURRENTLY không chạy được trong chuỗi nhiều câu. Index dựng dưới khoá SHARE
-- (chặn ghi, không chặn đọc) trong thời gian quét bảng.

BEGIN;

ALTER TABLE lop_hoc.assignment_submissions
  ADD COLUMN IF NOT EXISTS superseded_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'assignment_submissions_status_check_v2'
      AND conrelid = 'lop_hoc.assignment_submissions'::regclass
  ) THEN
    ALTER TABLE lop_hoc.assignment_submissions
      ADD CONSTRAINT assignment_submissions_status_check_v2
      CHECK (status IN ('submitted', 'needs_revision', 'passed', 'superseded')) NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'assignment_submissions_superseded_at_consistent'
      AND conrelid = 'lop_hoc.assignment_submissions'::regclass
  ) THEN
    ALTER TABLE lop_hoc.assignment_submissions
      ADD CONSTRAINT assignment_submissions_superseded_at_consistent
      CHECK ((status = 'superseded') = (superseded_at IS NOT NULL)) NOT VALID;
  END IF;
END $$;

ALTER TABLE lop_hoc.assignment_submissions
  DROP CONSTRAINT IF EXISTS assignment_submissions_status_check;

CREATE UNIQUE INDEX IF NOT EXISTS uq_submissions_live_attempt
  ON lop_hoc.assignment_submissions (enrollment_id, assignment_id, attempt_no)
  WHERE status <> 'superseded';

ALTER TABLE lop_hoc.assignment_submissions
  DROP CONSTRAINT IF EXISTS assignment_submissions_enrollment_id_assignment_id_attempt__key;

COMMIT;

-- VALIDATE ở transaction riêng, sau khi COMMIT trên đã nhả khoá ACCESS EXCLUSIVE: lượt quét hàng cũ
-- chỉ giữ SHARE UPDATE EXCLUSIVE, đọc/ghi bảng vẫn chạy. Runner không tự bọc transaction nên
-- BEGIN/COMMIT trong file là ranh giới transaction thật. Chạy lại trên constraint đã hợp lệ là no-op.
BEGIN;

ALTER TABLE lop_hoc.assignment_submissions
  VALIDATE CONSTRAINT assignment_submissions_status_check_v2;
ALTER TABLE lop_hoc.assignment_submissions
  VALIDATE CONSTRAINT assignment_submissions_superseded_at_consistent;

COMMIT;
