import { z } from "zod";
import { positiveIdString } from "../../../common/utils/pg-bigint-id";

/** Path param `:id` của `POST /v1/assignments/:id/submissions` — cùng pattern `enrollment-id.param.ts` (B9). */
export const assignmentIdParamSchema = z
  .object({
    id: positiveIdString("id must be a positive integer"),
  })
  .strict();

export type AssignmentIdParam = z.infer<typeof assignmentIdParamSchema>;
