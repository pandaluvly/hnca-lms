-- =============================================================================
-- HNCA — Migration 005: Progress, Submissions, Forms & Escalation Tickets
-- =============================================================================
-- Nguồn sự thật : SPEC-web.md v4.8 §3.5, §3.6
-- Owner service : hnca-api
-- Physical writers:
--   ho_tro.escalation_tickets -> hnca-api + hnca-worker (chỉ auto-close 48h)
--   còn lại                   -> hnca-api duy nhất
-- Phụ thuộc     : 001, 002, 003
-- =============================================================================
-- LƯU Ý PRIVACY (luật project):
--   Nội dung BTVN của học viên CHỈ được lưu ở lop_hoc.assignment_submissions và R2.
--   TUYỆT ĐỐI KHÔNG copy sang bot_interactions, logs, telemetry, hay outbox payload.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 30. Tiến độ học bài (Lesson Progress)
-- -----------------------------------------------------------------------------
CREATE TABLE lop_hoc.lesson_progress (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  enrollment_id       BIGINT NOT NULL REFERENCES lop_hoc.enrollments(id) ON DELETE CASCADE,
  lesson_id           BIGINT NOT NULL REFERENCES lop_hoc.lessons(id),
  status              TEXT NOT NULL DEFAULT 'not_started'
                      CHECK (status IN ('not_started', 'in_progress', 'completed')),
  video_position_sec  INT NOT NULL DEFAULT 0 CHECK (video_position_sec >= 0),
  video_percent       INT NOT NULL DEFAULT 0 CHECK (video_percent BETWEEN 0 AND 100),
  last_accessed_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at        TIMESTAMPTZ,
  UNIQUE(enrollment_id, lesson_id),
  CONSTRAINT chk_progress_completed_consistency CHECK (
    status <> 'completed' OR completed_at IS NOT NULL
  )
);

CREATE INDEX idx_lesson_progress_enrollment ON lop_hoc.lesson_progress(enrollment_id);

-- -----------------------------------------------------------------------------
-- 31. Bài nộp BTVN (Assignment Submissions with Attempts)
-- -----------------------------------------------------------------------------
CREATE TABLE lop_hoc.assignment_submissions (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  enrollment_id       BIGINT NOT NULL REFERENCES lop_hoc.enrollments(id) ON DELETE CASCADE,
  assignment_id       BIGINT NOT NULL REFERENCES lop_hoc.assignments(id),
  attempt_no          INT NOT NULL DEFAULT 1 CHECK (attempt_no > 0),
  submission_text     TEXT,
  -- CONTRA-10 (đóng ở v4.8): luồng nộp bằng link (Google Docs / Drive / Canva).
  -- Validation URL (https, <= 2048 ký tự) enforce ở tầng DTO Zod, không ở CHECK.
  external_url        TEXT,
  files_meta          JSONB,
  is_late             BOOLEAN NOT NULL DEFAULT FALSE,
  status              TEXT NOT NULL DEFAULT 'submitted'
                      CHECK (status IN ('submitted', 'needs_revision', 'passed')),
  submitted_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- INV-012: mỗi lượt nộp là một attempt riêng, không ghi đè.
  UNIQUE(enrollment_id, assignment_id, attempt_no),
  -- Bài nộp phải có ít nhất MỘT dạng nội dung. Chặn ở DB thay vì chỉ ở DTO
  -- vì admin script và worker cũng ghi vào bảng này.
  CONSTRAINT chk_submission_non_empty CHECK (
    submission_text IS NOT NULL
    OR external_url IS NOT NULL
    OR (files_meta IS NOT NULL AND jsonb_array_length(COALESCE(files_meta -> 'files', '[]'::jsonb)) > 0)
  )
);

CREATE INDEX idx_submissions_assignment_id ON lop_hoc.assignment_submissions(assignment_id);
-- Index cho dashboard giảng viên: "bài chờ chấm".
CREATE INDEX idx_submissions_pending_review
  ON lop_hoc.assignment_submissions(assignment_id, submitted_at)
  WHERE status = 'submitted';

COMMENT ON TABLE lop_hoc.assignment_submissions IS
  'CANONICAL STORE DUY NHẤT của nội dung BTVN. Luật project: không sao chép nội dung này '
  'sang logs / telemetry / bot_interactions / outbox payload.';

