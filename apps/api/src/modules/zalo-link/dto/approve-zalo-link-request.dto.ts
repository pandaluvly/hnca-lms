import { z } from "zod";
import { positiveBigintId } from "../../../common/utils/pg-bigint-id";

/**
 * Body của `POST /v1/admin/zalo-link-requests/:id/approve`. `zalo_link_requests` (migration 019)
 * KHÔNG có cột lưu tên hiển thị Zalo — staff tự gõ lại tên đã thấy khi xác minh danh tính (qua
 * `he_thong.zalo_inbox_events`, ngoài phạm vi module này) để thư báo chính chủ nêu đúng tên.
 */
export const approveZaloLinkRequestBodySchema = z
  .object({
    userId: positiveBigintId({ allowJsonNumber: true }),
    zaloDisplayName: z.string().trim().min(1).max(200),
  })
  .strict();

export type ApproveZaloLinkRequestBody = z.infer<typeof approveZaloLinkRequestBodySchema>;
