-- =============================================================================
-- HNCA — Migration 073: video trong mục Tài liệu (bài viết `loai = 'video'`, nối đường chép / chạy chữ / chương)
-- =============================================================================
-- Nguồn: `.ai/DR-thu-vien-tai-lieu.md` §12.1, §12.4; hợp đồng `.ai/DC-thu-vien-pr7-video.md` H1–H5.
--
--   * `lop_hoc.bai_viet.loai` (`bai` mặc định | `video`): video là một dòng bài viết nên dùng lại nhóm, ghim, gỡ, thích, bình luận.
--   * `lop_hoc.bai_viet_video` (1–1 với bài `loai = 'video'`): nguồn, meeting Zoom, trạng thái chép, cờ đã báo ghi hình, slide.
--   * Ba bảng Zoom của buổi học (`zoom_recording_files`, `zoom_transcript_jobs`, `session_video_chapters`) nhận thêm cột
--     `bai_viet_id`; `cohort_session_id` thành NULL được; mỗi dòng gắn ĐÚNG MỘT trong hai (`num_nonnulls = 1`). Unique cũ theo
--     `cohort_session_id` giữ nguyên; phía video có unique riêng, dạng partial `WHERE bai_viet_id IS NOT NULL`.
--
-- Hệ quả cho mọi câu SQL đang đọc ba bảng: dòng video có `cohort_session_id IS NULL`, nên phép `=` giữa hai cột đó ra NULL và
-- `UNIQUE (cohort_session_id, ...)` không chặn trùng. Câu chỉ dành cho buổi học phải tự loại dòng video (JOIN theo buổi đã
-- loại); câu dùng cho cả hai phải so bằng `IS NOT DISTINCT FROM` trên cả hai cột. Bảng rà từng câu: `.ai/TIEN-DO-thu-vien-pr7.md`.
--
-- Quyền:
--   hnca_api_user     SELECT, INSERT, UPDATE trên `bai_viet_video`; không DELETE (bài video xoá mềm ở `bai_viet.xoa_luc`).
--   hnca_worker_user  SELECT trên `bai_viet_video` và UPDATE đúng hai cột `xu_ly`, `loi_ma` (job chép ghi kết quả).
--   hnca_zalobot_user, hnca_ingestion_user  không có quyền nào trên `bai_viet_video`.
--   Quyền cũ của api/worker trên ba bảng Zoom không đổi (cột mới `bai_viet_id` nằm trong quyền mức bảng của api và trong
--   `SELECT`/`INSERT` mức bảng của worker trên `zoom_recording_files`).
--
-- Idempotent: db/run-migrations.mjs replay TẤT CẢ file .sql mỗi lần chạy, không có ledger.
-- =============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Bài viết có loại
-- ---------------------------------------------------------------------------
ALTER TABLE lop_hoc.bai_viet ADD COLUMN IF NOT EXISTS loai TEXT NOT NULL DEFAULT 'bai';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'lop_hoc.bai_viet'::regclass AND conname = 'chk_bai_viet_loai') THEN
    ALTER TABLE lop_hoc.bai_viet ADD CONSTRAINT chk_bai_viet_loai CHECK (loai IN ('bai', 'video'));
  END IF;
END
$$;

-- Trần độ dài của 072 (`char_length(noi_dung_md) <= 200000`) chỉ còn áp cho bài `loai = 'bai'`; mô tả video không bị chặn độ dài
-- (DC H1). Cùng tên ràng buộc: thay một lần (định nghĩa cũ không nhắc `loai`), chạy lại thấy định nghĩa mới thì bỏ qua.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'lop_hoc.bai_viet'::regclass AND conname = 'chk_bai_viet_noi_dung_md'
       AND pg_get_constraintdef(oid) NOT LIKE '%loai%'
  ) THEN
    ALTER TABLE lop_hoc.bai_viet DROP CONSTRAINT chk_bai_viet_noi_dung_md;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'lop_hoc.bai_viet'::regclass AND conname = 'chk_bai_viet_noi_dung_md') THEN
    ALTER TABLE lop_hoc.bai_viet ADD CONSTRAINT chk_bai_viet_noi_dung_md CHECK (loai <> 'bai' OR char_length(noi_dung_md) <= 200000);
  END IF;
END
$$;

COMMENT ON COLUMN lop_hoc.bai_viet.loai IS
  'bai (mặc định) | video. Video có đúng một dòng ở lop_hoc.bai_viet_video; noi_dung_md của video là phần mô tả dưới video, có thể rỗng.';

