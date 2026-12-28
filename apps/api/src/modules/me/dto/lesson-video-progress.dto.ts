import { z } from "zod";
import { positiveBigintId } from "../../../common/utils/pg-bigint-id";

/** `POST /v1/me/cohorts/:cohortId/lessons/:lessonId/progress` — chỉ nhận tín hiệu player hợp lệ. */
export const lessonVideoProgressParamSchema = z
  .object({
    cohortId: positiveBigintId(),
    lessonId: positiveBigintId(),
  })
  .strict();

export type LessonVideoProgressParams = z.infer<typeof lessonVideoProgressParamSchema>;

export const lessonVideoProgressBodySchema = z
  .object({
    video_position_sec: z.number().int().min(0),
    video_percent: z.number().int().min(0).max(100),
  })
  .strict();

export type LessonVideoProgressBody = z.infer<typeof lessonVideoProgressBodySchema>;
