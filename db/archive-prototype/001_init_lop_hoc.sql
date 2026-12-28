-- Schema lop_hoc: dữ liệu vận hành lớp học (bot Telegram đọc/ghi qua hnca-api)
CREATE SCHEMA IF NOT EXISTS lop_hoc;

CREATE TABLE lop_hoc.lop (
  id            SERIAL PRIMARY KEY,
  ten_lop       TEXT NOT NULL,
  ngay_khai_giang DATE,
  trang_thai    TEXT NOT NULL DEFAULT 'dang_hoc'
                CHECK (trang_thai IN ('dang_hoc','da_dong_nhom','cuu_hoc_vien'))
);

CREATE TABLE lop_hoc.hoc_vien (
  id                SERIAL PRIMARY KEY,
  telegram_user_id  BIGINT UNIQUE NOT NULL,
  ho_ten            TEXT,
  lop_id            INT REFERENCES lop_hoc.lop(id),
  ngay_tham_gia     TIMESTAMPTZ DEFAULT now(),
  buoi_hien_tai     INT DEFAULT 1
);

CREATE TABLE lop_hoc.nop_bai (
  id            SERIAL PRIMARY KEY,
  hoc_vien_id   INT NOT NULL REFERENCES lop_hoc.hoc_vien(id),
  buoi          TEXT NOT NULL,           -- vd 'B1'..'B9'
  trang_thai    TEXT NOT NULL CHECK (trang_thai IN ('du','so_sai')),
  tom_tat       TEXT,                    -- KHÔNG lưu nguyên văn BTVN, chỉ tóm tắt
  thoi_gian_nop TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE lop_hoc.cau_hoi (
  id              SERIAL PRIMARY KEY,
  hoc_vien_id     INT REFERENCES lop_hoc.hoc_vien(id), -- null nếu hỏi nhóm không rõ ai
  noi_dung        TEXT NOT NULL,
  chu_de_goi_y    TEXT,                  -- bot tự gắn nhãn để đúc kết cuối tuần
  buoi_lien_quan  TEXT,
  thoi_gian       TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE lop_hoc.ho_so_hoc_vien (
  hoc_vien_id     INT PRIMARY KEY REFERENCES lop_hoc.hoc_vien(id),
  diem_manh       TEXT,
  diem_vuong      TEXT,
  ghi_chu_mentor  TEXT,
  cap_nhat_luc    TIMESTAMPTZ DEFAULT now()
);

-- Course Assistant: tiến độ theo buổi
CREATE TABLE lop_hoc.tien_do_hoc (
  id                  SERIAL PRIMARY KEY,
  hoc_vien_id         INT NOT NULL REFERENCES lop_hoc.hoc_vien(id),
  buoi                TEXT NOT NULL,
  trang_thai_hoan_thanh TEXT NOT NULL DEFAULT 'chua_hoc'
                        CHECK (trang_thai_hoan_thanh IN ('chua_hoc','dang_hoc','da_hoan_thanh')),
  cap_nhat_luc        TIMESTAMPTZ DEFAULT now(),
  UNIQUE (hoc_vien_id, buoi)
);

-- AI Tutor / Practice Coach: danh mục khái niệm (nội dung đổ dần)
CREATE TABLE lop_hoc.khai_niem (
  id              SERIAL PRIMARY KEY,
  ten_khai_niem   TEXT NOT NULL,
  buoi_lien_quan  TEXT,
  mo_ta_ngan      TEXT
);

CREATE TABLE lop_hoc.muc_do_thanh_thao (
  hoc_vien_id     INT NOT NULL REFERENCES lop_hoc.hoc_vien(id),
  khai_niem_id    INT NOT NULL REFERENCES lop_hoc.khai_niem(id),
  diem_thanh_thao NUMERIC(4,1) DEFAULT 0,  -- 0-100
  so_lan_luyen    INT DEFAULT 0,
  lan_gan_nhat    TIMESTAMPTZ,
  PRIMARY KEY (hoc_vien_id, khai_niem_id)
);

CREATE TABLE lop_hoc.luyen_tap (
  id            SERIAL PRIMARY KEY,
  hoc_vien_id   INT NOT NULL REFERENCES lop_hoc.hoc_vien(id),
  khai_niem_id  INT REFERENCES lop_hoc.khai_niem(id),
  cau_hoi       TEXT NOT NULL,
  tra_loi       TEXT,
  dung_sai      BOOLEAN,
  thoi_gian     TIMESTAMPTZ DEFAULT now()
);

-- Student Success: nhắc nhở chủ động (mở rộng của "nhắc BTVN" gốc)
CREATE TABLE lop_hoc.nhac_nho (
  id          SERIAL PRIMARY KEY,
  hoc_vien_id INT NOT NULL REFERENCES lop_hoc.hoc_vien(id),
  loai        TEXT NOT NULL CHECK (loai IN ('nop_bai','tien_do_cham','sap_deadline')),
  noi_dung    TEXT,
  da_gui      BOOLEAN DEFAULT false,
  thoi_gian   TIMESTAMPTZ DEFAULT now()
);

-- Teacher Escalation: đúng "giới hạn #1" đã chốt — bot không trả lời thay giảng viên
CREATE TABLE lop_hoc.chuyen_giao_vien (
  id              SERIAL PRIMARY KEY,
  hoc_vien_id     INT NOT NULL REFERENCES lop_hoc.hoc_vien(id),
  cau_hoi_goc     TEXT NOT NULL,
  ly_do_chuyen    TEXT,             -- 'cau_kho' | 'tranh_chap' | 'nhay_cam'
  mentor_phu_trach TEXT,
  trang_thai      TEXT NOT NULL DEFAULT 'cho_xu_ly'
                  CHECK (trang_thai IN ('cho_xu_ly','da_tra_loi')),
  thoi_gian       TIMESTAMPTZ DEFAULT now()
);
