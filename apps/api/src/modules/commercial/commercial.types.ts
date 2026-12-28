import type { Prisma } from "@prisma/client";

/**
 * `CommercialModule` — B9 chỉ dựng bề mặt TỐI THIỂU cần cho 2 command của
 * `EnrollmentModule` (`POST /v1/enrollments/:id/refund`, `POST
 * /v1/enrollments/:id/defer` — SPEC-api §14). Phase 4 (orders, coupons, SePay
 * webhook, payment ledger read...) chưa được code — xem docstring
 * `CommercialService` để biết lý do module này tồn tại sớm hơn breakdown
 * B7-B11 gốc (Panda duyệt 2026-08-20, phiên B9, do §4 Ownership Matrix +
 * §12 xác nhận `refunds`/`refund_items`/`orders`/`tuition_credit_*` KHÔNG
 * thuộc `EnrollmentModule`).
 */

/** Input cho `CommercialService.createFullRefund` — REF-01 (Full Refund Guarantee). */
export interface CreateFullRefundInput {
  orderId: bigint;
  /** `orders.user_id` — dùng cho INV-009 anti-abuse check, truyền vào thay vì tự đọc lại để tránh round-trip thừa (caller đã có sẵn từ Enrollment context). */
  userId: bigint;
  /** `cohorts.course_id` — INV-009 giới hạn theo Course, không theo Cohort. */
  courseId: bigint;
  reason: string;
  requestedBy: bigint;
  approvedBy: bigint;
}

export interface CreateFullRefundResult {
  refundId: bigint;
  totalAmount: Prisma.Decimal;
}

/** Input cho `CommercialService.grantTuitionCredit` — nhánh bảo lưu (defer). */
export interface GrantTuitionCreditInput {
  userId: bigint;
  /**
   * Số tiền credit cấp — KHÔNG có công thức nào trong SPEC-web/SPEC-api
   * (`CREDIT-01` chỉ minh hoạ bằng số ví dụ, không phải công thức tính từ
   * `payment_allocations`). Panda quyết định (2026-08-20, phiên B9):
   * academic_admin tự nhập số tiền này trong request body — xem
   * `defer-enrollment.dto.ts`. KHÔNG tự suy ra bằng cách sum allocations.
   */
  amount: Prisma.Decimal;
  reason: string;
  /** `tuition_credit_transactions.order_id` — order gốc sinh ra credit này (nullable, để truy vết). */
  sourceOrderId: bigint | null;
}

export interface GrantTuitionCreditResult {
  accountId: bigint;
  newBalance: Prisma.Decimal;
}

export interface ActiveAllocationRecord {
  paymentId: bigint;
  allocatedAmount: Prisma.Decimal;
}

export interface LockedOrderRecord {
  id: bigint;
  status: string;
  finalAmount: Prisma.Decimal;
  userId: bigint | null;
}

export interface TuitionCreditAccountRecord {
  id: bigint;
  balanceAmount: Prisma.Decimal;
}
