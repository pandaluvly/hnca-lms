-- =============================================================================
-- HNCA — Migration 081: cắt đầu/cuối video buổi học trước khi mở cho học viên
-- =============================================================================
-- `.ai/DR-cat-dau-cuoi-video-buoi-hoc.md`. Chỉ thêm mới.
--
--   * `lop_hoc.zoom_video_cat`: một dòng mỗi buổi học có MP4. Học viên CHỈ xem được video (và phụ đề) của buổi khi dòng ở
--     `da_mo` hoặc `bo_qua`; không có dòng ⇒ không xem được (đóng mặc định).
--       cho_file   chờ chép xong mọi file của buổi (MP4, M4A, lời thoại Zoom)
--       tim_moc    chờ tìm mốc;  dang_tim  worker đang tìm (AI)
--       cho_duyet  chờ người duyệt (Zalo "ok" hoặc trang quản trị)
--       cho_cat    đã có mốc duyệt, chờ cắt;  dang_cat  worker đang cắt (ffmpeg)
--       da_mo      đã cắt (hoặc duyệt không cắt), học viên xem được
--       loi_cat    cắt lỗi quá số lần thử, chờ người duyệt lại
--       bo_qua     buổi có video TỪ TRƯỚC khi có bảng này; học viên xem như cũ
--     Mốc tính bằng giây trên file MP4 gốc: mốc đầu trên phần đầu, mốc cuối trên phần cuối của buổi.
--     `duyet_dau_giay` NULL hoặc 0 = không cắt đầu; `duyet_cuoi_giay` NULL = không cắt cuối.
--   * `lop_hoc.zoom_video_cat_file`: bản đã cắt của một file MP4 gốc; `tu_giay`/`den_giay` là khung ffmpeg THỰC SỰ ra (đọc lại),
--     dùng để dời phụ đề và chương. File gốc không bao giờ bị xoá.
--   * `he_thong.zalo_video_cat_tin`: tin Zalo Bé Thông đã nhắn riêng người duyệt về việc cắt (xin duyệt, nhắc lại, đã tự mở,
--     cắt lỗi). Dùng để không nhắn trùng và để biết "ok" của chat nào ứng với buổi nào.
--
--   Dòng `bo_qua` chỉ được điền MỘT lần, lúc bảng vừa được tạo (nhánh `to_regclass IS NULL`): db/run-migrations.mjs replay mọi
--   file mỗi lần chạy, nếu điền lại mỗi lần thì một buổi mới chép xong mà chưa kịp mở hồ sơ sẽ bị đánh `bo_qua` và lộ ra.
--
-- Quyền:
--   hnca_worker_user   zoom_video_cat: SELECT, INSERT, UPDATE theo cột (không có cột người duyệt). zoom_video_cat_file: SELECT,
--                      INSERT, UPDATE theo cột. Không DELETE.
--   hnca_api_user      zoom_video_cat: SELECT, UPDATE theo cột (duyệt). zoom_video_cat_file, zalo_video_cat_tin: SELECT.
--   hnca_zalobot_user  zoom_video_cat: SELECT. zalo_video_cat_tin: SELECT, INSERT, UPDATE theo cột. Đọc vai người dùng
--                      (`user_roles(user_id, role)`) để chỉ nhắn người có vai quản trị; số thứ tự bài (`lessons.order_index`).
--   hnca_ingestion_user  không có quyền nào.
--
-- Idempotent: db/run-migrations.mjs replay TẤT CẢ file .sql mỗi lần chạy, không có ledger.
-- =============================================================================

BEGIN;

