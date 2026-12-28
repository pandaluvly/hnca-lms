-- =============================================================================
-- HNCA — Migration 044: kênh ghi của mỗi dòng audit (`he_thong.audit_logs.kenh`)
-- =============================================================================
-- `.ai/DR-programs-va-mcp.md` D6. Mỗi lần ghi audit ghi kèm kênh gây ra thay đổi: `web`, `bot`,
-- `zalo`, `mcp` hoặc `worker`. Thống kê nhóm theo `kenh` và theo `action` độc lập — công cụ MCP giữ
-- tên action `web.*` của route REST tương ứng, chỉ khác `kenh`.
--
-- Nullable, không backfill: bảng chỉ ghi thêm (migration 010), dòng ghi trước migration này giữ
-- NULL = "không rõ kênh". Không đổi quyền bảng, không đụng trigger của migration 010.
-- Idempotent: chạy lại thì giữ CHECK đang có (của file này hoặc của migration 074).
-- =============================================================================

BEGIN;

ALTER TABLE he_thong.audit_logs
  ADD COLUMN IF NOT EXISTS kenh TEXT;

-- Chỉ dựng CHECK khi bảng chưa có: migration 074 nới tập kênh, chạy lại file này sau 074 phải giữ
-- nguyên CHECK của 074 (dòng `kenh = 'website'` đã có thì CHECK năm kênh dưới đây sẽ không dựng được).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'he_thong.audit_logs'::regclass AND conname = 'audit_logs_kenh_check'
  ) THEN
    ALTER TABLE he_thong.audit_logs
      ADD CONSTRAINT audit_logs_kenh_check
      CHECK (kenh IS NULL OR kenh IN ('web', 'bot', 'zalo', 'mcp', 'worker'));
    COMMENT ON COLUMN he_thong.audit_logs.kenh IS
      'Kênh ghi dòng audit: web | bot | zalo | mcp | worker. NULL = dòng ghi trước migration 044.';
  END IF;
END $$;

COMMIT;
