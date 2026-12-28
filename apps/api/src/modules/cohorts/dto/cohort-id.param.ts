import { z } from "zod";
import { positiveIdString } from "../../../common/utils/pg-bigint-id";

/**
 * Path param `:id` cho `POST /v1/cohorts/:id/open-enrollment` — BigInt encode
 * dạng string thập phân, cùng pattern `curriculum-version-id.param.ts` (B7).
 */
export const cohortIdParamSchema = z
  .object({
    id: positiveIdString("id must be a positive integer"),
  })
  .strict();

export type CohortIdParam = z.infer<typeof cohortIdParamSchema>;
