import { z } from "zod";

/**
 * Body của `POST /v1/submissions/:id/review`. `feedback_text` NOT NULL
 * trong DB (migration 005 dòng 86) — bắt buộc. `score` NUMERIC(4,2), CHECK
 * `>= 0` (không có trần trong DB) — nhận dạng string thập phân 2 chữ số,
 * cùng nguyên tắc money-as-string với `creditAmount` (B9,
 * `defer-enrollment.dto.ts`), dù đây không phải tiền, quantity chấm điểm
 * cũng cần tránh sai số `number`.
 */
export const reviewSubmissionBodySchema = z
  .object({
    status: z.enum(["needs_revision", "passed"]),
    feedbackText: z.string().trim().min(1).max(5000),
    score: z
      .string()
      .regex(
        /^\d+(\.\d{1,2})?$/,
        "score must be a non-negative decimal string with up to 2 decimal places",
      )
      .optional(),
  })
  .strict();

export type ReviewSubmissionBody = z.infer<typeof reviewSubmissionBodySchema>;
