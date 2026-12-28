import { z } from "zod";

/**
 * Body của `POST /v1/enrollments/:id/refund`. `§14` không đặc tả field
 * request cụ thể ngoài preconditions — nhưng `refunds.reason` là NOT NULL,
 * nên bắt buộc `reason`. `refund_type` cố định `full_refund_guarantee` ở
 * tầng service (xem docstring `EnrollmentService.refundEnrollment`), KHÔNG
 * nhận từ client — không thêm field đó vào body.
 * `requested_by`/`approved_by` đều lấy từ actor (`finance_admin` thực hiện
 * hành động này đồng thời là người duyệt, route không có workflow 2 bước).
 */
export const refundEnrollmentBodySchema = z
  .object({
    reason: z.string().trim().min(1).max(500),
  })
  .strict();

export type RefundEnrollmentBody = z.infer<typeof refundEnrollmentBodySchema>;
