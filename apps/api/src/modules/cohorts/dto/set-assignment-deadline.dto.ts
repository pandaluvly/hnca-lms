import { z } from "zod";

/**
 * Body của `PATCH /v1/cohort-sessions/:id/assignment-deadline`. `null` ⇒ xoá hạn nộp. Hạn trước
 * giờ bắt đầu buổi bị Service từ chối bằng `400 DEADLINE_BEFORE_SESSION` (cần `session_date` của
 * buổi, Zod không có).
 */
export const setAssignmentDeadlineBodySchema = z
  .object({
    assignment_deadline: z.string().datetime({ offset: true }).nullable(),
  })
  .strict();

export type SetAssignmentDeadlineBody = z.infer<typeof setAssignmentDeadlineBodySchema>;
