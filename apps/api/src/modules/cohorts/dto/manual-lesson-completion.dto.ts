import { z } from "zod";
import { positiveBigintId } from "../../../common/utils/pg-bigint-id";

/** `POST /v1/cohorts/:cohortId/lessons/:lessonId/progress/:enrollmentId/complete`. */
export const manualLessonCompletionParamSchema = z.object({
  cohortId: positiveBigintId(),
  lessonId: positiveBigintId(),
  enrollmentId: positiveBigintId(),
}).strict();

export type ManualLessonCompletionParams = z.infer<typeof manualLessonCompletionParamSchema>;
