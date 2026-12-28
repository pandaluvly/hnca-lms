import { z } from "zod";

/**
 * Body của `POST /v1/enrollments/:id/defer`. `enrollment_deferrals.reason`
 * và `.expires_at` đều NOT NULL trong DB — bắt buộc cả hai.
 *
 * `creditAmount`: KHÔNG có công thức tính trong spec (`CREDIT-01` chỉ minh
 * hoạ bằng số ví dụ). Panda quyết định (2026-08-20, phiên B9):
 * academic_admin tự nhập số tiền credit trong request body thay vì hệ thống
 * tự tính từ `payment_allocations` — linh hoạt cho case-by-case (vd trừ hao
 * theo số buổi đã học) mà không cần agent tự bịa công thức pro-rate.
 * Encode dạng string thập phân (money-as-string, cùng nguyên tắc money
 * serializer §14b.3 áp dụng ngược cho request), parse sang `Prisma.Decimal`
 * ở controller — tránh sai số float của `number` cho tiền.
 */
export const deferEnrollmentBodySchema = z
  .object({
    reason: z.string().trim().min(1).max(500),
    creditAmount: z
      .string()
      .regex(
        /^\d+(\.\d{1,2})?$/,
        "creditAmount must be a positive decimal string with up to 2 decimal places",
      )
      .refine((v) => Number(v) > 0, "creditAmount must be > 0"),
    expiresAt: z.string().datetime({ offset: true }),
  })
  .strict();

export type DeferEnrollmentBody = z.infer<typeof deferEnrollmentBodySchema>;
