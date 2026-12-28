import { z } from "zod";

/**
 * Body của `POST /v1/curriculum-versions/:id/lessons` (SPEC-web §8 v4.11).
 *
 * `videoProvider` / `completionPolicy` là literal union khớp ĐÚNG CHECK
 * constraint migration 002 (dòng 60 và 63-66). Để `z.string()` trần thì giá
 * trị sai chỉ vỡ ở tầng Postgres dưới dạng lỗi 500 khó đọc, thay vì
 * `400 VALIDATION_FAILED` chỉ đúng field.
 *
 * `orderIndex` bắt đầu từ 1: read-model đã freeze coi `lessons.order_index`
 * chính là "buổi thứ mấy" (`session_order` ở API-BOT-21 /
 * `CurriculumRepository.findReleasedLessonResourcesForStudent`). DDL không
 * chặn số âm/0 — chặn ở biên này là chỗ rẻ nhất.
 */
export const createLessonBodySchema = z
  .object({
    orderIndex: z.number().int().min(1).max(1000),
    title: z.string().trim().min(1).max(200),
    description: z.string().trim().min(1).max(5000).nullish(),
    videoProvider: z.enum(["youtube", "cloudflare_stream"]).default("youtube"),
    videoId: z.string().trim().min(1).max(200).nullish(),
    completionPolicy: z
      .enum([
        "video_only",
        "video_and_submission",
        "submission_passed",
        "manual",
      ])
      .default("video_and_submission"),
  })
  .strict();

export type CreateLessonBody = z.infer<typeof createLessonBodySchema>;
