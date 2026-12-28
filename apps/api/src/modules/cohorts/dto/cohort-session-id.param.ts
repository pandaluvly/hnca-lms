import { z } from "zod";
import { positiveIdString } from "../../../common/utils/pg-bigint-id";

/**
 * Path param `:id` cho `POST /v1/cohort-sessions/:id/reschedule` — BigInt
 * encode dạng string thập phân, cùng pattern `curriculum-version-id.param.ts`
 * (B7).
 */
export const cohortSessionIdParamSchema = z
  .object({
    id: positiveIdString("id must be a positive integer"),
  })
  .strict();

export type CohortSessionIdParam = z.infer<typeof cohortSessionIdParamSchema>;