-- ---------------------------------------------------------------------------
-- 2. Dữ liệu riêng của video
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lop_hoc.bai_viet_video (
  bai_viet_id       BIGINT PRIMARY KEY REFERENCES lop_hoc.bai_viet(id),
  nguon             TEXT NOT NULL,
  meeting_uuid      TEXT,
  file_key          TEXT,
  ngay_ghi          TIMESTAMPTZ NOT NULL,
  thoi_luong_giay   INT,
  xu_ly             TEXT NOT NULL,
  loi_ma            TEXT,
  anh_bia_giay      INT,
  da_bao_ghi_hinh   BOOLEAN NOT NULL DEFAULT false,
  dang_boi          BIGINT REFERENCES he_thong.nguoi_dung(id),
  slide_key         TEXT,
  slide_mime        TEXT,
  slide_size_bytes  BIGINT,
  CONSTRAINT uq_bai_viet_video_meeting_uuid UNIQUE (meeting_uuid),
  CONSTRAINT chk_bai_viet_video_nguon CHECK (nguon IN ('zoom', 'tai_len')),
  CONSTRAINT chk_bai_viet_video_zoom_co_meeting CHECK (nguon <> 'zoom' OR (meeting_uuid IS NOT NULL AND meeting_uuid <> '')),
  CONSTRAINT chk_bai_viet_video_tai_len_co_file CHECK (nguon <> 'tai_len' OR xu_ly = 'dang_tai_len' OR (file_key IS NOT NULL AND file_key <> '')),
  CONSTRAINT chk_bai_viet_video_xu_ly CHECK (xu_ly IN ('dang_tai_len', 'cho_chep', 'dang_chep', 'da_chep', 'loi')),
  CONSTRAINT chk_bai_viet_video_loi_ma CHECK (loi_ma IS NULL OR loi_ma ~ '^[A-Za-z0-9_.:-]{1,64}$'),
  CONSTRAINT chk_bai_viet_video_loi_co_ma CHECK (xu_ly <> 'loi' OR loi_ma IS NOT NULL),
  CONSTRAINT chk_bai_viet_video_thoi_luong CHECK (thoi_luong_giay IS NULL OR thoi_luong_giay >= 0),
  CONSTRAINT chk_bai_viet_video_anh_bia CHECK (anh_bia_giay IS NULL OR anh_bia_giay >= 0),
  CONSTRAINT chk_bai_viet_video_slide_du_bo CHECK (
    (slide_key IS NULL AND slide_mime IS NULL AND slide_size_bytes IS NULL)
    OR (slide_key IS NOT NULL AND slide_key <> '' AND slide_mime IS NOT NULL AND slide_size_bytes IS NOT NULL)
  ),
  CONSTRAINT chk_bai_viet_video_slide_mime CHECK (
    slide_mime IS NULL OR slide_mime IN ('application/pdf', 'application/vnd.openxmlformats-officedocument.presentationml.presentation')
  ),
  CONSTRAINT chk_bai_viet_video_slide_size CHECK (slide_size_bytes IS NULL OR (slide_size_bytes > 0 AND slide_size_bytes <= 52428800))
);

CREATE INDEX IF NOT EXISTS idx_bai_viet_video_xu_ly ON lop_hoc.bai_viet_video (xu_ly, ngay_ghi);
CREATE INDEX IF NOT EXISTS idx_bai_viet_video_dang_boi ON lop_hoc.bai_viet_video (dang_boi) WHERE dang_boi IS NOT NULL;

COMMENT ON TABLE lop_hoc.bai_viet_video IS
  'Phần riêng của bài viết loai = video (1–1). nguon zoom: meeting_uuid bắt buộc, MP4 do job zoom-recording-copy chép về R2 theo '
  'zoom_recording_files gắn bai_viet_id. nguon tai_len: file_key là MP4 tải lên, bắt buộc khi xu_ly khác dang_tai_len. '
  'Bài phải có loai = video: service kiểm, DB không tự kiểm chéo bảng. da_bao_ghi_hinh: người đăng đã báo người tham gia buổi có ghi hình.';
COMMENT ON COLUMN lop_hoc.bai_viet_video.xu_ly IS
  'dang_tai_len → cho_chep → dang_chep → da_chep (đăng được từ đây) | loi (kèm loi_ma, staff bấm Thử lại).';

-- ---------------------------------------------------------------------------
-- 3. Ba bảng Zoom: nối thêm cột thứ hai, không tạo đường song song
-- ---------------------------------------------------------------------------
ALTER TABLE lop_hoc.zoom_recording_files ALTER COLUMN cohort_session_id DROP NOT NULL;
ALTER TABLE lop_hoc.zoom_transcript_jobs ALTER COLUMN cohort_session_id DROP NOT NULL;
ALTER TABLE lop_hoc.session_video_chapters ALTER COLUMN cohort_session_id DROP NOT NULL;

