import { z } from "zod";
import { positiveBigintId } from "../../../common/utils/pg-bigint-id";

/**
 * Query của R-05 `GET /v1/me/assignments` (`SPEC-web §8b.4`, DR-web-hoc-vien-v1 D6).
 *
 * `cohort_id?` lọc xuống một lớp cụ thể — actor không có enrollment active ở lớp đó thì
 * `SubmissionsService.getMyAssignments` ném `403 NOT_ENROLLED` (giữ nguyên hành vi
 * `getOpenAssignments`/`findOpenAssignmentsForUser` đã có, không đổi). Không truyền =
 * mọi lớp actor đang active.
 *
 * `status?` lọc theo trạng thái DẪN XUẤT (không phải cột DB) — 5 giá trị freeze ở
 * `SPEC-web §8b.4` R-05, tính bởi `computeAssignmentStatus`
 * (`submissions/assignment-status.util.ts`).
 *
 * `.strict()`: param lạ ⇒ `400 VALIDATION_FAILED`, không im lặng bỏ qua (§8b.1).
 */
export const myAssignmentsQuerySchema = z
  .object({
    cohort_id: positiveBigintId().optional(),
    status: z
      .enum(["open", "submitted", "passed", "needs_revision", "overdue"])
      .optional(),
  })
  .strict();

export type MyAssignmentsQuery = z.infer<typeof myAssignmentsQuerySchema>;
