-- =============================================================================
-- HNCA — Migration 003: Cohorts, Sessions, Enrollments & Attendance
-- =============================================================================
-- Nguồn sự thật : SPEC-web.md v4.8 §3.3
-- Owner service : hnca-api
-- Physical writers:
--   lop_hoc.enrollments -> hnca-api + hnca-worker (xem cross-core v3.3 §2.2 †)
--   còn lại             -> hnca-api duy nhất
-- Phụ thuộc     : 001, 002
-- =============================================================================
-- INVARIANT ĐƯỢC ENFORCE Ở ĐÂY:
--   INV-001: cohort chỉ mở ghi danh khi curriculum_version đã published (application layer)
--   INV-006: capacity check -> SELECT ... FOR UPDATE trên cohorts trước khi allocate
--   INV-007: một user chỉ có một enrollment trong một cohort -> UNIQUE(user_id, cohort_id)
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 10. Lớp học cụ thể (Cohort)
-- -----------------------------------------------------------------------------
CREATE TABLE lop_hoc.cohorts (
  id                    BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  course_id             BIGINT NOT NULL REFERENCES lop_hoc.courses(id),
  curriculum_version_id BIGINT NOT NULL REFERENCES lop_hoc.curriculum_versions(id),
  code                  TEXT NOT NULL UNIQUE,
  title                 TEXT NOT NULL,
  capacity              INT NOT NULL DEFAULT 30 CHECK (capacity > 0),
  start_date            DATE NOT NULL,
  end_date              DATE,
  timezone              TEXT NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  telegram_group_id     BIGINT,
  status                TEXT NOT NULL DEFAULT 'draft'
                        CHECK (status IN (
                          'draft', 'enrollment_open', 'upcoming',
                          'in_progress', 'completed', 'archived'
                        )),
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_cohort_dates CHECK (end_date IS NULL OR end_date >= start_date)
);

CREATE INDEX idx_cohorts_course_id ON lop_hoc.cohorts(course_id);
CREATE INDEX idx_cohorts_status    ON lop_hoc.cohorts(status) WHERE status IN ('enrollment_open', 'in_progress');

COMMENT ON COLUMN lop_hoc.cohorts.capacity IS
  'INV-006: mọi allocation phải SELECT ... FOR UPDATE row cohort này TRƯỚC khi tạo enrollment. '
  'Đây là điểm serialize duy nhất chống overbooking khi nhiều payment về cùng lúc.';

-- -----------------------------------------------------------------------------
-- 11. Buổi học thực tế (Cohort Sessions)
-- -----------------------------------------------------------------------------
CREATE TABLE lop_hoc.cohort_sessions (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cohort_id           BIGINT NOT NULL REFERENCES lop_hoc.cohorts(id),
  lesson_id           BIGINT NOT NULL REFERENCES lop_hoc.lessons(id),
  session_date        TIMESTAMPTZ NOT NULL,
  -- CONTRA-06 (đóng ở v4.8): trước đây không có gì để tính `end_time` cho API-BOT-18.
  -- end_time = session_date + (duration_minutes || ' minutes')::interval — tính ở tầng API, không lưu.
  duration_minutes    INT NOT NULL DEFAULT 120 CHECK (duration_minutes BETWEEN 15 AND 600),
  zoom_meeting_id     TEXT,
  zoom_join_url       TEXT,
  zoom_recording_id   TEXT,
  assignment_deadline TIMESTAMPTZ,
  calendar_event_uid  TEXT NOT NULL,
  calendar_sequence   INT NOT NULL DEFAULT 0 CHECK (calendar_sequence >= 0),
  -- release_policy + released_at là hai chân của INV-RAG-001 (chống hỏi trước bài tương lai).
  release_policy      TEXT NOT NULL DEFAULT 'scheduled'
                      CHECK (release_policy IN ('scheduled', 'manual_open', 'locked')),
  released_at         TIMESTAMPTZ,
  status              TEXT NOT NULL DEFAULT 'scheduled'
                      CHECK (status IN ('scheduled', 'live', 'completed', 'cancelled')),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(cohort_id, lesson_id)
);

CREATE INDEX idx_cohort_sessions_cohort_id ON lop_hoc.cohort_sessions(cohort_id);
-- Index cho session reminder cron (007) và cho API-BOT-18 "3 buổi kế tiếp".
CREATE INDEX idx_cohort_sessions_upcoming
  ON lop_hoc.cohort_sessions(cohort_id, session_date)
  WHERE status IN ('scheduled', 'live');
-- Index cho RAG entitlement query (INV-RAG-001).
CREATE INDEX idx_cohort_sessions_released
  ON lop_hoc.cohort_sessions(cohort_id, lesson_id)
  WHERE release_policy <> 'locked' AND released_at IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 12. Ghi danh (Enrollments) — MULTI-WRITER: hnca-api + hnca-worker
-- -----------------------------------------------------------------------------
CREATE TABLE lop_hoc.enrollments (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id             BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  cohort_id           BIGINT NOT NULL REFERENCES lop_hoc.cohorts(id),
  order_id            BIGINT,   -- FK thêm ở 004 (orders chưa tồn tại ở thời điểm này)
  status              TEXT NOT NULL DEFAULT 'pending'
                      CHECK (status IN (
                        'pending', 'active', 'suspended', 'withdrawn',
                        'deferred', 'transferred', 'completed', 'refunded'
                      )),
  enrolled_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  activated_at        TIMESTAMPTZ,
  completed_at        TIMESTAMPTZ,
  -- INV-007: một user một enrollment trong một cohort.
  UNIQUE(user_id, cohort_id),
  CONSTRAINT chk_enrollment_active_has_activated_at CHECK (
    status <> 'active' OR activated_at IS NOT NULL
  )
);

