-- =============================================================================
-- HNCA — Migration 072: mục Tài liệu (bài viết, ảnh, thích, bình luận, theo dõi tác giả, sách)
-- =============================================================================
-- Nguồn: `.ai/DR-thu-vien-tai-lieu.md` §3, §3b, §4, §5. Tạo MỘT LẦN đủ bảng của mục Tài liệu để các PR sau (viết bài, duyệt,
-- thích/bình luận/theo dõi) không phải thêm migration cho các bảng này.
--
-- Bảng mới (schema lop_hoc): bai_viet, bai_viet_anh, bai_viet_thich, binh_luan, theo_doi_tac_gia, thu_vien_sach.
-- Cột mới: he_thong.nguoi_dung.gioi_thieu_ngan (trang tác giả), lop_hoc.knowledge_documents.bai_viet_id (bài đã đăng
-- cho Bé Thông đọc trỏ ngược về bài; UNIQUE ⇒ một bài một dòng).
--
-- Quyền:
--   hnca_api_user      SELECT, INSERT, UPDATE trên mọi bảng mới + sequence. DELETE CHỈ trên bai_viet_thich và theo_doi_tac_gia
--                      (bỏ thích, bỏ theo dõi là xoá dòng); bài, bình luận, ảnh, sách xoá mềm bằng xoa_luc.
--   hnca_worker_user, hnca_zalobot_user, hnca_ingestion_user
--                      REVOKE ALL trên bảng mới + sequence. Ingestion đọc `knowledge_documents` như cũ (SELECT mức bảng, kể
--                      cả cột bai_viet_id mới) và chỉ UPDATE (ingest_status, ingested_at); không đụng bảng bài viết.
--
-- Idempotent: chạy lại an toàn (runner chạy lại mọi file mỗi lần).
-- =============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- Bài viết
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lop_hoc.bai_viet (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slug             TEXT NOT NULL,
  tac_gia_id       BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  tieu_de          TEXT NOT NULL,
  phu_de           TEXT,
  anh_bia_key      TEXT,
  noi_dung_md      TEXT NOT NULL,
  nhom             TEXT,
  trang_thai       TEXT NOT NULL DEFAULT 'nhap',
  ly_do_tu_choi    TEXT,
  ly_do_go         TEXT,
  duyet_boi        BIGINT REFERENCES he_thong.nguoi_dung(id),
  duyet_luc        TIMESTAMPTZ,
  cho_be_thong     BOOLEAN NOT NULL DEFAULT false,
  ghim             BOOLEAN NOT NULL DEFAULT false,
  ban_sua_tieu_de  TEXT,
  ban_sua_phu_de   TEXT,
  ban_sua_md       TEXT,
  dang_luc         TIMESTAMPTZ,
  tao_luc          TIMESTAMPTZ NOT NULL DEFAULT now(),
  sua_luc          TIMESTAMPTZ NOT NULL DEFAULT now(),
  xoa_luc          TIMESTAMPTZ,
  CONSTRAINT uq_bai_viet_slug UNIQUE (slug),
  CONSTRAINT chk_bai_viet_slug CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(slug) <= 200),
  CONSTRAINT chk_bai_viet_tieu_de CHECK (char_length(tieu_de) BETWEEN 5 AND 150),
  CONSTRAINT chk_bai_viet_phu_de CHECK (phu_de IS NULL OR char_length(phu_de) <= 300),
  CONSTRAINT chk_bai_viet_noi_dung_md CHECK (char_length(noi_dung_md) <= 200000),
  CONSTRAINT chk_bai_viet_nhom CHECK (nhom IS NULL OR nhom IN (
    'lam-viec-voi-ai', 'noi-dung-thuong-hieu', 'tai-lieu-tro-ly', 'khach-hang', 'giao-viec',
    'van-hanh', 'ky-thuat', 'nen-tang', 'tra-cuu', 'chia-se', 'buoi-mentor'
  )),
  CONSTRAINT chk_bai_viet_trang_thai CHECK (trang_thai IN ('nhap', 'cho_duyet', 'da_dang', 'tu_choi', 'go')),
  CONSTRAINT chk_bai_viet_ly_do_tu_choi CHECK (trang_thai <> 'tu_choi' OR (ly_do_tu_choi IS NOT NULL AND btrim(ly_do_tu_choi) <> '')),
  CONSTRAINT chk_bai_viet_ly_do_go CHECK (trang_thai <> 'go' OR (ly_do_go IS NOT NULL AND btrim(ly_do_go) <> '')),
  CONSTRAINT chk_bai_viet_cho_be_thong CHECK (cho_be_thong = false OR trang_thai = 'da_dang'),
  CONSTRAINT chk_bai_viet_dang_luc CHECK (trang_thai <> 'da_dang' OR dang_luc IS NOT NULL),
  CONSTRAINT chk_bai_viet_ban_sua_tieu_de CHECK (ban_sua_tieu_de IS NULL OR char_length(ban_sua_tieu_de) BETWEEN 5 AND 150),
  CONSTRAINT chk_bai_viet_ban_sua_phu_de CHECK (ban_sua_phu_de IS NULL OR char_length(ban_sua_phu_de) <= 300),
  CONSTRAINT chk_bai_viet_ban_sua_md CHECK (ban_sua_md IS NULL OR char_length(ban_sua_md) <= 200000)
);

