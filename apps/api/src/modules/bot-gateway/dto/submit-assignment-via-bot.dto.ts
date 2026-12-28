import { z } from "zod";

/**
 * Body của `POST /v1/bot/assignments/submit` — SPEC-api §13.2 API-BOT-10
 * literal. Cross-field rule nguyên văn khớp `submitAssignmentBodySchema`
 * (SubmissionsModule, Web variant) — ít nhất MỘT trong `upload_ids.length >
 * 0`, non-empty `submission_text`, non-empty `external_url` phải tồn tại.
 */
export const submitAssignmentViaBotBodySchema = z
  .object({
    assignment_id: z.number().int(),
    cohort_id: z.number().int(),
    upload_ids: z.array(z.string().uuid()).default([]),
    submission_text: z.string().trim().min(1).optional(),
    // §13.2 literal nguyên văn: `z.string().url().nullable().optional()` —
    // bug thật phát hiện qua review_diff B14 round 3: thiếu `.nullable()`,
    // client gửi `external_url: null` tường minh (khác "không gửi field")
    // sẽ bị ZodValidationPipe từ chối sai.
    external_url: z.string().url().nullable().optional(),
  })
  .strict()
  .refine(
    (body) =>
      body.upload_ids.length > 0 ||
      (body.submission_text !== undefined && body.submission_text.length > 0) ||
      // `external_url` giờ nullable — `null` phải coi như "không có",
      // KHÔNG được gọi `.length` trên `null` (bug thật review_diff round 3).
      (body.external_url !== undefined &&
        body.external_url !== null &&
        body.external_url.length > 0),
    {
      message:
        "At least one of upload_ids, submission_text, or external_url must be provided.",
    },
  );

export type SubmitAssignmentViaBotBody = z.infer<
  typeof submitAssignmentViaBotBodySchema
>;