DO $$
BEGIN
  IF to_regclass('lop_hoc.zoom_video_cat') IS NULL THEN
    CREATE TABLE lop_hoc.zoom_video_cat (
      cohort_session_id     BIGINT PRIMARY KEY REFERENCES lop_hoc.cohort_sessions(id),
      trang_thai            TEXT NOT NULL DEFAULT 'cho_file',
      so_doan_ghi           INT,
      thoi_luong_dau_giay   NUMERIC(10, 3),
      thoi_luong_cuoi_giay  NUMERIC(10, 3),
      de_xuat_dau_giay      NUMERIC(10, 3),
      de_xuat_cuoi_giay     NUMERIC(10, 3),
      chac_chan_dau         TEXT,
      chac_chan_cuoi        TEXT,
      cau_dau               TEXT,
      cau_cuoi              TEXT,
      ly_do_khong_ro        TEXT[] NOT NULL DEFAULT '{}',
      duyet_dau_giay        NUMERIC(10, 3),
      duyet_cuoi_giay       NUMERIC(10, 3),
      tu_dong               BOOLEAN NOT NULL DEFAULT false,
      duyet_boi             BIGINT REFERENCES he_thong.nguoi_dung(id),
      duyet_qua             TEXT,
      duyet_luc             TIMESTAMPTZ,
      mo_luc                TIMESTAMPTZ,
      attempts              INT NOT NULL DEFAULT 0,
      next_attempt_at       TIMESTAMPTZ,
      last_error_code       TEXT,
      staff_alerted_at      TIMESTAMPTZ,
      created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
      CONSTRAINT chk_zoom_video_cat_trang_thai CHECK (trang_thai IN
        ('cho_file', 'tim_moc', 'dang_tim', 'cho_duyet', 'cho_cat', 'dang_cat', 'da_mo', 'loi_cat', 'bo_qua')),
      CONSTRAINT chk_zoom_video_cat_chac_chan CHECK (
        (chac_chan_dau IS NULL OR chac_chan_dau IN ('cao', 'trung_binh', 'thap'))
        AND (chac_chan_cuoi IS NULL OR chac_chan_cuoi IN ('cao', 'trung_binh', 'thap'))),
      CONSTRAINT chk_zoom_video_cat_ly_do CHECK (ly_do_khong_ro <@ ARRAY[
        'nhieu_doan_ghi', 'khong_thay_moc_dau', 'khong_thay_moc_cuoi', 'ai_khong_chac_dau', 'ai_khong_chac_cuoi',
        'cat_dau_qua_dai', 'cat_cuoi_qua_dai', 'moc_sai_thu_tu', 'con_lai_qua_ngan', 'khong_co_loi_thoai', 'ai_loi',
        'che_do_luon_hoi']::TEXT[]),
      CONSTRAINT chk_zoom_video_cat_cau CHECK (
        (cau_dau IS NULL OR char_length(cau_dau) <= 300) AND (cau_cuoi IS NULL OR char_length(cau_cuoi) <= 300)),
      CONSTRAINT chk_zoom_video_cat_giay CHECK (
        (thoi_luong_dau_giay IS NULL OR thoi_luong_dau_giay >= 0) AND (thoi_luong_cuoi_giay IS NULL OR thoi_luong_cuoi_giay >= 0)
        AND (de_xuat_dau_giay IS NULL OR de_xuat_dau_giay >= 0) AND (de_xuat_cuoi_giay IS NULL OR de_xuat_cuoi_giay >= 0)
        AND (duyet_dau_giay IS NULL OR duyet_dau_giay >= 0) AND (duyet_cuoi_giay IS NULL OR duyet_cuoi_giay > 0)),
      -- Một đoạn ghi: mốc đầu và mốc cuối trên cùng một file nên phải đúng thứ tự. Nhiều đoạn: hai mốc ở hai file khác nhau.
      CONSTRAINT chk_zoom_video_cat_thu_tu CHECK (
        so_doan_ghi IS DISTINCT FROM 1 OR duyet_dau_giay IS NULL OR duyet_cuoi_giay IS NULL OR duyet_dau_giay < duyet_cuoi_giay),
      CONSTRAINT chk_zoom_video_cat_duyet_qua CHECK (
        (duyet_boi IS NULL AND duyet_qua IS NULL AND duyet_luc IS NULL)
        OR (duyet_boi IS NOT NULL AND duyet_qua IS NOT NULL AND duyet_qua IN ('web', 'zalo') AND duyet_luc IS NOT NULL)),
      CONSTRAINT chk_zoom_video_cat_tu_dong CHECK (NOT tu_dong OR duyet_boi IS NULL),
      -- Từ cho_cat trở đi phải có người duyệt hoặc là tự mở; không có đường nào tới da_mo mà không qua bước này.
      CONSTRAINT chk_zoom_video_cat_co_duyet CHECK (
        trang_thai NOT IN ('cho_cat', 'dang_cat', 'da_mo', 'loi_cat') OR tu_dong OR duyet_boi IS NOT NULL),
      CONSTRAINT chk_zoom_video_cat_da_mo CHECK (trang_thai NOT IN ('da_mo', 'bo_qua') OR mo_luc IS NOT NULL),
      CONSTRAINT chk_zoom_video_cat_attempts CHECK (attempts >= 0),
      CONSTRAINT chk_zoom_video_cat_error_code CHECK (last_error_code IS NULL OR last_error_code ~ '^[A-Za-z0-9_.:-]{1,64}$')
    );

    -- Buổi đã có video trước khi có bảng này: giữ như cũ, không đi luồng cắt.
    INSERT INTO lop_hoc.zoom_video_cat (cohort_session_id, trang_thai, mo_luc)
    SELECT DISTINCT f.cohort_session_id, 'bo_qua', now()
      FROM lop_hoc.zoom_recording_files f
     WHERE f.cohort_session_id IS NOT NULL AND f.file_type = 'MP4' AND f.status = 'copied';
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_zoom_video_cat_viec
  ON lop_hoc.zoom_video_cat (trang_thai, next_attempt_at)
  WHERE trang_thai IN ('cho_file', 'tim_moc', 'dang_tim', 'cho_cat', 'dang_cat', 'loi_cat');

