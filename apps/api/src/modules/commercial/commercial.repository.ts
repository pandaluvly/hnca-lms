import { Injectable } from "@nestjs/common";
import { PrismaService } from "../../common/database/prisma.service";
import type { RepositoryContext } from "../../common/database/base.repository";
import type {
  ActiveAllocationRecord,
  LockedOrderRecord,
  TuitionCreditAccountRecord,
} from "./commercial.types";

/**
 * Physical writer của `dang_ky.refunds`, `refund_items`,
 * `tuition_credit_accounts`, `tuition_credit_transactions`, và (chỉ cột
 * `status`, theo Multi-Writer Column Boundary cross-core v3.3 §2.2) `orders`
 * là `hnca-api`, logical consumer `CommercialModule` (§4 Ownership Matrix,
 * §12). `payment_allocations` là Worker-only WRITE nhưng `CommercialModule
 * (Read)` là logical consumer đọc — repo này chỉ đọc bảng đó, không bao giờ
 * ghi. Field allowlist tường minh mọi query — không `SELECT *`.
 *
 * Method nhận `ctx: RepositoryContext = {}` optional cùng pattern
 * `CohortsRepository`/`UsersRepository` (B7/B8) — nhưng trong thực tế mọi
 * caller (`CommercialService`) LUÔN truyền `{ tx }`, vì §3.2 bắt buộc lời
 * gọi liên module qua Exported Application Facade phải chạy chung transaction
 * với `EnrollmentService`. Ràng buộc "bắt buộc có tx" được enforce ở tầng
 * `CommercialService` (method public nhận `tx` không optional, cùng lý do
 * `OutboxWriterService.emit` không optional) — không enforce ở Repository để
 * giữ nhất quán field-signature giữa các Repository trong codebase.
 *
 * `orders` và `tuition_credit_accounts` nằm trong "Raw SQL Boundary
 * Required" (§4) cho use case này — §18 Row-Lock Matrix đóng băng
 * `SELECT ... FOR UPDATE` cho cả hai bảng ở Enrollment Refund / Enrollment
 * Defer. Prisma `updateMany` không diễn tả được lock-rồi-đọc-nhiều-trường
 * cần thiết ở đây (khác CAS đơn giản kiểu boolean status của B7/B8) — dùng
 * `$queryRaw` với `FOR UPDATE`, cùng pattern `IdempotencyRepository`.
 */
