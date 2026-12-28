-- =============================================================================
-- HNCA — Migration 065: hàng đợi chuyển chữ tiếng lớp (Zoom T9a)
-- =============================================================================
-- Một dòng = một việc chuyển chữ cho MỘT lượt họp (meeting_uuid) của MỘT buổi. Dịch vụ `apps/stt` giành việc,
-- giữ chỗ bằng lease, rồi báo xong qua API; dịch vụ không nối thẳng DB. Dòng được API tạo lúc `claim`, cho mọi
-- lượt họp có file M4A `copied` ở `zoom_recording_files`.
-- Chỉ thêm mới; không thu quyền hiện có của bất cứ role nào. Idempotent.
-- Quyền: API SELECT/INSERT/UPDATE (không DELETE/TRUNCATE). Worker không dùng bảng này nên bị thu hết quyền.
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS lop_hoc.zoom_transcript_jobs (
  id                 BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cohort_session_id  BIGINT NOT NULL REFERENCES lop_hoc.cohort_sessions(id),
  meeting_uuid       TEXT NOT NULL,
  status             TEXT NOT NULL DEFAULT 'queued',
  attempts           INT NOT NULL DEFAULT 0,
  lease_until        TIMESTAMPTZ,
  lease_token        UUID,
  last_error_code    TEXT,
  vtt_r2_key_openai  TEXT,
  vtt_r2_key_gemini  TEXT,
  stats              JSONB NOT NULL DEFAULT '{}'::jsonb,
  started_at         TIMESTAMPTZ,
  finished_at        TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_zoom_transcript_jobs_session_uuid UNIQUE (cohort_session_id, meeting_uuid),
  CONSTRAINT chk_zoom_transcript_jobs_status
    CHECK (status IN ('queued', 'running', 'done', 'failed')),
  CONSTRAINT chk_zoom_transcript_jobs_attempts CHECK (attempts >= 0),
  CONSTRAINT chk_zoom_transcript_jobs_running_has_lease
    CHECK (status <> 'running' OR (lease_until IS NOT NULL AND lease_token IS NOT NULL)),
  CONSTRAINT chk_zoom_transcript_jobs_done_has_vtt
    CHECK (status <> 'done' OR vtt_r2_key_openai IS NOT NULL OR vtt_r2_key_gemini IS NOT NULL),
  CONSTRAINT chk_zoom_transcript_jobs_stats_object CHECK (jsonb_typeof(stats) = 'object'),
  CONSTRAINT chk_zoom_transcript_jobs_error_code
    CHECK (last_error_code IS NULL OR last_error_code ~ '^[A-Za-z0-9_.:-]{1,64}$')
);

