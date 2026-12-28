import { z } from "zod";

/**
 * Body của `POST /v1/cohorts/:id/return-to-draft`. `reason` là dữ liệu nghiệp vụ do quản trị nhập
 * (ghi vào `audit_logs.reason`), cùng khuôn `rescheduleSessionBodySchema`.
 */
export const returnCohortToDraftBodySchema = z
  .object({
    reason: z.string().trim().min(1).max(500),
  })
  .strict();

export type ReturnCohortToDraftBody = z.infer<typeof returnCohortToDraftBodySchema>;
