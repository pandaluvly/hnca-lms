import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { doiTienTo0084 } from "../../common/utils/sdt.util";
import type {
  WebsiteOrderInboxRecord,
  WebsiteOrderInboxStatus,
  WebsiteOrderReviewReason,
  WebsiteOrderWithdrawTarget,
} from "./website-orders.types";

export interface CreatePaidWebsiteOrderInput {
  orderCode: string;
  cohortId: bigint;
  userId: bigint;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  listPrice: number;
  discountAmount: number;
  finalAmount: number;
  couponCode: string | null;
  paidAt: Date;
}

/**
 * Persistence for the website order path. Every method takes the caller's `tx`: the inbox row, the
 * order, the enrollment and the inbox outcome are written in one transaction
 * (`WebsiteOrdersService.receive`).
 */
@Injectable()
export class WebsiteOrdersRepository {
  /**
   * Inserts the inbox row, or returns `null` when `ma_don_hang` already exists. `ON CONFLICT DO
   * NOTHING` waits for a concurrent inserter of the same key to finish instead of raising, so the
   * transaction stays usable and the caller can read the winner's row.
   */
  async insertInboxIfAbsent(
    tx: PrismaTransactionClient,
    input: { maDonHang: string; payload: Prisma.InputJsonObject; payloadHash: string },
  ): Promise<bigint | null> {
    const rows = await tx.$queryRaw<Array<{ id: bigint }>>`
      INSERT INTO dang_ky.website_order_inbox (ma_don_hang, payload, payload_hash, trang_thai)
      VALUES (${input.maDonHang}, ${JSON.stringify(input.payload)}::jsonb, ${input.payloadHash}, 'received')
      ON CONFLICT (ma_don_hang) DO NOTHING
      RETURNING id
    `;
    return rows[0]?.id ?? null;
  }

  async findInboxByMaDonHang(tx: PrismaTransactionClient, maDonHang: string): Promise<WebsiteOrderInboxRecord | null> {
    const row = await tx.websiteOrderInbox.findUnique({
      where: { maDonHang },
      select: { id: true, maDonHang: true, payloadHash: true, trangThai: true, lyDoReview: true },
    });
    return row as WebsiteOrderInboxRecord | null;
  }

  async findCohortIdByCode(tx: PrismaTransactionClient, code: string): Promise<bigint | null> {
    const row = await tx.cohort.findUnique({ where: { code }, select: { id: true } });
    return row?.id ?? null;
  }

  /**
   * True when no user has this email yet AND the phone already belongs to a user — the case where
   * `UsersService.provisionStudent` would hit `uq_nguoi_dung_sdt_chuan_present`. Checked up front
   * because a failed insert is reported through Prisma's `error` log event with the phone in its
   * text. The phone is written as `provisionStudent` writes it (`doiTienTo0084`) and normalised with
   * the generated-column expression of migration 020, as in
   * `ZaloLinkRepository.findStudentCandidatesByPhone`.
   */
  async isPhoneTakenForNewUser(tx: PrismaTransactionClient, email: string, sdt: string): Promise<boolean> {
    const phone = doiTienTo0084(sdt);
    const rows = await tx.$queryRaw<Array<{ taken: boolean }>>`
      SELECT (
        NOT EXISTS (SELECT 1 FROM he_thong.nguoi_dung WHERE lower(trim(email)) = lower(trim(${email})))
        AND EXISTS (
          SELECT 1 FROM he_thong.nguoi_dung
          WHERE sdt_chuan = (
            CASE
              WHEN NULLIF(regexp_replace(${phone}, '[^0-9]', '', 'g'), '') IS NULL THEN NULL
              WHEN regexp_replace(${phone}, '[^0-9]', '', 'g') ~ '^84[0-9]{9}$'
                THEN '0' || substr(regexp_replace(${phone}, '[^0-9]', '', 'g'), 3)
              ELSE regexp_replace(${phone}, '[^0-9]', '', 'g')
            END
          )
        )
      ) AS taken
    `;
    return rows[0]?.taken === true;
  }

  async hasEnrollment(tx: PrismaTransactionClient, userId: bigint, cohortId: bigint): Promise<boolean> {
    const row = await tx.enrollment.findUnique({
      where: { userId_cohortId: { userId, cohortId } },
      select: { id: true },
    });
    return row !== null;
  }

  /** A website order can fill an unset profile honorific, but never replace the student's own choice. */
  async setDanhXungIfUnset(tx: PrismaTransactionClient, userId: bigint, danhXung: "anh" | "chi"): Promise<void> {
    await tx.$executeRaw`
      UPDATE he_thong.nguoi_dung
      SET danh_xung = ${danhXung}
      WHERE id = ${userId}
        AND danh_xung IS NULL
    `;
  }

  async createPaidOrder(tx: PrismaTransactionClient, input: CreatePaidWebsiteOrderInput): Promise<bigint> {
    const row = await tx.order.create({
      data: {
        orderCode: input.orderCode,
        cohortId: input.cohortId,
        userId: input.userId,
        customerName: input.customerName,
        customerEmail: input.customerEmail,
        customerPhone: input.customerPhone,
        listPrice: new Prisma.Decimal(input.listPrice),
        discountAmount: new Prisma.Decimal(input.discountAmount),
        finalAmount: new Prisma.Decimal(input.finalAmount),
        couponCode: input.couponCode,
        status: "paid",
        paidAt: input.paidAt,
      },
      select: { id: true },
    });
    return row.id;
  }

