import { z } from "zod";

/**
 * Body của `POST /v1/cohort-sessions/:id/reschedule`. §14 không đặc tả field
 * request cụ thể ngoài "Update session_date ... INSERT
 * session_schedule_changes" — nhưng DB (`session_schedule_changes.reason`)
 * là NOT NULL, nên bắt buộc caller cung cấp `reason`. `newSessionDate` là
 * ISO-8601 có offset (khớp `session_date TIMESTAMPTZ`). Không thêm field
 * sửa `assignment_deadline` — §14 không freeze việc route này đụng cột đó
 * (xem docstring `CohortsService.rescheduleSession`).
 */
export const rescheduleSessionBodySchema = z
  .object({
    newSessionDate: z.string().datetime({ offset: true }),
    reason: z.string().trim().min(1).max(500),
  })
  .strict();

export type RescheduleSessionBody = z.infer<
  typeof rescheduleSessionBodySchema
>;
