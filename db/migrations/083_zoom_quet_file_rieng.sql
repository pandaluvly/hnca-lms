-- =============================================================================
-- HNCA — Migration 083: tự lưu chat và tóm tắt AI của mọi bản ghi Zoom (buổi học lẫn bài video Tài liệu)
-- =============================================================================
-- `.ai/DC-zoom-tu-luu-chat-tom-tat.md`. Chỉ thêm mới và nới một NOT NULL.
--
--   * `lop_hoc.zoom_recording_rieng` nhận `bai_viet_id`: file riêng (chat, timeline, tóm tắt AI, tiếng từng người) của bản ghi
--     đã nhập làm bài video. `cohort_session_id` thành NULL được; mỗi dòng thuộc ĐÚNG MỘT trong hai, giữ bằng
--     `num_nonnulls(cohort_session_id, bai_viet_id) = 1` (cả hai NULL ⇒ 0, cả hai có ⇒ 2: đều bị từ chối). Khoá R2 của dòng
--     bài viết là `zoom-recordings/thu-vien/<băm>/rieng/<thư mục loại>/<id>.<đuôi>`, vẫn khớp CHECK `r2_key` của 080.
--     Câu SQL nào lọc theo buổi (`cohort_session_id = …`) tự loại dòng bài viết vì phép `=` với NULL không đúng.
--   * `lop_hoc.zoom_recording_quet`: nhịp quét lại danh sách file của Zoom, một dòng mỗi lượt họp (`meeting_uuid`) đã có dòng
--     trong `zoom_recording_files`. Zoom không gửi file SUMMARY trong webhook nên job `zoom_recording_copy` tự gọi API danh
--     sách file theo nhịp có trần (`ZOOM_RECORDING_COPY_JOB.quetSauMs`) rồi xếp hàng file riêng chưa có dòng. Bảng chỉ worker
--     đọc/ghi; không đường đọc nào của học viên hay nhân sự đụng tới nó.
--       moc_ghi        mốc tính nhịp: `recording_start` sớm nhất của lượt họp (thiếu thì ngày ghi bài video / giờ buổi học)
--       lan_quet       số lượt quét đã gọi Zoom thành công
--       quet_tiep_luc  giờ lượt quét kế tiếp tới hạn; NULL khi đã xong
--       xong_luc, ket_thuc  đã xong và vì sao: het_luot (hết nhịp), zoom_gone (Zoom không còn bản ghi), het_han (quá hạn
--                      Zoom giữ bản ghi mà lượt quét vẫn lỗi)
--       loi_lien_tiep, last_error_code  lỗi Zoom liên tiếp của lượt quét (mã ngắn, không chữ tự do)
--     Dòng đang mở có `quet_tiep_luc`, dòng đã xong có `xong_luc` + `ket_thuc` và không có `quet_tiep_luc`; CHECK giữ đúng
--     một trong hai trạng thái đó. Dòng chỉ là lịch quét, không phải dữ liệu: FK tới buổi/bài `ON DELETE CASCADE`, để nhịp quét
--     không bao giờ là thứ chặn việc xoá buổi hay bài (không role ứng dụng nào được DELETE hai bảng đó).
--
-- Quyền:
--   hnca_worker_user  `zoom_recording_rieng`: giữ nguyên 080 (INSERT mức bảng đã gồm `bai_viet_id`; không UPDATE cột chủ).
--                     `zoom_recording_quet`: SELECT, INSERT, UPDATE theo cột nhịp quét; không DELETE, không TRUNCATE.
--   hnca_api_user, hnca_zalobot_user, hnca_ingestion_user  không có quyền nào trên `zoom_recording_quet`.
--
-- Idempotent: db/run-migrations.mjs replay TẤT CẢ file .sql mỗi lần chạy, không có ledger.
-- =============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. File riêng của bài video
-- ---------------------------------------------------------------------------
ALTER TABLE lop_hoc.zoom_recording_rieng ADD COLUMN IF NOT EXISTS bai_viet_id BIGINT REFERENCES lop_hoc.bai_viet(id);
ALTER TABLE lop_hoc.zoom_recording_rieng ALTER COLUMN cohort_session_id DROP NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'lop_hoc.zoom_recording_rieng'::regclass AND conname = 'chk_zoom_recording_rieng_buoi_hoac_bai'
  ) THEN
    ALTER TABLE lop_hoc.zoom_recording_rieng
      ADD CONSTRAINT chk_zoom_recording_rieng_buoi_hoac_bai CHECK (num_nonnulls(cohort_session_id, bai_viet_id) = 1);
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_zoom_recording_rieng_bai_viet
  ON lop_hoc.zoom_recording_rieng (bai_viet_id) WHERE bai_viet_id IS NOT NULL;

