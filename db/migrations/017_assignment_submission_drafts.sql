-- =============================================================================
-- HNCA — Migration 017: Nháp bài nộp (lop_hoc.assignment_submission_drafts)
-- =============================================================================
-- Nguồn sự thật : `.ai/DR-web-hoc-vien-v1.md` §9 D24, D27 (Panda DUYỆT 12/09/2026 chiều)
--                 `.ai/PLAN-web-hoc-vien-H.md` Task H1
-- Owner service : hnca-api (`GET`/`PUT /v1/me/assignments/:id/draft`, xoá trong
--                 `SubmissionsService.writeSubmission` — cùng transaction ghi bài nộp).
-- Phụ thuộc     : 002 (`lop_hoc.assignments`), 003 (`lop_hoc.enrollments`).
--
-- Vì sao        : D27 — nháp bài nộp lưu trên server (không chỉ ở trình duyệt), gắn theo
--                 ENROLLMENT (không phải user trần) để tự đúng lớp học viên đang nộp (D20)
--                 khi một học viên có hai enrollment active cùng giáo trình. Nháp giữ CHỮ +
--                 LINK, KHÔNG giữ file (file vẫn chọn lúc bấm nộp qua vé upload có hạn).
--
-- Ràng buộc bắt buộc (DR §9 D27, D24):
--   - UNIQUE (enrollment_id, assignment_id) — một enrollment tối đa MỘT nháp cho MỘT bài;
--     PUT ghi đè (ai lưu sau thắng), không có lịch sử phiên bản (D28: ngoài tầm).
--   - FK CASCADE tới enrollments/assignments — xoá enrollment/assignment thì nháp mồ côi
--     biến mất theo, không cần cron dọn riêng.
--   - CHECK char_length(submission_text) <= 20000 — TRẦN Ở DB, không chỉ ở DTO (D24: trần
--     20.000 ký tự áp lên chuỗi Markdown, cùng trần `assignment_submissions.submission_text`
--     migration 005).
--
-- Idempotent    : CREATE TABLE IF NOT EXISTS (constraint/CHECK nằm trong DDL bảng — bảng đã
--                 tồn tại thì toàn bộ statement bị bỏ qua, cùng khuôn migration 012).
--                 GRANT bọc DO block guard role, cùng khuôn migration 010/013 (role tạo TAY
--                 theo runbook, có thể chưa tồn tại lúc chạy migration lần đầu).
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS lop_hoc.assignment_submission_drafts (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  enrollment_id   BIGINT NOT NULL REFERENCES lop_hoc.enrollments(id) ON DELETE CASCADE,
  assignment_id   BIGINT NOT NULL REFERENCES lop_hoc.assignments(id) ON DELETE CASCADE,
  submission_text TEXT,
  external_url    TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_assignment_submission_drafts_enrollment_assignment
    UNIQUE (enrollment_id, assignment_id),
  CONSTRAINT chk_assignment_submission_drafts_text_length
    CHECK (char_length(submission_text) <= 20000)
);

COMMENT ON TABLE lop_hoc.assignment_submission_drafts IS
  'D27: nháp bài nộp lưu server, gắn theo enrollment (tự đúng lớp — D20). PUT ghi đè, cả hai '
  'trường rỗng ⇒ xoá (ứng dụng tự xoá row, không phải DB). writeSubmission xoá nháp của đúng '
  '(enrollment_id, assignment_id) trong CÙNG transaction ghi bài nộp (web lẫn bot, hàm dùng chung).';

COMMENT ON COLUMN lop_hoc.assignment_submission_drafts.enrollment_id IS
  'KHÔNG phải user_id trần — khoá theo enrollment để một học viên có hai enrollment active '
  'cùng giáo trình (D20) có hai nháp TÁCH BIỆT, không lẫn lớp.';

COMMENT ON COLUMN lop_hoc.assignment_submission_drafts.submission_text IS
  'Markdown tập con D24 (không phải HTML). CHECK char_length <= 20000, cùng trần '
  'assignment_submissions.submission_text (migration 005).';

-- Cấp quyền cho hnca_api_user như các bảng lop_hoc khác — role tạo TAY theo runbook
-- (`.ai/PLAN-audit-trail-phase3c-bis.md` §2.3), có thể chưa tồn tại lúc chạy migration lần
-- đầu trên môi trường sạch. Không silent-skip — RAISE NOTICE để người chạy thấy rõ.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON lop_hoc.assignment_submission_drafts TO hnca_api_user';
  ELSE
    RAISE NOTICE 'Migration 017: role hnca_api_user chưa tồn tại — bỏ qua GRANT trên assignment_submission_drafts. PHẢI chạy lại migration này SAU khi tạo role.';
  END IF;
END $$;

COMMIT;
