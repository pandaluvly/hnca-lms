-- =============================================================================
-- HNCA — Migration 075: tài liệu Bé Thông nguồn repo (`.ai/DC-kho-tu-nap-tu-repo.md` D1, D2, D9)
-- =============================================================================
-- Bài trong `.ai/tai-lieu-be-thong/` được máy nạp (`apps/ingestion`) chép vào `lop_hoc.knowledge_documents`
-- với `nguon = 'repo'`: toàn văn nằm ở cột `noi_dung`, không có tệp trên R2, không có người tải lên.
-- Dòng `nguon = 'upload'` (API tạo qua trang quản trị) giữ nguyên hình dạng cũ.
--
-- Cột mới: nguon, repo_path, content_sha256, noi_dung. `uploaded_by` và `storage_key` cho phép NULL;
-- CHECK `chk_kd_nguon` buộc từng nguồn đủ/thiếu đúng cột. UNIQUE từng phần (repo_path, content_sha256)
-- trên dòng repo còn sống: hai máy nạp chạy chồng không tạo được hai dòng sống cùng một bản.
--
-- Quyền: `hnca_ingestion_user` KHÔNG có INSERT/UPDATE(deleted_at) trên bảng. Nó chỉ có EXECUTE hai hàm
-- SECURITY DEFINER:
--   lop_hoc.kho_repo_them(repo_path, title, noi_dung)  — tự tính sha256 và số byte, chèn dòng repo `pending`;
--   lop_hoc.kho_repo_xoa_mem(id)                       — xoá mềm CHỈ dòng `nguon = 'repo'`.
-- Dòng upload không bao giờ bị hai hàm này đụng. `REVOKE ALL ... FROM PUBLIC`; mọi role khác không có EXECUTE.
--
-- Idempotent (runner chạy lại mọi file): ADD COLUMN IF NOT EXISTS, ràng buộc drop theo tên rồi tạo lại,
-- CREATE OR REPLACE FUNCTION, CREATE UNIQUE INDEX IF NOT EXISTS. 031 và 072 chỉ REVOKE quyền bảng, không đụng
-- EXECUTE hàm, nên chạy lại hai file đó không làm mất quyền của file này.
-- =============================================================================

BEGIN;

ALTER TABLE lop_hoc.knowledge_documents
  ADD COLUMN IF NOT EXISTS nguon          TEXT NOT NULL DEFAULT 'upload',
  ADD COLUMN IF NOT EXISTS repo_path      TEXT,
  ADD COLUMN IF NOT EXISTS content_sha256 TEXT,
  ADD COLUMN IF NOT EXISTS noi_dung       TEXT;

ALTER TABLE lop_hoc.knowledge_documents
  ALTER COLUMN uploaded_by DROP NOT NULL,
  ALTER COLUMN storage_key DROP NOT NULL;

ALTER TABLE lop_hoc.knowledge_documents
  DROP CONSTRAINT IF EXISTS chk_kd_nguon_gia_tri,
  DROP CONSTRAINT IF EXISTS chk_kd_nguon;

ALTER TABLE lop_hoc.knowledge_documents
  ADD CONSTRAINT chk_kd_nguon_gia_tri CHECK (nguon IN ('upload', 'repo')),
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
      AND content_sha256 ~ '^[0-9a-f]{64}$'
      AND noi_dung IS NOT NULL
      AND uploaded_by IS NULL
      AND storage_key IS NULL
    )
  );

CREATE UNIQUE INDEX IF NOT EXISTS uq_knowledge_documents_repo_ban_song
  ON lop_hoc.knowledge_documents (repo_path, content_sha256)
  WHERE nguon = 'repo' AND deleted_at IS NULL;

COMMENT ON COLUMN lop_hoc.knowledge_documents.nguon IS
  'upload: tệp trên R2 do người dùng tải lên. repo: bài trong .ai/tai-lieu-be-thong/, toàn văn ở noi_dung.';
COMMENT ON COLUMN lop_hoc.knowledge_documents.repo_path IS
  'Tên tệp trong .ai/tai-lieu-be-thong/ (chỉ nguon=repo).';
COMMENT ON COLUMN lop_hoc.knowledge_documents.content_sha256 IS
  'sha256 hex của noi_dung UTF-8 (chỉ nguon=repo); do kho_repo_them tính.';
COMMENT ON COLUMN lop_hoc.knowledge_documents.noi_dung IS
  'Toàn văn markdown của bài (chỉ nguon=repo).';

