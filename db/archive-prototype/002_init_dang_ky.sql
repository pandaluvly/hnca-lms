-- Schema dang_ky: dữ liệu ghi từ các web đăng ký (Cơ bản, Nâng cao, sau này...)
-- Khớp đúng payload thật của hungnghiepcungai.com/api/register (đã crawl 2026-08-17)
CREATE SCHEMA IF NOT EXISTS dang_ky;

CREATE TABLE dang_ky.nguoi_dang_ky (
  id            SERIAL PRIMARY KEY,
  ho_ten        TEXT NOT NULL,
  sdt           TEXT NOT NULL,
  email         TEXT NOT NULL,
  vai_tro       TEXT,               -- SME chủ / quản lý / nhân viên / giáo viên / khác
  nguon         TEXT,               -- "biết chương trình từ đâu"
  khoa_hoc      TEXT NOT NULL,      -- 'co_ban' | 'nang_cao' | tên khóa khác
  so_luong_ve   INT DEFAULT 1,
  ma_giam_gia   TEXT,
  utm           JSONB,              -- {source, medium, campaign, content, term, referrer, landing}
  anon_id       TEXT,
  sess_id       TEXT,
  thoi_gian     TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX idx_nguoi_dang_ky_khoa_hoc ON dang_ky.nguoi_dang_ky (khoa_hoc);
CREATE INDEX idx_nguoi_dang_ky_email ON dang_ky.nguoi_dang_ky (email);