COMMENT ON COLUMN lop_hoc.zoom_recording_rieng.bai_viet_id IS
  'Bài video sở hữu dòng này; NULL ở dòng của buổi học. Đúng một trong cohort_session_id / bai_viet_id khác NULL.';
COMMENT ON COLUMN lop_hoc.zoom_recording_rieng.r2_key IS
  'Luôn nằm trong thư mục rieng/ của buổi (zoom-recordings/<lớp>/<buổi>/<băm>/rieng/…) hoặc của bài video (zoom-recordings/thu-vien/<băm>/rieng/…).';

-- ---------------------------------------------------------------------------
-- 2. Nhịp quét lại danh sách file Zoom
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lop_hoc.zoom_recording_quet (
  meeting_uuid      TEXT PRIMARY KEY,
  cohort_session_id BIGINT REFERENCES lop_hoc.cohort_sessions(id) ON DELETE CASCADE,
  bai_viet_id       BIGINT REFERENCES lop_hoc.bai_viet(id) ON DELETE CASCADE,
  moc_ghi           TIMESTAMPTZ NOT NULL,
  lan_quet          INT NOT NULL DEFAULT 0,
  quet_luc          TIMESTAMPTZ,
  quet_tiep_luc     TIMESTAMPTZ,
  xong_luc          TIMESTAMPTZ,
  ket_thuc          TEXT,
  loi_lien_tiep     INT NOT NULL DEFAULT 0,
  last_error_code   TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_zoom_recording_quet_buoi_hoac_bai CHECK (num_nonnulls(cohort_session_id, bai_viet_id) = 1),
  CONSTRAINT chk_zoom_recording_quet_meeting_uuid CHECK (meeting_uuid <> ''),
  CONSTRAINT chk_zoom_recording_quet_lan_quet CHECK (lan_quet >= 0),
  CONSTRAINT chk_zoom_recording_quet_loi_lien_tiep CHECK (loi_lien_tiep >= 0),
  CONSTRAINT chk_zoom_recording_quet_mo_hoac_xong CHECK (
    (quet_tiep_luc IS NOT NULL AND xong_luc IS NULL AND ket_thuc IS NULL)
    OR (quet_tiep_luc IS NULL AND xong_luc IS NOT NULL AND ket_thuc IS NOT NULL)
  ),
  CONSTRAINT chk_zoom_recording_quet_ket_thuc
    CHECK (ket_thuc IS NULL OR ket_thuc IN ('het_luot', 'zoom_gone', 'het_han')),
  CONSTRAINT chk_zoom_recording_quet_error_code
    CHECK (last_error_code IS NULL OR last_error_code ~ '^[A-Za-z0-9_.:-]{1,64}$')
);

CREATE INDEX IF NOT EXISTS idx_zoom_recording_quet_toi_han
  ON lop_hoc.zoom_recording_quet (quet_tiep_luc) WHERE quet_tiep_luc IS NOT NULL;

COMMENT ON TABLE lop_hoc.zoom_recording_quet IS
  'Nhịp quét lại danh sách file Zoom của một lượt họp để xếp hàng file riêng (chat, tóm tắt AI…) webhook không gửi. '
  'Chỉ worker đọc/ghi; không bao giờ thêm dòng vào zoom_recording_files.';
COMMENT ON COLUMN lop_hoc.zoom_recording_quet.ket_thuc IS
  'het_luot: đã quét đủ nhịp. zoom_gone: Zoom không còn bản ghi (404/410). het_han: quá hạn Zoom giữ bản ghi mà lượt quét vẫn lỗi.';

REVOKE ALL ON lop_hoc.zoom_recording_quet FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_worker_user') THEN
    GRANT USAGE ON SCHEMA lop_hoc TO hnca_worker_user;
    -- REVOKE mức bảng trước: chạy lại sau một lần GRANT rộng (CI `GRANT ALL`) không được để lại quyền thừa.
    REVOKE ALL ON lop_hoc.zoom_recording_quet FROM hnca_worker_user;
    GRANT SELECT, INSERT ON lop_hoc.zoom_recording_quet TO hnca_worker_user;
    GRANT UPDATE (lan_quet, quet_luc, quet_tiep_luc, xong_luc, ket_thuc, loi_lien_tiep, last_error_code, updated_at)
      ON lop_hoc.zoom_recording_quet TO hnca_worker_user;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    REVOKE ALL ON lop_hoc.zoom_recording_quet FROM hnca_api_user;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user') THEN
    REVOKE ALL ON lop_hoc.zoom_recording_quet FROM hnca_zalobot_user;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_ingestion_user') THEN
    REVOKE ALL ON lop_hoc.zoom_recording_quet FROM hnca_ingestion_user;
  END IF;
END
$$;

COMMIT;
