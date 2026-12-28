-- =============================================================================
-- HNCA — Migration 069: registrant Zoom của nhân sự (trợ giảng, kỹ thuật viên) vào phòng bằng trang web
-- =============================================================================
-- Buổi `zoom_auto` bắt đăng ký (registration). Người không phải host vào bằng Meeting SDK cần `tk` của một registrant,
-- nên API tạo một registrant cho trợ giảng/kỹ thuật viên khi họ xin vào phòng lần đầu và giữ lại để các lần vào sau dùng
-- chung. Bảng riêng, không đặt chung `zoom_registrants`: bảng đó khoá theo ghi danh học viên (`enrollment_id NOT NULL`)
-- và các job đối soát của worker đọc nó để tính có mặt; dòng nhân sự lẫn vào đó sẽ bị coi là học viên.
--
-- Chỉ `hnca_api_user` đọc/ghi. Worker và bot Zalo không có quyền nào (người vào bằng registrant này nằm ở `unmatched` của job
-- đối soát; việc loại họ khỏi danh sách `unmatched` thuộc bước đối soát, xem `.ai/DC-zoom-t6-vao-hoc-web.md`).
--
-- Idempotent: chạy lại an toàn (runner chạy lại mọi file mỗi lần).
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS lop_hoc.zoom_staff_registrants (
  id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cohort_session_id BIGINT NOT NULL REFERENCES lop_hoc.cohort_sessions(id),
  user_id           BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  meeting_id        TEXT NOT NULL,
  registrant_id     TEXT NOT NULL,
  join_url          TEXT NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_zoom_staff_registrants_session_user UNIQUE (cohort_session_id, user_id),
  CONSTRAINT chk_zoom_staff_registrants_meeting_id CHECK (meeting_id <> ''),
  CONSTRAINT chk_zoom_staff_registrants_registrant_id CHECK (registrant_id <> ''),
  CONSTRAINT chk_zoom_staff_registrants_join_url CHECK (join_url <> '')
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_zoom_staff_registrants_registrant_id
  ON lop_hoc.zoom_staff_registrants (registrant_id);

COMMENT ON TABLE lop_hoc.zoom_staff_registrants IS
  'Mỗi (buổi, nhân sự) một registrant Zoom để trợ giảng/kỹ thuật viên vào phòng bằng Meeting SDK. '
  'meeting_id là phòng mà registrant này thuộc về: buổi được tạo lại phòng khác thì dòng cũ không còn dùng được và bị ghi đè.';
COMMENT ON COLUMN lop_hoc.zoom_staff_registrants.join_url IS
  'BÍ MẬT của riêng nhân sự này: chỉ lấy tk để trả cho chính chủ, không trả cho người khác, không log.';

REVOKE ALL ON lop_hoc.zoom_staff_registrants FROM PUBLIC;
REVOKE ALL ON SEQUENCE lop_hoc.zoom_staff_registrants_id_seq FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    GRANT USAGE ON SCHEMA lop_hoc TO hnca_api_user;
    REVOKE ALL ON lop_hoc.zoom_staff_registrants FROM hnca_api_user;
    GRANT SELECT, INSERT, UPDATE ON lop_hoc.zoom_staff_registrants TO hnca_api_user;
    REVOKE ALL ON SEQUENCE lop_hoc.zoom_staff_registrants_id_seq FROM hnca_api_user;
    GRANT USAGE, SELECT ON SEQUENCE lop_hoc.zoom_staff_registrants_id_seq TO hnca_api_user;
  END IF;

  -- Chỉ API dùng bảng này. Một lần GRANT rộng sau migration (CI `GRANT ALL`) không được để lại quyền cho role khác.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_worker_user') THEN
    REVOKE ALL ON lop_hoc.zoom_staff_registrants FROM hnca_worker_user;
    REVOKE ALL ON SEQUENCE lop_hoc.zoom_staff_registrants_id_seq FROM hnca_worker_user;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user') THEN
    REVOKE ALL ON lop_hoc.zoom_staff_registrants FROM hnca_zalobot_user;
    REVOKE ALL ON SEQUENCE lop_hoc.zoom_staff_registrants_id_seq FROM hnca_zalobot_user;
  END IF;
END
$$;

COMMIT;
