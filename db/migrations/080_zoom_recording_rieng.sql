-- =============================================================================
-- HNCA — Migration 080: file riêng của bản ghi Zoom (tiếng từng người, timeline, chat, tóm tắt AI)
-- =============================================================================
-- `.ai/DC-zoom-keo-het-file-ghi-hinh.md`. Chỉ thêm mới.
--
--   * `lop_hoc.zoom_recording_rieng`: một dòng mỗi file riêng của một lượt họp (`meeting_uuid`) thuộc một buổi học.
--       loai = tieng_rieng        giọng của TỪNG người (`participant_audio_files` của Zoom), kèm tên hiển thị
--              timeline           dòng thời gian ai nói lúc nào
--              chat               chat của buổi học
--              summary            tóm tắt AI
--              summary_buoc_tiep  tóm tắt AI: các bước tiếp theo
--     Học viên KHÔNG bao giờ thấy, nghe hay tải bất kỳ dòng nào ở đây. Bảng tách riêng khỏi `zoom_recording_files` để
--     không câu SQL nào đang chọn MP4/M4A của buổi (trình phát học viên, nút tải của staff, việc chuyển chữ, điểm danh) có
--     thể đọc nhầm một file riêng, kể cả câu viết sau này: các câu đó chỉ đọc bảng cũ.
--   * `zoom_recording_files.r2_key` không được nằm trong thư mục `rieng/`; `zoom_recording_rieng.r2_key` luôn nằm trong đó.
--     Hai CHECK ngược nhau giữ khoá R2 của file riêng không bao giờ lọt vào bảng mà đường học viên đọc, và ngược lại.
--   * Không có việc xoá nào: dòng và object R2 giữ lâu dài. `staff_alerted_at` / `first_failed_at` / `next_attempt_at`
--     cùng nghĩa như ở `zoom_recording_files` (064), để cảnh báo chép lỗi và chép sắp quá hạn Zoom áp cho cả loại này.
--   * `nhan_su_user_id`: người đứng lớp của buổi khi tên hiển thị của file khớp ĐÚNG MỘT nhân sự của buổi; NULL = không rõ.
--
-- Quyền:
--   hnca_worker_user  SELECT, INSERT, UPDATE theo cột (các cột job ghi: trạng thái chép, khoá R2, thông tin Zoom khai,
--                     `nhan_su_user_id`); không DELETE, không TRUNCATE.
--   hnca_api_user     chỉ SELECT (nhân sự tải file, ghi nhật ký); không INSERT/UPDATE/DELETE.
--   hnca_zalobot_user, hnca_ingestion_user  không có quyền nào.
--
-- Idempotent: db/run-migrations.mjs replay TẤT CẢ file .sql mỗi lần chạy, không có ledger.
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS lop_hoc.zoom_recording_rieng (
  id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cohort_session_id BIGINT NOT NULL REFERENCES lop_hoc.cohort_sessions(id),
  meeting_uuid      TEXT NOT NULL,
  zoom_file_id      TEXT NOT NULL,
  loai              TEXT NOT NULL,
  recording_type    TEXT,
  ten_hien_thi      TEXT,
  nhan_su_user_id   BIGINT REFERENCES he_thong.nguoi_dung(id),
  file_extension    TEXT,
  file_size         BIGINT,
  recording_start   TIMESTAMPTZ,
  recording_end     TIMESTAMPTZ,
  r2_key            TEXT,
  status            TEXT NOT NULL DEFAULT 'pending',
  attempts          INT NOT NULL DEFAULT 0,
  last_error_code   TEXT,
  first_failed_at   TIMESTAMPTZ,
  next_attempt_at   TIMESTAMPTZ,
  copied_at         TIMESTAMPTZ,
  staff_alerted_at  TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_zoom_recording_rieng_loai
    CHECK (loai IN ('tieng_rieng', 'timeline', 'chat', 'summary', 'summary_buoc_tiep')),
  CONSTRAINT chk_zoom_recording_rieng_status
    CHECK (status IN ('pending', 'copying', 'copied', 'failed')),
  CONSTRAINT chk_zoom_recording_rieng_attempts CHECK (attempts >= 0),
  CONSTRAINT chk_zoom_recording_rieng_copied_has_key
    CHECK (status <> 'copied' OR r2_key IS NOT NULL),
  CONSTRAINT chk_zoom_recording_rieng_error_code
    CHECK (last_error_code IS NULL OR last_error_code ~ '^[A-Za-z0-9_.:-]{1,64}$'),
  CONSTRAINT chk_zoom_recording_rieng_file_size CHECK (file_size IS NULL OR file_size >= 0),
  CONSTRAINT chk_zoom_recording_rieng_recording_type
    CHECK (recording_type IS NULL OR recording_type ~ '^[a-z0-9_]{1,64}$'),
  CONSTRAINT chk_zoom_recording_rieng_file_extension
    CHECK (file_extension IS NULL OR file_extension ~ '^[a-z0-9]{1,8}$'),
  CONSTRAINT chk_zoom_recording_rieng_ten_hien_thi
    CHECK (ten_hien_thi IS NULL OR char_length(ten_hien_thi) BETWEEN 1 AND 200),
  CONSTRAINT chk_zoom_recording_rieng_nhan_su_la_tieng_rieng
    CHECK (nhan_su_user_id IS NULL OR loai = 'tieng_rieng'),
  CONSTRAINT chk_zoom_recording_rieng_r2_key_trong_rieng
    CHECK (r2_key IS NULL OR (r2_key LIKE 'zoom-recordings/%/rieng/%' AND r2_key NOT LIKE '%..%')),
  CONSTRAINT uq_zoom_recording_rieng_uuid_file UNIQUE (meeting_uuid, zoom_file_id)
);

