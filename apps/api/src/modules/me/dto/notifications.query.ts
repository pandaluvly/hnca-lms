import { z } from "zod";

/**
 * Query của R-08 `GET /v1/me/notifications` (`SPEC-web §8b.4`, DR-web-hoc-vien-v1 D7).
 *
 * `unread_only`: dạng `z.enum(["true", "false"])`, KHÔNG dùng `z.coerce.boolean()` — hàm đó
 * coi MỌI chuỗi non-empty là `true`, kể cả `?unread_only=false` (bẫy đã biết của Zod coerce).
 * `?unread_only=false` phải là "tắt lọc" (mọi thông báo), không phải trùng nghĩa với để trống.
 *
 * `limit`/`cursor`: cùng quy ước `myAssignmentsQuerySchema`/`auditLogsQuerySchema` — validate
 * shape thô ở đây, decode/kẹp trần ở controller/service (`READ-PAGE-02`/`03`).
 *
 * `.strict()`: param lạ ⇒ `400 VALIDATION_FAILED`, không im lặng bỏ qua (§8b.1).
 */
export const myNotificationsQuerySchema = z
  .object({
    unread_only: z.enum(["true", "false"]).optional(),
    limit: z.coerce.number().int().positive().optional(),
    cursor: z.string().optional(),
  })
  .strict();

export type MyNotificationsQuery = z.infer<typeof myNotificationsQuerySchema>;