CREATE INDEX IF NOT EXISTS idx_bai_viet_danh_sach
  ON lop_hoc.bai_viet (trang_thai, ghim DESC, dang_luc DESC) WHERE xoa_luc IS NULL;
CREATE INDEX IF NOT EXISTS idx_bai_viet_tac_gia ON lop_hoc.bai_viet (tac_gia_id);
CREATE INDEX IF NOT EXISTS idx_bai_viet_nhom ON lop_hoc.bai_viet (nhom);

COMMENT ON TABLE lop_hoc.bai_viet IS
  'Bài viết mục Tài liệu. Người đọc chỉ thấy trang_thai = da_dang và xoa_luc IS NULL. noi_dung_md là markdown; ảnh trong thân bài '
  'viết ![chú thích](anh:<bai_viet_anh.id>). ban_sua_* giữ bản đang sửa của bài đã đăng để bản hiện không đổi tới lúc duyệt.';

-- ---------------------------------------------------------------------------
-- Ảnh trong thân bài
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lop_hoc.bai_viet_anh (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  bai_viet_id  BIGINT NOT NULL REFERENCES lop_hoc.bai_viet(id),
  r2_key       TEXT NOT NULL,
  mime         TEXT NOT NULL,
  size_bytes   BIGINT NOT NULL,
  tao_boi      BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  tao_luc      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_bai_viet_anh_r2_key UNIQUE (r2_key),
  CONSTRAINT chk_bai_viet_anh_r2_key CHECK (r2_key <> ''),
  CONSTRAINT chk_bai_viet_anh_mime CHECK (mime IN ('image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/svg+xml')),
  CONSTRAINT chk_bai_viet_anh_size CHECK (size_bytes > 0 AND size_bytes <= 5242880)
);

CREATE INDEX IF NOT EXISTS idx_bai_viet_anh_bai ON lop_hoc.bai_viet_anh (bai_viet_id);

COMMENT ON TABLE lop_hoc.bai_viet_anh IS
  'Ảnh nằm trong thân bài (R2). SVG chỉ nhận từ staff — kiểm ở service, vì SVG có thể chứa script.';

