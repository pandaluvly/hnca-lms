-- =============================================================================
-- HNCA — Migration 047: mục đích của mỗi lượt dùng trợ lý (`he_thong.assistant_usage.muc_dich`)
-- =============================================================================
-- `.ai/DC-ai-ho-tro-kiem-bai.md` §7. "AI đọc giúp" của giảng viên dùng chung trần với Bé Thông
-- (30 câu/người/ngày, $10/ngày hệ thống) nên ghi vào cùng bảng; cột này tách hai loại lượt:
--   - `hoi_dap`: câu hỏi Bé Thông (web, Zalo, Telegram) — mặc định;
--   - `doc_bai`: một lượt "AI đọc giúp" trên một bài nộp.
--
-- NOT NULL DEFAULT 'hoi_dap': dòng có sẵn nhận 'hoi_dap' (đúng nghĩa — trước migration này chỉ có
-- Bé Thông ghi), mọi câu INSERT cũ không ghi cột này vẫn chạy. Default là hằng số nên PG ≥ 11 thêm
-- cột không viết lại bảng.
--
-- Không lưu bài nộp nào được đọc (DC §7: không để lại dấu vết bản chấm nào dùng AI).
-- Không đổi quyền: `hnca_api_user` giữ SELECT, INSERT, UPDATE cấp ở cấp bảng (migration 018), áp
-- cho cả cột mới.
--
-- Khoá: transaction đầu chỉ làm việc metadata (ADD COLUMN hằng số, ADD CONSTRAINT ... NOT VALID —
-- không quét dòng cũ) dưới ACCESS EXCLUSIVE; `lock_timeout` 5 s để bảng đang bận thì migration
-- báo lỗi thay vì xếp hàng chặn mọi câu hỏi Bé Thông phía sau. Lượt quét dòng cũ nằm ở
-- VALIDATE CONSTRAINT trong transaction thứ hai, chỉ giữ SHARE UPDATE EXCLUSIVE (đọc/ghi vẫn chạy).
-- Runner (`db/run-migrations.mjs`) gửi cả file bằng một `client.query` (simple query, không tự bọc
-- transaction) nên mỗi BEGIN/COMMIT dưới đây là một transaction thật.
--
-- Idempotent: `ADD COLUMN IF NOT EXISTS`; constraint chỉ thêm khi chưa có (chạy lại không drop/add);
-- VALIDATE trên constraint đã hợp lệ là no-op.
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE he_thong.assistant_usage
  ADD COLUMN IF NOT EXISTS muc_dich TEXT NOT NULL DEFAULT 'hoi_dap';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_assistant_usage_muc_dich'
      AND conrelid = 'he_thong.assistant_usage'::regclass
  ) THEN
    ALTER TABLE he_thong.assistant_usage
      ADD CONSTRAINT chk_assistant_usage_muc_dich
      CHECK (muc_dich IN ('hoi_dap', 'doc_bai')) NOT VALID;
  END IF;
END $$;

COMMENT ON COLUMN he_thong.assistant_usage.muc_dich IS
  'hoi_dap = câu hỏi Bé Thông; doc_bai = một lượt "AI đọc giúp" của giảng viên. Cả hai tính chung trần ngày.';

COMMIT;

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE he_thong.assistant_usage
  VALIDATE CONSTRAINT chk_assistant_usage_muc_dich;

COMMIT;
