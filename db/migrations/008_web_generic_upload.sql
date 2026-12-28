-- =============================================================================
-- HNCA — Migration 008: Web Generic Upload (đóng CONTRA-07/CONTRA-08)
-- =============================================================================
-- Nguồn sự thật : SPEC-web.md v4.9 §8 (POST /v1/storage/presigned-upload,
--                 POST /v1/storage/complete-upload), §8b.3 (forbidden field
--                 storage_key)
-- Thẩm quyền    : SPEC-cross-core-bot.md v3.4 §2 (Ownership Matrix —
--                 he_thong.file_uploads), §4.2 (Event Catalog — file.uploaded,
--                 25 sự kiện)
-- Phụ thuộc     : 001 (he_thong.nguoi_dung)
-- Quyết định Panda (2026-08-22, đóng CONTRA-07/08):
--   - Bảng RIÊNG cho generic Web upload, KHÔNG tái dùng lop_hoc.upload_intents
--     (bảng đó gắn cứng BTVN — assignment_id NOT NULL, attached_submission_id,
--     cohort_id — không generic hoá được).
--   - event `file.uploaded` đăng ký chính thức vào Event Catalog dù CHƯA có
--     consumer nào (đặt sẵn hạ tầng, không tự bịa consumer khi chưa cần).
--   - Tên bảng/cột tiếng Anh snake_case — đúng quy ước hnca (schema tiếng
--     Việt, bảng/cột tiếng Anh; `he_thong.nguoi_dung` là ngoại lệ lịch sử duy
--     nhất, không lặp lại).
-- =============================================================================

BEGIN;

CREATE TABLE he_thong.file_uploads (
  id                     BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  upload_id              UUID NOT NULL UNIQUE,
  user_id                BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id) ON DELETE CASCADE,
  file_name              TEXT NOT NULL,        -- Display name, KHÔNG tin cậy (giống upload_intents)
  mime_type              TEXT NOT NULL,
  size_bytes             BIGINT NOT NULL CHECK (size_bytes > 0),
  storage_key            TEXT NOT NULL,        -- Server-generated — xem COMMENT dưới
  status                 TEXT NOT NULL DEFAULT 'pending'
                         CHECK (status IN ('pending', 'uploaded')),
  completed_at           TIMESTAMPTZ,
  expires_at             TIMESTAMPTZ NOT NULL, -- orphan cleanup: 'pending' quá hạn mà không complete-upload
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_file_uploads_completed_consistency CHECK (
    (status = 'uploaded' AND completed_at IS NOT NULL)
    OR (status = 'pending' AND completed_at IS NULL)
  )
);

CREATE INDEX idx_file_uploads_lookup ON he_thong.file_uploads(upload_id, user_id);

-- Index cho orphan cleanup cron — cùng mẫu idx_upload_intents_cleanup (migration 007).
CREATE INDEX idx_file_uploads_cleanup
  ON he_thong.file_uploads(expires_at)
  WHERE status = 'pending';

COMMENT ON COLUMN he_thong.file_uploads.storage_key IS
  'SERVER-GENERATED. Không bao giờ nhận từ client và không bao giờ trả về '
  'client (SPEC-web §8b.3 forbidden field). Client chỉ thấy upload_id (UUID) '
  'và presigned URL.';

COMMENT ON TABLE he_thong.file_uploads IS
  'Metadata upload file GENERIC của Web (khác lop_hoc.upload_intents — bảng '
  'đó CHỈ dành BTVN, gắn cứng assignment_id/cohort_id/attached_submission_id). '
  'Đóng CONTRA-07/CONTRA-08 (2026-08-22). Không có state machine phức tạp như '
  'upload_intents (không có khái niệm "attach vào submission") — chỉ '
  'pending -> uploaded sau khi complete-upload xác thực HEAD Object thành công.';

COMMIT;
