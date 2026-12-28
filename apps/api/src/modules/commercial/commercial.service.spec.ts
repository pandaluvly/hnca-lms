import { Prisma } from "@prisma/client";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import type { CommercialRepository } from "./commercial.repository";
import { CommercialService } from "./commercial.service";
import type { LockedOrderRecord } from "./commercial.types";

/**
 * Khác `CohortsService`/`CurriculumService` spec (B7/B8), `CommercialService`
 * KHÔNG tự mở `prisma.$transaction` — `tx` do caller (`EnrollmentService`)
 * truyền vào (§3.2 Exported Application Facade, xem docstring
 * `CommercialService`). Test chỉ cần một object đánh dấu `tx` giả, không cần
 * mock `$transaction`.
 */
const FAKE_TX = { marker: "fake-tx" } as unknown as PrismaTransactionClient;

function makeRepo(
  overrides: Partial<Record<keyof CommercialRepository, jest.Mock>> = {},
): CommercialRepository {
  return {
    lockOrderForUpdate: jest.fn(),
    hasCompletedFullRefundForUserCourse: jest.fn().mockResolvedValue(false),
    findActiveAllocationsForOrder: jest.fn().mockResolvedValue([]),
    createRefund: jest.fn(),
    createRefundItems: jest.fn(),
    updateOrderStatusRefundedCas: jest.fn().mockResolvedValue(1),
    findOrCreateTuitionCreditAccountForUpdate: jest.fn(),
    createTuitionCreditTransaction: jest.fn(),
    incrementTuitionCreditBalance: jest.fn(),
    ...overrides,
  } as unknown as CommercialRepository;
}

const PAID_ORDER: LockedOrderRecord = {
  id: 1n,
  status: "paid",
  finalAmount: new Prisma.Decimal("3000000.00"),
  userId: 42n,
};

