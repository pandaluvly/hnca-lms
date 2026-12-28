import { Injectable, Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuditWriterService } from "../audit/audit-writer.service";
import type { AuditContext } from "../audit/audit.types";
import { toFieldErrors, websiteOrderBodySchema } from "./dto/website-order.dto";
import type { WebsiteOrderListFilter } from "./dto/website-orders-admin.dto";
import { WebsiteOrdersService } from "./website-orders.service";
import type { WebsiteOrderInboxStatus, WebsiteOrderReviewReason } from "./website-orders.types";

export interface WebsiteOrderListItem {
  id: string;
  ma_don_hang: string;
  ma_lop: string | null;
  ho_ten: string | null;
  email: string | null;
  sdt: string | null;
  so_tien_da_thanh_toan: number | null;
  trang_thai: WebsiteOrderInboxStatus;
  ly_do_review: WebsiteOrderReviewReason | null;
  received_at: string;
  processed_at: string | null;
  resolved_at: string | null;
  staff_notified_at: string | null;
}

export interface WebsiteOrderDetail extends WebsiteOrderListItem {
  payload: Prisma.JsonValue;
  order_id: string | null;
  ghi_chu_xu_ly: string | null;
  resolved_by: { id: string; ho_ten: string } | null;
}

export interface WebsiteOrderCommandResult {
  id: string;
  ma_don_hang: string;
  trang_thai: WebsiteOrderInboxStatus;
  ly_do_review: WebsiteOrderReviewReason | null;
  order_id: string | null;
}

const LIST_SELECT = {
  id: true,
  maDonHang: true,
  payload: true,
  trangThai: true,
  lyDoReview: true,
  orderId: true,
  receivedAt: true,
  processedAt: true,
  resolvedAt: true,
  resolvedBy: true,
  staffNotifiedAt: true,
  ghiChuXuLy: true,
} satisfies Prisma.WebsiteOrderInboxSelect;

type InboxRow = Prisma.WebsiteOrderInboxGetPayload<{ select: typeof LIST_SELECT }>;

interface LockedInboxRow {
  id: bigint;
  ma_don_hang: string;
  trang_thai: WebsiteOrderInboxStatus;
  ly_do_review: WebsiteOrderReviewReason | null;
  payload: Prisma.JsonValue;
}

interface PrismaRawError {
  code?: unknown;
  meta?: { code?: unknown };
}

/** `55P03` lock_not_available: the `lock_timeout` set in `lockNeedsReview` expired. */
function isLockTimeout(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { code, meta } = error as PrismaRawError;
  return code === "P2010" && meta?.code === "55P03";
}

function payloadField(payload: Prisma.JsonValue, key: string): Prisma.JsonValue | undefined {
  return payload !== null && typeof payload === "object" && !Array.isArray(payload) ? payload[key] : undefined;
}

function payloadString(payload: Prisma.JsonValue, key: string): string | null {
  const value = payloadField(payload, key);
  return typeof value === "string" ? value.trim() : null;
}

function payloadNumber(payload: Prisma.JsonValue, key: string): number | null {
  const value = payloadField(payload, key);
  return typeof value === "number" ? value : null;
}

/** `da_xu_ly` = handled: processed (on receipt or by `xu-ly-lai`) or resolved by staff. */
function listStatusWhere(filter: WebsiteOrderListFilter): Prisma.WebsiteOrderInboxWhereInput {
  if (filter === "all") return {};
  if (filter === "da_xu_ly") return { trangThai: { in: ["processed", "resolved"] } };
  return { trangThai: filter };
}

