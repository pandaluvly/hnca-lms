import { z } from "zod";
import { positiveBigintId } from "../../../common/utils/pg-bigint-id";

/**
 * `:id` của `GET /v1/me/assignments/:id/submissions` (R-06) — id của `lop_hoc.assignments`,
 * BIGINT trong DB nên ép sang BigInt, cùng quy ước `cohortSessionIdParamSchema`
 * (`me/dto/cohort-session-id.param.ts`).
 */
export const meAssignmentIdParamSchema = z
  .object({
    id: positiveBigintId(),
  })
  .strict();

export type MeAssignmentIdParam = z.infer<typeof meAssignmentIdParamSchema>;
