-- =============================================================================
-- HNCA — Migration 058: Zoom bước 1 — dữ liệu cho meeting, registrant, điểm danh, bản ghi
-- =============================================================================
-- Gồm:
--   * `cohorts.zoom_auto`: bật Zoom tự động theo từng lớp (mặc định tắt, lớp cũ không đổi hành vi).
--   * Cột trạng thái buổi học thực tế trên `cohort_sessions` (meeting_uuid, giờ thực, trạng thái
--     điểm danh, khoá R2 của bản ghi). Cột `meeting_id`/`meeting_url`/`meeting_passcode`/
--     `meeting_provider` đã có từ migration 015 và được dùng lại.
--   * `zoom_registrants`: mỗi (buổi, ghi danh) một registrant trên Zoom.
--   * `zoom_webhook_events`: webhook ghi thô, dedupe theo `dedupe_key`.
--   * `zoom_participant_intervals`: các khoảng có mặt trong phòng.
--   * `zoom_recording_files`: file bản ghi / transcript cần chép sang R2.
--   * `video_watch_ranges`: các giây đã phát thật của từng học viên theo buổi.
--   * `session_video_chapters`: chương của video buổi học.
--
-- Quyền: `hnca_api_user` SELECT, INSERT, UPDATE trên mọi bảng mới; không DELETE, không TRUNCATE.
-- Không cấp quyền cho `hnca_worker_user` ở migration này.
--
-- Idempotent: chạy lại an toàn (runner chạy lại mọi file mỗi lần).
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Cờ Zoom tự động theo lớp
-- -----------------------------------------------------------------------------
ALTER TABLE lop_hoc.cohorts
  ADD COLUMN IF NOT EXISTS zoom_auto BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN lop_hoc.cohorts.zoom_auto IS
  'TRUE: LMS tạo meeting Zoom, registrant và điểm danh tự động cho các buổi online của lớp. '
  'FALSE: giữ link + passcode nhập tay.';

-- -----------------------------------------------------------------------------
-- 2. Trạng thái buổi học thực tế trên cohort_sessions (tất cả NULL được)
-- -----------------------------------------------------------------------------
ALTER TABLE lop_hoc.cohort_sessions
  ADD COLUMN IF NOT EXISTS meeting_uuid TEXT,
  ADD COLUMN IF NOT EXISTS actual_started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS actual_ended_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS attendance_status TEXT,
  ADD COLUMN IF NOT EXISTS attendance_finalized_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS recording_r2_key TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'lop_hoc.cohort_sessions'::regclass AND conname = 'chk_cohort_sessions_attendance_status'
  ) THEN
    ALTER TABLE lop_hoc.cohort_sessions
      ADD CONSTRAINT chk_cohort_sessions_attendance_status
      CHECK (attendance_status IS NULL OR attendance_status IN ('pending', 'provisional', 'final'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'lop_hoc.cohort_sessions'::regclass AND conname = 'chk_cohort_sessions_actual_window'
  ) THEN
    ALTER TABLE lop_hoc.cohort_sessions
      ADD CONSTRAINT chk_cohort_sessions_actual_window
      CHECK (actual_ended_at IS NULL OR actual_started_at IS NULL OR actual_ended_at >= actual_started_at);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'lop_hoc.cohort_sessions'::regclass AND conname = 'chk_cohort_sessions_final_has_finalized_at'
  ) THEN
    ALTER TABLE lop_hoc.cohort_sessions
      ADD CONSTRAINT chk_cohort_sessions_final_has_finalized_at
      CHECK (attendance_status IS DISTINCT FROM 'final' OR attendance_finalized_at IS NOT NULL);
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_cohort_sessions_meeting_uuid
  ON lop_hoc.cohort_sessions (meeting_uuid)
  WHERE meeting_uuid IS NOT NULL;