-- ---------------------------------------------------------------------------
-- Thích
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lop_hoc.bai_viet_thich (
  bai_viet_id  BIGINT NOT NULL REFERENCES lop_hoc.bai_viet(id),
  user_id      BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  tao_luc      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (bai_viet_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_bai_viet_thich_user ON lop_hoc.bai_viet_thich (user_id);

-- ---------------------------------------------------------------------------
-- Bình luận (trả lời một tầng; cha_id phải là bình luận của CÙNG bài)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lop_hoc.binh_luan (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  bai_viet_id  BIGINT NOT NULL REFERENCES lop_hoc.bai_viet(id),
  cha_id       BIGINT,
  user_id      BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  noi_dung     TEXT NOT NULL,
  tao_luc      TIMESTAMPTZ NOT NULL DEFAULT now(),
  sua_luc      TIMESTAMPTZ,
  xoa_luc      TIMESTAMPTZ,
  xoa_boi      BIGINT REFERENCES he_thong.nguoi_dung(id),
  CONSTRAINT uq_binh_luan_id_bai UNIQUE (id, bai_viet_id),
  CONSTRAINT fk_binh_luan_cha_cung_bai FOREIGN KEY (cha_id, bai_viet_id) REFERENCES lop_hoc.binh_luan (id, bai_viet_id),
  CONSTRAINT chk_binh_luan_noi_dung CHECK (char_length(noi_dung) BETWEEN 1 AND 5000),
  CONSTRAINT chk_binh_luan_khong_tu_tra_loi CHECK (cha_id IS NULL OR cha_id <> id),
  CONSTRAINT chk_binh_luan_xoa CHECK (xoa_boi IS NULL OR xoa_luc IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_binh_luan_bai ON lop_hoc.binh_luan (bai_viet_id, tao_luc);

-- ---------------------------------------------------------------------------
-- Theo dõi tác giả
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lop_hoc.theo_doi_tac_gia (
  nguoi_theo_doi_id  BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  tac_gia_id         BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  tao_luc            TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (nguoi_theo_doi_id, tac_gia_id),
  CONSTRAINT chk_theo_doi_tac_gia_khong_tu_theo_doi CHECK (nguoi_theo_doi_id <> tac_gia_id)
);

CREATE INDEX IF NOT EXISTS idx_theo_doi_tac_gia_tac_gia ON lop_hoc.theo_doi_tac_gia (tac_gia_id);

-- ---------------------------------------------------------------------------
-- Sách sưu tầm
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lop_hoc.thu_vien_sach (
  id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tieu_de           TEXT NOT NULL,
  tac_gia           TEXT NOT NULL,
  tom_tat_md        TEXT NOT NULL,
  vi_sao_nen_doc    TEXT,
  anh_bia_key       TEXT,
  link_chinh_thuc   TEXT,
  file_key          TEXT,
  file_mime         TEXT,
  file_size_bytes   BIGINT,
  quyen_phat_hanh   TEXT,
  quyen_ghi_chu     TEXT,
  hien              BOOLEAN NOT NULL DEFAULT false,
  thu_tu            INTEGER NOT NULL DEFAULT 0,
  tao_boi           BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  tao_luc           TIMESTAMPTZ NOT NULL DEFAULT now(),
  sua_luc           TIMESTAMPTZ NOT NULL DEFAULT now(),
  xoa_luc           TIMESTAMPTZ,
  CONSTRAINT chk_thu_vien_sach_tieu_de CHECK (char_length(tieu_de) BETWEEN 1 AND 200),
  CONSTRAINT chk_thu_vien_sach_tac_gia CHECK (char_length(tac_gia) BETWEEN 1 AND 200),
  CONSTRAINT chk_thu_vien_sach_tom_tat CHECK (char_length(tom_tat_md) <= 20000),
  CONSTRAINT chk_thu_vien_sach_link CHECK (link_chinh_thuc IS NULL OR link_chinh_thuc ~ '^https://'),
  CONSTRAINT chk_thu_vien_sach_quyen_phat_hanh CHECK (quyen_phat_hanh IS NULL OR quyen_phat_hanh IN ('tac_gia_cho_phep', 'mien_phi_cong_khai', 'cua_doi_minh')),
  CONSTRAINT chk_thu_vien_sach_file_di_cung CHECK (
    (file_key IS NULL AND file_mime IS NULL AND file_size_bytes IS NULL)
    OR (file_key IS NOT NULL AND file_mime IS NOT NULL AND file_size_bytes IS NOT NULL AND file_size_bytes > 0)
  ),
  CONSTRAINT chk_thu_vien_sach_file_can_quyen CHECK (
    file_key IS NULL OR (quyen_phat_hanh IS NOT NULL AND quyen_ghi_chu IS NOT NULL AND btrim(quyen_ghi_chu) <> '')
  ),
  CONSTRAINT chk_thu_vien_sach_co_file_hoac_link CHECK (file_key IS NOT NULL OR link_chinh_thuc IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_thu_vien_sach_hien ON lop_hoc.thu_vien_sach (thu_tu, id) WHERE hien AND xoa_luc IS NULL;

COMMENT ON TABLE lop_hoc.thu_vien_sach IS
  'Sách sưu tầm. Chỉ có file_key (cho tải) khi quyen_phat_hanh + quyen_ghi_chu nói rõ vì sao được phát hành; sách thương mại chỉ có tóm tắt + link_chinh_thuc.';

-- ---------------------------------------------------------------------------
-- Cột mới trên bảng có sẵn
-- ---------------------------------------------------------------------------
ALTER TABLE he_thong.nguoi_dung
  ADD COLUMN IF NOT EXISTS gioi_thieu_ngan TEXT CONSTRAINT chk_nguoi_dung_gioi_thieu_ngan CHECK (char_length(gioi_thieu_ngan) <= 300);

ALTER TABLE lop_hoc.knowledge_documents
  ADD COLUMN IF NOT EXISTS bai_viet_id BIGINT
    CONSTRAINT fk_knowledge_documents_bai_viet REFERENCES lop_hoc.bai_viet(id)
    CONSTRAINT uq_knowledge_documents_bai_viet UNIQUE;

-- ---------------------------------------------------------------------------
-- Quyền
-- ---------------------------------------------------------------------------
REVOKE ALL ON lop_hoc.bai_viet, lop_hoc.bai_viet_anh, lop_hoc.bai_viet_thich, lop_hoc.binh_luan,
  lop_hoc.theo_doi_tac_gia, lop_hoc.thu_vien_sach FROM PUBLIC;
REVOKE ALL ON SEQUENCE lop_hoc.bai_viet_id_seq, lop_hoc.bai_viet_anh_id_seq, lop_hoc.binh_luan_id_seq,
  lop_hoc.thu_vien_sach_id_seq FROM PUBLIC;

DO $$
DECLARE
  bang TEXT[] := ARRAY['bai_viet', 'bai_viet_anh', 'bai_viet_thich', 'binh_luan', 'theo_doi_tac_gia', 'thu_vien_sach'];
  co_sequence TEXT[] := ARRAY['bai_viet', 'bai_viet_anh', 'binh_luan', 'thu_vien_sach'];
  t TEXT;
  r TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    GRANT USAGE ON SCHEMA lop_hoc TO hnca_api_user;
    FOREACH t IN ARRAY bang LOOP
      EXECUTE format('REVOKE ALL ON lop_hoc.%I FROM hnca_api_user', t);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON lop_hoc.%I TO hnca_api_user', t);
    END LOOP;
    FOREACH t IN ARRAY co_sequence LOOP
      EXECUTE format('REVOKE ALL ON SEQUENCE lop_hoc.%I FROM hnca_api_user', t || '_id_seq');
      EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE lop_hoc.%I TO hnca_api_user', t || '_id_seq');
    END LOOP;
    -- Bỏ thích, bỏ theo dõi là xoá dòng; mọi bảng còn lại xoá mềm.
    GRANT DELETE ON lop_hoc.bai_viet_thich, lop_hoc.theo_doi_tac_gia TO hnca_api_user;
  END IF;

  -- Chỉ API dùng các bảng này. REVOKE gỡ quyền đã cấp cho role khác TRƯỚC khi migration chạy; chạy lại migration thì gỡ lại
  -- quyền thừa (CI áp lại sau `GRANT ALL`). Nó không chặn được một GRANT cấp SAU lần chạy cuối.
  FOREACH r IN ARRAY ARRAY['hnca_worker_user', 'hnca_zalobot_user', 'hnca_ingestion_user'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      FOREACH t IN ARRAY bang LOOP
        EXECUTE format('REVOKE ALL ON lop_hoc.%I FROM %I', t, r);
      END LOOP;
      FOREACH t IN ARRAY co_sequence LOOP
        EXECUTE format('REVOKE ALL ON SEQUENCE lop_hoc.%I FROM %I', t || '_id_seq', r);
      END LOOP;
    END IF;
  END LOOP;
END
$$;

COMMIT;