-- -----------------------------------------------------------------------------
-- 32. Chấm bài (Submission Reviews)
-- -----------------------------------------------------------------------------
CREATE TABLE lop_hoc.submission_reviews (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  submission_id       BIGINT NOT NULL REFERENCES lop_hoc.assignment_submissions(id) ON DELETE CASCADE,
  reviewer_id         BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  status              TEXT NOT NULL CHECK (status IN ('needs_revision', 'passed')),
  score               NUMERIC(4,2) CHECK (score IS NULL OR score >= 0),
  feedback_text       TEXT NOT NULL,
  reviewed_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_submission_reviews_submission_id ON lop_hoc.submission_reviews(submission_id);

-- INV-013: một submission chỉ được chấm MỘT lần. Chấm lại = học viên nộp attempt mới.
-- Đây là thứ chặn race condition khi hai mentor mở cùng một bài và bấm chấm cùng lúc.
CREATE UNIQUE INDEX uq_review_one_per_submission
  ON lop_hoc.submission_reviews(submission_id);

-- -----------------------------------------------------------------------------
-- 33. Mẫu nhận xét nhanh (Quick Feedback Templates)
-- -----------------------------------------------------------------------------
CREATE TABLE lop_hoc.quick_feedback_templates (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  trainer_id          BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  title               TEXT NOT NULL,
  content             TEXT NOT NULL,
  category            TEXT NOT NULL DEFAULT 'general',
  is_shared           BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE INDEX idx_feedback_templates_trainer ON lop_hoc.quick_feedback_templates(trainer_id);

-- -----------------------------------------------------------------------------
-- 34. Phiếu hỗ trợ (Escalation Tickets) — MULTI-WRITER
-- -----------------------------------------------------------------------------
CREATE TABLE ho_tro.escalation_tickets (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id             BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  cohort_id           BIGINT NOT NULL REFERENCES lop_hoc.cohorts(id),
  cohort_session_id   BIGINT REFERENCES lop_hoc.cohort_sessions(id),
  telegram_chat_id    BIGINT,
  telegram_message_id BIGINT,
  question            TEXT NOT NULL,
  -- CONTRA-03 (đóng): vocabulary chuẩn của cross-core/bot là question/reason/context_summary.
  -- Cột `bot_context` của v4.7 đã bị đổi tên. Cột `answer_text` đã bị XOÁ hoàn toàn —
  -- multi-turn (ho_tro.escalation_messages, migration 007) là mô hình DUY NHẤT.
  reason              TEXT,
  context_summary     TEXT,
  status              TEXT NOT NULL DEFAULT 'open'
                      CHECK (status IN ('open', 'assigned', 'answered', 'reopened', 'resolved', 'closed')),
  assigned_to         BIGINT REFERENCES he_thong.nguoi_dung(id),
  answered_at         TIMESTAMPTZ,
  closed_at           TIMESTAMPTZ,
  close_reason        TEXT CHECK (close_reason IN (
                        'student_confirmed', 'auto_timeout_48h', 'admin_override', 'duplicate'
                      )),
  reopen_count        INT NOT NULL DEFAULT 0 CHECK (reopen_count >= 0),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_ticket_closed_consistency CHECK (
    (status = 'closed' AND closed_at IS NOT NULL AND close_reason IS NOT NULL)
    OR (status <> 'closed' AND closed_at IS NULL AND close_reason IS NULL)
  )
);

CREATE INDEX idx_escalation_tickets_user   ON ho_tro.escalation_tickets(user_id, created_at DESC);
CREATE INDEX idx_escalation_tickets_cohort ON ho_tro.escalation_tickets(cohort_id, status);
-- Index cho cron auto-close 48h (worker `escalation_auto_close`).
CREATE INDEX idx_escalation_tickets_auto_close
  ON ho_tro.escalation_tickets(answered_at)
  WHERE status = 'answered';

COMMENT ON TABLE ho_tro.escalation_tickets IS
  'MULTI-WRITER (cross-core v3.3 §2.2 †). hnca-api: mọi chuyển trạng thái do người thật gây ra. '
  'hnca-worker: CHỈ answered -> closed khi quá 48h, set close_reason=''auto_timeout_48h''. '
  'Worker KHÔNG assign, KHÔNG answer, KHÔNG resolve.';

-- -----------------------------------------------------------------------------
-- 35-41. Universal Forms Engine
-- -----------------------------------------------------------------------------
CREATE TABLE lop_hoc.forms (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code                TEXT NOT NULL UNIQUE,
  title               TEXT NOT NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE lop_hoc.form_versions (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  form_id             BIGINT NOT NULL REFERENCES lop_hoc.forms(id),
  version_code        TEXT NOT NULL,
  status              TEXT NOT NULL DEFAULT 'published'
                      CHECK (status IN ('draft', 'published', 'archived')),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(form_id, version_code)
);

CREATE TABLE lop_hoc.form_questions (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  form_version_id     BIGINT NOT NULL REFERENCES lop_hoc.form_versions(id),
  order_index         INT NOT NULL,
  question_type       TEXT NOT NULL CHECK (question_type IN (
                        'rating_5', 'nps_10', 'short_text', 'long_text',
                        'single_choice', 'multiple_choice'
                      )),
  label               TEXT NOT NULL,
  is_required         BOOLEAN NOT NULL DEFAULT TRUE,
  options_json        JSONB,
  UNIQUE(form_version_id, order_index),
  -- Câu hỏi dạng chọn bắt buộc phải có danh sách lựa chọn.
  CONSTRAINT chk_question_options CHECK (
    question_type NOT IN ('single_choice', 'multiple_choice') OR options_json IS NOT NULL
  )
);

CREATE TABLE lop_hoc.form_assignments (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  form_version_id     BIGINT NOT NULL REFERENCES lop_hoc.form_versions(id),
  target_type         TEXT NOT NULL CHECK (target_type IN ('cohort_session', 'cohort', 'course')),
  target_id           BIGINT NOT NULL,
  response_mode       TEXT NOT NULL DEFAULT 'anonymous_to_staff'
                      CHECK (response_mode IN ('identified', 'anonymous_to_staff')),
  is_active           BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE INDEX idx_form_assignments_target ON lop_hoc.form_assignments(target_type, target_id) WHERE is_active;

-- Chống nộp lặp. TÁCH BIỆT khỏi form_responses để giữ được tính ẩn danh:
-- participations biết AI đã nộp, responses biết NỘP GÌ — hai bảng không join được với nhau
-- khi response_mode = 'anonymous_to_staff'.
CREATE TABLE lop_hoc.form_participations (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  form_assignment_id  BIGINT NOT NULL REFERENCES lop_hoc.form_assignments(id),
  user_id             BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  submitted_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(form_assignment_id, user_id)
);

CREATE TABLE lop_hoc.form_responses (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  form_assignment_id  BIGINT NOT NULL REFERENCES lop_hoc.form_assignments(id),
  -- NOT NULL khi identified; NULL khi anonymous_to_staff.
  user_id             BIGINT REFERENCES he_thong.nguoi_dung(id),
  anonymous_token     TEXT,
  submitted_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Không bao giờ được có cả hai: có user_id nghĩa là không ẩn danh.
  CONSTRAINT chk_response_identity CHECK (
    (user_id IS NOT NULL AND anonymous_token IS NULL)
    OR (user_id IS NULL AND anonymous_token IS NOT NULL)
  )
);

CREATE INDEX idx_form_responses_assignment ON lop_hoc.form_responses(form_assignment_id);

CREATE TABLE lop_hoc.form_answers (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  response_id         BIGINT NOT NULL REFERENCES lop_hoc.form_responses(id) ON DELETE CASCADE,
  question_id         BIGINT NOT NULL REFERENCES lop_hoc.form_questions(id),
  number_value        NUMERIC(4,2),
  text_value          TEXT,
  json_value          JSONB,
  UNIQUE(response_id, question_id)
);

CREATE INDEX idx_form_answers_question ON lop_hoc.form_answers(question_id);

COMMENT ON TABLE lop_hoc.form_responses IS
  'INV-016 (ẩn danh): khi form_assignments.response_mode = ''anonymous_to_staff'', '
  'API TUYỆT ĐỐI KHÔNG được ghi user_id ở đây, kể cả để "tiện thống kê". '
  'Việc chống nộp trùng đã được form_participations lo — không cần user_id ở bảng này.';

COMMIT;
