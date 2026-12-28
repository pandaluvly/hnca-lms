import { z } from "zod";
import { positiveBigintId } from "../../../common/utils/pg-bigint-id";

/**
 * Query của R-03 `GET /v1/me/cohorts/:id/sessions` — bám đúng §8b.1.
 *
 * - `limit` mặc định **20**, trần **100**, và **kẹp lặng lẽ** chứ không reject khi vượt
 *   (`READ-PAGE-02`) — cùng cách `AuditLogsService` đã làm, không tự đặt luật riêng.
 * - `cursor` là chuỗi **opaque**; client **không** được parse. Giải mã bằng `decodeCursor()`
 *   dùng chung ở `common/utils/cursor.util.ts` — hợp đồng `base64url({"id": n})` đã freeze,
 *   không tự chế định dạng riêng.
 * - `.strict()`: param lạ ⇒ `400 VALIDATION_FAILED`, không im lặng bỏ qua (§8b.1).
 */
export const cohortSessionsQuerySchema = z
  .object({
    limit: z.coerce.number().int().positive().optional(),
    cursor: z.string().min(1).optional(),
  })
  .strict();

export type CohortSessionsQuery = z.infer<typeof cohortSessionsQuerySchema>;

/** `:id` của lớp — id trong DB là BIGINT nên ép sang BigInt, không dùng number. */
export const cohortIdParamSchema = z
  .object({
    id: positiveBigintId(),
  })
  .strict();

export type CohortIdParamMe = z.infer<typeof cohortIdParamSchema>;