  async createActiveEnrollment(
    tx: PrismaTransactionClient,
    input: { userId: bigint; cohortId: bigint; orderId: bigint; dongYNhanTin: boolean },
  ): Promise<{ id: bigint; userId: bigint; cohortId: bigint; status: string }> {
    return tx.enrollment.create({
      data: {
        userId: input.userId,
        cohortId: input.cohortId,
        orderId: input.orderId,
        status: "active",
        dongYNhanTin: input.dongYNhanTin,
        activatedAt: new Date(),
      },
      select: { id: true, userId: true, cohortId: true, status: true },
    });
  }

  /** Clears `ly_do_review` too: a reprocessed `needs_review` row carries the reason it was parked with. */
  async markProcessed(tx: PrismaTransactionClient, inboxId: bigint, orderId: bigint): Promise<void> {
    await tx.websiteOrderInbox.update({
      where: { id: inboxId },
      data: { trangThai: "processed", lyDoReview: null, orderId, processedAt: new Date() },
    });
  }

  /**
   * Resets `staff_notified_at` and `staff_alert_attempted_at` so the `apps/zalo-bot` alert loop announces
   * the (new) reason ahead of rows whose alert keeps failing.
   */
  async markNeedsReview(tx: PrismaTransactionClient, inboxId: bigint, reason: WebsiteOrderReviewReason): Promise<void> {
    await tx.websiteOrderInbox.update({
      where: { id: inboxId },
      data: { trangThai: "needs_review", lyDoReview: reason, staffNotifiedAt: null, staffAlertAttemptedAt: null },
    });
  }

  /**
   * The inbox row of `ma_don_hang`, locked `FOR UPDATE` so two withdrawals of one order run one after
   * the other. `so_tien_da_thanh_toan` is read from the stored payload (validated as an integer on
   * receipt); `final_amount = 0` is compared in SQL on the order row, when there is one.
   */
  async lockInboxForWithdraw(tx: PrismaTransactionClient, maDonHang: string): Promise<WebsiteOrderWithdrawTarget | null> {
    const rows = await tx.$queryRaw<
      Array<{ trang_thai: string; order_id: bigint | null; so_tien: unknown; final_amount_zero: boolean | null }>
    >`
      SELECT inbox.trang_thai, inbox.order_id, inbox.payload -> 'so_tien_da_thanh_toan' AS so_tien,
        (orders.final_amount = 0) AS final_amount_zero
      FROM dang_ky.website_order_inbox inbox
      LEFT JOIN dang_ky.orders orders ON orders.id = inbox.order_id
      WHERE inbox.ma_don_hang = ${maDonHang}
      FOR UPDATE OF inbox
    `;
    const row = rows[0];
    if (!row) return null;
    return {
      trangThai: row.trang_thai as WebsiteOrderInboxStatus,
      orderId: row.order_id,
      soTienDaThanhToan: typeof row.so_tien === "number" ? row.so_tien : null,
      finalAmountIsZero: row.final_amount_zero,
    };
  }

  async findEnrollmentIdByOrderId(tx: PrismaTransactionClient, orderId: bigint): Promise<bigint | null> {
    const row = await tx.enrollment.findFirst({ where: { orderId }, select: { id: true } });
    return row?.id ?? null;
  }

  /**
   * True when the enrollment left a trace of learning: a submission or draft, lesson or video progress,
   * a Zoom join, a `present`/`late` attendance row (`absent`, `excused`, `unknown` are not activity), a
   * make-up session, or a certificate.
   */
  async hasLearningActivity(tx: PrismaTransactionClient, enrollmentId: bigint): Promise<boolean> {
    const rows = await tx.$queryRaw<Array<{ used: boolean }>>`
      SELECT (
        EXISTS (SELECT 1 FROM lop_hoc.assignment_submissions WHERE enrollment_id = ${enrollmentId})
        OR EXISTS (SELECT 1 FROM lop_hoc.assignment_submission_drafts WHERE enrollment_id = ${enrollmentId})
        OR EXISTS (SELECT 1 FROM lop_hoc.lesson_progress WHERE enrollment_id = ${enrollmentId})
        OR EXISTS (SELECT 1 FROM lop_hoc.video_watch_ranges WHERE enrollment_id = ${enrollmentId})
        OR EXISTS (SELECT 1 FROM lop_hoc.zoom_participant_intervals WHERE enrollment_id = ${enrollmentId})
        OR EXISTS (SELECT 1 FROM lop_hoc.attendance_records WHERE enrollment_id = ${enrollmentId} AND status IN ('present', 'late'))
        OR EXISTS (SELECT 1 FROM lop_hoc.hoc_bu WHERE enrollment_id = ${enrollmentId})
        OR EXISTS (SELECT 1 FROM lop_hoc.chung_nhan WHERE enrollment_id = ${enrollmentId})
      ) AS used
    `;
    return rows[0]?.used === true;
  }

  /**
   * Marks the point after the inbox insert. Rolling back to it discards every business write (user,
   * role, order, enrollment, outbox) and clears a failed statement, while the inbox row survives.
   */
  async savepointBusinessWrites(tx: PrismaTransactionClient): Promise<void> {
    await tx.$executeRaw`SAVEPOINT website_order_business`;
  }

  async rollbackBusinessWrites(tx: PrismaTransactionClient): Promise<void> {
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT website_order_business`;
  }
}
