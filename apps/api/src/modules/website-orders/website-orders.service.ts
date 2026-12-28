import { Injectable, Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { sha256Hex } from "../../common/utils/crypto.util";
import { canonicalJson } from "../../common/utils/normalizer.util";
import { EnrollmentRepository } from "../enrollment/enrollment.repository";
import { ENROLLABLE_COHORT_STATUSES } from "../enrollment/enrollment.types";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { UsersService } from "../users/users.service";
import type { WebsiteOrderBody } from "./dto/website-order.dto";
import { WebsiteOrdersRepository } from "./website-orders.repository";
import type { WebsiteOrderOutcome, WebsiteOrderProcessResult, WebsiteOrderReviewReason } from "./website-orders.types";

/** A business conflict: the order is stored as `needs_review` instead of failing the request. */
class WebsiteOrderParked extends Error {
  constructor(readonly reason: WebsiteOrderReviewReason) {
    super(reason);
  }
}

/**
 * Turns a signed, validated paid order from the partner website into a student, a `paid` order and an
 * `active` enrollment (`.ai/DR-website-paid-orders.md` §3, §6–§8), in ONE transaction:
 *
 *  1. Insert the inbox row keyed by `ma_don_hang`. If the key exists, compare the canonical payload
 *     hash: equal ⇒ return the stored outcome; different ⇒ 409. Nothing else is written.
 *  2. `processInbox`: `SAVEPOINT`, then the same order of operations as
 *     `EnrollmentService.createEnrollment`: lock the cohort row, check its status, count seats, provision
 *     the student, then insert order + enrollment and emit `enrollment.created`.
 *  3. A business conflict rolls back to the savepoint — so no user, role, order, enrollment or event
 *     survives — and marks the inbox row `needs_review` with an enum reason.
 *
 * Any other error aborts the whole transaction, inbox row included, so the partner's retry is
 * processed from scratch. Staff reprocessing (`WebsiteOrdersAdminService.reprocess`) runs the same
 * `processInbox` on the stored payload.
 */
@Injectable()
export class WebsiteOrdersService {
  private readonly logger = new Logger(WebsiteOrdersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly repo: WebsiteOrdersRepository,
    private readonly enrollmentRepo: EnrollmentRepository,
    private readonly usersService: UsersService,
    private readonly outbox: OutboxWriterService,
  ) {}

  async receive(
    payload: Prisma.InputJsonObject,
    order: WebsiteOrderBody,
    correlationId?: string,
  ): Promise<WebsiteOrderOutcome> {
    const payloadHash = sha256Hex(canonicalJson(payload));
    const maDonHang = order.ma_don_hang;

    const outcome = await this.prisma.$transaction(async (tx): Promise<WebsiteOrderOutcome> => {
      const inboxId = await this.repo.insertInboxIfAbsent(tx, { maDonHang, payload, payloadHash });
      if (inboxId === null) {
        const existing = await this.repo.findInboxByMaDonHang(tx, maDonHang);
        if (!existing) {
          throw new HncaException({
            code: "INTERNAL_SERVER_ERROR",
            message: "Website order inbox row vanished after a key conflict.",
          });
        }
        if (existing.payloadHash !== payloadHash) {
          throw new HncaException({
            code: "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD",
            message: "This ma_don_hang was already received with a different payload.",
          });
        }
        return {
          disposition: "replayed",
          maDonHang,
          // A row staff closed by hand is still "not processed by us" for the partner.
          trangThai: existing.trangThai === "resolved" ? "needs_review" : existing.trangThai,
          lyDoReview: existing.lyDoReview,
        };
      }

      const result = await this.processInbox(tx, inboxId, order, correlationId);
      return {
        disposition: result.trangThai === "processed" ? "created" : "parked",
        maDonHang,
        trangThai: result.trangThai,
        lyDoReview: result.lyDoReview,
      };
    });

    this.logger.log(
      `website order outcome=${outcome.disposition} status=${outcome.trangThai}` +
        (outcome.lyDoReview ? ` reason=${outcome.lyDoReview}` : ""),
    );
    return outcome;
  }

  /**
   * Steps 2–3 above for an inbox row the caller already holds in `tx`: processed (order + enrollment +
   * event) or parked as `needs_review` with nothing else written.
   */
  async processInbox(
    tx: PrismaTransactionClient,
    inboxId: bigint,
    order: WebsiteOrderBody,
    correlationId: string | undefined,
  ): Promise<WebsiteOrderProcessResult> {
    await this.repo.savepointBusinessWrites(tx);
    try {
      const orderId = await this.enroll(tx, order, correlationId);
      await this.repo.markProcessed(tx, inboxId, orderId);
      return { trangThai: "processed", lyDoReview: null, orderId };
    } catch (err) {
      if (!(err instanceof WebsiteOrderParked)) throw err;
      await this.repo.rollbackBusinessWrites(tx);
      await this.repo.markNeedsReview(tx, inboxId, err.reason);
      return { trangThai: "needs_review", lyDoReview: err.reason, orderId: null };
    }
  }

  private async enroll(
    tx: PrismaTransactionClient,
    order: WebsiteOrderBody,
    correlationId: string | undefined,
  ): Promise<bigint> {
    const cohortId = await this.repo.findCohortIdByCode(tx, order.ma_lop);
    if (cohortId === null) throw new WebsiteOrderParked("cohort_not_found");

    // Lock before counting — INV-006, same order as `EnrollmentService.createEnrollment`.
    const cohort = await this.enrollmentRepo.lockCohortForUpdate(cohortId, { tx });
    if (!cohort) throw new WebsiteOrderParked("cohort_not_found");
    if (!ENROLLABLE_COHORT_STATUSES.includes(cohort.status as (typeof ENROLLABLE_COHORT_STATUSES)[number])) {
      throw new WebsiteOrderParked("cohort_not_enrollable");
    }
    const consumed = await this.enrollmentRepo.countConsumedSeats(cohortId, { tx });
    if (consumed + 1 > cohort.capacity) throw new WebsiteOrderParked("cohort_full");

    if (await this.repo.isPhoneTakenForNewUser(tx, order.email, order.sdt)) throw new WebsiteOrderParked("phone_taken");
    let student: Awaited<ReturnType<UsersService["provisionStudent"]>>;
    try {
      student = await this.usersService.provisionStudent(tx, {
        email: order.email,
        hoTen: order.ho_ten,
        sdt: order.sdt,
      });
    } catch (err) {
      // A concurrent insert of the same phone after the check above.
      if (err instanceof HncaException && err.code === "SDT_TAKEN") throw new WebsiteOrderParked("phone_taken");
      throw err;
    }

    const danhXung = order.danh_xung === "anh" || order.danh_xung === "chi" ? order.danh_xung : undefined;
    if (danhXung) await this.repo.setDanhXungIfUnset(tx, student.id, danhXung);

    // Checked under the cohort lock; an enrollment written by a path that skips that lock surfaces as
    // P2002 on the insert below and parks the same way.
    if (await this.repo.hasEnrollment(tx, student.id, cohortId)) throw new WebsiteOrderParked("already_enrolled");

    const discount = order.giam_gia ?? 0;
    const orderId = await this.repo.createPaidOrder(tx, {
      orderCode: `WEB-${order.ma_don_hang}`,
      cohortId,
      userId: student.id,
      customerName: order.ho_ten,
      customerEmail: order.email,
      customerPhone: order.sdt,
      listPrice: order.gia_niem_yet,
      discountAmount: discount,
      finalAmount: order.so_tien_da_thanh_toan,
      couponCode: order.ma_giam_gia ?? null,
      paidAt: new Date(order.thoi_diem_thanh_toan),
    });

    let enrollment: Awaited<ReturnType<WebsiteOrdersRepository["createActiveEnrollment"]>>;
    try {
      enrollment = await this.repo.createActiveEnrollment(tx, {
        userId: student.id,
        cohortId,
        orderId,
        dongYNhanTin: order.dong_y_nhan_tin ?? false,
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        throw new WebsiteOrderParked("already_enrolled");
      }
      throw err;
    }

    // Same event and payload as the admin path (`EnrollmentService.createEnrollment`); `sdt` is the
    // value stored on the user, which stays unchanged for an existing student.
    await this.outbox.emit(tx, {
      eventType: "enrollment.created",
      aggregateId: enrollment.id,
      payload: {
        enrollment_id: enrollment.id.toString(),
        user_id: enrollment.userId.toString(),
        cohort_id: enrollment.cohortId.toString(),
        status: enrollment.status,
        email: student.email,
        sdt: student.sdt,
      },
      correlationId,
    });

    return orderId;
  }
}