CREATE INDEX idx_enrollments_user_id   ON lop_hoc.enrollments(user_id);
CREATE INDEX idx_enrollments_cohort_id ON lop_hoc.enrollments(cohort_id);
-- Đếm sĩ số cho capacity check — partial index chỉ chứa enrollment còn chiếm chỗ.
CREATE INDEX idx_enrollments_occupying
  ON lop_hoc.enrollments(cohort_id)
  WHERE status IN ('pending', 'active', 'suspended', 'completed');

COMMENT ON TABLE lop_hoc.enrollments IS
  'MULTI-WRITER (cross-core v3.3 §2.2 †). hnca-api: tạo thủ công, defer, refund, withdraw. '
  'hnca-worker: CHỈ tạo enrollment sau khi payment allocated (pending -> active). '
  'Worker KHÔNG được defer/refund/withdraw.';

-- -----------------------------------------------------------------------------
-- 13. Điểm danh (Attendance Records)
-- -----------------------------------------------------------------------------
CREATE TABLE lop_hoc.attendance_records (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  enrollment_id       BIGINT NOT NULL REFERENCES lop_hoc.enrollments(id),
  cohort_session_id   BIGINT NOT NULL REFERENCES lop_hoc.cohort_sessions(id),
  status              TEXT NOT NULL DEFAULT 'unknown'
                      CHECK (status IN ('present', 'late', 'absent', 'excused', 'unknown')),
  attendance_minutes  INT NOT NULL DEFAULT 0 CHECK (attendance_minutes >= 0),
  source              TEXT NOT NULL DEFAULT 'manual'
                      CHECK (source IN ('manual', 'zoom_webhook', 'csv_import')),
  updated_by          BIGINT REFERENCES he_thong.nguoi_dung(id),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(enrollment_id, cohort_session_id)
);

CREATE INDEX idx_attendance_cohort_session_id ON lop_hoc.attendance_records(cohort_session_id);

-- -----------------------------------------------------------------------------
-- 14. Lịch sử dời lịch (Session Schedule Changes) — append-only audit trail
-- -----------------------------------------------------------------------------
CREATE TABLE lop_hoc.session_schedule_changes (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  session_id          BIGINT NOT NULL REFERENCES lop_hoc.cohort_sessions(id),
  old_session_date    TIMESTAMPTZ NOT NULL,
  new_session_date    TIMESTAMPTZ NOT NULL,
  old_deadline        TIMESTAMPTZ,
  new_deadline        TIMESTAMPTZ,
  reason              TEXT NOT NULL,
  changed_by          BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_schedule_changes_session ON lop_hoc.session_schedule_changes(session_id, created_at DESC);

-- -----------------------------------------------------------------------------
-- 15. Phân công Trainer / Mentor
-- -----------------------------------------------------------------------------
CREATE TABLE lop_hoc.trainer_assignments (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  trainer_id          BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  cohort_id           BIGINT NOT NULL REFERENCES lop_hoc.cohorts(id),
  role                TEXT NOT NULL DEFAULT 'lead_trainer'
                      CHECK (role IN ('lead_trainer', 'mentor', 'assistant')),
  assigned_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(trainer_id, cohort_id)
);

-- Index nóng: CohortResourceGuard kiểm tra "staff này có được đụng cohort này không"
-- trên MỌI request staff. Xem SPEC-api §8.5 (Resource Authorization Predicates).
CREATE INDEX idx_trainer_assignments_cohort ON lop_hoc.trainer_assignments(cohort_id, trainer_id);

-- -----------------------------------------------------------------------------
-- 16. Bảo lưu (Enrollment Deferrals)
-- -----------------------------------------------------------------------------
CREATE TABLE lop_hoc.enrollment_deferrals (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  from_enrollment_id  BIGINT NOT NULL REFERENCES lop_hoc.enrollments(id),
  to_enrollment_id    BIGINT REFERENCES lop_hoc.enrollments(id),
  reason              TEXT NOT NULL,
  expires_at          TIMESTAMPTZ NOT NULL,
  approved_by         BIGINT REFERENCES he_thong.nguoi_dung(id),
  status              TEXT NOT NULL DEFAULT 'active'
                      CHECK (status IN ('active', 'redeemed', 'expired', 'cancelled')),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- INV-010: mỗi enrollment chỉ được bảo lưu MỘT lần (partial unique trên bản ghi còn hiệu lực).
CREATE UNIQUE INDEX uq_deferral_one_active_per_enrollment
  ON lop_hoc.enrollment_deferrals(from_enrollment_id)
  WHERE status IN ('active', 'redeemed');

-- -----------------------------------------------------------------------------
-- 17. Công nhận tiến độ khi chuyển khoá (Credit Transfer Mapping)
-- -----------------------------------------------------------------------------
CREATE TABLE lop_hoc.enrollment_credit_mappings (
  id                   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  new_enrollment_id    BIGINT NOT NULL REFERENCES lop_hoc.enrollments(id),
  source_enrollment_id BIGINT NOT NULL REFERENCES lop_hoc.enrollments(id),
  new_lesson_id        BIGINT NOT NULL REFERENCES lop_hoc.lessons(id),
  source_lesson_id     BIGINT NOT NULL REFERENCES lop_hoc.lessons(id),
  credit_type          TEXT NOT NULL DEFAULT 'equivalent'
                       CHECK (credit_type IN ('equivalent', 'manual_approved', 'must_retake')),
  approved_by          BIGINT REFERENCES he_thong.nguoi_dung(id),
  UNIQUE(new_enrollment_id, new_lesson_id)
);

COMMIT;
