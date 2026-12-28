import { z } from "zod";

/**
 * Body của `POST /v1/assignments/:id/submissions`. Field shape mirror
 * API-BOT-10 DTO base (§13.2) trừ `assignment_id`/`cohort_id` (đã xác định
 * bằng route param `:id` + enrollment lookup theo actor — Web không cần
 * client tự khai `cohort_id` như Bot).
 *
 * Cross-field rule (§13.2 nguyên văn): ít nhất MỘT trong `uploadIds.length >
 * 0`, non-empty `submissionText`, non-empty `externalUrl` phải tồn tại
 * (`chk_submission_non_empty`, migration 005 dòng 60-64).
 *
 * `externalUrl` (CONTRA-10): Panda quyết định (2026-08-20, B10) coi §1 Cross-
 * SPEC Contradiction Register là nguồn thẩm quyền — CONTRA-10 ĐÃ ĐÓNG, DTO
 * này validate VÀ được service persist thật (không phải "validate xong rồi
 * chặn"). Xem docstring `SubmissionsService.submitAssignment`.
 */
export const submitAssignmentBodySchema = z
  .object({
    uploadIds: z.array(z.string().uuid()).max(10).default([]),
    submissionText: z.string().trim().min(1).max(20000).optional(),
    externalUrl: z.string().url().max(2048).optional(),
    // D20 (`.ai/DR-web-hoc-vien-v1.md` §8, Plan G task 2) — lớp client khai rõ đang nộp bài của
    // lớp nào (một học viên có thể có hai enrollment active cùng giáo trình). Snake_case
    // (`cohort_id`), KHÔNG theo camelCase của ba field trên — cùng tên literal `cohort_id` D20
    // dùng ở cả ba route (query `?cohort_id=` của R-05/R-06, body này). Optional: bot/client cũ
    // không gửi ⇒ Service tự áp luật tất định (`SubmissionsRepository.findActiveEnrollmentForAssignment`).
    cohort_id: z.number().int().positive().optional(),
  })
  .strict()
  .refine(
    (body) =>
      body.uploadIds.length > 0 ||
      (body.submissionText !== undefined && body.submissionText.length > 0) ||
      (body.externalUrl !== undefined && body.externalUrl.length > 0),
    {
      message:
        "At least one of uploadIds, submissionText, or externalUrl must be provided.",
    },
  );

export type SubmitAssignmentBody = z.infer<typeof submitAssignmentBodySchema>;
