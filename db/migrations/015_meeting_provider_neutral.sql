-- =============================================================================
-- HNCA — Migration 015: cohort_sessions.zoom_* → meeting_* (trung lập nhà cung cấp)
-- =============================================================================
-- Nguồn sự thật : `SPEC-web.md` v4.12 §3.0/§3.3 · `.ai/CHECKPOINT-2026-09-06-...` §4.1
--                 Panda chốt 2026-09-06 (AskUserQuestion): "làm đàng hoàng luôn".
--
-- Vì sao        : hai lỗi trong schema gốc (migration 003), phát hiện khi chuẩn bị lệnh 6:
--                 1. Tên cột khoá cứng MỘT nhà cung cấp (`zoom_*`). Đổi sang Google Meet
--                    thì hoặc phải sống với tên cột nói dối, hoặc phải migrate lúc đã có
--                    dữ liệu thật — đắt hơn hẳn làm bây giờ.
--                 2. **Không có chỗ chứa passcode.** Có `zoom_meeting_id` mà không có mật
--                    khẩu phòng thì học viên vẫn không vào lớp được — cột này thiếu chức
--                    năng, không chỉ thiếu tên đẹp.
--
-- Vì sao AN TOÀN chạy bây giờ (đo thật, không suy đoán):
--                 * `lop_hoc.cohort_sessions` có **0 row** trên PROD — chưa lệnh nào ghi.
--                 * `apps/worker` và `apps/bot` KHÔNG tham chiếu 3 cột này (grep toàn repo).
--                 * `apps/web` **chưa có commit nào** ⇒ read-model đổi tên field response
--                   (`zoom_join_url` → `meeting_url`) không làm vỡ consumer nào.
--                 Đây là cửa sổ rẻ nhất; muộn hơn thì đắt.
--
-- KHÔNG đụng tới : `lop_hoc.attendance_records.source` vẫn giữ giá trị `'zoom_webhook'`.
--                 Đó là tên MỘT NGUỒN DỮ LIỆU có thật (webhook của Zoom), không phải tên
--                 cột khoá cứng nhà cung cấp. Đổi nó là đổi ý nghĩa dữ liệu, không phải
--                 dọn tên — ngoài scope.
--
-- Idempotent    : rename bọc DO block tra `information_schema` (Postgres không có
--                 `RENAME COLUMN IF EXISTS`); cột mới dùng `ADD COLUMN IF NOT EXISTS`.
-- Không mất dữ liệu: `RENAME COLUMN` giữ nguyên giá trị (dù hiện tại là 0 row).
--
-- ĐÃ DIỄN TẬP THẬT 2026-09-06 (Panda duyệt), KHÔNG phải suy luận từ đọc SQL:
--   * DB `hnca_b2_test` có đúng schema trước-015 (`zoom_meeting_id/zoom_join_url/
--     zoom_recording_id`).
--   * Chạy LẦN 1 ⇒ đúng 5 cột `meeting_id, meeting_passcode, meeting_provider,
--     meeting_recording_id, meeting_url`, tất cả `text NULL`, không còn cột `zoom_*`.
--   * Chạy LẦN 2 trên chính DB đó ⇒ KHÔNG lỗi, vẫn đúng 5 cột, không đổi gì.
--     Đây là phép thử idempotent thật; CI dựng DB sạch nên KHÔNG chứng minh được
--     nhánh rename lẫn nhánh chạy-lại.
--   * Đối chiếu tên cột với `apps/api/prisma/schema.prisma` @map: khớp từng chữ.
--
-- ⚠️ THỨ TỰ TRIỂN KHAI: phải áp 015 TRƯỚC khi deploy API bản mới. Ngược lại lệnh 6
--    ném Postgres `42703` (column does not exist) ngay request đầu.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Đổi tên 3 cột. `RENAME` chứ không phải drop+add: giữ dữ liệu, giữ mọi index/
--    constraint đang trỏ vào cột.
--    Postgres KHÔNG có `RENAME COLUMN ... IF EXISTS`, nên phải bọc DO block tra
--    `information_schema` — chạy lần hai sẽ thấy cột cũ đã biến mất và bỏ qua im lặng.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('zoom_meeting_id',   'meeting_id'),
      ('zoom_join_url',     'meeting_url'),
      ('zoom_recording_id', 'meeting_recording_id')
    ) AS t(old_name, new_name)
  LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'lop_hoc' AND table_name = 'cohort_sessions'
        AND column_name = r.old_name
    ) THEN
      EXECUTE format(
        'ALTER TABLE lop_hoc.cohort_sessions RENAME COLUMN %I TO %I',
        r.old_name, r.new_name
      );
    END IF;
  END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- 2. Hai cột MỚI.
--    `meeting_provider` cố ý KHÔNG có CHECK enum: danh sách nhà cung cấp là thứ thay đổi
--    theo thời gian, khoá cứng ở DB thì mỗi lần thêm một cái lại phải migration. Giá trị
--    dùng thực tế: 'zoom' | 'google_meet'. Tầng API (Zod) mới là chỗ kiểm.
--    `meeting_passcode` là thứ THIẾU HẲN trước 015 — xem phần "Vì sao" ở đầu file.
-- -----------------------------------------------------------------------------
ALTER TABLE lop_hoc.cohort_sessions ADD COLUMN IF NOT EXISTS meeting_provider TEXT;
ALTER TABLE lop_hoc.cohort_sessions ADD COLUMN IF NOT EXISTS meeting_passcode TEXT;

COMMENT ON COLUMN lop_hoc.cohort_sessions.meeting_provider IS
  'Nhà cung cấp phòng học trực tuyến: zoom | google_meet | ... Không enum cứng (v4.12).';
COMMENT ON COLUMN lop_hoc.cohort_sessions.meeting_passcode IS
  'Mật khẩu vào phòng. Che cùng meeting_url khi buổi chưa release (INV-RAG-001).';

COMMIT;
