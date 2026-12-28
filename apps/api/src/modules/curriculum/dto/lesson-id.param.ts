import { z } from "zod";
import { positiveIdString } from "../../../common/utils/pg-bigint-id";

/**
 * Path param `:id` cho `POST /v1/lessons/:id/assignment` — BigInt encode dạng
 * string thập phân, cùng pattern `curriculum-version-id.param.ts`.
 */
export const lessonIdParamSchema = z
  .object({
    id: positiveIdString("id must be a positive integer"),
  })
  .strict();

export type LessonIdParam = z.infer<typeof lessonIdParamSchema>;
