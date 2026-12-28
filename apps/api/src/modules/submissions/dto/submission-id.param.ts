import { z } from "zod";
import { positiveIdString } from "../../../common/utils/pg-bigint-id";

/** Path param `:id` của `POST /v1/submissions/:id/review`. */
export const submissionIdParamSchema = z
  .object({
    id: positiveIdString("id must be a positive integer"),
  })
  .strict();

export type SubmissionIdParam = z.infer<typeof submissionIdParamSchema>;
