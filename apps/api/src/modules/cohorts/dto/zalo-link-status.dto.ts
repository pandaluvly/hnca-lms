import { z } from "zod";

/**
 * `GET /v1/staff/cohorts/:id/zalo-link-status` — học viên `active` của lớp đã nhắn Bé Thông (liên
 * kết Zalo đang hiệu lực) hay chưa. Không trả `zalo_user_id`, email, SĐT.
 */
export const zaloLinkStatusStudentSchema = z
  .object({
    enrollment_id: z.string(),
    user_id: z.string(),
    ho_ten: z.string(),
    linked: z.boolean(),
    linked_at: z.string().datetime().nullable(),
    last_reminder_sent_at: z.string().datetime().nullable(),
  })
  .strict();

export const zaloLinkStatusResponseSchema = z
  .object({
    linked_count: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
    students: z.array(zaloLinkStatusStudentSchema),
  })
  .strict();

export type ZaloLinkStatusStudentDto = z.infer<typeof zaloLinkStatusStudentSchema>;
export type ZaloLinkStatusResponseDto = z.infer<typeof zaloLinkStatusResponseSchema>;