describe("CommercialService.createFullRefund", () => {
  const BASE_INPUT = {
    orderId: 1n,
    userId: 42n,
    courseId: 7n,
    reason: "REF-01 trước Buổi 3",
    requestedBy: 99n,
    approvedBy: 99n,
  };

  it("order paid + chưa dùng policy + có allocation -> tạo refund + refund_items, cập nhật order, trả totalAmount = SUM(allocations)", async () => {
    const repo = makeRepo({
      lockOrderForUpdate: jest.fn().mockResolvedValue(PAID_ORDER),
      findActiveAllocationsForOrder: jest.fn().mockResolvedValue([
        { paymentId: 501n, allocatedAmount: new Prisma.Decimal("2000000.00") },
        { paymentId: 502n, allocatedAmount: new Prisma.Decimal("1000000.00") },
      ]),
      createRefund: jest.fn().mockResolvedValue({ id: 900n }),
    });
    const service = new CommercialService(repo);

    const result = await service.createFullRefund(FAKE_TX, BASE_INPUT);

    expect(result.refundId).toBe(900n);
    expect(result.totalAmount.toString()).toBe("3000000");
    expect(repo.createRefund).toHaveBeenCalledWith(
      expect.objectContaining({
        orderId: 1n,
        reason: BASE_INPUT.reason,
        requestedBy: 99n,
        approvedBy: 99n,
      }),
      { tx: FAKE_TX },
    );
    expect(repo.createRefundItems).toHaveBeenCalledWith(
      900n,
      expect.arrayContaining([
        expect.objectContaining({ paymentId: 501n }),
        expect.objectContaining({ paymentId: 502n }),
      ]),
      { tx: FAKE_TX },
    );
    expect(repo.updateOrderStatusRefundedCas).toHaveBeenCalledWith(1n, {
      tx: FAKE_TX,
    });
  });

  it("order không tồn tại -> NOT_FOUND", async () => {
    const repo = makeRepo({ lockOrderForUpdate: jest.fn().mockResolvedValue(null) });
    const service = new CommercialService(repo);

    await expect(
      service.createFullRefund(FAKE_TX, BASE_INPUT),
    ).rejects.toMatchObject({ code: "NOT_FOUND" } as Partial<HncaException>);
  });

  it("order đã refunded -> ALREADY_REFUNDED, không đụng INV-009/allocation/insert", async () => {
    const repo = makeRepo({
      lockOrderForUpdate: jest
        .fn()
        .mockResolvedValue({ ...PAID_ORDER, status: "refunded" }),
    });
    const service = new CommercialService(repo);

    await expect(
      service.createFullRefund(FAKE_TX, BASE_INPUT),
    ).rejects.toMatchObject({
      code: "ALREADY_REFUNDED",
    } as Partial<HncaException>);
    expect(repo.hasCompletedFullRefundForUserCourse).not.toHaveBeenCalled();
    expect(repo.createRefund).not.toHaveBeenCalled();
  });

  it("order chưa paid (vd pending_payment) -> NOT_ELIGIBLE_FOR_REFUND", async () => {
    const repo = makeRepo({
      lockOrderForUpdate: jest
        .fn()
        .mockResolvedValue({ ...PAID_ORDER, status: "pending_payment" }),
    });
    const service = new CommercialService(repo);

    await expect(
      service.createFullRefund(FAKE_TX, BASE_INPUT),
    ).rejects.toMatchObject({
      code: "NOT_ELIGIBLE_FOR_REFUND",
    } as Partial<HncaException>);
  });

  it("INV-009: đã dùng full_refund_guarantee cho course này -> NOT_ELIGIBLE_FOR_REFUND, không insert", async () => {
    const repo = makeRepo({
      lockOrderForUpdate: jest.fn().mockResolvedValue(PAID_ORDER),
      hasCompletedFullRefundForUserCourse: jest.fn().mockResolvedValue(true),
    });
    const service = new CommercialService(repo);

    await expect(
      service.createFullRefund(FAKE_TX, BASE_INPUT),
    ).rejects.toMatchObject({
      code: "NOT_ELIGIBLE_FOR_REFUND",
    } as Partial<HncaException>);
    expect(repo.createRefund).not.toHaveBeenCalled();
  });

  it("không có active allocation nào -> NOT_ELIGIBLE_FOR_REFUND (không có gì để hoàn)", async () => {
    const repo = makeRepo({
      lockOrderForUpdate: jest.fn().mockResolvedValue(PAID_ORDER),
      findActiveAllocationsForOrder: jest.fn().mockResolvedValue([]),
    });
    const service = new CommercialService(repo);

    await expect(
      service.createFullRefund(FAKE_TX, BASE_INPUT),
    ).rejects.toMatchObject({
      code: "NOT_ELIGIBLE_FOR_REFUND",
    } as Partial<HncaException>);
    expect(repo.createRefund).not.toHaveBeenCalled();
  });

  it("race: unique violation (P2002) khi INSERT refunds -> ALREADY_REFUNDED", async () => {
    const p2002 = new Prisma.PrismaClientKnownRequestError("unique violation", {
      code: "P2002",
      clientVersion: "6.19.3",
    });
    const repo = makeRepo({
      lockOrderForUpdate: jest.fn().mockResolvedValue(PAID_ORDER),
      findActiveAllocationsForOrder: jest
        .fn()
        .mockResolvedValue([
          { paymentId: 501n, allocatedAmount: new Prisma.Decimal("100.00") },
        ]),
      createRefund: jest.fn().mockRejectedValue(p2002),
    });
    const service = new CommercialService(repo);

    await expect(
      service.createFullRefund(FAKE_TX, BASE_INPUT),
    ).rejects.toMatchObject({
      code: "ALREADY_REFUNDED",
    } as Partial<HncaException>);
    expect(repo.createRefundItems).not.toHaveBeenCalled();
  });

  it("race: order status CAS affected 0 dù đã lock FOR UPDATE -> ALREADY_REFUNDED (phòng vệ)", async () => {
    const repo = makeRepo({
      lockOrderForUpdate: jest.fn().mockResolvedValue(PAID_ORDER),
      findActiveAllocationsForOrder: jest
        .fn()
        .mockResolvedValue([
          { paymentId: 501n, allocatedAmount: new Prisma.Decimal("100.00") },
        ]),
      createRefund: jest.fn().mockResolvedValue({ id: 900n }),
      updateOrderStatusRefundedCas: jest.fn().mockResolvedValue(0),
    });
    const service = new CommercialService(repo);

    await expect(
      service.createFullRefund(FAKE_TX, BASE_INPUT),
    ).rejects.toMatchObject({
      code: "ALREADY_REFUNDED",
    } as Partial<HncaException>);
  });
});

describe("CommercialService.grantTuitionCredit", () => {
  it("account đã tồn tại -> insert transaction + increment balance, trả newBalance", async () => {
    const repo = makeRepo({
      findOrCreateTuitionCreditAccountForUpdate: jest
        .fn()
        .mockResolvedValue({ id: 10n, balanceAmount: new Prisma.Decimal("0") }),
      createTuitionCreditTransaction: jest.fn().mockResolvedValue({ id: 55n }),
      incrementTuitionCreditBalance: jest
        .fn()
        .mockResolvedValue({ id: 10n, balanceAmount: new Prisma.Decimal("3000000.00") }),
    });
    const service = new CommercialService(repo);

    const result = await service.grantTuitionCredit(FAKE_TX, {
      userId: 42n,
      amount: new Prisma.Decimal("3000000.00"),
      reason: "Bảo lưu K01",
      sourceOrderId: 1n,
    });

    expect(result).toEqual({
      accountId: 10n,
      newBalance: new Prisma.Decimal("3000000.00"),
    });
    expect(repo.findOrCreateTuitionCreditAccountForUpdate).toHaveBeenCalledWith(
      42n,
      { tx: FAKE_TX },
    );
    expect(repo.createTuitionCreditTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: 10n,
        sourceOrderId: 1n,
        reason: "Bảo lưu K01",
      }),
      { tx: FAKE_TX },
    );
    const incrementCall = (
      repo.incrementTuitionCreditBalance as jest.Mock
    ).mock.calls[0];
    expect(incrementCall[0]).toBe(10n);
    expect((incrementCall[1] as Prisma.Decimal).toString()).toBe("3000000");
    expect(incrementCall[2]).toEqual({ tx: FAKE_TX });
  });
});
