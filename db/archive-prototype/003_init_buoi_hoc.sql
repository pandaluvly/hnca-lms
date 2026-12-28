-- Thiếu ở bản schema đầu: lịch từng buổi học (cần để trả lời "buổi tới học phòng nào,
-- link Zoom đâu"). Thêm ngay vì Course Assistant không hoạt động được nếu thiếu bảng này.
CREATE TABLE lop_hoc.buoi_hoc (
  id            SERIAL PRIMARY KEY,
  lop_id        INT NOT NULL REFERENCES lop_hoc.lop(id),
  buoi          TEXT NOT NULL,          -- 'B1'..'B9'
  ten_buoi      TEXT,
  ngay          DATE,
  gio_bat_dau   TIME,
  gio_ket_thuc  TIME,
  dia_diem      TEXT,
  link_zoom     TEXT,
  deadline_btvn TIMESTAMPTZ,
  UNIQUE (lop_id, buoi)
);
