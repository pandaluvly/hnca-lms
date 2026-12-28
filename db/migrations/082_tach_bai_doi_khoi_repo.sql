-- =============================================================================
-- HNCA — Migration 082: tách bài đội khỏi repo, quản lý trên web
-- =============================================================================
-- `.ai/DC-tach-bai-doi-khoi-repo.md`.
--
--   * `lop_hoc.bai_viet.ma_bai`: mã bài (N1, A8B, T1…) cho bìa tự dựng và trang đọc. Bài đã tách có `repo_path` NULL,
--     nên mã nằm ở cột riêng.
--   * Bài đang mang `repo_path` được chép mã sang `ma_bai`, rồi `repo_path` về NULL: từ đây bài là bài viết thường, sửa và
--     duyệt trên web, kho Bé Thông của bài là dòng `nguon='bai_viet'` (`ThuVienKhoService.dongBoKho`).
--
-- Thứ tự với 076: run-migrations.mjs replay mọi file theo thứ tự tên, mỗi file một transaction. 076 H3b dừng khi cột
-- `ma_bai` đã có, nên replay không gắn lại `repo_path` cho bài đã tách (một lần gắn lại đã commit là đủ để máy nạp gỡ các
-- bài có tệp không còn trong repo). Lần áp đầu tiên, 076 chạy trước khi có cột; 082 chép mã rồi đưa `repo_path` về NULL.
--
-- Quyền: cột mới thuộc bảng đã cấp SELECT, INSERT, UPDATE cho hnca_api_user ở 072; không cấp thêm.
-- Idempotent: db/run-migrations.mjs replay TẤT CẢ file .sql mỗi lần chạy, không có ledger.
-- =============================================================================

BEGIN;

ALTER TABLE lop_hoc.bai_viet ADD COLUMN IF NOT EXISTS ma_bai TEXT;

ALTER TABLE lop_hoc.bai_viet DROP CONSTRAINT IF EXISTS chk_bai_viet_ma_bai;
ALTER TABLE lop_hoc.bai_viet
  ADD CONSTRAINT chk_bai_viet_ma_bai CHECK (ma_bai IS NULL OR ma_bai ~ '^[A-Z][0-9]+[A-Z]?$');

COMMENT ON COLUMN lop_hoc.bai_viet.ma_bai IS
  'Mã bài hiện trên bìa tự dựng (N1, A8B…). NULL = bài không có mã.';

UPDATE lop_hoc.bai_viet
   SET ma_bai = substring(repo_path from '^[A-Z][0-9]+[A-Z]?'),
       repo_path = NULL
 WHERE repo_path IS NOT NULL;

COMMIT;