function toListItem(row: InboxRow): WebsiteOrderListItem {
  return {
    id: row.id.toString(),
    ma_don_hang: row.maDonHang,
    ma_lop: payloadString(row.payload, "ma_lop"),
    ho_ten: payloadString(row.payload, "ho_ten"),
    email: payloadString(row.payload, "email"),
    sdt: payloadString(row.payload, "sdt"),
    so_tien_da_thanh_toan: payloadNumber(row.payload, "so_tien_da_thanh_toan"),
    trang_thai: row.trangThai as WebsiteOrderInboxStatus,
    ly_do_review: row.lyDoReview as WebsiteOrderReviewReason | null,
    received_at: row.receivedAt.toISOString(),
    processed_at: row.processedAt?.toISOString() ?? null,
    resolved_at: row.resolvedAt?.toISOString() ?? null,
    staff_notified_at: row.staffNotifiedAt?.toISOString() ?? null,
  };
}

/**
 * Staff console for website orders (`.ai/DR-website-orders-needs-review.md` §3). Both commands lock the
 * inbox row first, accept only `needs_review` (else 409) and write `audit_logs` in the same transaction.
 * A row lock held longer than 2 s (the alert loop holds it while sending) answers 409
 * `CONCURRENT_REQUEST_IN_PROGRESS`.
 * Logs carry enums only.
 */
@Injectable()
export class WebsiteOrdersAdminService {
  private readonly logger = new Logger(WebsiteOrdersAdminService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly websiteOrders: WebsiteOrdersService,
    private readonly audit: AuditWriterService,
  ) {}

  /** Newest first (descending id = receipt order); `cursor` is the last id of the previous page. */
  async list(
    filter: WebsiteOrderListFilter,
    limit: number,
    cursor: bigint | null,
  ): Promise<{ rows: WebsiteOrderListItem[]; nextCursor: bigint | null }> {
    const rows = await this.prisma.websiteOrderInbox.findMany({
      where: {
        ...listStatusWhere(filter),
        ...(cursor === null ? {} : { id: { lt: cursor } }),
      },
      orderBy: { id: "desc" },
      take: limit + 1,
      select: LIST_SELECT,
    });
    const page = rows.slice(0, limit);
    return {
      rows: page.map(toListItem),
      nextCursor: rows.length > limit ? page.at(-1)?.id ?? null : null,
    };
  }

  async countNeedsReview(): Promise<number> {
    return this.prisma.websiteOrderInbox.count({ where: { trangThai: "needs_review" } });
  }

  async detail(id: bigint): Promise<WebsiteOrderDetail> {
    const row = await this.prisma.websiteOrderInbox.findUnique({ where: { id }, select: LIST_SELECT });
    if (!row) throw new HncaException({ code: "NOT_FOUND", message: "Website order not found." });
    const resolver = row.resolvedBy === null
      ? null
      : await this.prisma.nguoiDung.findUnique({ where: { id: row.resolvedBy }, select: { id: true, hoTen: true } });
    return {
      ...toListItem(row),
      payload: row.payload,
      order_id: row.orderId?.toString() ?? null,
      ghi_chu_xu_ly: row.ghiChuXuLy,
      resolved_by: resolver ? { id: resolver.id.toString(), ho_ten: resolver.hoTen } : null,
    };
  }

  /**
   * `xu-ly-lai`: re-runs `WebsiteOrdersService.processInbox` on the stored payload. Processed ⇒ order,
   * enrollment and `enrollment.created`; still conflicting ⇒ stays `needs_review` with the new reason and
   * `staff_notified_at` reset, so staff are alerted again.
   */
  async reprocess(id: bigint, ctx: AuditContext, correlationId?: string): Promise<WebsiteOrderCommandResult> {
    const result = await this.prisma.$transaction(async (tx) => {
      const row = await this.lockNeedsReview(tx, id);
      const parsed = websiteOrderBodySchema.safeParse(row.payload);
      if (!parsed.success) {
        throw new HncaException({
          code: "UNPROCESSABLE_ENTITY",
          message: "Stored website order payload no longer passes validation.",
          details: { fields: toFieldErrors(parsed.error) },
        });
      }
      const processed = await this.websiteOrders.processInbox(tx, id, parsed.data, correlationId);
      await this.audit.write(tx, {
        actorId: ctx.actorId,
        kenh: ctx.kenh,
        action: "web.website_order.reprocess",
        resourceType: "website_order",
        resourceId: id,
        beforeState: { trang_thai: row.trang_thai, ly_do_review: row.ly_do_review },
        afterState: {
          trang_thai: processed.trangThai,
          ly_do_review: processed.lyDoReview,
          order_id: processed.orderId?.toString() ?? null,
        },
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
      });
      return {
        id: id.toString(),
        ma_don_hang: row.ma_don_hang,
        trang_thai: processed.trangThai,
        ly_do_review: processed.lyDoReview,
        order_id: processed.orderId?.toString() ?? null,
      };
    });
    this.logger.log(
      `website order admin action=reprocess status=${result.trang_thai}` +
        (result.ly_do_review ? ` reason=${result.ly_do_review}` : ""),
    );
    return result;
  }