@Injectable()
export class CommercialRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Lock `dang_ky.orders` row — §18 Row-Lock Matrix (Enrollment Refund). */
  async lockOrderForUpdate(
    orderId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<LockedOrderRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<
      Array<{
        id: bigint;
        status: string;
        final_amount: LockedOrderRecord["finalAmount"];
        user_id: bigint | null;
      }>
    >`
      SELECT id, status, final_amount, user_id
      FROM dang_ky.orders
      WHERE id = ${orderId}
      FOR UPDATE
    `;
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      status: row.status,
      finalAmount: row.final_amount,
      userId: row.user_id,
    };
  }

  /**
   * INV-009 (Anti-Abuse Full Refund): mỗi `user_id` chỉ được áp dụng
   * `full_refund_guarantee` tối đa 1 lần cho cùng 1 `Course`. Join
   * `refunds -> orders -> cohorts` — cả `orders` (persistence surface của
   * chính module này) lẫn `cohorts` (Read-only Dependency §12) đều hợp lệ
   * để query trong `CommercialModule`.
   */
  async hasCompletedFullRefundForUserCourse(
    userId: bigint,
    courseId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<boolean> {
    const client = ctx.tx ?? this.prisma;
    const existing = await client.refund.findFirst({
      where: {
        refundType: "full_refund_guarantee",
        status: "completed",
        order: { userId, cohort: { courseId } },
      },
      select: { id: true },
    });
    return existing !== null;
  }

  /** `payment_allocations` đang `active` của order — nguồn duy nhất để dựng `refund_items` (INV-008: refund gắn với `payments` gốc qua allocation, không tự bịa số tiền). */
  async findActiveAllocationsForOrder(
    orderId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<ActiveAllocationRecord[]> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.paymentAllocation.findMany({
      where: { orderId, status: "active" },
      select: { paymentId: true, allocatedAmount: true },
    });
    return rows.map((r) => ({
      paymentId: r.paymentId,
      allocatedAmount: r.allocatedAmount,
    }));
  }

  /**
   * INSERT `refunds`. `status = 'completed'` ngay lập tức (không qua
   * `pending`) — route này là hành động admin đồng bộ, không có workflow
   * duyệt nhiều bước nào được `§14` đặc tả. `uq_refund_one_completed_per_order`
   * là backstop CAS cuối cùng chống double-refund race — caller
   * (`CommercialService`) bắt `P2002` và map sang `ALREADY_REFUNDED`.
   */
  async createRefund(
    input: {
      orderId: bigint;
      totalAmount: LockedOrderRecord["finalAmount"];
      reason: string;
      requestedBy: bigint;
      approvedBy: bigint;
    },
    ctx: RepositoryContext = {},
  ): Promise<{ id: bigint }> {
    const client = ctx.tx ?? this.prisma;
    return client.refund.create({
      data: {
        orderId: input.orderId,
        refundType: "full_refund_guarantee",
        executionMode: "manual",
        totalAmount: input.totalAmount,
        reason: input.reason,
        requestedBy: input.requestedBy,
        approvedBy: input.approvedBy,
        status: "completed",
        processedAt: new Date(),
      },
      select: { id: true },
    });
  }

  /** INSERT `refund_items` — 1 dòng / active allocation, `amount = allocatedAmount` (khớp FK `payment_id`, đúng ngữ nghĩa INV-008). */
  async createRefundItems(
    refundId: bigint,
    items: ActiveAllocationRecord[],
    ctx: RepositoryContext = {},
  ): Promise<void> {
    if (items.length === 0) return;
    const client = ctx.tx ?? this.prisma;
    await client.refundItem.createMany({
      data: items.map((item) => ({
        refundId,
        paymentId: item.paymentId,
        amount: item.allocatedAmount,
        status: "completed",
        processedAt: new Date(),
      })),
    });
  }

  /** CAS `UPDATE orders SET status='refunded' WHERE status='paid'` — §18 Row-Lock Matrix. */
  async updateOrderStatusRefundedCas(
    orderId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    const result = await client.order.updateMany({
      where: { id: orderId, status: "paid" },
      data: { status: "refunded", updatedAt: new Date() },
    });
    return result.count;
  }

  /**
   * Lock (hoặc tạo mới nếu chưa tồn tại) `tuition_credit_accounts` row của
   * user — §18 Row-Lock Matrix đóng băng `SELECT FOR UPDATE` bảng này cho
   * Enrollment Defer. Không phải mọi user đều có sẵn account (bảng không có
   * bước tạo hàng loạt nào được spec) — INSERT-nếu-thiếu rồi trả về, INSERT
   * tự giữ row lock trong cùng transaction nên không cần `FOR UPDATE` thêm
   * lần nữa sau khi vừa tạo.
   */
  async findOrCreateTuitionCreditAccountForUpdate(
    userId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<TuitionCreditAccountRecord> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<
      Array<{
        id: bigint;
        balance_amount: TuitionCreditAccountRecord["balanceAmount"];
      }>
    >`
      SELECT id, balance_amount
      FROM dang_ky.tuition_credit_accounts
      WHERE user_id = ${userId}
      FOR UPDATE
    `;
    const row = rows[0];
    if (row) {
      return { id: row.id, balanceAmount: row.balance_amount };
    }
    const created = await client.tuitionCreditAccount.create({
      data: { userId, balanceAmount: 0 },
      select: { id: true, balanceAmount: true },
    });
    return created;
  }

  /** INSERT `tuition_credit_transactions` — append-only ledger (INV-012), `transaction_type='grant_deferral'`. */
  async createTuitionCreditTransaction(
    input: {
      accountId: bigint;
      amount: TuitionCreditAccountRecord["balanceAmount"];
      sourceOrderId: bigint | null;
      reason: string;
    },
    ctx: RepositoryContext = {},
  ): Promise<{ id: bigint }> {
    const client = ctx.tx ?? this.prisma;
    return client.tuitionCreditTransaction.create({
      data: {
        accountId: input.accountId,
        transactionType: "grant_deferral",
        amount: input.amount,
        orderId: input.sourceOrderId,
        reason: input.reason,
      },
      select: { id: true },
    });
  }

  /**
   * `balance_amount` là materialized cache của ledger (INV-012) — PHẢI update
   * cùng transaction với INSERT transaction ở trên. Dùng `{ increment }` để
   * Postgres tự cộng nguyên tử dưới row lock đã giữ ở
   * `findOrCreateTuitionCreditAccountForUpdate`, không tự cộng ở tầng app.
   */
  async incrementTuitionCreditBalance(
    accountId: bigint,
    amount: TuitionCreditAccountRecord["balanceAmount"],
    ctx: RepositoryContext = {},
  ): Promise<TuitionCreditAccountRecord> {
    const client = ctx.tx ?? this.prisma;
    const updated = await client.tuitionCreditAccount.update({
      where: { id: accountId },
      data: { balanceAmount: { increment: amount } },
      select: { id: true, balanceAmount: true },
    });
    return updated;
  }
}
