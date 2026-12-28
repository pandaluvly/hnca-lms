-- =============================================================================
-- HNCA — Migration 011: telegram_action_receipts — trạng thái kết thúc `skipped`
-- =============================================================================
-- Nguồn sự thật : .ai/DR-worker-phase3-telegram.md (R1, R2 — Panda chốt 2026-08-31)
--                 .ai/PLAN-worker-phase3-migration.md (Panda duyệt 2026-09-01)
--
-- Vì sao        : R1 (re-check enrollment lúc THỰC THI) và R2 (re-verify target_chat_id)
--                 đều cần một kết thúc "cố ý không làm, và ĐÚNG khi không làm".
--                 KHÔNG tái dùng `failed`: `failed` nghĩa là *đã thử và hỏng* nên bị
--                 RETRY_MATRIX retry — mà retry một receipt cố ý bỏ qua sẽ tạo ra đúng
--                 cái vòng đá-đi-đá-lại mà R1 sinh ra để chặn. Cũng không phải
--                 `completed` (chưa gửi gì) hay `dead_letter` (không hỏng).
--
-- Đã đo trước khi chạy (không phỏng đoán):
--   - he_thong.telegram_action_receipts trên production: 0 row ⇒ không cần backfill.
--   - Tên constraint thật trên prod = `telegram_action_receipts_status_check`.
--   - idx_action_receipts_claim lọc WHERE status IN ('pending','failed') ⇒ `skipped`
--     KHÔNG bao giờ bị claim lại. Đúng ý muốn, không phải sửa index.
--   - chk_action_lease_consistency: `skipped` <> 'processing' ⇒ tự ép settle sang
--     `skipped` phải NHẢ LEASE (§2.4 Lease Contract). Không phải sửa.
--   - chk_action_completed_consistency: chỉ ràng buộc 'completed'. Không phải sửa.
--
-- Idempotent: db/run-migrations.mjs replay TẤT CẢ file .sql mỗi lần chạy, không có
-- ledger ⇒ file này phải chạy lại được mà không vỡ.
-- =============================================================================

-- 1. Nới CHECK trạng thái.
ALTER TABLE he_thong.telegram_action_receipts
  DROP CONSTRAINT IF EXISTS telegram_action_receipts_status_check;

ALTER TABLE he_thong.telegram_action_receipts
  ADD CONSTRAINT telegram_action_receipts_status_check
  CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'dead_letter', 'skipped'));

-- 2. Lý do skip. Thiếu cột này thì `skipped` là một hố đen không điều tra được:
--    không phân biệt "stale do enrollment đổi" (R1) với "stale do cohort đổi
--    telegram_group_id" (R2).
ALTER TABLE he_thong.telegram_action_receipts
  ADD COLUMN IF NOT EXISTS skip_reason TEXT;

-- 3. R1 lớp 1 — receipt mang sẵn enrollment + trạng thái KỲ VỌNG, để lúc thực thi
--    đọc lại enrollment THẬT rồi so.
--    NULL-able CÓ CHỦ ĐÍCH: chỉ `telegram_entitlement` (task 3.3) gắn enrollment;
--    `telegram_notifier` (3.2) và kênh telegram của delivery poller (3.4) ghi receipt
--    KHÔNG gắn enrollment. Ép NOT NULL sẽ chặn đúng hai task đó.
ALTER TABLE he_thong.telegram_action_receipts
  ADD COLUMN IF NOT EXISTS enrollment_id BIGINT
    REFERENCES lop_hoc.enrollments(id) ON DELETE SET NULL;

ALTER TABLE he_thong.telegram_action_receipts
  ADD COLUMN IF NOT EXISTS expected_enrollment_status TEXT;

-- Giá trị hợp lệ bám đúng CHECK của lop_hoc.enrollments.status (003:96-100).
ALTER TABLE he_thong.telegram_action_receipts
  DROP CONSTRAINT IF EXISTS chk_action_expected_enrollment_status;

ALTER TABLE he_thong.telegram_action_receipts
  ADD CONSTRAINT chk_action_expected_enrollment_status CHECK (
    expected_enrollment_status IS NULL OR expected_enrollment_status IN (
      'pending', 'active', 'suspended', 'withdrawn',
      'deferred', 'transferred', 'completed', 'refunded'
    )
  );

-- 4. skip_reason chỉ có nghĩa khi đã skip, và skip thì BUỘC phải nói lý do.
ALTER TABLE he_thong.telegram_action_receipts
  DROP CONSTRAINT IF EXISTS chk_action_skip_reason_consistency;

ALTER TABLE he_thong.telegram_action_receipts
  ADD CONSTRAINT chk_action_skip_reason_consistency CHECK (
    (status = 'skipped' AND skip_reason IS NOT NULL)
    OR (status <> 'skipped' AND skip_reason IS NULL)
  );

-- 5. Hai cột của R1 đi cùng nhau hoặc không cột nào — nửa vời thì lớp 1 không quyết
--    định được gì mà vẫn trông như đã bật.
ALTER TABLE he_thong.telegram_action_receipts
  DROP CONSTRAINT IF EXISTS chk_action_enrollment_pair;

ALTER TABLE he_thong.telegram_action_receipts
  ADD CONSTRAINT chk_action_enrollment_pair CHECK (
    (enrollment_id IS NULL AND expected_enrollment_status IS NULL)
    OR (enrollment_id IS NOT NULL AND expected_enrollment_status IS NOT NULL)
  );

COMMENT ON COLUMN he_thong.telegram_action_receipts.skip_reason IS
  'Vì sao CỐ Ý không thực thi (R1/R2). Bắt buộc khi status = ''skipped'', '
  'và bắt buộc NULL ở mọi trạng thái khác.';

COMMENT ON COLUMN he_thong.telegram_action_receipts.enrollment_id IS
  'Enrollment mà lệnh Telegram này phục vụ. NULL với receipt không gắn học viên '
  '(telegram_notifier, kênh telegram của delivery poller).';

COMMENT ON COLUMN he_thong.telegram_action_receipts.expected_enrollment_status IS
  'Trạng thái enrollment mà receipt GIẢ ĐỊNH lúc được ghi. Lúc thực thi poller đọc lại '
  'enrollment thật; lệch => settle `skipped`, KHÔNG gọi Telegram (R1 lớp 1). '
  'Chặn cả retry-sau-reclaim lẫn payload cũ tới 1h (RETRY_MATRIX.telegram_action.maxMs).';
