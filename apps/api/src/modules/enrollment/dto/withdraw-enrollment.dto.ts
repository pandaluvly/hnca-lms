import { z } from "zod";

/** Body của `POST /v1/enrollments/:id/withdraw`. `reason` chỉ vào audit, không đi vào event gửi học viên. */
export const withdrawEnrollmentBodySchema = z
  .object({
    reason: z.string().trim().min(1).max(500),
  })
  .strict();

export type WithdrawEnrollmentBody = z.infer<typeof withdrawEnrollmentBodySchema>;
