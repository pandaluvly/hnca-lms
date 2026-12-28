import { z } from "zod";
import { positiveIdString } from "../../../common/utils/pg-bigint-id";

/**
 * Path param `:id` chung cho `POST /v1/enrollments/:id/refund` và
 * `POST /v1/enrollments/:id/defer` — BigInt encode dạng string thập phân,
 * cùng pattern `cohort-id.param.ts` (B8).
 */
export const enrollmentIdParamSchema = z
  .object({
    id: positiveIdString("id must be a positive integer"),
  })
  .strict();

export type EnrollmentIdParam = z.infer<typeof enrollmentIdParamSchema>;
