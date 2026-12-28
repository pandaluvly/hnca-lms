-- =============================================================================
-- HNCA — Migration 078: câu gợi ý Hỏi Bé Thông cho bài đội
-- =============================================================================

BEGIN;

ALTER TABLE lop_hoc.bai_viet ADD COLUMN IF NOT EXISTS goi_y_hoi_be_thong TEXT;

ALTER TABLE lop_hoc.bai_viet DROP CONSTRAINT IF EXISTS chk_bai_viet_goi_y_hoi_be_thong;
ALTER TABLE lop_hoc.bai_viet
  ADD CONSTRAINT chk_bai_viet_goi_y_hoi_be_thong
  CHECK (goi_y_hoi_be_thong IS NULL OR char_length(goi_y_hoi_be_thong) BETWEEN 1 AND 300);

COMMENT ON COLUMN lop_hoc.bai_viet.goi_y_hoi_be_thong IS
  'Câu gợi ý để học viên hỏi Bé Thông về bài này; NULL thì trang đọc dùng câu chung.';

DROP FUNCTION IF EXISTS lop_hoc.thu_vien_repo_dong_bo(TEXT, TEXT, TEXT, JSONB);

CREATE OR REPLACE FUNCTION lop_hoc.thu_vien_repo_dong_bo(
  p_repo_path TEXT,
  p_tieu_de TEXT,
  p_noi_dung_md TEXT,
  p_anh JSONB,
  p_goi_y_hoi_be_thong TEXT
)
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
  ELSIF EXISTS (SELECT 1 FROM lop_hoc.bai_viet WHERE slug = lop_hoc.thu_vien_repo_slug(p_repo_path)) THEN
    RAISE EXCEPTION 'thu_vien_repo_dong_bo: slug của % đã thuộc bài khác', p_repo_path USING ERRCODE = '23505';
  END IF;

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
      (slug, tac_gia_id, tieu_de, phu_de, noi_dung_md, nhom, trang_thai, cho_be_thong, duyet_boi, duyet_luc, dang_luc, repo_path, goi_y_hoi_be_thong)
    VALUES
      (lop_hoc.thu_vien_repo_slug(p_repo_path), v_tac_gia, p_tieu_de, NULL, '', lop_hoc.thu_vien_repo_nhom(p_repo_path),
       'da_dang', true, v_tac_gia, now(), now(), p_repo_path, p_goi_y_hoi_be_thong)
    RETURNING id INTO v_id;
  END IF;

  FOR v_cho IN SELECT DISTINCT m[1] FROM regexp_matches(p_noi_dung_md, '\]\(anh-repo:([0-9a-f]{64})\)', 'g') AS m LOOP
    SELECT e INTO v_phan FROM jsonb_array_elements(p_anh) AS e WHERE e->>'sha256' = v_cho LIMIT 1;
    SELECT id INTO v_anh_id FROM lop_hoc.bai_viet_anh WHERE bai_viet_id = v_id AND r2_key = v_phan->>'r2_key';
    IF v_anh_id IS NULL THEN
      INSERT INTO lop_hoc.bai_viet_anh (bai_viet_id, r2_key, mime, size_bytes, tao_boi)
      VALUES (v_id, v_phan->>'r2_key', v_phan->>'mime', (v_phan->>'size_bytes')::BIGINT, COALESCE(v_bai.tac_gia_id, v_tac_gia))
      RETURNING id INTO v_anh_id;
    END IF;
    v_noi_dung := replace(v_noi_dung, '](anh-repo:' || v_cho || ')', '](anh:' || v_anh_id || ')');
    v_phan := NULL;
    v_anh_id := NULL;
  END LOOP;

  IF v_bai.id IS NULL THEN
    UPDATE lop_hoc.bai_viet SET noi_dung_md = v_noi_dung WHERE id = v_id;
    v_hanh_dong := 'tao';
  ELSIF v_bai.tieu_de = p_tieu_de
    AND v_bai.noi_dung_md = v_noi_dung
    AND v_bai.goi_y_hoi_be_thong IS NOT DISTINCT FROM p_goi_y_hoi_be_thong THEN
    RETURN 'khong_doi';
  ELSE
    UPDATE lop_hoc.bai_viet
       SET tieu_de = p_tieu_de, noi_dung_md = v_noi_dung, goi_y_hoi_be_thong = p_goi_y_hoi_be_thong, sua_luc = now()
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

COMMENT ON FUNCTION lop_hoc.thu_vien_repo_dong_bo(TEXT, TEXT, TEXT, JSONB, TEXT) IS
  'Máy nạp tạo/cập nhật một bài đội, gồm câu gợi ý Hỏi Bé Thông; không đổi trạng thái, slug, tác giả, nhóm, ghim của bài đã có; ghi audit khi có thay đổi.';

REVOKE ALL ON FUNCTION lop_hoc.thu_vien_repo_dong_bo(TEXT, TEXT, TEXT, JSONB, TEXT) FROM PUBLIC;

DO $$
DECLARE
  r TEXT;
  f TEXT;
BEGIN
  FOREACH r IN ARRAY ARRAY['hnca_api_user', 'hnca_worker_user', 'hnca_zalobot_user', 'hnca_ingestion_user'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      FOREACH f IN ARRAY ARRAY[
        'lop_hoc.thu_vien_repo_la_bai(text)', 'lop_hoc.thu_vien_repo_slug(text)', 'lop_hoc.thu_vien_repo_nhom(text)',
        'lop_hoc.thu_vien_repo_dong_bo(text, text, text, jsonb, text)', 'lop_hoc.thu_vien_repo_go_vang(text[])'
      ] LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r);
      END LOOP;
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_ingestion_user') THEN
    GRANT USAGE ON SCHEMA lop_hoc TO hnca_ingestion_user;
    GRANT EXECUTE ON FUNCTION lop_hoc.thu_vien_repo_dong_bo(TEXT, TEXT, TEXT, JSONB, TEXT) TO hnca_ingestion_user;
    GRANT EXECUTE ON FUNCTION lop_hoc.thu_vien_repo_go_vang(TEXT[]) TO hnca_ingestion_user;
  END IF;
END
$$;

COMMIT;
