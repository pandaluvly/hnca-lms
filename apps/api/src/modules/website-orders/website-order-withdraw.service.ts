import { Injectable, Logger } from "@nestjs/common";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuditWriterService } from "../audit/audit-writer.service";
import { EnrollmentRepository } from "../enrollment/enrollment.repository";
import type { WebsiteOrderWithdrawReason } from "./dto/website-order-withdraw.dto";
import { WebsiteOrdersRepository } from "./website-orders.repository";

export type WebsiteOrderWithdrawOutcome = "withdrawn" | "already_withdrawn";

/**
 * Withdraws the enrollment of a free (0đ) website order at the partner's request
 * (`.ai/GUI-WEBSITE-dau-noi-don-da-thanh-toan.md` §7), in ONE transaction:
 *
 *  1. Lock the inbox row of `ma_don_hang`. None ⇒ `404 WEBSITE_ORDER_NOT_FOUND`.
 *  2. The order must be free: `payload.so_tien_da_thanh_toan = 0` and, when an order row exists,
 *     `final_amount = 0`. Otherwise ⇒ `409 WEBSITE_ORDER_PAID`.
 *  3. Only a `processed` row has an enrollment to withdraw; `needs_review`/`resolved` rows are left to
 *     staff ⇒ `409 WEBSITE_ORDER_NOT_WITHDRAWABLE`.
 *  4. Lock the enrollment of the order. `withdrawn` ⇒ the same success answer (idempotent).
 *     `active`/`suspended` with no learning activity ⇒ `withdrawn`, the seat is free again (seats
 *     count only `active`/`suspended`/`pending`). With activity ⇒ `409 WEBSITE_ORDER_IN_USE`. Any
 *     other status ⇒ `409 WEBSITE_ORDER_NOT_WITHDRAWABLE`.
 *
 * Writes the audit row (`kenh = 'website'`, no actor) and nothing else: no `enrollment.withdrawn`
 * event, so the student gets no withdrawal email; the worker cancels the Zoom registrants from the
 * enrollment status. The inbox row, the order and the enrollment row are kept.
 */
@Injectable()
export class WebsiteOrderWithdrawService {
  private readonly logger = new Logger(WebsiteOrderWithdrawService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly repo: WebsiteOrdersRepository,
    private readonly enrollmentRepo: EnrollmentRepository,
    private readonly audit: AuditWriterService,
  ) {}

  async withdraw(maDonHang: string, lyDo: WebsiteOrderWithdrawReason): Promise<WebsiteOrderWithdrawOutcome> {
    try {
      const outcome = await this.prisma.$transaction((tx) => this.withdrawInTx(tx, maDonHang, lyDo));
      this.logger.log(`website order withdraw outcome=${outcome} reason=${lyDo}`);
      return outcome;
    } catch (err) {
      if (err instanceof HncaException) this.logger.warn(`website order withdraw rejected code=${err.code}`);
      throw err;
    }
  }

  private async withdrawInTx(
    tx: PrismaTransactionClient,
    maDonHang: string,
    lyDo: WebsiteOrderWithdrawReason,
  ): Promise<WebsiteOrderWithdrawOutcome> {
    const target = await this.repo.lockInboxForWithdraw(tx, maDonHang);
    if (!target) {
      throw new HncaException({ code: "WEBSITE_ORDER_NOT_FOUND", message: "Website order not received." });
    }
    if (target.soTienDaThanhToan !== 0 || target.finalAmountIsZero === false) {
      throw new HncaException({ code: "WEBSITE_ORDER_PAID", message: "Only a free order can be withdrawn." });
    }
    if (target.trangThai !== "processed" || target.orderId === null) {
      throw notWithdrawable("order_not_processed");
    }

    const enrollmentId = await this.repo.findEnrollmentIdByOrderId(tx, target.orderId);
    const enrollment = enrollmentId === null ? null : await this.enrollmentRepo.lockEnrollmentForWithdraw(enrollmentId, { tx });
    if (!enrollment) throw notWithdrawable("enrollment_missing");
    if (enrollment.status === "withdrawn") return "already_withdrawn";
    if (enrollment.status !== "active" && enrollment.status !== "suspended") {
      throw notWithdrawable("enrollment_status");
    }
    if (await this.repo.hasLearningActivity(tx, enrollment.id)) {
      throw new HncaException({ code: "WEBSITE_ORDER_IN_USE", message: "The student already has activity in the class." });
    }

    const updated = await this.enrollmentRepo.withdrawEnrollmentCas(enrollment.id, { tx });
    if (!updated) throw notWithdrawable("enrollment_status");

    await this.audit.write(tx, {
      actorId: null,
      kenh: "website",
      action: "website.enrollment.withdraw",
      resourceType: "enrollment",
      resourceId: enrollment.id,
      beforeState: { status: enrollment.status },
      afterState: { status: "withdrawn" },
      reason: lyDo,
      ipAddress: null,
      userAgent: null,
    });
    return "withdrawn";
  }
}

function notWithdrawable(ly_do: "order_not_processed" | "enrollment_missing" | "enrollment_status"): HncaException {
  return new HncaException({
    code: "WEBSITE_ORDER_NOT_WITHDRAWABLE",
    message: "This order has no enrollment that can be withdrawn here.",
    details: { ly_do },
  });
}
