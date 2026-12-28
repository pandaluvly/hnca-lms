import { z } from "zod";
import { positiveIdString } from "../../common/utils/pg-bigint-id";

/** Bản ghi một buổi dài tối đa vài giờ; trần 24 giờ chặn số gõ nhầm mà không cần biết độ dài video. */
export const MAX_CHAPTER_START_SEC = 24 * 60 * 60 - 1;

const startSec = z.number().int().min(0).max(MAX_CHAPTER_START_SEC);
/** Khớp CHECK `chk_session_video_chapters_title` (1..200 ký tự) sau khi bỏ khoảng trắng hai đầu. */
const title = z.string().trim().min(1).max(200);

/** Body `POST /v1/cohort-sessions/:id/video-chapters`. */
export const createVideoChapterBodySchema = z.object({ start_sec: startSec, title }).strict();
export type CreateVideoChapterBody = z.infer<typeof createVideoChapterBodySchema>;

/** Body `PATCH /v1/cohort-sessions/:id/video-chapters/:chapterId`: ít nhất một trường. */
export const updateVideoChapterBodySchema = z
  .object({ start_sec: startSec.optional(), title: title.optional(), visible: z.boolean().optional() })
  .strict()
  .refine((body) => body.start_sec !== undefined || body.title !== undefined || body.visible !== undefined, {
    message: "Cần ít nhất một trong start_sec, title, visible.",
  });
export type UpdateVideoChapterBody = z.infer<typeof updateVideoChapterBodySchema>;

export const videoChapterParamSchema = z
  .object({
    id: positiveIdString("id must be a positive integer"),
    chapterId: positiveIdString("chapterId must be a positive integer"),
  })
  .strict();
export type VideoChapterParam = z.infer<typeof videoChapterParamSchema>;
