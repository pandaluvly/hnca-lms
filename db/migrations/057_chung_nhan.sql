-- =============================================================================
-- HNCA — Migration 057: chứng nhận hoàn thành khoá học
-- =============================================================================
-- Chỉ thêm mới. `hnca_worker_user` nhận SELECT theo cột (cùng danh sách ở `db/grants/hnca_worker_user.sql`); áp lại
-- migration này sau file grants không nới quyền đó.
-- Một dòng ccho mỗi ghi danh; nội dung hiển thị là bản chụp tại lúc cấp.
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS lop_hoc.chung_nhan (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  enrollment_id   BIGINT NOT NULL UNIQUE REFERENCES lop_hoc.enrollments(id),
  ma              TEXT NOT NULL UNIQUE
                  CHECK (ma ~ '^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$'),
  ho_ten          TEXT NOT NULL CHECK (btrim(ho_ten) <> ''),
  ten_khoa        TEXT NOT NULL CHECK (btrim(ten_khoa) <> ''),
  ten_lop         TEXT NOT NULL CHECK (btrim(ten_lop) <> ''),
  so_buoi         INTEGER NOT NULL CHECK (so_buoi > 0),
  ngay_bat_dau    DATE NOT NULL,
  ngay_ket_thuc   DATE NOT NULL,
  ngay_cap        DATE NOT NULL,
  nguoi_ky        JSONB NOT NULL
                  CHECK (jsonb_typeof(nguoi_ky) = 'array' AND jsonb_array_length(nguoi_ky) >= 1),
  pdf             BYTEA NOT NULL CHECK (octet_length(pdf) > 0),
  trang_thai      TEXT NOT NULL DEFAULT 'hieu_luc'
                  CHECK (trang_thai IN ('hieu_luc', 'da_thu_hoi')),
  thu_hoi_at      TIMESTAMPTZ,
  thu_hoi_by      BIGINT REFERENCES he_thong.nguoi_dung(id),
  ly_do_thu_hoi   TEXT,
  cap_by          BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chung_nhan_ngay_check CHECK (ngay_ket_thuc >= ngay_bat_dau),
  CONSTRAINT chung_nhan_thu_hoi_check CHECK (
    (trang_thai = 'hieu_luc'
      AND thu_hoi_at IS NULL AND thu_hoi_by IS NULL AND ly_do_thu_hoi IS NULL)
    OR (trang_thai = 'da_thu_hoi'
      AND thu_hoi_at IS NOT NULL AND thu_hoi_by IS NOT NULL
      AND ly_do_thu_hoi IS NOT NULL AND btrim(ly_do_thu_hoi) <> '')
  )
);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    GRANT USAGE ON SCHEMA lop_hoc TO hnca_api_user;
    REVOKE ALL ON lop_hoc.chung_nhan FROM hnca_api_user;
    GRANT SELECT, INSERT, UPDATE ON lop_hoc.chung_nhan TO hnca_api_user;
    GRANT USAGE, SELECT ON SEQUENCE lop_hoc.chung_nhan_id_seq TO hnca_api_user;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_worker_user') THEN
    GRANT USAGE ON SCHEMA lop_hoc TO hnca_worker_user;
    REVOKE ALL ON lop_hoc.chung_nhan FROM hnca_worker_user;
    GRANT SELECT (id, enrollment_id, ma, ho_ten, ten_khoa, ten_lop, so_buoi, ngay_bat_dau, ngay_ket_thuc, pdf, trang_thai)
      ON lop_hoc.chung_nhan TO hnca_worker_user;
  END IF;
END
$$;

COMMIT;
