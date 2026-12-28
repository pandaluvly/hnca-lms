-- =============================================================================
-- HNCA — Migration 063: học bù một buổi vắng ở lớp sau
-- =============================================================================
-- Chỉ thêm mới; không thu quyền hiện có của bất cứ role nào.
-- Một dòng = một lần xếp học bù cho một buổi vắng của một ghi danh. Dòng `da_huy` giữ lại làm lịch sử;
-- chỉ một dòng `da_xep` cho mỗi (ghi danh, buổi vắng). Cùng khoá học / khác lớp / còn ở tương lai do API
-- kiểm trong transaction đã khoá ghi danh — DB chỉ canh những gì nó canh được (khoá ngoại, hai buổi khác nhau,
-- trạng thái khớp cột huỷ).
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS lop_hoc.hoc_bu (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  enrollment_id BIGINT NOT NULL REFERENCES lop_hoc.enrollments(id),
  buoi_goc_id   BIGINT NOT NULL REFERENCES lop_hoc.cohort_sessions(id),
  buoi_bu_id    BIGINT NOT NULL REFERENCES lop_hoc.cohort_sessions(id),
  trang_thai    TEXT NOT NULL DEFAULT 'da_xep' CHECK (trang_thai IN ('da_xep', 'da_huy')),
  xep_by        BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  xep_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  huy_by        BIGINT REFERENCES he_thong.nguoi_dung(id),
  huy_at        TIMESTAMPTZ,
  CONSTRAINT hoc_bu_hai_buoi_khac_nhau CHECK (buoi_goc_id <> buoi_bu_id),
  CONSTRAINT hoc_bu_huy_check CHECK (
    (trang_thai = 'da_xep' AND huy_by IS NULL AND huy_at IS NULL)
    OR (trang_thai = 'da_huy' AND huy_by IS NOT NULL AND huy_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_hoc_bu_dang_xep
  ON lop_hoc.hoc_bu (enrollment_id, buoi_goc_id) WHERE trang_thai = 'da_xep';
CREATE INDEX IF NOT EXISTS idx_hoc_bu_buoi_bu_dang_xep
  ON lop_hoc.hoc_bu (buoi_bu_id) WHERE trang_thai = 'da_xep';

REVOKE ALL ON lop_hoc.hoc_bu FROM PUBLIC;
REVOKE ALL ON SEQUENCE lop_hoc.hoc_bu_id_seq FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    GRANT USAGE ON SCHEMA lop_hoc TO hnca_api_user;
    REVOKE ALL ON lop_hoc.hoc_bu FROM hnca_api_user;
    GRANT SELECT, INSERT, UPDATE ON lop_hoc.hoc_bu TO hnca_api_user;
    REVOKE ALL ON SEQUENCE lop_hoc.hoc_bu_id_seq FROM hnca_api_user;
    GRANT USAGE, SELECT ON SEQUENCE lop_hoc.hoc_bu_id_seq TO hnca_api_user;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_worker_user') THEN
    GRANT USAGE ON SCHEMA lop_hoc TO hnca_worker_user;
    REVOKE ALL ON lop_hoc.hoc_bu FROM hnca_worker_user;
    GRANT SELECT ON lop_hoc.hoc_bu TO hnca_worker_user;
    REVOKE ALL ON SEQUENCE lop_hoc.hoc_bu_id_seq FROM hnca_worker_user;
  END IF;

  -- Nhắc riêng qua Zalo cho người học bù: đọc đúng ba cột của dòng đang xếp và khoá `id` của ghi danh để nối.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user') THEN
    GRANT USAGE ON SCHEMA lop_hoc TO hnca_zalobot_user;
    REVOKE ALL ON lop_hoc.hoc_bu FROM hnca_zalobot_user;
    GRANT SELECT (enrollment_id, buoi_bu_id, trang_thai) ON lop_hoc.hoc_bu TO hnca_zalobot_user;
    GRANT SELECT (id) ON lop_hoc.enrollments TO hnca_zalobot_user;
    REVOKE ALL ON SEQUENCE lop_hoc.hoc_bu_id_seq FROM hnca_zalobot_user;
  END IF;
END
$$;

COMMIT;
