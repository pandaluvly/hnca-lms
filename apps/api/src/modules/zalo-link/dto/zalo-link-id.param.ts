import { z } from "zod";
import { positiveIdString } from "../../../common/utils/pg-bigint-id";

/**
 * Path param `:id` — dùng chung cho `zalo_link_requests.id` (approve/reject) VÀ `zalo_links.id`
 * (admin unlink). Cùng hình dạng số nguyên dương, hai bảng khác nhau chỉ khác ở tầng
 * controller/service gọi repository method nào.
 */
export const zaloLinkIdParamSchema = z
  .object({
    id: positiveIdString("id must be a positive integer"),
  })
  .strict();

export type ZaloLinkIdParam = z.infer<typeof zaloLinkIdParamSchema>;
