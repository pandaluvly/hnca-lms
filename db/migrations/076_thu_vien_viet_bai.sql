-- =============================================================================
-- HNCA — Migration 076: viết bài, duyệt, gỡ và đồng bộ sang kho Bé Thông (`.ai/DC-thu-vien-pr2-viet-duyet.md` T1, H1–H5, H17)
-- =============================================================================
-- Bài viết đã đăng cho Bé Thông đọc đi vào `lop_hoc.knowledge_documents` bằng toàn văn ở cột `noi_dung`
-- (`nguon = 'bai_viet'`, như bài repo của 075, không có tệp trên R2). Bài đội (63 bài trong `.ai/tai-lieu-be-thong/`) do repo
-- quản: `bai_viet.repo_path` ≠ NULL, nội dung do máy nạp (`apps/ingestion`) cập nhật qua hai hàm dưới đây.
--
-- Đổi:
--   bai_viet.repo_path              tên tệp trong `.ai/tai-lieu-be-thong/`; NULL = bài người viết. UNIQUE, CHECK khớp mẫu tên bài.
--   knowledge_documents.nguon       thêm giá trị `bai_viet`; CHECK `chk_kd_nguon` thêm nhánh bài viết (cột `bai_viet_id` bắt buộc).
--   knowledge_documents.bai_viet_id UNIQUE đổi thành UNIQUE từng phần trên dòng còn sống (bản xoá mềm không chặn bản mới).
--   63 dòng upload đã xoá mềm       bỏ liên kết `bai_viet_id` cũ (do script nhập PR 1 nối trước khi kho tự nạp từ repo).
--   63 bài đội                      điền `repo_path` theo slug ⇒ tên tệp; DB đã có bài đội mà khớp khác 63 ⇒ RAISE.
--
-- Hàm (SECURITY DEFINER, owner postgres, search_path cố định, REVOKE PUBLIC, chỉ `hnca_ingestion_user` được EXECUTE hai hàm 1–2):
--   1. lop_hoc.thu_vien_repo_dong_bo(repo_path, tieu_de, noi_dung_md, anh jsonb)   tạo hoặc cập nhật bài đội
--   2. lop_hoc.thu_vien_repo_go_vang(con_lai text[])                                gỡ bài đội có tệp đã biến mất
--   3. lop_hoc.thu_vien_repo_la_bai / _slug / _nhom                                 luật tên tệp ⇒ bài, slug, nhóm (MỘT nguồn; hàm 1 và script nhập đều dùng)
-- Máy nạp KHÔNG có quyền bảng nào trên bai_viet*; `hnca_api_user` không EXECUTE hàm nào ở đây.
--
-- Quyền bảng `hnca_api_user` trên knowledge_documents: SELECT/INSERT/UPDATE đã có từ 031; không cấp DELETE (xoá là xoá mềm).
--
-- CHECK nguồn viết lại ở đây thêm `content_sha256 IS NOT NULL` cho hai nhánh có sha: `NULL ~ '…'` là NULL, và CHECK coi NULL là qua.
--
-- Áp lại 075 sau 076 thu hẹp lại CHECK nguồn về hai giá trị: luôn áp lại 076 NGAY sau 075 (ci.yml, db/prodlike/setup.sh làm đúng thứ tự).
-- Idempotent: chạy lại an toàn.
-- =============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- H1. bai_viet.repo_path
-- ---------------------------------------------------------------------------
ALTER TABLE lop_hoc.bai_viet ADD COLUMN IF NOT EXISTS repo_path TEXT;

ALTER TABLE lop_hoc.bai_viet DROP CONSTRAINT IF EXISTS chk_bai_viet_repo_path;
ALTER TABLE lop_hoc.bai_viet
  ADD CONSTRAINT chk_bai_viet_repo_path CHECK (repo_path IS NULL OR repo_path ~ '^[A-Z][0-9]+[A-Z]?-.*\.md$');