-- Ràng buộc thêm bằng DO để chạy lại trên bảng đã có vẫn đủ (CREATE TABLE IF NOT EXISTS bỏ qua phần CHECK của bảng cũ).
DO $$
BEGIN
  -- stats là số đếm: mọi giá trị phải là số, nên không chứa được chữ chuyển được. CASE để dạng không phải object
  -- (đã có chk_..._stats_object) không làm jsonpath strict ném lỗi cấu trúc 2203C.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'lop_hoc.zoom_transcript_jobs'::regclass
                  AND conname = 'chk_zoom_transcript_jobs_stats_numbers') THEN
    ALTER TABLE lop_hoc.zoom_transcript_jobs ADD CONSTRAINT chk_zoom_transcript_jobs_stats_numbers
      CHECK (CASE WHEN jsonb_typeof(stats) = 'object'
                  THEN NOT jsonb_path_exists(stats, 'strict $.* ? (@.type() != "number")')
                  ELSE true END);
  END IF;
  -- Việc đã kết thúc (done/failed) có giờ kết thúc.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'lop_hoc.zoom_transcript_jobs'::regclass
                  AND conname = 'chk_zoom_transcript_jobs_finished_has_time') THEN
    ALTER TABLE lop_hoc.zoom_transcript_jobs ADD CONSTRAINT chk_zoom_transcript_jobs_finished_has_time
      CHECK (status NOT IN ('done', 'failed') OR finished_at IS NOT NULL);
  END IF;
  -- Việc đã được giành ít nhất một lần (mọi trạng thái trừ queued) có giờ bắt đầu.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'lop_hoc.zoom_transcript_jobs'::regclass
                  AND conname = 'chk_zoom_transcript_jobs_started_has_time') THEN
    ALTER TABLE lop_hoc.zoom_transcript_jobs ADD CONSTRAINT chk_zoom_transcript_jobs_started_has_time
      CHECK (status = 'queued' OR started_at IS NOT NULL);
  END IF;
  -- Giờ kết thúc không trước giờ bắt đầu.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'lop_hoc.zoom_transcript_jobs'::regclass
                  AND conname = 'chk_zoom_transcript_jobs_time_order') THEN
    ALTER TABLE lop_hoc.zoom_transcript_jobs ADD CONSTRAINT chk_zoom_transcript_jobs_time_order
      CHECK (started_at IS NULL OR finished_at IS NULL OR finished_at >= started_at);
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_zoom_transcript_jobs_open_work
  ON lop_hoc.zoom_transcript_jobs (id)
  WHERE status IN ('queued', 'running', 'failed');

COMMENT ON TABLE lop_hoc.zoom_transcript_jobs IS
  'Việc chuyển chữ tiếng lớp: một dòng mỗi (buổi, lượt họp). Giành việc bằng FOR UPDATE SKIP LOCKED; running giữ chỗ tới lease_until.';
COMMENT ON COLUMN lop_hoc.zoom_transcript_jobs.attempts IS
  'Số lần thử đã kết thúc không thành công (báo fail hoặc hết lease). Từ 3 trở lên thì không giành lại.';
COMMENT ON COLUMN lop_hoc.zoom_transcript_jobs.lease_token IS
  'Mã của lần giành việc hiện tại; heartbeat/complete/fail phải mang đúng mã này.';
COMMENT ON COLUMN lop_hoc.zoom_transcript_jobs.stats IS
  'Số đếm của lượt chạy: object mà mọi giá trị là số (CHECK chk_zoom_transcript_jobs_stats_numbers), không có chữ chuyển được.';
COMMENT ON COLUMN lop_hoc.zoom_transcript_jobs.last_error_code IS
  'Mã lỗi ngắn (chữ, số, _ . : -; tối đa 64 ký tự). Không lưu chữ tự do.';

REVOKE ALL ON lop_hoc.zoom_transcript_jobs FROM PUBLIC;
REVOKE ALL ON SEQUENCE lop_hoc.zoom_transcript_jobs_id_seq FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    GRANT USAGE ON SCHEMA lop_hoc TO hnca_api_user;
    REVOKE ALL ON lop_hoc.zoom_transcript_jobs FROM hnca_api_user;
    GRANT SELECT, INSERT, UPDATE ON lop_hoc.zoom_transcript_jobs TO hnca_api_user;
    REVOKE ALL ON SEQUENCE lop_hoc.zoom_transcript_jobs_id_seq FROM hnca_api_user;
    GRANT USAGE, SELECT ON SEQUENCE lop_hoc.zoom_transcript_jobs_id_seq TO hnca_api_user;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_worker_user') THEN
    REVOKE ALL ON lop_hoc.zoom_transcript_jobs FROM hnca_worker_user;
    REVOKE ALL ON SEQUENCE lop_hoc.zoom_transcript_jobs_id_seq FROM hnca_worker_user;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user') THEN
    REVOKE ALL ON lop_hoc.zoom_transcript_jobs FROM hnca_zalobot_user;
    REVOKE ALL ON SEQUENCE lop_hoc.zoom_transcript_jobs_id_seq FROM hnca_zalobot_user;
  END IF;
END
$$;

COMMIT;
