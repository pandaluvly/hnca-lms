import { Injectable, Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { CommercialRepository } from "./commercial.repository";
import type {
  CreateFullRefundInput,
  CreateFullRefundResult,
  GrantTuitionCreditInput,
  GrantTuitionCreditResult,
} from "./commercial.types";

/**
 * Exported Application Facade của `CommercialModule` (§3.2, §12: `Exported
 * Application Facades = CommercialService`). B9 chỉ dựng 2 method — đúng
 * phần `EnrollmentModule` cần cho `POST /v1/enrollments/:id/refund` và
 * `POST /v1/enrollments/:id/defer` (§14) — KHÔNG phải toàn bộ Phase 4
 * (orders creation, coupons, SePay webhook, payment ledger... vẫn chưa code).
 *
 * Lý do module này tồn tại sớm hơn breakdown B7-B11 gốc: §4 Ownership Matrix
 * + §12 Module Specifications xác nhận `refunds`, `refund_items`, `orders`,
 * `tuition_credit_accounts`, `tuition_credit_transactions` đều thuộc
 * `CommercialModule` — `EnrollmentModule` bị liệt Forbidden Dependency
 * "Cannot write orders or tuition credits directly". §3.2 bắt buộc
 * `EnrollmentModule` gọi qua Exported Application Facade thay vì tự ghi
 * thẳng. Panda duyệt hướng "dựng CommercialModule tối thiểu trước" ở phiên
 * B9 (2026-08-20) thay vì đảo thứ tự Phase hay hoãn B9.
 *
 * Cả hai method dưới đây nhận `tx: PrismaTransactionClient` KHÔNG optional
 * (khác `RepositoryContext` optional ở tầng Repository) — cùng lý do
 * `OutboxWriterService.emit` bắt buộc `tx`: đảm bảo write của
 * `CommercialModule` LUÔN nằm chung transaction với write của
 * `EnrollmentModule` gọi nó (§18 Row-Lock Matrix yêu cầu cả hai atomic cùng
 * một transaction), không thể vô tình gọi ngoài transaction nghiệp vụ.
 */
@Injectable()
export class CommercialService {
  private readonly logger = new Logger(CommercialService.name);

  constructor(private readonly commercialRepo: CommercialRepository) {}

  /**
   * REF-01 (Full Refund Guarantee) — `refund_type` cố định
   * `'full_refund_guarantee'`, không nhận từ client. `§14` precondition:
   * "Order `paid`, chưa refund 100% trước đó (`INV-008`, `INV-009`)".
   * Timing gate "trước khi Buổi 3 bắt đầu" (`REF-01`) là trách nhiệm của
   * caller (`EnrollmentService`) — module này không có Read-only Dependency
   * trên `cohort_sessions`/`lessons` (§12) nên không tự kiểm tra được.
   *
   * `total_amount` tính bằng SUM `payment_allocations` đang `active` của
   * order (không dùng `orders.final_amount`) — đây là số tiền THẬT đã vào
   * ledger, tránh refund vượt quá tiền thực nhận (INV-008/009 tinh thần
   * "refund không vượt quá số tiền đã allocate cho order", db/migrations/004
   * dòng 20).
   */
  async createFullRefund(
    tx: PrismaTransactionClient,
    input: CreateFullRefundInput,
  ): Promise<CreateFullRefundResult> {
    const order = await this.commercialRepo.lockOrderForUpdate(
      input.orderId,
      { tx },
    );
    if (!order) {
      throw new HncaException({
        code: "NOT_FOUND",
        message: "Order not found.",
      });
    }
    if (order.status === "refunded") {
      throw new HncaException({
        code: "ALREADY_REFUNDED",
        message: "Order has already been refunded.",
      });
    }
    if (order.status !== "paid") {
      throw new HncaException({
        code: "NOT_ELIGIBLE_FOR_REFUND",
        message: `Order is "${order.status}", not "paid".`,
      });
    }

    const alreadyUsedPolicy =
      await this.commercialRepo.hasCompletedFullRefundForUserCourse(
        input.userId,
        input.courseId,
        { tx },
      );
    if (alreadyUsedPolicy) {
      throw new HncaException({
        code: "NOT_ELIGIBLE_FOR_REFUND",
        message:
          "Full refund guarantee already used once for this course (INV-009).",
      });
    }

    const allocations = await this.commercialRepo.findActiveAllocationsForOrder(
      input.orderId,
      { tx },
    );
    if (allocations.length === 0) {
      throw new HncaException({
        code: "NOT_ELIGIBLE_FOR_REFUND",
        message:
          "No active payment allocation found for this order — nothing to refund.",
      });
    }
    const totalAmount = allocations.reduce(
      (sum, a) => sum.add(a.allocatedAmount),
      new Prisma.Decimal(0),
    );

    let refund: { id: bigint };
    try {
      refund = await this.commercialRepo.createRefund(
        {
          orderId: input.orderId,
          totalAmount,
          reason: input.reason,
          requestedBy: input.requestedBy,
          approvedBy: input.approvedBy,
        },
        { tx },
      );
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      ) {
        // Race: refund completed khác đã commit `uq_refund_one_completed_per_order`
        // giữa lúc lock order ở trên và INSERT này — backstop CAS cuối cùng.
        this.logger.warn(
          `createFullRefund: unique violation on refunds for orderId=${input.orderId} — concurrent refund.`,
        );
        throw new HncaException({
          code: "ALREADY_REFUNDED",
          message: "A completed refund already exists for this order (race).",
        });
      }
      throw err;
    }

    await this.commercialRepo.createRefundItems(refund.id, allocations, {
      tx,
    });

    const affected = await this.commercialRepo.updateOrderStatusRefundedCas(
      input.orderId,
      { tx },
    );
    if (affected !== 1) {
      // Không thể xảy ra bình thường (order đã bị lock FOR UPDATE từ đầu
      // method) — phòng vệ, không phải nhánh nghiệp vụ thật.
      this.logger.warn(
        `createFullRefund: order status CAS affected 0 rows for orderId=${input.orderId} despite row lock.`,
      );
      throw new HncaException({
        code: "ALREADY_REFUNDED",
        message: "Order state changed concurrently.",
      });
    }

    return { refundId: refund.id, totalAmount };
  }

  /**
   * Nhánh bảo lưu (defer). `amount` do caller cung cấp nguyên văn (xem
   * docstring `GrantTuitionCreditInput` — không có công thức tính trong
   * spec, Panda quyết định để academic_admin tự nhập).
   */
  async grantTuitionCredit(
    tx: PrismaTransactionClient,
    input: GrantTuitionCreditInput,
  ): Promise<GrantTuitionCreditResult> {
    const account =
      await this.commercialRepo.findOrCreateTuitionCreditAccountForUpdate(
        input.userId,
        { tx },
      );

    await this.commercialRepo.createTuitionCreditTransaction(
      {
        accountId: account.id,
        amount: input.amount,
        sourceOrderId: input.sourceOrderId,
        reason: input.reason,
      },
      { tx },
    );

    const updated = await this.commercialRepo.incrementTuitionCreditBalance(
      account.id,
      input.amount,
      { tx },
    );

    return { accountId: account.id, newBalance: updated.balanceAmount };
  }
}