CREATE UNIQUE INDEX IF NOT EXISTS uq_bai_viet_repo_path ON lop_hoc.bai_viet (repo_path);

COMMENT ON COLUMN lop_hoc.bai_viet.repo_path IS
  'Tên tệp trong .ai/tai-lieu-be-thong/ khi đây là bài đội do repo quản (máy nạp cập nhật qua thu_vien_repo_dong_bo); NULL = bài người viết.';

-- ---------------------------------------------------------------------------
-- H2. knowledge_documents: nguồn `bai_viet`
-- ---------------------------------------------------------------------------
ALTER TABLE lop_hoc.knowledge_documents
  DROP CONSTRAINT IF EXISTS chk_kd_nguon_gia_tri,
  DROP CONSTRAINT IF EXISTS chk_kd_nguon;

ALTER TABLE lop_hoc.knowledge_documents
  ADD CONSTRAINT chk_kd_nguon_gia_tri CHECK (nguon IN ('upload', 'repo', 'bai_viet')),
  ADD CONSTRAINT chk_kd_nguon CHECK (
    (
      nguon = 'upload'
      AND uploaded_by IS NOT NULL
      AND storage_key IS NOT NULL
      AND repo_path IS NULL
      AND content_sha256 IS NULL
      AND noi_dung IS NULL
    ) OR (
      nguon = 'repo'
      AND scope = 'global'
      AND mime_type = 'text/markdown'
      AND repo_path IS NOT NULL
      AND content_sha256 IS NOT NULL
      AND content_sha256 ~ '^[0-9a-f]{64}$'
      AND noi_dung IS NOT NULL
      AND uploaded_by IS NULL
      AND storage_key IS NULL
    ) OR (
      nguon = 'bai_viet'
      AND scope = 'global'
      AND mime_type = 'text/markdown'
      AND bai_viet_id IS NOT NULL
      AND noi_dung IS NOT NULL
      AND content_sha256 IS NOT NULL
      AND content_sha256 ~ '^[0-9a-f]{64}$'
      AND storage_key IS NULL
      AND repo_path IS NULL
    )
  );

-- Một dòng bài viết sống cho mỗi bài. Dòng xoá mềm không chặn dòng mới của cùng bài (bài đổi nội dung thì dòng kho được thay);
-- dòng upload còn sống nối cùng bài (liên kết do script nhập PR 1) không nằm trong phạm vi UNIQUE này.
ALTER TABLE lop_hoc.knowledge_documents DROP CONSTRAINT IF EXISTS uq_knowledge_documents_bai_viet;
DROP INDEX IF EXISTS lop_hoc.uq_knowledge_documents_bai_viet;
CREATE UNIQUE INDEX uq_knowledge_documents_bai_viet
  ON lop_hoc.knowledge_documents (bai_viet_id) WHERE nguon = 'bai_viet' AND deleted_at IS NULL;

COMMENT ON COLUMN lop_hoc.knowledge_documents.nguon IS
  'upload: tệp trên R2 do người dùng tải lên. repo: bài trong .ai/tai-lieu-be-thong/, toàn văn ở noi_dung. '
  'bai_viet: bài đã đăng ở mục Tài liệu có cờ cho_be_thong, toàn văn ở noi_dung, bai_viet_id trỏ về bài.';

-- ---------------------------------------------------------------------------
-- H3a. Dọn liên kết cũ của dòng upload đã xoá mềm
-- ---------------------------------------------------------------------------
UPDATE lop_hoc.knowledge_documents
   SET bai_viet_id = NULL
 WHERE nguon = 'upload' AND deleted_at IS NOT NULL AND bai_viet_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Luật tên tệp bài đội ⇒ bài / slug / nhóm (một nguồn)