  /** `da-xu-ly`: staff handled the order outside the system; no enrollment is created. */
  async resolve(id: bigint, note: string, ctx: AuditContext): Promise<WebsiteOrderCommandResult> {
    if (ctx.actorId === null) {
      throw new HncaException({ code: "UNAUTHORIZED", message: "Missing authenticated actor." });
    }
    const actorId = ctx.actorId;
    const result = await this.prisma.$transaction(async (tx) => {
      const row = await this.lockNeedsReview(tx, id);
      await tx.websiteOrderInbox.update({
        where: { id },
        data: { trangThai: "resolved", resolvedAt: new Date(), resolvedBy: actorId, ghiChuXuLy: note },
      });
      await this.audit.write(tx, {
        actorId,
        kenh: ctx.kenh,
        action: "web.website_order.resolve",
        resourceType: "website_order",
        resourceId: id,
        beforeState: { trang_thai: row.trang_thai, ly_do_review: row.ly_do_review },
        afterState: { trang_thai: "resolved", ly_do_review: row.ly_do_review },
        reason: note,
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
      });
      return {
        id: id.toString(),
        ma_don_hang: row.ma_don_hang,
        trang_thai: "resolved" as const,
        ly_do_review: row.ly_do_review,
        order_id: null,
      };
    });
    this.logger.log("website order admin action=resolve status=resolved");
    return result;
  }

  /**
   * Locks the inbox row for the rest of `tx`; 404 when absent, 409 unless it is `needs_review`. Waits at
   * most 2 s (`lock_timeout`) for the lock, then answers 409 `CONCURRENT_REQUEST_IN_PROGRESS`; the
   * timeout is reset to the session default once the lock is held, so later locks in `tx` wait normally.
   */
  private async lockNeedsReview(tx: PrismaTransactionClient, id: bigint): Promise<LockedInboxRow> {
    await tx.$executeRaw`SET LOCAL lock_timeout = '2s'`;
    let rows: LockedInboxRow[];
    try {
      rows = await tx.$queryRaw<LockedInboxRow[]>`
        SELECT id, ma_don_hang, trang_thai, ly_do_review, payload
        FROM dang_ky.website_order_inbox
        WHERE id = ${id}
        FOR UPDATE
      `;
    } catch (err) {
      if (isLockTimeout(err)) {
        this.logger.warn("website order admin lock=busy");
        throw new HncaException({
          code: "CONCURRENT_REQUEST_IN_PROGRESS",
          message: "The website order is being processed; try again shortly.",
        });
      }
      throw err;
    }
    await tx.$executeRaw`SET LOCAL lock_timeout = DEFAULT`;
    const row = rows[0];
    if (!row) throw new HncaException({ code: "NOT_FOUND", message: "Website order not found." });
    if (row.trang_thai !== "needs_review") {
      throw new HncaException({
        code: "INVALID_STATE_TRANSITION",
        message: "Only a needs_review website order can be reprocessed or resolved.",
      });
    }
    return row;
  }
}
