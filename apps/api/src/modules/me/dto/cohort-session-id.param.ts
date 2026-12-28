import { z } from "zod";
import { positiveBigintId } from "../../../common/utils/pg-bigint-id";

/**
 * `:id` của `GET /v1/me/cohort-sessions/:id` (DR-web-hoc-vien-v1 D2) — id của MỘT buổi học
 * (`cohort_sessions.id`), KHÔNG phải id của lớp. `id` trong DB là BIGINT nên ép sang BigInt,
 * không dùng `number` — cùng quy ước `cohortIdParamSchema` (`me/dto/cohort-sessions.query.ts`).
 */
export const cohortSessionIdParamSchema = z
  .object({
    id: positiveBigintId(),
  })
  .strict();

export type CohortSessionIdParamMe = z.infer<typeof cohortSessionIdParamSchema>;
