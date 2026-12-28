BEGIN;

CREATE TABLE IF NOT EXISTS he_thong.assistant_agy_daily (
  ngay DATE PRIMARY KEY,
  so_cau INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT assistant_agy_daily_so_cau_nonnegative CHECK (so_cau >= 0)
);

COMMENT ON TABLE he_thong.assistant_agy_daily IS
  'Bộ đếm câu Bé Thông đã gửi qua agy theo ngày Asia/Ho_Chi_Minh. Không lưu nội dung học viên.';

REVOKE ALL ON he_thong.assistant_agy_daily FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    REVOKE ALL ON he_thong.assistant_agy_daily FROM hnca_api_user;
    GRANT SELECT, INSERT, UPDATE ON he_thong.assistant_agy_daily TO hnca_api_user;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_worker_user') THEN
    REVOKE ALL ON he_thong.assistant_agy_daily FROM hnca_worker_user;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user') THEN
    REVOKE ALL ON he_thong.assistant_agy_daily FROM hnca_zalobot_user;
  END IF;
END
$$;

COMMIT;