CREATE INDEX IF NOT EXISTS idx_zoom_recording_rieng_session
  ON lop_hoc.zoom_recording_rieng (cohort_session_id);

CREATE INDEX IF NOT EXISTS idx_zoom_recording_rieng_open_work
  ON lop_hoc.zoom_recording_rieng (id)
  WHERE status IN ('pending', 'copying', 'failed');

COMMENT ON TABLE lop_hoc.zoom_recording_rieng IS
  'File riêng của bản ghi Zoom (tiếng từng người, timeline, chat, tóm tắt AI): chỉ nhân sự được tải, học viên không bao giờ thấy. '
  'Mỗi file của một lượt họp một dòng.';
COMMENT ON COLUMN lop_hoc.zoom_recording_rieng.ten_hien_thi IS
  'Tên hiển thị Zoom của người đó, dữ liệu cá nhân: không log, không đưa vào tên file hay thông báo.';
COMMENT ON COLUMN lop_hoc.zoom_recording_rieng.nhan_su_user_id IS
  'Người đứng lớp của buổi nếu tên hiển thị khớp đúng một nhân sự của buổi; NULL = không rõ, không đoán.';
COMMENT ON COLUMN lop_hoc.zoom_recording_rieng.r2_key IS
  'Luôn nằm trong thư mục rieng/ của buổi trên R2.';

-- Khoá R2 của bảng đường học viên đọc không được trỏ vào thư mục rieng/.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'lop_hoc.zoom_recording_files'::regclass AND conname = 'chk_zoom_recording_files_khong_rieng'
  ) THEN
    ALTER TABLE lop_hoc.zoom_recording_files
      ADD CONSTRAINT chk_zoom_recording_files_khong_rieng
      CHECK (r2_key IS NULL OR r2_key NOT LIKE '%/rieng/%');
  END IF;
END
$$;

REVOKE ALL ON lop_hoc.zoom_recording_rieng FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    GRANT USAGE ON SCHEMA lop_hoc TO hnca_api_user;
    REVOKE ALL ON lop_hoc.zoom_recording_rieng FROM hnca_api_user;
    GRANT SELECT ON lop_hoc.zoom_recording_rieng TO hnca_api_user;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_worker_user') THEN
    GRANT USAGE ON SCHEMA lop_hoc TO hnca_worker_user;
    -- REVOKE mức bảng trước: chạy lại sau một lần GRANT rộng (CI `GRANT ALL`) không được để lại quyền thừa.
    REVOKE ALL ON lop_hoc.zoom_recording_rieng FROM hnca_worker_user;
    GRANT SELECT, INSERT ON lop_hoc.zoom_recording_rieng TO hnca_worker_user;
    GRANT UPDATE (status, r2_key, copied_at, attempts, last_error_code, first_failed_at, next_attempt_at, file_size, recording_type, recording_start, recording_end, ten_hien_thi, file_extension, nhan_su_user_id, staff_alerted_at, updated_at)
      ON lop_hoc.zoom_recording_rieng TO hnca_worker_user;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user') THEN
    REVOKE ALL ON lop_hoc.zoom_recording_rieng FROM hnca_zalobot_user;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_ingestion_user') THEN
    REVOKE ALL ON lop_hoc.zoom_recording_rieng FROM hnca_ingestion_user;
  END IF;
END
$$;

COMMIT;
