import { z } from "zod";

/**
 * Body của `POST /v1/lessons/:id/assignment` (SPEC-web §8 v4.11).
 *
 * Cận trên 99.99 và 2 chữ số thập phân KHÔNG phải con số tuỳ hứng: cột là
 * `NUMERIC(4,2)` (migration 002). Gửi 100 hay 5.005 thì Postgres tự làm tròn
 * hoặc ném lỗi numeric overflow ở tầng dưới — chặn ở đây để lỗi nói đúng tên
 * field.
 *
 * `passing_score <= max_score` KHÔNG kiểm ở đây mà ở Service: §8 freeze cho
 * nhánh đó một error code riêng (`400 INVALID_SCORE_RANGE`), khác với
 * `400 VALIDATION_FAILED` mà pipe này sinh ra. Gộp vào Zod là mất đúng cái
 * phân biệt đã được đặc tả.
 */
const scoreSchema = z
  .number()
  .multipleOf(0.01, "score supports at most 2 decimal places")
  .max(99.99, "score must fit NUMERIC(4,2)");

export const createAssignmentBodySchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    promptMarkdown: z.string().trim().min(1).max(50000),
    // DDL: `CHECK (max_score > 0)` và `CHECK (passing_score >= 0)` — cận dưới
    // hai cột KHÁC nhau, không gộp làm một.
    maxScore: scoreSchema.gt(0, "maxScore must be > 0").default(10),
    passingScore: scoreSchema.min(0, "passingScore must be >= 0").default(5),
    maxAttempts: z.number().int().gt(0).max(100).default(10),
  })
  .strict();

export type CreateAssignmentBody = z.infer<typeof createAssignmentBodySchema>;
