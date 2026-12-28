-- =============================================================================
-- HNCA — Migration 018: Trần chi phí + log lượt hỏi trợ lý web (he_thong.assistant_usage)
-- =============================================================================
-- Nguồn sự thật : `.ai/DC-be-thong-web-muc-3-5.md` §3/§7 (Panda DUYỆT 17/09/2026),
--                 `.ai/DR-be-thong-web-v1.md` §8.1 (Panda duyệt 16/09/2026).
-- Owner service : hnca-api (`POST /v1/me/assistant/messages`, `AssistantModule`).
--
-- Vì sao        : contract §3 — đếm trần 30 câu/người/ngày + $10/ngày hệ thống trong BỘ NHỚ
--                 PROCESS thì reset về 0 mỗi lần restart/deploy, và không đúng khi có nhiều
--                 instance. Bảng chỉ-thêm này vừa là nguồn đếm trần vừa là log token/chi phí
--                 (mục 5), cùng một bảng — không tách hai việc ra hai chỗ.
--
-- KHÔNG lưu nội dung câu hỏi/trả lời (đó thuộc mục 6, lưu hội thoại có hạn xoá 1 năm, ngoài
-- phạm vi V1 — xem `.ai/DR-be-thong-web-v1.md` §6 mục 6, §8.2).
--
-- Ràng buộc bắt buộc (contract §3):
--   - `usage_day` là ngày Asia/Ho_Chi_Minh (KHÔNG phải ngày UTC) — API tính trước khi ghi, DB
--     chỉ lưu giá trị đã tính, không tự suy ra bằng `now()::date` (đó sẽ là ngày UTC, sai).
--   - `cost_usd_micros BIGINT` — tránh float, 1 micro-USD = 0.000001 USD.
--   - `outcome` CHECK ('ok' | 'step_limit' | 'upstream_error') — 3 kết cục duy nhất mà
--     `AssistantService` ghi (contract §2 bảng mã lỗi + §7 quyết định 4: lỗi upstream VẪN tính).
--   - `index (user_id, usage_day)` — truy vấn đếm trần/người/ngày là đường nóng nhất.
--   - `index (usage_day)` — truy vấn tổng chi phí hệ thống/ngày (trần $10) quét theo ngày, không
--     lọc theo user.
--
-- Idempotent    : CREATE TABLE IF NOT EXISTS (constraint/CHECK nằm trong DDL bảng — bảng đã
--                 tồn tại thì toàn bộ statement bị bỏ qua, cùng khuôn migration 012/017).
--                 GRANT bọc DO block guard role, cùng khuôn migration 017 (role tạo TAY theo
--                 runbook, có thể chưa tồn tại lúc chạy migration lần đầu).
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS he_thong.assistant_usage (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id          BIGINT NOT NULL REFERENCES he_thong.nguoi_dung(id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  usage_day        DATE NOT NULL,
  steps            SMALLINT NOT NULL,
  input_tokens     INTEGER NOT NULL,
  output_tokens    INTEGER NOT NULL,
  cost_usd_micros  BIGINT NOT NULL,
  outcome          TEXT NOT NULL,
  CONSTRAINT chk_assistant_usage_outcome
    CHECK (outcome IN ('ok', 'step_limit', 'upstream_error'))
);

CREATE INDEX IF NOT EXISTS idx_assistant_usage_user_day ON he_thong.assistant_usage (user_id, usage_day);
CREATE INDEX IF NOT EXISTS idx_assistant_usage_day ON he_thong.assistant_usage (usage_day);

COMMENT ON TABLE he_thong.assistant_usage IS
  'Mục 3+5: một dòng-chỉ-thêm/câu hỏi gửi tới POST /v1/me/assistant/messages — đếm trần '
  '30 câu/người/ngày + $10/ngày hệ thống, log token/chi phí. KHÔNG lưu nội dung câu hỏi/trả lời '
  '(mục 6, ngoài phạm vi V1).';

COMMENT ON COLUMN he_thong.assistant_usage.usage_day IS
  'Ngày Asia/Ho_Chi_Minh (UTC+7, không DST) — API tính TRƯỚC khi ghi, KHÔNG dùng now()::date '
  '(đó là ngày UTC, sai theo contract §3).';

COMMENT ON COLUMN he_thong.assistant_usage.cost_usd_micros IS
  '1 micro-USD = 0.000001 USD — tránh float, cùng khuôn cost_usd_micros SONNET_5_PRICE (contract §3/§8.1).';

-- Cấp quyền cho hnca_api_user như các bảng he_thong khác — role tạo TAY theo runbook
-- (`.ai/PLAN-audit-trail-phase3c-bis.md` §2.3), có thể chưa tồn tại lúc chạy migration lần
-- đầu trên môi trường sạch. Không silent-skip — RAISE NOTICE để người chạy thấy rõ.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE ON he_thong.assistant_usage TO hnca_api_user';
  ELSE
    RAISE NOTICE 'Migration 018: role hnca_api_user chưa tồn tại — bỏ qua GRANT trên assistant_usage. PHẢI chạy lại migration này SAU khi tạo role.';
  END IF;
END $$;

COMMIT;
