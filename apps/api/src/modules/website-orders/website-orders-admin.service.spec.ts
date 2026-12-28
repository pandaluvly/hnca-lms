import type { PrismaService } from "../../common/database/prisma.service";
import type { AuditWriterService } from "../audit/audit-writer.service";
import type { AuditContext } from "../audit/audit.types";
import { WebsiteOrdersAdminService } from "./website-orders-admin.service";
import type { WebsiteOrdersService } from "./website-orders.service";

/**
 * Both commands must write `audit_logs` through the transaction client of the command itself — an
 * audit row written on another connection survives a rollback of the state change it describes.
 */
describe("WebsiteOrdersAdminService audit writes", () => {
  const ctx: AuditContext = { actorId: 7n, kenh: "web", ipAddress: null, userAgent: null };
  const payload = {
    ma_don_hang: "A1",
    ma_lop: "K01",
    trang_thai: "da_thanh_toan",
    gia_niem_yet: 100,
    so_tien_da_thanh_toan: 100,
    phuong_thuc_thanh_toan: "chuyen_khoan",
    thoi_diem_thanh_toan: "2026-10-02T10:00:00+07:00",
    ho_ten: "A",
    email: "a@gmail.com",
    sdt: "0900000000",
    dong_y_xu_ly_du_lieu: true,
  };

  function build() {
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(0),
      $queryRaw: jest.fn().mockResolvedValue([
        { id: 1n, ma_don_hang: "A1", trang_thai: "needs_review", ly_do_review: "cohort_full", payload },
      ]),
      websiteOrderInbox: { update: jest.fn().mockResolvedValue({}) },
    };
    const prisma = { $transaction: jest.fn((fn: (client: typeof tx) => Promise<unknown>) => fn(tx)) };
    const audit = { write: jest.fn().mockResolvedValue(undefined) };
    const websiteOrders = {
      processInbox: jest.fn().mockResolvedValue({ trangThai: "processed", lyDoReview: null, orderId: 9n }),
    };
    const service = new WebsiteOrdersAdminService(
      prisma as unknown as PrismaService,
      websiteOrders as unknown as WebsiteOrdersService,
      audit as unknown as AuditWriterService,
    );
    return { tx, audit, websiteOrders, service };
  }

  it("reprocess runs processInbox and the audit write on the same transaction client", async () => {
    const { tx, audit, websiteOrders, service } = build();
    await service.reprocess(1n, ctx);
    expect(websiteOrders.processInbox.mock.calls[0]?.[0]).toBe(tx);
    expect(audit.write).toHaveBeenCalledTimes(1);
    expect(audit.write.mock.calls[0]?.[0]).toBe(tx);
  });

  it("resolve updates the row and writes the audit on the same transaction client", async () => {
    const { tx, audit, service } = build();
    await service.resolve(1n, "Đã gọi khách", ctx);
    expect(tx.websiteOrderInbox.update).toHaveBeenCalledTimes(1);
    expect(audit.write).toHaveBeenCalledTimes(1);
    expect(audit.write.mock.calls[0]?.[0]).toBe(tx);
    expect(audit.write.mock.calls[0]?.[1]).toMatchObject({ action: "web.website_order.resolve", reason: "Đã gọi khách" });
  });
});