-- Thêm một bản bài nguồn repo. sha256 và số byte do hàm tính từ chính nội dung nên máy nạp không khai sai được.
-- Đã có dòng sống cùng (repo_path, sha256) thì trả id dòng đó, không chèn thêm.
CREATE OR REPLACE FUNCTION lop_hoc.kho_repo_them(p_repo_path TEXT, p_title TEXT, p_noi_dung TEXT)
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, lop_hoc, pg_temp
AS $fn$
DECLARE
  v_bytes BYTEA;
  v_sha   TEXT;
  v_id    BIGINT;
  v_lan   INT := 0;
BEGIN
  IF p_repo_path IS NULL OR p_repo_path !~ '^[A-Z][0-9]+[A-Z]?-.*\.md$' THEN
    RAISE EXCEPTION 'kho_repo_them: repo_path không khớp mẫu tên bài' USING ERRCODE = '22023';
  END IF;
  IF p_noi_dung IS NULL THEN
    RAISE EXCEPTION 'kho_repo_them: thiếu nội dung' USING ERRCODE = '22023';
  END IF;

  v_bytes := convert_to(p_noi_dung, 'UTF8');
  v_sha := encode(sha256(v_bytes), 'hex');

  LOOP
    v_lan := v_lan + 1;

    INSERT INTO lop_hoc.knowledge_documents
      (scope, title, mime_type, file_size_bytes, nguon, repo_path, content_sha256, noi_dung, ingest_status)
    VALUES
      ('global', p_title, 'text/markdown', octet_length(v_bytes), 'repo', p_repo_path, v_sha, p_noi_dung, 'pending')
    ON CONFLICT (repo_path, content_sha256) WHERE nguon = 'repo' AND deleted_at IS NULL DO NOTHING
    RETURNING id INTO v_id;

    IF v_id IS NOT NULL THEN
      RETURN v_id;
    END IF;

    SELECT kd.id INTO v_id
      FROM lop_hoc.knowledge_documents kd
     WHERE kd.nguon = 'repo' AND kd.repo_path = p_repo_path AND kd.content_sha256 = v_sha AND kd.deleted_at IS NULL;

    IF v_id IS NOT NULL THEN
      RETURN v_id;
    END IF;

    -- Dòng đối thủ vừa bị xoá mềm giữa hai câu lệnh: thử chèn lại.
    IF v_lan >= 3 THEN
      RAISE EXCEPTION 'kho_repo_them: không chốt được dòng sống cho %', p_repo_path USING ERRCODE = '40001';
    END IF;
  END LOOP;
END
$fn$;

-- Xoá mềm một dòng nguồn repo. Trả false khi không có dòng nào đổi (không phải nguồn repo, đã xoá, hoặc không có id).
CREATE OR REPLACE FUNCTION lop_hoc.kho_repo_xoa_mem(p_id BIGINT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, lop_hoc, pg_temp
AS $fn$
BEGIN
  UPDATE lop_hoc.knowledge_documents kd
     SET deleted_at = now()
   WHERE kd.id = p_id AND kd.nguon = 'repo' AND kd.deleted_at IS NULL;
  RETURN FOUND;
END
$fn$;

COMMENT ON FUNCTION lop_hoc.kho_repo_them(TEXT, TEXT, TEXT) IS
  'Máy nạp thêm một bản bài nguồn repo; tự tính sha256 và số byte; trả id dòng sống cùng (repo_path, sha256) nếu đã có.';
COMMENT ON FUNCTION lop_hoc.kho_repo_xoa_mem(BIGINT) IS
  'Máy nạp xoá mềm một dòng nguon=repo; không bao giờ đụng dòng upload.';

REVOKE ALL ON FUNCTION lop_hoc.kho_repo_them(TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION lop_hoc.kho_repo_xoa_mem(BIGINT) FROM PUBLIC;

DO $$
DECLARE
  r TEXT;
BEGIN
  FOREACH r IN ARRAY ARRAY['hnca_api_user', 'hnca_worker_user', 'hnca_zalobot_user'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION lop_hoc.kho_repo_them(TEXT, TEXT, TEXT) FROM %I', r);
      EXECUTE format('REVOKE ALL ON FUNCTION lop_hoc.kho_repo_xoa_mem(BIGINT) FROM %I', r);
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_ingestion_user') THEN
    GRANT USAGE ON SCHEMA lop_hoc TO hnca_ingestion_user;
    GRANT EXECUTE ON FUNCTION lop_hoc.kho_repo_them(TEXT, TEXT, TEXT) TO hnca_ingestion_user;
    GRANT EXECUTE ON FUNCTION lop_hoc.kho_repo_xoa_mem(BIGINT) TO hnca_ingestion_user;
  END IF;
END
$$;

COMMIT;
