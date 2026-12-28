import { z } from "zod";
import { positiveBigintId } from "../../../common/utils/pg-bigint-id";

/**
 * `:id` của `POST /v1/me/notifications/:id/read` (DR-web-hoc-vien-v1 D7) — id của
 * `he_thong.notifications`, BIGINT trong DB nên ép sang BigInt, cùng quy ước
 * `cohortSessionIdParamSchema`/`meAssignmentIdParamSchema`.
 */
export const notificationIdParamSchema = z
  .object({
    id: positiveBigintId(),
  })
  .strict();

export type NotificationIdParam = z.infer<typeof notificationIdParamSchema>;
