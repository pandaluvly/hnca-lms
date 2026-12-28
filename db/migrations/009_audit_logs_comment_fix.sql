-- =============================================================================
-- HNCA — Migration 009: audit_logs — sửa comment lỗi thời (§E)
-- =============================================================================
-- Nguồn sự thật : .ai/PLAN-audit-trail-phase3c.md §5 #D/#E (Panda chốt 2026-08-28,
--                 qua AskUserQuestion) — SỬA 2026-08-28 sau review độc lập CODE
--                 (panda-review/Opus, job `abcc02d6a111`, verdict FAIL đúng 1
--                 điểm: bản đầu của file này, tên file gốc
--                 `009_audit_logs_created_at_index.sql`).
-- Bối cảnh      :
--   #D — RÚT LẠI, KHÔNG còn tạo index nữa (đổi tên file cho khớp nội dung
--        thật). Bản đầu của migration này tạo
--        `CREATE INDEX idx_audit_logs_created_at ON audit_logs(created_at DESC)`
--        với lý do "truy vấn R-38 lọc thuần theo from/to không tận dụng được
--        index nào". Review độc lập chỉ ra lý do đó SAI: keyset pagination
--        thật của R-38 là `ORDER BY id DESC` + `id < cursor_id`
--        (`audit-logs.repository.ts` `orderBy: {id:"desc"}`;
--        `audit-logs.service.ts` `clientFilterWhere.id = {lt: id}`) — sắp xếp
--        theo `id`, KHÔNG theo `created_at`. Một index đơn cột trên
--        `created_at` không giúp ích cho query luôn `ORDER BY id`: PK
--        (`id`) đã phục vụ trọn vẹn thứ tự + LIMIT qua backward scan, kể cả
--        khi có thêm điều kiện lọc `from`/`to` (Postgres lọc `created_at`
--        ngay trong lúc quét theo `id`). Tạo thêm index này chỉ tốn chi phí
--        ghi trên bảng append-only mà không phục vụ query pattern nào có
--        thật — RÚT LẠI, không áp dụng. Đổi cursor sang sort theo
--        `created_at` (composite `{k,id}`, `SPEC-web.md:1090`) sẽ giải quyết
--        đúng gốc nhưng đó là đổi hợp đồng `§8b.1` đã freeze — ngoài phạm vi
--        lô 3c, để lại quyết định cho Panda nếu cần tối ưu sau này.
--   #E — COMMENT ON TABLE của migration 001 viết "before/after_state phải
--        được redact trước khi ghi" — NGƯỢC với 08. SPEC-security.md §7.4 đã
--        freeze (lưu đầy đủ, chỉ redact lúc ĐỌC qua R-38) và ngược hành vi
--        thật của AuditWriterService (đã code/review PASS 2 lần, lô 3a/3b).
--        Không sửa file 001 đã áp dụng (quy ước "không sửa migration cũ",
--        xem 001 dòng đầu "chỉ chạy đúng một lần trên database sạch") — ghi
--        đè bằng COMMENT ON TABLE mới trong migration này.
-- Phụ thuộc     : 001 (he_thong.audit_logs)
-- Rủi ro        : 🔴 theo RULES §E8 (schema production) — CHỈ 1 câu COMMENT,
--                 KHÔNG đổi cột/kiểu dữ liệu/quyền role/index. KHÔNG đụng
--                 §7.6 (immutability quyền Postgres) — vẫn là "Lô 3c-bis"
--                 riêng, chưa mở.
-- =============================================================================

BEGIN;

COMMENT ON TABLE he_thong.audit_logs IS
  'Append-only. KHÔNG UPDATE, KHÔNG DELETE. before_state/after_state lưu ĐẦY ĐỦ '
  '(KHÔNG redact lúc ghi) — redact (packages/shared redactSensitiveFields) chỉ '
  'áp dụng tại thời điểm ĐỌC qua R-38 GET /v1/admin/audit-logs '
  '(08. SPEC-security.md §7.4). Comment này ghi đè bản gốc của migration 001, '
  'vốn viết ngược lại (lỗi thời, không phải constraint thật thi hành) — sửa '
  '2026-08-28, xem .ai/PLAN-audit-trail-phase3c.md §5 #E.';

COMMIT;