COMMENT ON COLUMN lop_hoc.cohort_sessions.meeting_uuid IS
  'UUID của lượt họp Zoom gần nhất của buổi (khác meeting_id, vốn là số cố định của meeting).';
COMMENT ON COLUMN lop_hoc.cohort_sessions.actual_started_at IS
  'Giờ bắt đầu thực của buổi theo Zoom; mốc để tính đi muộn và 70% thời lượng.';
COMMENT ON COLUMN lop_hoc.cohort_sessions.actual_ended_at IS
  'Giờ kết thúc thực của buổi theo Zoom.';
COMMENT ON COLUMN lop_hoc.cohort_sessions.attendance_status IS
  'NULL: buổi không điểm danh tự động. pending: chờ đối soát. provisional: dựng từ webhook, chưa có Report. '
  'final: đã đối soát theo Report Zoom.';
COMMENT ON COLUMN lop_hoc.cohort_sessions.attendance_finalized_at IS
  'Thời điểm chốt attendance_status = final.';
COMMENT ON COLUMN lop_hoc.cohort_sessions.recording_r2_key IS
  'Khoá R2 của bản ghi video buổi học đã chép về.';

-- -----------------------------------------------------------------------------
-- 3. Registrant theo (buổi, ghi danh)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lop_hoc.zoom_registrants (
  id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cohort_session_id BIGINT NOT NULL REFERENCES lop_hoc.cohort_sessions(id),
  enrollment_id     BIGINT NOT NULL REFERENCES lop_hoc.enrollments(id),
  registrant_id     TEXT,
  join_url          TEXT,
  status            TEXT NOT NULL DEFAULT 'pending',
  attempts          INT NOT NULL DEFAULT 0,
  last_error_code   TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_zoom_registrants_status
    CHECK (status IN ('pending', 'created', 'cancel_pending', 'cancelled', 'failed')),
  CONSTRAINT chk_zoom_registrants_attempts CHECK (attempts >= 0),
  CONSTRAINT chk_zoom_registrants_created_has_ids
    CHECK (status <> 'created' OR (registrant_id IS NOT NULL AND join_url IS NOT NULL)),
  CONSTRAINT chk_zoom_registrants_error_code
    CHECK (last_error_code IS NULL OR last_error_code ~ '^[A-Za-z0-9_.:-]{1,64}$'),
  CONSTRAINT uq_zoom_registrants_session_enrollment UNIQUE (cohort_session_id, enrollment_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_zoom_registrants_registrant_id
  ON lop_hoc.zoom_registrants (registrant_id)
  WHERE registrant_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_zoom_registrants_enrollment_id
  ON lop_hoc.zoom_registrants (enrollment_id);

CREATE INDEX IF NOT EXISTS idx_zoom_registrants_open_work
  ON lop_hoc.zoom_registrants (cohort_session_id)
  WHERE status IN ('pending', 'cancel_pending', 'failed');

COMMENT ON TABLE lop_hoc.zoom_registrants IS
  'Mỗi (buổi, ghi danh) một registrant Zoom. registrant_id là danh tính duy nhất để khớp người vào phòng với ghi danh.';
COMMENT ON COLUMN lop_hoc.zoom_registrants.join_url IS
  'BÍ MẬT của riêng học viên này: chỉ trả cho chính chủ ghi danh, không trả cho người khác, không log, '
  'không đưa vào payload gửi staff.';
COMMENT ON COLUMN lop_hoc.zoom_registrants.last_error_code IS
  'Mã lỗi ngắn (chữ, số, _ . : -; tối đa 64 ký tự). Không lưu chữ tự do của Zoom.';

-- -----------------------------------------------------------------------------
-- 4. Webhook ghi thô
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lop_hoc.zoom_webhook_events (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  dedupe_key       TEXT NOT NULL,
  event_type       TEXT NOT NULL,
  event_ts         TIMESTAMPTZ,
  received_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  payload          JSONB NOT NULL,
  processed_at     TIMESTAMPTZ,
  process_attempts INT NOT NULL DEFAULT 0,
  last_error_code  TEXT,
  CONSTRAINT uq_zoom_webhook_events_dedupe_key UNIQUE (dedupe_key),
  CONSTRAINT chk_zoom_webhook_events_dedupe_key CHECK (dedupe_key <> ''),
  CONSTRAINT chk_zoom_webhook_events_event_type CHECK (event_type <> ''),
  CONSTRAINT chk_zoom_webhook_events_attempts CHECK (process_attempts >= 0),
  CONSTRAINT chk_zoom_webhook_events_error_code
    CHECK (last_error_code IS NULL OR last_error_code ~ '^[A-Za-z0-9_.:-]{1,64}$')
);

CREATE INDEX IF NOT EXISTS idx_zoom_webhook_events_unprocessed
  ON lop_hoc.zoom_webhook_events (id)
  WHERE processed_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_zoom_webhook_events_received_at
  ON lop_hoc.zoom_webhook_events (received_at);

COMMENT ON TABLE lop_hoc.zoom_webhook_events IS
  'Payload webhook Zoom nguyên bản, đã qua kiểm chữ ký. Chứa dữ liệu cá nhân của người tham gia: không log payload. '
  'Giữ tối đa 90 ngày theo received_at.';
COMMENT ON COLUMN lop_hoc.zoom_webhook_events.dedupe_key IS
  'Khoá nhận diện một sự kiện Zoom; gửi lại cùng sự kiện thì INSERT ... ON CONFLICT (dedupe_key) DO NOTHING.';
COMMENT ON COLUMN lop_hoc.zoom_webhook_events.last_error_code IS
  'Mã lỗi ngắn (chữ, số, _ . : -; tối đa 64 ký tự). Không lưu chữ tự do.';

-- -----------------------------------------------------------------------------
-- 5. Khoảng có mặt trong phòng
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lop_hoc.zoom_participant_intervals (
  id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cohort_session_id BIGINT NOT NULL REFERENCES lop_hoc.cohort_sessions(id),
  meeting_uuid      TEXT NOT NULL,
  enrollment_id     BIGINT REFERENCES lop_hoc.enrollments(id),
  registrant_id     TEXT,
  participant_key   TEXT NOT NULL,
  display_name      TEXT,
  join_at           TIMESTAMPTZ NOT NULL,
  leave_at          TIMESTAMPTZ,
  source            TEXT NOT NULL,
  assigned_by       BIGINT REFERENCES he_thong.nguoi_dung(id),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_zoom_participant_intervals_source CHECK (source IN ('webhook', 'report')),
  CONSTRAINT chk_zoom_participant_intervals_window CHECK (leave_at IS NULL OR leave_at >= join_at),
  CONSTRAINT uq_zoom_participant_intervals_dedupe
    UNIQUE (meeting_uuid, participant_key, join_at, source)
);

CREATE INDEX IF NOT EXISTS idx_zoom_participant_intervals_session_enrollment
  ON lop_hoc.zoom_participant_intervals (cohort_session_id, enrollment_id);

CREATE INDEX IF NOT EXISTS idx_zoom_participant_intervals_enrollment_id
  ON lop_hoc.zoom_participant_intervals (enrollment_id)
  WHERE enrollment_id IS NOT NULL;

COMMENT ON TABLE lop_hoc.zoom_participant_intervals IS
  'Mỗi dòng một lần vào – ra phòng. enrollment_id NULL nghĩa là chưa khớp được ghi danh (unmatched); '
  'chỉ registrant_id hoặc staff gán tay (assigned_by) mới đặt enrollment_id.';
COMMENT ON COLUMN lop_hoc.zoom_participant_intervals.display_name IS
  'Tên hiển thị trong phòng, chỉ để staff nhìn khi gán tay dòng unmatched. Không dùng để khớp ghi danh.';
COMMENT ON COLUMN lop_hoc.zoom_participant_intervals.participant_key IS
  'Định danh người tham gia do Zoom trả về, dùng để dedupe khi nạp lại cùng dữ liệu.';
COMMENT ON COLUMN lop_hoc.zoom_participant_intervals.leave_at IS
  'NULL: còn trong phòng (hoặc chưa có dữ liệu rời).';

-- -----------------------------------------------------------------------------
-- 6. File bản ghi và transcript cần chép sang R2
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lop_hoc.zoom_recording_files (
  id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cohort_session_id BIGINT NOT NULL REFERENCES lop_hoc.cohort_sessions(id),
  meeting_uuid      TEXT NOT NULL,
  zoom_file_id      TEXT NOT NULL,
  file_type         TEXT NOT NULL,
  r2_key            TEXT,
  status            TEXT NOT NULL DEFAULT 'pending',
  attempts          INT NOT NULL DEFAULT 0,
  last_error_code   TEXT,
  first_failed_at   TIMESTAMPTZ,
  copied_at         TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_zoom_recording_files_status
    CHECK (status IN ('pending', 'copying', 'copied', 'failed')),
  CONSTRAINT chk_zoom_recording_files_attempts CHECK (attempts >= 0),
  CONSTRAINT chk_zoom_recording_files_copied_has_key
    CHECK (status <> 'copied' OR r2_key IS NOT NULL),
  CONSTRAINT chk_zoom_recording_files_error_code
    CHECK (last_error_code IS NULL OR last_error_code ~ '^[A-Za-z0-9_.:-]{1,64}$'),
  CONSTRAINT uq_zoom_recording_files_uuid_file UNIQUE (meeting_uuid, zoom_file_id)
);

CREATE INDEX IF NOT EXISTS idx_zoom_recording_files_session
  ON lop_hoc.zoom_recording_files (cohort_session_id);

CREATE INDEX IF NOT EXISTS idx_zoom_recording_files_open_work
  ON lop_hoc.zoom_recording_files (id)
  WHERE status IN ('pending', 'copying', 'failed');

COMMENT ON TABLE lop_hoc.zoom_recording_files IS
  'Mỗi file bản ghi/transcript của một lượt họp (meeting_uuid) chỉ có một dòng; chép lại cùng file không nhân đôi.';
COMMENT ON COLUMN lop_hoc.zoom_recording_files.file_type IS
  'Loại file theo Zoom: MP4, TRANSCRIPT, ...';
COMMENT ON COLUMN lop_hoc.zoom_recording_files.first_failed_at IS
  'Lần đầu chép lỗi liên tiếp; cảnh báo staff khi quá 24 giờ.';
COMMENT ON COLUMN lop_hoc.zoom_recording_files.last_error_code IS
  'Mã lỗi ngắn (chữ, số, _ . : -; tối đa 64 ký tự). Không lưu chữ tự do.';

-- -----------------------------------------------------------------------------
-- 7. Khoảng đã xem thật của video
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lop_hoc.video_watch_ranges (
  id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  enrollment_id     BIGINT NOT NULL REFERENCES lop_hoc.enrollments(id),
  cohort_session_id BIGINT NOT NULL REFERENCES lop_hoc.cohort_sessions(id),
  watched           INT4MULTIRANGE NOT NULL DEFAULT '{}',
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_video_watch_ranges_enrollment_session UNIQUE (enrollment_id, cohort_session_id),
  CONSTRAINT chk_video_watch_ranges_bounded
    CHECK (isempty(watched) OR (NOT lower_inf(watched) AND NOT upper_inf(watched) AND lower(watched) >= 0))
);

CREATE INDEX IF NOT EXISTS idx_video_watch_ranges_session
  ON lop_hoc.video_watch_ranges (cohort_session_id);

COMMENT ON TABLE lop_hoc.video_watch_ranges IS
  'Một dòng mỗi (ghi danh, buổi). watched là hợp các đoạn giây đã phát thật; hợp thêm đoạn mới bằng toán tử +, '
  'xem lại cùng đoạn không cộng trùng.';
COMMENT ON COLUMN lop_hoc.video_watch_ranges.watched IS
  'Các đoạn [từ_giây, đến_giây) đã phát thật; hữu hạn hai đầu và bắt đầu từ giây 0 trở đi.';

-- -----------------------------------------------------------------------------
-- 8. Chương video của buổi
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lop_hoc.session_video_chapters (
  id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cohort_session_id BIGINT NOT NULL REFERENCES lop_hoc.cohort_sessions(id),
  start_sec         INT NOT NULL,
  title             TEXT NOT NULL,
  source            TEXT NOT NULL,
  approved_at       TIMESTAMPTZ,
  approved_by       BIGINT REFERENCES he_thong.nguoi_dung(id),
  created_by        BIGINT REFERENCES he_thong.nguoi_dung(id),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_session_video_chapters_start CHECK (start_sec >= 0),
  CONSTRAINT chk_session_video_chapters_title CHECK (char_length(title) BETWEEN 1 AND 200),
  CONSTRAINT chk_session_video_chapters_source CHECK (source IN ('staff', 'ai')),
  CONSTRAINT chk_session_video_chapters_approval
    CHECK (source = 'staff' OR ((approved_at IS NULL) = (approved_by IS NULL))),
  CONSTRAINT uq_session_video_chapters_session_start UNIQUE (cohort_session_id, start_sec)
);

CREATE INDEX IF NOT EXISTS idx_session_video_chapters_approved_by
  ON lop_hoc.session_video_chapters (approved_by)
  WHERE approved_by IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_session_video_chapters_created_by
  ON lop_hoc.session_video_chapters (created_by)
  WHERE created_by IS NOT NULL;

COMMENT ON TABLE lop_hoc.session_video_chapters IS
  'Chương của video buổi học. Chương chưa duyệt (approved_at IS NULL) không được hiện cho học viên; '
  'chương source = ai chỉ hiện sau khi staff duyệt.';

-- -----------------------------------------------------------------------------
-- 9. Quyền: hnca_api_user SELECT, INSERT, UPDATE; không DELETE, không TRUNCATE
-- -----------------------------------------------------------------------------
REVOKE ALL ON
  lop_hoc.zoom_registrants,
  lop_hoc.zoom_webhook_events,
  lop_hoc.zoom_participant_intervals,
  lop_hoc.zoom_recording_files,
  lop_hoc.video_watch_ranges,
  lop_hoc.session_video_chapters
FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    GRANT USAGE ON SCHEMA lop_hoc TO hnca_api_user;

    GRANT SELECT, INSERT, UPDATE ON
      lop_hoc.zoom_registrants,
      lop_hoc.zoom_webhook_events,
      lop_hoc.zoom_participant_intervals,
      lop_hoc.zoom_recording_files,
      lop_hoc.video_watch_ranges,
      lop_hoc.session_video_chapters
    TO hnca_api_user;

    GRANT USAGE, SELECT ON SEQUENCE
      lop_hoc.zoom_registrants_id_seq,
      lop_hoc.zoom_webhook_events_id_seq,
      lop_hoc.zoom_participant_intervals_id_seq,
      lop_hoc.zoom_recording_files_id_seq,
      lop_hoc.video_watch_ranges_id_seq,
      lop_hoc.session_video_chapters_id_seq
    TO hnca_api_user;

    REVOKE DELETE, TRUNCATE ON
      lop_hoc.zoom_registrants,
      lop_hoc.zoom_webhook_events,
      lop_hoc.zoom_participant_intervals,
      lop_hoc.zoom_recording_files,
      lop_hoc.video_watch_ranges,
      lop_hoc.session_video_chapters
    FROM hnca_api_user;
  END IF;
END
$$;

COMMIT;