-- ---------------------------------------------------------------------------
-- Tệp là bài khi tên khớp mẫu của `kho_repo_them` và không phải `T0-` (giới thiệu giảng viên/khoá học: chỉ nạp cho Bé Thông).
CREATE OR REPLACE FUNCTION lop_hoc.thu_vien_repo_la_bai(p_repo_path TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT p_repo_path IS NOT NULL
     AND p_repo_path ~ '^[A-Z][0-9]+[A-Z]?-.*\.md$'
     AND p_repo_path !~ '^T0-';
$fn$;

-- Slug = tên tệp bỏ mã đầu (A1-, G0C-, …) và `.md`.
CREATE OR REPLACE FUNCTION lop_hoc.thu_vien_repo_slug(p_repo_path TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, lop_hoc, pg_temp
AS $fn$
DECLARE
  v_slug TEXT;
BEGIN
  IF NOT lop_hoc.thu_vien_repo_la_bai(p_repo_path) THEN
    RAISE EXCEPTION 'thu_vien_repo_slug: không phải tên tệp bài' USING ERRCODE = '22023';
  END IF;
  v_slug := substring(p_repo_path FROM '^[A-Z][0-9]+[A-Z]?-(.+)\.md$');
  IF v_slug IS NULL OR v_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' OR char_length(v_slug) > 200 THEN
    RAISE EXCEPTION 'thu_vien_repo_slug: slug không hợp lệ cho %', p_repo_path USING ERRCODE = '22023';
  END IF;
  RETURN v_slug;
END
$fn$;

-- Nhóm theo chữ cái đầu của mã (DR §5).
CREATE OR REPLACE FUNCTION lop_hoc.thu_vien_repo_nhom(p_repo_path TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, lop_hoc, pg_temp
AS $fn$
DECLARE
  v_nhom TEXT;
BEGIN
  IF NOT lop_hoc.thu_vien_repo_la_bai(p_repo_path) THEN
    RAISE EXCEPTION 'thu_vien_repo_nhom: không phải tên tệp bài' USING ERRCODE = '22023';
  END IF;
  v_nhom := CASE left(p_repo_path, 1)
    WHEN 'N' THEN 'nen-tang'
    WHEN 'A' THEN 'lam-viec-voi-ai'
    WHEN 'B' THEN 'noi-dung-thuong-hieu'
    WHEN 'C' THEN 'tai-lieu-tro-ly'
    WHEN 'D' THEN 'khach-hang'
    WHEN 'E' THEN 'giao-viec'
    WHEN 'F' THEN 'van-hanh'
    WHEN 'G' THEN 'ky-thuat'
    WHEN 'T' THEN 'tra-cuu'
  END;
  IF v_nhom IS NULL THEN
    RAISE EXCEPTION 'thu_vien_repo_nhom: chữ đầu của % không có nhóm', p_repo_path USING ERRCODE = '22023';
  END IF;
  RETURN v_nhom;
END
$fn$;

-- ---------------------------------------------------------------------------
-- H3b. Điền repo_path cho 63 bài đội (slug ⇒ tên tệp)
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_tep TEXT[] := ARRAY[
    'A1-file-la-su-that-chat-thi-troi.md',
    'A2-viet-de-bai-truoc-khi-giao-ai.md',
    'A3-bon-nguyen-tac-chong-loi-ai.md',
    'A4-thang-rui-ro-xanh-vang-do.md',
    'A5-viec-nay-co-keo-ve-khach-that-khong.md',
    'A6-nguoi-lam-khac-nguoi-kiem.md',
    'A7-bien-ban-su-co-khong-do-loi.md',
    'A8-tu-cham-muc-do-dung-ai.md',
    'A8B-ban-do-23-truong-hop-dung-ai-agent.md',
    'B1-giu-giong-van-cua-ban-khi-nho-ai-viet.md',
    'B2-giong-thuong-hieu-noi-dung-su-that.md',
    'B3-dich-nhieu-thu-tieng-van-giu-giong.md',
    'B4-menu-mot-nguon-duy-nhat.md',
    'B5-mau-tai-lieu-va-slide-thuong-hieu.md',
    'B6-lam-clip-ban-hang-bang-ai.md',
    'B7-de-bai-thue-thiet-ke-ben-ngoai.md',
    'C1-chuan-hoa-tai-lieu-noi-bo-thanh-kho-tri-thuc.md',
    'C2-ban-nao-la-ban-that.md',
    'C3-viet-tai-lieu-cho-ai-doc.md',
    'C4-second-brain-cho-chu-doanh-nghiep.md',
    'C5-cho-ai-doc-va-ghi-second-brain.md',
    'C6-tro-ly-lich-va-nhac-viec.md',
    'C7-noi-claude-chatgpt-voi-du-lieu-cua-ban.md',
    'C8-chatbot-tra-loi-khach-24-7.md',
    'D1-tra-loi-review-google-co-nguoi-duyet.md',
    'D2-doc-hang-nghin-review-de-ra-quyet-dinh.md',
    'D3-doi-xu-voi-khach-tan-tinh-ma-song-phang.md',
    'D4-chay-thu-truoc-co-nut-dung-khan-cap.md',
    'D5-qr-theo-doi-nguon-khach-va-ma-giam-gia.md',
    'D6-ban-san-pham-so-dat-noi-dung-noi-nguoi-mua-tu-tap.md',
    'E1-bo-mau-ban-giao-du-an-va-12-lo-hong.md',
    'E2-soan-yeu-cau-gui-nguoi-lam-phan-mem.md',
    'E3-ho-so-moi-khach-mot-thu-muc.md',
    'E4-checklist-don-khach-moi.md',
    'E5-dung-mot-buoi-dao-tao-va-do-hieu-qua.md',
    'F1-ai-xep-ca-luat-cung-do-may-giu.md',
    'F10-quy-chuan-giao-dien-khi-nho-ai-lam-app.md',
    'F11-cho-ai-cham-vao-du-lieu-cong-viec-co-kiem-soat.md',
    'F2-lam-so-nhan-su-cham-cong-bang-ai-khi-khong-biet-code.md',
    'F3-chuyen-du-lieu-tu-sheets-khong-lam-hong.md',
    'F4-dua-tai-lieu-len-google-drive-cho-nhan-vien-doc.md',
    'F7-dieu-phoi-mot-doi-ai.md',
    'F8-loi-lap-lan-hai-thanh-kiem-tra-tu-dong.md',
    'G0-cac-dich-vu-dung-de-dua-app-len-mang.md',
    'G0B-ben-trong-mot-ung-dung-chay-tren-vps.md',
    'G0C-cau-phan-cua-mot-app-va-dich-vu-tren-vps.md',
    'G1-panda-os-he-dieu-hanh-lam-viec.md',
    'G2-quan-ly-nhieu-du-an-cung-luc-voi-ai.md',
    'G3-dung-vps-chay-nhieu-app.md',
    'G4-backup-phai-thu-khoi-phuc.md',
    'G5-canh-he-thong-24-7.md',
    'G6-ba-su-co-that-va-bai-hoc.md',
    'G7-email-theo-ten-mien.md',
    'G8-cat-khoa-bi-mat-dung-cho.md',
    'N1-ai-tao-sinh-la-gi.md',
    'N2-chon-va-dung-chatgpt-claude-gemini.md',
    'N3-hoi-ai-cho-ra-ket-qua.md',
    'N4-du-lieu-va-rieng-tu-khi-dung-ai.md',
    'N5-bao-ve-tai-khoan.md',
    'N6-to-chuc-file-va-google-drive.md',
    'N7-tu-dong-hoa-va-ai-agent-la-gi.md',
    'N8-chi-phi-ai-va-do-hieu-qua.md',
    'T1-tu-dien-thuat-ngu.md'
  ];
  v_khop INT;
  v_co   INT;
BEGIN
  -- Bài đội đã tách khỏi repo (082 thêm `bai_viet.ma_bai`, `.ai/DC-tach-bai-doi-khoi-repo.md`) ⇒ không gắn lại repo_path:
  -- replay 076 trên DB đã tách mà gắn lại thì máy nạp, thấy tệp không còn, sẽ gỡ các bài đó.
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'lop_hoc' AND table_name = 'bai_viet' AND column_name = 'ma_bai') THEN
    RETURN;
  END IF;

  -- Khớp = bài có slug của một tệp trong danh sách mà chưa có repo_path (hoặc đã đúng tệp đó).
  SELECT count(*) INTO v_khop
    FROM unnest(v_tep) AS t(tep)
    JOIN lop_hoc.bai_viet b ON b.slug = lop_hoc.thu_vien_repo_slug(t.tep)
   WHERE b.repo_path IS NULL OR b.repo_path = t.tep;

  -- DB có bài đội = có bài mang slug của danh sách hoặc đã mang repo_path (dù khác tệp). DB mới không có bài đội nào thì không có gì để điền.
  SELECT count(*) INTO v_co
    FROM lop_hoc.bai_viet b
   WHERE b.repo_path IS NOT NULL
      OR b.slug IN (SELECT lop_hoc.thu_vien_repo_slug(t.tep) FROM unnest(v_tep) AS t(tep));

  IF v_co > 0 AND v_khop <> cardinality(v_tep) THEN
    RAISE EXCEPTION 'Migration 076: khớp % bài đội theo slug, cần đúng % (DB có % bài đội). Dừng, chưa ghi repo_path.', v_khop, cardinality(v_tep), v_co;
  END IF;

  UPDATE lop_hoc.bai_viet b
     SET repo_path = t.tep
    FROM unnest(v_tep) AS t(tep)
   WHERE b.slug = lop_hoc.thu_vien_repo_slug(t.tep)
     AND b.repo_path IS NULL;
END
$$;

-- ---------------------------------------------------------------------------
-- H17. Đồng bộ một bài đội từ repo
-- ---------------------------------------------------------------------------
-- p_anh: mảng {sha256, r2_key, mime, size_bytes}; p_noi_dung_md mang chỗ giữ `](anh-repo:<sha256>)` thay cho link `hinh/…`.
-- Trả 'tao' | 'cap_nhat' | 'khong_doi'. Không đổi trang_thai, slug, tác giả, nhóm, ghim của bài đã có.
CREATE OR REPLACE FUNCTION lop_hoc.thu_vien_repo_dong_bo(p_repo_path TEXT, p_tieu_de TEXT, p_noi_dung_md TEXT, p_anh JSONB)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, lop_hoc, he_thong, pg_temp
AS $fn$
DECLARE
  v_bai       lop_hoc.bai_viet%ROWTYPE;
  v_id        BIGINT;
  v_tac_gia   BIGINT;
  v_so_tac_gia INT;
  v_noi_dung  TEXT := p_noi_dung_md;
  v_cho       TEXT;
  v_phan      JSONB;
  v_anh_id    BIGINT;
  v_hanh_dong TEXT;
BEGIN
  IF NOT lop_hoc.thu_vien_repo_la_bai(p_repo_path) THEN
    RAISE EXCEPTION 'thu_vien_repo_dong_bo: repo_path không phải tên tệp bài' USING ERRCODE = '22023';
  END IF;
  IF p_tieu_de IS NULL OR char_length(p_tieu_de) NOT BETWEEN 5 AND 150 THEN
    RAISE EXCEPTION 'thu_vien_repo_dong_bo: tiêu đề phải dài 5–150 ký tự' USING ERRCODE = '22023';
  END IF;
  IF p_noi_dung_md IS NULL OR char_length(p_noi_dung_md) > 200000 THEN
    RAISE EXCEPTION 'thu_vien_repo_dong_bo: nội dung thiếu hoặc quá 200.000 ký tự' USING ERRCODE = '22023';
  END IF;
  IF p_anh IS NULL OR jsonb_typeof(p_anh) <> 'array' THEN
    RAISE EXCEPTION 'thu_vien_repo_dong_bo: p_anh phải là mảng' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_bai FROM lop_hoc.bai_viet WHERE repo_path = p_repo_path FOR UPDATE;
  IF FOUND THEN
    v_id := v_bai.id;
  ELSE
    -- Slug đã thuộc bài khác (bài người viết hoặc bài đội mã khác) ⇒ lỗi, không bao giờ ghi đè.
    IF EXISTS (SELECT 1 FROM lop_hoc.bai_viet WHERE slug = lop_hoc.thu_vien_repo_slug(p_repo_path)) THEN
      RAISE EXCEPTION 'thu_vien_repo_dong_bo: slug của % đã thuộc bài khác', p_repo_path USING ERRCODE = '23505';
    END IF;
  END IF;

  -- Chỗ giữ ảnh `anh-repo:<sha256>` ⇒ `anh:<id>`. Mỗi chỗ giữ phải có phần tử p_anh; thiếu ⇒ lỗi (không để link hỏng lên trang đọc).
  FOR v_cho IN SELECT DISTINCT m[1] FROM regexp_matches(p_noi_dung_md, '\]\(anh-repo:([0-9a-f]{64})\)', 'g') AS m LOOP
    SELECT e INTO v_phan FROM jsonb_array_elements(p_anh) AS e WHERE e->>'sha256' = v_cho LIMIT 1;
    IF v_phan IS NULL THEN
      RAISE EXCEPTION 'thu_vien_repo_dong_bo: thiếu ảnh cho chỗ giữ anh-repo:% trong %', v_cho, p_repo_path USING ERRCODE = '22023';
    END IF;
    IF v_phan->>'r2_key' IS DISTINCT FROM 'thu-vien/anh-doi/' || v_cho || '.svg'
       OR v_phan->>'mime' IS DISTINCT FROM 'image/svg+xml'
       OR v_phan->>'size_bytes' !~ '^[0-9]+$'
       OR (v_phan->>'size_bytes')::BIGINT NOT BETWEEN 1 AND 5242880 THEN
      RAISE EXCEPTION 'thu_vien_repo_dong_bo: ảnh % trong % sai khoá, mime hoặc cỡ', v_cho, p_repo_path USING ERRCODE = '22023';
    END IF;
    v_phan := NULL;
  END LOOP;

  -- Bài mới phải có dòng bai_viet TRƯỚC khi gắn ảnh (khoá ngoại); thân bài tạm là nội dung chưa thay chỗ giữ, thay xong ngay dưới.
  IF v_bai.id IS NULL THEN
    SELECT count(DISTINCT tac_gia_id), min(tac_gia_id) INTO v_so_tac_gia, v_tac_gia
      FROM lop_hoc.bai_viet
     WHERE repo_path IS NOT NULL;
    IF v_so_tac_gia = 0 THEN
      RAISE EXCEPTION 'thu_vien_repo_dong_bo: chưa có bài đội nào để lấy tác giả' USING ERRCODE = '22023';
    END IF;
    IF v_so_tac_gia > 1 THEN
      RAISE EXCEPTION 'thu_vien_repo_dong_bo: các bài đội có nhiều hơn một tác giả (%), không đoán', v_so_tac_gia USING ERRCODE = '22023';
    END IF;
    INSERT INTO lop_hoc.bai_viet
      (slug, tac_gia_id, tieu_de, phu_de, noi_dung_md, nhom, trang_thai, cho_be_thong, duyet_boi, duyet_luc, dang_luc, repo_path)
    VALUES
      (lop_hoc.thu_vien_repo_slug(p_repo_path), v_tac_gia, p_tieu_de, NULL, '', lop_hoc.thu_vien_repo_nhom(p_repo_path),
       'da_dang', true, v_tac_gia, now(), now(), p_repo_path)
    RETURNING id INTO v_id;
  END IF;

  FOR v_cho IN SELECT DISTINCT m[1] FROM regexp_matches(p_noi_dung_md, '\]\(anh-repo:([0-9a-f]{64})\)', 'g') AS m LOOP
    SELECT e INTO v_phan FROM jsonb_array_elements(p_anh) AS e WHERE e->>'sha256' = v_cho LIMIT 1;
    SELECT id INTO v_anh_id FROM lop_hoc.bai_viet_anh WHERE bai_viet_id = v_id AND r2_key = v_phan->>'r2_key';
    IF v_anh_id IS NULL THEN
      INSERT INTO lop_hoc.bai_viet_anh (bai_viet_id, r2_key, mime, size_bytes, tao_boi)
      VALUES (
        v_id, v_phan->>'r2_key', v_phan->>'mime', (v_phan->>'size_bytes')::BIGINT,
        COALESCE(v_bai.tac_gia_id, v_tac_gia)
      )
      RETURNING id INTO v_anh_id;
    END IF;
    v_noi_dung := replace(v_noi_dung, '](anh-repo:' || v_cho || ')', '](anh:' || v_anh_id || ')');
    v_phan := NULL;
    v_anh_id := NULL;
  END LOOP;

  IF v_bai.id IS NULL THEN
    UPDATE lop_hoc.bai_viet SET noi_dung_md = v_noi_dung WHERE id = v_id;
    v_hanh_dong := 'tao';
  ELSIF v_bai.tieu_de = p_tieu_de AND v_bai.noi_dung_md = v_noi_dung THEN
    RETURN 'khong_doi';
  ELSE
    UPDATE lop_hoc.bai_viet
       SET tieu_de = p_tieu_de, noi_dung_md = v_noi_dung, sua_luc = now()
     WHERE id = v_id;
    v_hanh_dong := 'cap_nhat';
  END IF;

  INSERT INTO he_thong.audit_logs (actor_id, kenh, action, resource_type, resource_id, before_state, after_state, reason)
  VALUES (
    NULL, 'worker', 'thu_vien.dong_bo_repo', 'thu_vien_bai', v_id,
    CASE WHEN v_bai.id IS NULL THEN NULL
         ELSE jsonb_build_object('tieu_de', v_bai.tieu_de, 'sha256', encode(sha256(convert_to(v_bai.noi_dung_md, 'UTF8')), 'hex')) END,
    jsonb_build_object('hanh_dong', v_hanh_dong, 'repo_path', p_repo_path, 'tieu_de', p_tieu_de,
                       'sha256', encode(sha256(convert_to(v_noi_dung, 'UTF8')), 'hex')),
    NULL
  );
  RETURN v_hanh_dong;
END
$fn$;

-- Gỡ bài đội có tệp biến mất. p_con_lai = MỌI tên tệp còn trong thư mục (kể cả bài lỗi đọc): mảng rỗng/NULL bị từ chối để
-- thư mục đọc hỏng không gỡ cả kho. Chỉ bài có repo_path đang `da_dang` và chưa xoá; trả danh sách repo_path vừa gỡ.
CREATE OR REPLACE FUNCTION lop_hoc.thu_vien_repo_go_vang(p_con_lai TEXT[])
RETURNS TEXT[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, lop_hoc, he_thong, pg_temp
AS $fn$
DECLARE
  v_di TEXT[] := ARRAY[]::TEXT[];
  r    RECORD;
BEGIN
  IF p_con_lai IS NULL OR cardinality(p_con_lai) = 0 THEN
    RAISE EXCEPTION 'thu_vien_repo_go_vang: danh sách tệp còn lại rỗng' USING ERRCODE = '22023';
  END IF;

  FOR r IN
    SELECT id, repo_path
      FROM lop_hoc.bai_viet
     WHERE repo_path IS NOT NULL
       AND trang_thai = 'da_dang'
       AND xoa_luc IS NULL
       AND repo_path <> ALL (p_con_lai)
     ORDER BY id
     FOR UPDATE
  LOOP
    UPDATE lop_hoc.bai_viet
       SET trang_thai = 'go',
           ly_do_go = 'Tệp nguồn đã bị bỏ khỏi kho bài của đội.',
           cho_be_thong = false,
           sua_luc = now()
     WHERE id = r.id AND trang_thai = 'da_dang';
    INSERT INTO he_thong.audit_logs (actor_id, kenh, action, resource_type, resource_id, before_state, after_state, reason)
    VALUES (NULL, 'worker', 'thu_vien.dong_bo_repo', 'thu_vien_bai', r.id,
            jsonb_build_object('trang_thai', 'da_dang'),
            jsonb_build_object('hanh_dong', 'go', 'repo_path', r.repo_path, 'trang_thai', 'go'),
            'Tệp nguồn đã bị bỏ khỏi kho bài của đội.');
    v_di := v_di || r.repo_path;
  END LOOP;
  RETURN v_di;
END
$fn$;

COMMENT ON FUNCTION lop_hoc.thu_vien_repo_la_bai(TEXT) IS 'Tên tệp trong .ai/tai-lieu-be-thong/ có phải một bài (mẫu tên bài, trừ T0-).';
COMMENT ON FUNCTION lop_hoc.thu_vien_repo_slug(TEXT) IS 'Slug của bài đội: tên tệp bỏ mã đầu và .md.';
COMMENT ON FUNCTION lop_hoc.thu_vien_repo_nhom(TEXT) IS 'Nhóm của bài đội theo chữ đầu của mã tệp (DR §5).';
COMMENT ON FUNCTION lop_hoc.thu_vien_repo_dong_bo(TEXT, TEXT, TEXT, JSONB) IS
  'Máy nạp tạo/cập nhật một bài đội (có repo_path) từ tệp repo; không đổi trạng thái, slug, tác giả, nhóm, ghim của bài đã có; ghi audit khi có thay đổi.';
COMMENT ON FUNCTION lop_hoc.thu_vien_repo_go_vang(TEXT[]) IS
  'Máy nạp gỡ (go) các bài đội đang đã đăng mà tệp không còn trong danh sách; từ chối danh sách rỗng.';

-- ---------------------------------------------------------------------------
-- Quyền
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION lop_hoc.thu_vien_repo_la_bai(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION lop_hoc.thu_vien_repo_slug(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION lop_hoc.thu_vien_repo_nhom(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION lop_hoc.thu_vien_repo_dong_bo(TEXT, TEXT, TEXT, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION lop_hoc.thu_vien_repo_go_vang(TEXT[]) FROM PUBLIC;

DO $$
DECLARE
  r TEXT;
  f TEXT;
BEGIN
  FOREACH r IN ARRAY ARRAY['hnca_api_user', 'hnca_worker_user', 'hnca_zalobot_user', 'hnca_ingestion_user'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      FOREACH f IN ARRAY ARRAY[
        'lop_hoc.thu_vien_repo_la_bai(text)', 'lop_hoc.thu_vien_repo_slug(text)', 'lop_hoc.thu_vien_repo_nhom(text)',
        'lop_hoc.thu_vien_repo_dong_bo(text, text, text, jsonb)', 'lop_hoc.thu_vien_repo_go_vang(text[])'
      ] LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r);
      END LOOP;
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_ingestion_user') THEN
    GRANT USAGE ON SCHEMA lop_hoc TO hnca_ingestion_user;
    GRANT EXECUTE ON FUNCTION lop_hoc.thu_vien_repo_dong_bo(TEXT, TEXT, TEXT, JSONB) TO hnca_ingestion_user;
    GRANT EXECUTE ON FUNCTION lop_hoc.thu_vien_repo_go_vang(TEXT[]) TO hnca_ingestion_user;
  END IF;

  -- H4: API cần UPDATE knowledge_documents để xoá mềm dòng kho của bài; 031 cấp sẵn quyền này, chỉ bổ sung nếu thiếu. Không bao giờ DELETE.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user')
     AND NOT has_table_privilege('hnca_api_user', 'lop_hoc.knowledge_documents', 'UPDATE') THEN
    GRANT UPDATE ON lop_hoc.knowledge_documents TO hnca_api_user;
  END IF;
END
$$;

COMMIT;
