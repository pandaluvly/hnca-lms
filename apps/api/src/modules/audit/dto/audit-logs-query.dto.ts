import { z } from "zod";
import { positiveIdString } from "../../../common/utils/pg-bigint-id";
import { AUDIT_CHANNELS } from "../audit.types";

/**
 * Query params của `GET /v1/admin/audit-logs` (R-38, `SPEC-web.md` §8b.4
 * mục G) — `.strict()` bắt buộc (`READ-IMPL-01`, `04. SPEC-api-v2.5.md
 * §14b.3` mục 1): param lạ ném `400 VALIDATION_FAILED`, không im lặng bỏ qua
 * (`READ-PAGE-04`).
 *
 * `resource_type` là **free-string** (KHÔNG enum theo `AUDIT_RESOURCE_TYPES`)
 * — quyết định Panda chốt `.ai/PLAN-audit-trail-phase3c.md` §5 #B: enum
 * cứng sẽ phải liệt kê tay hợp nhất 2 tập đóng KHÔNG có SSoT chung
 * (`AUDIT_RESOURCE_TYPES` phía ghi vs whitelist §7.5 phía đọc của
 * `finance_admin`, chỉ giao nhau ở `'enrollment'`) — dễ lệch mỗi khi 1 trong
 * 2 tập đổi. Giá trị không khớp DB tự nhiên trả 0 row (§8b.2 nguyên tắc 2,
 * "0 row = từ chối, không rò rỉ"), không cần enum.
 *
 * `limit`: mặc định 20, kẹp tối đa 100 ở service (`READ-PAGE-02`/`02b`) —
 * KHÔNG reject khi vượt 100 (đúng nguyên văn `SPEC-web.md:1085-1087`).
 *
 * `kenh`: enum đúng tập `AUDIT_CHANNELS` (cũng là CHECK của cột) — khác `resource_type`, tập
 * này có một nguồn duy nhất nên enum không lệch được. Không lọc được dòng `kenh` NULL.
 *
 * `cursor`: chỉ validate là string ở đây; decode/validate shape thật ở
 * `common/utils/cursor.util.ts` (`READ-PAGE-03`).
 */
export const auditLogsQuerySchema = z
  .object({
    resource_type: z.string().trim().min(1).max(64).optional(),
    resource_id: positiveIdString().optional(),
    actor_id: positiveIdString().optional(),
    kenh: z.enum(AUDIT_CHANNELS).optional(),
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
    limit: z.coerce.number().int().positive().optional(),
    cursor: z.string().optional(),
  })
  .strict();

export type AuditLogsQuery = z.infer<typeof auditLogsQuerySchema>;