COMMENT ON TABLE lop_hoc.zoom_video_cat IS
  'Cắt đầu/cuối video buổi học. Học viên chỉ xem được khi trang_thai IN (da_mo, bo_qua); không có dòng = chưa xem được.';
COMMENT ON COLUMN lop_hoc.zoom_video_cat.cau_dau IS
  'Lời thoại tại mốc đầu (chép từ VTT, không phải chữ AI viết). Chỉ cho người duyệt; không log.';

CREATE TABLE IF NOT EXISTS lop_hoc.zoom_video_cat_file (
  recording_file_id BIGINT PRIMARY KEY REFERENCES lop_hoc.zoom_recording_files(id),
  cohort_session_id BIGINT NOT NULL REFERENCES lop_hoc.zoom_video_cat(cohort_session_id),
  r2_key            TEXT NOT NULL,
  tu_giay           NUMERIC(10, 3) NOT NULL,
  den_giay          NUMERIC(10, 3),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_zoom_video_cat_file_khung CHECK (tu_giay >= 0 AND (den_giay IS NULL OR den_giay > tu_giay)),
  CONSTRAINT chk_zoom_video_cat_file_r2_key CHECK (
    r2_key LIKE 'zoom-recordings/%' AND r2_key NOT LIKE '%/rieng/%' AND r2_key NOT LIKE '%..%')
);

CREATE INDEX IF NOT EXISTS idx_zoom_video_cat_file_session ON lop_hoc.zoom_video_cat_file (cohort_session_id);

COMMENT ON TABLE lop_hoc.zoom_video_cat_file IS
  'Bản đã cắt của một MP4 gốc. tu_giay/den_giay: khung thực tế ffmpeg ra, giây trên file gốc (den_giay NULL = tới hết).';

CREATE TABLE IF NOT EXISTS he_thong.zalo_video_cat_tin (
  id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cohort_session_id BIGINT NOT NULL REFERENCES lop_hoc.zoom_video_cat(cohort_session_id),
  loai              TEXT NOT NULL,
  dot               INT NOT NULL DEFAULT 0,
  zalo_chat_id      TEXT NOT NULL,
  user_id           BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  trang_thai        TEXT NOT NULL DEFAULT 'pending',
  failure_reason    TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at           TIMESTAMPTZ,
  failed_at         TIMESTAMPTZ,
  CONSTRAINT chk_zalo_video_cat_tin_loai CHECK (loai IN ('xin_duyet', 'nhac_lai', 'da_tu_mo', 'loi_cat')),
  CONSTRAINT chk_zalo_video_cat_tin_dot CHECK (dot >= 0),
  CONSTRAINT chk_zalo_video_cat_tin_trang_thai CHECK (
    (trang_thai = 'pending' AND failure_reason IS NULL AND sent_at IS NULL AND failed_at IS NULL)
    OR (trang_thai = 'sent' AND failure_reason IS NULL AND sent_at IS NOT NULL AND failed_at IS NULL)
    OR (trang_thai = 'failed' AND failure_reason IS NOT NULL AND failure_reason IN ('send_failed', 'cap', 'cap_reserved_for_group')
        AND sent_at IS NULL AND failed_at IS NOT NULL)),
  CONSTRAINT uq_zalo_video_cat_tin UNIQUE (cohort_session_id, loai, dot, zalo_chat_id)
);