ALTER TABLE lop_hoc.zoom_recording_files ADD COLUMN IF NOT EXISTS bai_viet_id BIGINT REFERENCES lop_hoc.bai_viet(id);
ALTER TABLE lop_hoc.zoom_transcript_jobs ADD COLUMN IF NOT EXISTS bai_viet_id BIGINT REFERENCES lop_hoc.bai_viet(id);
ALTER TABLE lop_hoc.session_video_chapters ADD COLUMN IF NOT EXISTS bai_viet_id BIGINT REFERENCES lop_hoc.bai_viet(id);

DO $$
DECLARE
  bang TEXT;
BEGIN
  FOREACH bang IN ARRAY ARRAY['zoom_recording_files', 'zoom_transcript_jobs', 'session_video_chapters'] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
       WHERE conrelid = format('lop_hoc.%I', bang)::regclass AND conname = 'chk_' || bang || '_buoi_hoac_bai'
    ) THEN
      EXECUTE format(
        'ALTER TABLE lop_hoc.%I ADD CONSTRAINT %I CHECK (num_nonnulls(cohort_session_id, bai_viet_id) = 1)',
        bang, 'chk_' || bang || '_buoi_hoac_bai'
      );
    END IF;
  END LOOP;
END
$$;

-- Unique phía video. Partial: dòng buổi học (bai_viet_id NULL) không vào các index này, unique cũ theo buổi giữ nguyên.
-- `ON CONFLICT` của dòng video phải nêu đúng cột và `WHERE bai_viet_id IS NOT NULL` để Postgres chọn được index.
CREATE UNIQUE INDEX IF NOT EXISTS uq_zoom_recording_files_bai_file
  ON lop_hoc.zoom_recording_files (bai_viet_id, zoom_file_id) WHERE bai_viet_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_zoom_transcript_jobs_bai_uuid
  ON lop_hoc.zoom_transcript_jobs (bai_viet_id, meeting_uuid) WHERE bai_viet_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_session_video_chapters_bai_start
  ON lop_hoc.session_video_chapters (bai_viet_id, start_sec) WHERE bai_viet_id IS NOT NULL;

COMMENT ON COLUMN lop_hoc.zoom_recording_files.bai_viet_id IS
  'Bài video sở hữu dòng này; NULL ở dòng của buổi học. Đúng một trong cohort_session_id / bai_viet_id khác NULL.';
COMMENT ON COLUMN lop_hoc.zoom_transcript_jobs.bai_viet_id IS
  'Bài video sở hữu việc chữ này; NULL ở việc của buổi học. Đúng một trong cohort_session_id / bai_viet_id khác NULL.';
COMMENT ON COLUMN lop_hoc.session_video_chapters.bai_viet_id IS
  'Bài video sở hữu chương này; NULL ở chương của buổi học. Đúng một trong cohort_session_id / bai_viet_id khác NULL.';

-- ---------------------------------------------------------------------------
-- 4. Quyền của bảng mới
-- ---------------------------------------------------------------------------
REVOKE ALL ON lop_hoc.bai_viet_video FROM PUBLIC;

DO $$
DECLARE
  r TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    GRANT USAGE ON SCHEMA lop_hoc TO hnca_api_user;
    REVOKE ALL ON lop_hoc.bai_viet_video FROM hnca_api_user;
    GRANT SELECT, INSERT, UPDATE ON lop_hoc.bai_viet_video TO hnca_api_user;
  END IF;

  -- Worker: đọc để biết meeting nào đã gắn bài video (webhook) và dòng video nào cần chép; ghi kết quả chép CHỈ hai cột.
  -- REVOKE ALL trước: gỡ `GRANT ALL` rộng (CI) cùng mọi quyền cột cũ, để hai dòng GRANT dưới là danh sách duy nhất còn lại.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_worker_user') THEN
    GRANT USAGE ON SCHEMA lop_hoc TO hnca_worker_user;
    REVOKE ALL ON lop_hoc.bai_viet_video FROM hnca_worker_user;
    GRANT SELECT ON lop_hoc.bai_viet_video TO hnca_worker_user;
    GRANT UPDATE (xu_ly, loi_ma) ON lop_hoc.bai_viet_video TO hnca_worker_user;
  ELSE
    RAISE NOTICE 'Migration 073: role hnca_worker_user chưa tồn tại — chạy lại GRANT sau khi tạo role.';
  END IF;

  FOREACH r IN ARRAY ARRAY['hnca_zalobot_user', 'hnca_ingestion_user'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON lop_hoc.bai_viet_video FROM %I', r);
    END IF;
  END LOOP;
END
$$;

COMMIT;
