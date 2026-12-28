import { z } from "zod";

/**
 * Query của `GET /v1/admin/zalo-link-requests`. `status` chỉ nhận đúng tập đã freeze ở CHECK
 * constraint `zalo_link_requests.status` (migration 019) — mặc định `pending` (đây là ca staff
 * cần xử lý; xem lịch sử `approved`/`rejected` là việc phụ).
 */
export const zaloLinkRequestsQuerySchema = z
  .object({
    status: z.enum(["pending", "approved", "rejected"]).default("pending"),
  })
  .strict();

export type ZaloLinkRequestsQuery = z.infer<typeof zaloLinkRequestsQuerySchema>;