CREATE INDEX IF NOT EXISTS idx_zalo_video_cat_tin_chat ON he_thong.zalo_video_cat_tin (zalo_chat_id, created_at DESC);

REVOKE ALL ON lop_hoc.zoom_video_cat, lop_hoc.zoom_video_cat_file, he_thong.zalo_video_cat_tin FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_worker_user') THEN
    GRANT USAGE ON SCHEMA lop_hoc TO hnca_worker_user;
    -- REVOKE mức bảng trước: chạy lại sau một lần GRANT rộng (CI `GRANT ALL`) không được để lại quyền thừa.
    REVOKE ALL ON lop_hoc.zoom_video_cat, lop_hoc.zoom_video_cat_file FROM hnca_worker_user;
    REVOKE ALL ON he_thong.zalo_video_cat_tin FROM hnca_worker_user;
    -- INSERT chỉ cột khoá: hồ sơ mới luôn bắt đầu ở mặc định (`cho_file`, không người duyệt, không tự mở).
    GRANT SELECT ON lop_hoc.zoom_video_cat TO hnca_worker_user;
    GRANT INSERT (cohort_session_id) ON lop_hoc.zoom_video_cat TO hnca_worker_user;
    GRANT UPDATE (trang_thai, so_doan_ghi, thoi_luong_dau_giay, thoi_luong_cuoi_giay, de_xuat_dau_giay, de_xuat_cuoi_giay,
      chac_chan_dau, chac_chan_cuoi, cau_dau, cau_cuoi, ly_do_khong_ro, duyet_dau_giay, duyet_cuoi_giay, tu_dong, mo_luc,
      attempts, next_attempt_at, last_error_code, staff_alerted_at, updated_at)
      ON lop_hoc.zoom_video_cat TO hnca_worker_user;
    GRANT SELECT, INSERT ON lop_hoc.zoom_video_cat_file TO hnca_worker_user;
    GRANT UPDATE (r2_key, tu_giay, den_giay, updated_at) ON lop_hoc.zoom_video_cat_file TO hnca_worker_user;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    GRANT USAGE ON SCHEMA lop_hoc, he_thong TO hnca_api_user;
    REVOKE ALL ON lop_hoc.zoom_video_cat, lop_hoc.zoom_video_cat_file, he_thong.zalo_video_cat_tin FROM hnca_api_user;
    GRANT SELECT ON lop_hoc.zoom_video_cat, lop_hoc.zoom_video_cat_file, he_thong.zalo_video_cat_tin TO hnca_api_user;
    GRANT UPDATE (trang_thai, duyet_dau_giay, duyet_cuoi_giay, tu_dong, duyet_boi, duyet_qua, duyet_luc, attempts,
      next_attempt_at, last_error_code, staff_alerted_at, updated_at)
      ON lop_hoc.zoom_video_cat TO hnca_api_user;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user') THEN
    GRANT USAGE ON SCHEMA lop_hoc, he_thong TO hnca_zalobot_user;
    REVOKE ALL ON lop_hoc.zoom_video_cat, lop_hoc.zoom_video_cat_file, he_thong.zalo_video_cat_tin FROM hnca_zalobot_user;
    GRANT SELECT ON lop_hoc.zoom_video_cat TO hnca_zalobot_user;
    GRANT SELECT, INSERT ON he_thong.zalo_video_cat_tin TO hnca_zalobot_user;
    GRANT UPDATE (trang_thai, failure_reason, sent_at, failed_at) ON he_thong.zalo_video_cat_tin TO hnca_zalobot_user;
    GRANT SELECT (user_id, role) ON he_thong.user_roles TO hnca_zalobot_user;
    GRANT SELECT (id, order_index) ON lop_hoc.lessons TO hnca_zalobot_user;
    GRANT SELECT (id, cohort_id, lesson_id, session_date) ON lop_hoc.cohort_sessions TO hnca_zalobot_user;
    GRANT SELECT (id, code) ON lop_hoc.cohorts TO hnca_zalobot_user;
    GRANT SELECT (user_id, zalo_user_id, unlinked_at) ON he_thong.zalo_links TO hnca_zalobot_user;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_ingestion_user') THEN
    REVOKE ALL ON lop_hoc.zoom_video_cat, lop_hoc.zoom_video_cat_file, he_thong.zalo_video_cat_tin FROM hnca_ingestion_user;
  END IF;
END
$$;

COMMIT;
