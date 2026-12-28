import { Prisma } from "@prisma/client";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { PrismaService } from "../../common/database/prisma.service";
import type { AuditWriterService } from "../audit/audit-writer.service";
import type { AuditContext } from "../audit/audit.types";
import type { CommercialService } from "../commercial/commercial.service";
import {
  enrollmentDeferredEmitSchema,
  enrollmentRefundedEmitSchema,
} from "../events/dto/outbox-event-emit.schemas";
import type { OutboxWriterService } from "../events/outbox-writer.service";
import type { EnrollmentRepository } from "./enrollment.repository";
import { EnrollmentService } from "./enrollment.service";
import { enrollmentCreatedEmitSchema } from "../events/dto/outbox-event-emit.schemas";
import type { UsersService } from "../users/users.service";
import type { EnrollmentWithContextRecord } from "./enrollment.types";

/**
 * `$transaction` mock chạy callback ngay với MỘT object `tx` cố định — cùng
 * pattern `cohorts.service.spec.ts` (B8).
 */
function makePrisma(): { prisma: PrismaService; tx: unknown } {
  const tx = { marker: "fake-tx" };
  const prisma = {
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn(tx),
    ),
  };
  return { prisma: prisma as unknown as PrismaService, tx };
}

function makeRepo(
  overrides: Partial<Record<keyof EnrollmentRepository, jest.Mock>> = {},
): EnrollmentRepository {
  return {
    findEnrollmentWithContext: jest.fn(),
    lockCohortForUpdate: jest.fn(),
    cohortHasZaloGroupInviteUrl: jest.fn().mockResolvedValue(true),
    countConsumedSeats: jest.fn(),
    createEnrollment: jest.fn(),
    findActiveOrRedeemedDeferral: jest.fn().mockResolvedValue(false),
    createDeferral: jest.fn().mockResolvedValue({ id: 700n }),
    updateStatusRefundedCas: jest.fn().mockResolvedValue(1),
    updateStatusDeferredCas: jest.fn().mockResolvedValue(1),
    findStudentProgress: jest.fn(),
    suspendEnrollmentCas: jest.fn(),
    reactivateEnrollmentCas: jest.fn(),
    findEnrollmentStatusById: jest.fn(),
    ...overrides,
  } as unknown as EnrollmentRepository;
}

function makeAudit(): AuditWriterService {
  return {
    write: jest.fn().mockResolvedValue(undefined),
  } as unknown as AuditWriterService;
}

/**
 * Đường Web: actor thật + ip/user-agent thật (khác đường Bot Gateway — ghi
 * `null` cả hai, xem `audit.types.ts`).
 */
const AUDIT_CTX: AuditContext = {
  actorId: 99n,
  kenh: "web",
  ipAddress: "203.0.113.7",
  userAgent: "Mozilla/5.0 (jest)",
};

const DEFER_AUDIT_CTX: AuditContext = {
  actorId: 55n,
  kenh: "web",
  ipAddress: "203.0.113.7",
  userAgent: "Mozilla/5.0 (jest)",
};

describe("EnrollmentService.getStudentProgress", () => {
  it("API-BOT-19 B16 Panda freeze: excludes cancelled upstream, derives pending and rounded attendance rate", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findStudentProgress: jest.fn().mockResolvedValue({
        cohortId: 7n,
        cohortCode: "K07",
        totalSessions: 3,
        attendedSessions: 2,
        totalAssignments: 5,
        passedAssignments: 2,
      }),
    });
    const service = new EnrollmentService(
      prisma,
      repo,
      makeCommercial(),
      makeOutbox(),
      makeAudit(),
      makeUsers(),
    );
    await expect(service.getStudentProgress(42n, null)).resolves.toEqual({
      progress: {
        cohort_id: 7,
        cohort_code: "K07",
        total_sessions: 3,
        attended_sessions: 2,
        total_assignments: 5,
        passed_assignments: 2,
        pending_assignments: 3,
        attendance_rate_percent: 67,
      },
    });
  });

  it("API-BOT-19 IDOR/no authorized enrollment -> NOT_ENROLLED", async () => {
    const { prisma } = makePrisma();
    const service = new EnrollmentService(
      prisma,
      makeRepo({ findStudentProgress: jest.fn().mockResolvedValue(null) }),
      makeCommercial(),
      makeOutbox(),
      makeAudit(),
      makeUsers(),
    );
    await expect(service.getStudentProgress(999n, 7n)).rejects.toMatchObject({
      code: "NOT_ENROLLED",
    });
  });
});

function makeCommercial(
  overrides: Partial<Record<keyof CommercialService, jest.Mock>> = {},
): CommercialService {
  return {
    createFullRefund: jest.fn().mockResolvedValue({
      refundId: 900n,
      totalAmount: new Prisma.Decimal("3000000.00"),
    }),
    grantTuitionCredit: jest.fn().mockResolvedValue({
      accountId: 10n,
      newBalance: new Prisma.Decimal("3000000.00"),
    }),
    ...overrides,
  } as unknown as CommercialService;
}

/** Facade `UsersModule` — lệnh 7 gọi qua đây, không ghi thẳng bảng của module khác. */
function makeUsers(
  overrides: Record<string, jest.Mock> = {},
): UsersService {
  return {
    provisionStudent: jest.fn(),
    ...overrides,
  } as unknown as UsersService;
}

function makeOutbox(): OutboxWriterService {
  return {
    emit: jest.fn().mockResolvedValue({ eventId: "evt-1" }),
  } as unknown as OutboxWriterService;
}

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const SESSION3_IN_FUTURE = new Date(Date.now() + 5 * ONE_DAY_MS);
const SESSION3_IN_PAST = new Date(Date.now() - 5 * ONE_DAY_MS);

const ACTIVE_ENROLLMENT_BEFORE_SESSION3: EnrollmentWithContextRecord = {
  id: 1n,
  userId: 42n,
  cohortId: 5n,
  orderId: 1000n,
  status: "active",
  courseId: 7n,
  session3Date: SESSION3_IN_FUTURE,
};

const ACTIVE_ENROLLMENT_AFTER_SESSION3: EnrollmentWithContextRecord = {
  ...ACTIVE_ENROLLMENT_BEFORE_SESSION3,
  session3Date: SESSION3_IN_PAST,
};

describe("EnrollmentService.refundEnrollment", () => {
  it("trước Buổi 3 + order paid -> gọi CommercialService.createFullRefund, cập nhật enrollment, emit outbox cùng tx", async () => {
    const { prisma, tx } = makePrisma();
    const repo = makeRepo({
      findEnrollmentWithContext: jest
        .fn()
        .mockResolvedValue(ACTIVE_ENROLLMENT_BEFORE_SESSION3),
    });
    const commercial = makeCommercial();
    const outbox = makeOutbox();
    const service = new EnrollmentService(
      prisma,
      repo,
      commercial,
      outbox,
      makeAudit(),
      makeUsers(),
    );

    const result = await service.refundEnrollment(
      1n,
      99n,
      { reason: "REF-01" },
      AUDIT_CTX,
      "cid-1",
    );

    expect(result).toEqual({ id: "1", status: "refunded" });
    expect(commercial.createFullRefund).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        orderId: 1000n,
        userId: 42n,
        courseId: 7n,
        requestedBy: 99n,
        approvedBy: 99n,
      }),
    );
    expect(repo.updateStatusRefundedCas).toHaveBeenCalledWith(1n, { tx });
    expect(outbox.emit).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        eventType: "enrollment.refunded",
        aggregateId: 1n,
        correlationId: "cid-1",
        payload: expect.objectContaining({
          enrollment_id: "1",
          order_id: "1000",
          refund_id: "900",
          total_amount: "3000000.00",
        }),
      }),
    );
    // CONTRACT-EVENT-06 (`docs/spec/10. SPEC-testing.md §6`): validate args THẬT
    // `EnrollmentService.refundEnrollment` truyền vào `outbox.emit()`.
    expect(() =>
      enrollmentRefundedEmitSchema.parse((outbox.emit as jest.Mock).mock.calls[0][1]),
    ).not.toThrow();
  });

  it("enrollment không tồn tại -> NOT_FOUND", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findEnrollmentWithContext: jest.fn().mockResolvedValue(null),
    });
    const service = new EnrollmentService(
      prisma,
      repo,
      makeCommercial(),
      makeOutbox(),
      makeAudit(),
      makeUsers(),
    );

    await expect(
      service.refundEnrollment(999n, 99n, { reason: "x" }, AUDIT_CTX),
    ).rejects.toMatchObject({ code: "NOT_FOUND" } as Partial<HncaException>);
  });

  it("enrollment không có order_id -> NOT_ELIGIBLE_FOR_REFUND, không gọi CommercialService", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findEnrollmentWithContext: jest
        .fn()
        .mockResolvedValue({ ...ACTIVE_ENROLLMENT_BEFORE_SESSION3, orderId: null }),
    });
    const commercial = makeCommercial();
    const service = new EnrollmentService(
      prisma,
      repo,
      commercial,
      makeOutbox(),
      makeAudit(),
      makeUsers(),
    );

    await expect(
      service.refundEnrollment(1n, 99n, { reason: "x" }, AUDIT_CTX),
    ).rejects.toMatchObject({
      code: "NOT_ELIGIBLE_FOR_REFUND",
    } as Partial<HncaException>);
    expect(commercial.createFullRefund).not.toHaveBeenCalled();
  });

  it("enrollment đã refunded -> ALREADY_REFUNDED, không gọi CommercialService", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findEnrollmentWithContext: jest
        .fn()
        .mockResolvedValue({ ...ACTIVE_ENROLLMENT_BEFORE_SESSION3, status: "refunded" }),
    });
    const commercial = makeCommercial();
    const service = new EnrollmentService(
      prisma,
      repo,
      commercial,
      makeOutbox(),
      makeAudit(),
      makeUsers(),
    );

    await expect(
      service.refundEnrollment(1n, 99n, { reason: "x" }, AUDIT_CTX),
    ).rejects.toMatchObject({
      code: "ALREADY_REFUNDED",
    } as Partial<HncaException>);
    expect(commercial.createFullRefund).not.toHaveBeenCalled();
  });

  it("cohort chưa có Buổi 3 (session3Date null) -> INVALID_STATE_TRANSITION", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findEnrollmentWithContext: jest
        .fn()
        .mockResolvedValue({ ...ACTIVE_ENROLLMENT_BEFORE_SESSION3, session3Date: null }),
    });
    const service = new EnrollmentService(
      prisma,
      repo,
      makeCommercial(),
      makeOutbox(),
      makeAudit(),
      makeUsers(),
    );

    await expect(
      service.refundEnrollment(1n, 99n, { reason: "x" }, AUDIT_CTX),
    ).rejects.toMatchObject({
      code: "INVALID_STATE_TRANSITION",
    } as Partial<HncaException>);
  });

  it("yêu cầu refund sau khi Buổi 3 đã bắt đầu -> NOT_ELIGIBLE_FOR_REFUND (cửa sổ REF-01 đã đóng)", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findEnrollmentWithContext: jest
        .fn()
        .mockResolvedValue(ACTIVE_ENROLLMENT_AFTER_SESSION3),
    });
    const commercial = makeCommercial();
    const service = new EnrollmentService(
      prisma,
      repo,
      commercial,
      makeOutbox(),
      makeAudit(),
      makeUsers(),
    );

    await expect(
      service.refundEnrollment(1n, 99n, { reason: "x" }, AUDIT_CTX),
    ).rejects.toMatchObject({
      code: "NOT_ELIGIBLE_FOR_REFUND",
    } as Partial<HncaException>);
    expect(commercial.createFullRefund).not.toHaveBeenCalled();
  });

  it("race: CAS UPDATE enrollments affected 0 -> ALREADY_REFUNDED, outbox không emit", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findEnrollmentWithContext: jest
        .fn()
        .mockResolvedValue(ACTIVE_ENROLLMENT_BEFORE_SESSION3),
      updateStatusRefundedCas: jest.fn().mockResolvedValue(0),
    });
    const outbox = makeOutbox();
    const service = new EnrollmentService(
      prisma,
      repo,
      makeCommercial(),
      outbox,
      makeAudit(),
      makeUsers(),
    );

    await expect(
      service.refundEnrollment(1n, 99n, { reason: "x" }, AUDIT_CTX),
    ).rejects.toMatchObject({
      code: "ALREADY_REFUNDED",
    } as Partial<HncaException>);
    expect(outbox.emit).not.toHaveBeenCalled();
  });
});

describe("EnrollmentService.deferEnrollment", () => {
  const DEFER_INPUT = {
    reason: "Bảo lưu K01",
    creditAmount: new Prisma.Decimal("3000000.00"),
    expiresAt: new Date("2027-08-20T00:00:00Z"),
  };

  it("active + từ Buổi 3 trở đi + chưa từng bảo lưu -> insert deferral, grant credit, cập nhật enrollment, emit outbox cùng tx", async () => {
    const { prisma, tx } = makePrisma();
    const repo = makeRepo({
      findEnrollmentWithContext: jest
        .fn()
        .mockResolvedValue(ACTIVE_ENROLLMENT_AFTER_SESSION3),
    });
    const commercial = makeCommercial();
    const outbox = makeOutbox();
    const service = new EnrollmentService(
      prisma,
      repo,
      commercial,
      outbox,
      makeAudit(),
      makeUsers(),
    );

    const result = await service.deferEnrollment(
      1n,
      55n,
      DEFER_INPUT,
      DEFER_AUDIT_CTX,
      "cid-2",
    );

    expect(result).toEqual({ id: "1", status: "deferred" });
    expect(repo.createDeferral).toHaveBeenCalledWith(
      expect.objectContaining({
        fromEnrollmentId: 1n,
        reason: DEFER_INPUT.reason,
        expiresAt: DEFER_INPUT.expiresAt,
        approvedBy: 55n,
      }),
      { tx },
    );
    expect(commercial.grantTuitionCredit).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        userId: 42n,
        amount: DEFER_INPUT.creditAmount,
        sourceOrderId: 1000n,
      }),
    );
    expect(repo.updateStatusDeferredCas).toHaveBeenCalledWith(1n, { tx });
    expect(outbox.emit).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        eventType: "enrollment.deferred",
        aggregateId: 1n,
        correlationId: "cid-2",
        payload: expect.objectContaining({
          enrollment_id: "1",
          credit_account_id: "10",
          credit_amount: "3000000.00",
          credit_new_balance: "3000000.00",
        }),
      }),
    );
    // CONTRACT-EVENT-07: validate args THẬT `EnrollmentService.deferEnrollment`
    // truyền vào `outbox.emit()`.
    expect(() =>
      enrollmentDeferredEmitSchema.parse((outbox.emit as jest.Mock).mock.calls[0][1]),
    ).not.toThrow();
  });

  it("enrollment không tồn tại -> NOT_FOUND", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findEnrollmentWithContext: jest.fn().mockResolvedValue(null),
    });
    const service = new EnrollmentService(
      prisma,
      repo,
      makeCommercial(),
      makeOutbox(),
      makeAudit(),
      makeUsers(),
    );

    await expect(
      service.deferEnrollment(999n, 55n, DEFER_INPUT, DEFER_AUDIT_CTX),
    ).rejects.toMatchObject({ code: "NOT_FOUND" } as Partial<HncaException>);
  });

  it("enrollment không active (vd suspended) -> INVALID_STATE_TRANSITION, không đụng deferral/credit", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findEnrollmentWithContext: jest
        .fn()
        .mockResolvedValue({ ...ACTIVE_ENROLLMENT_AFTER_SESSION3, status: "suspended" }),
    });
    const commercial = makeCommercial();
    const service = new EnrollmentService(
      prisma,
      repo,
      commercial,
      makeOutbox(),
      makeAudit(),
      makeUsers(),
    );

    await expect(
      service.deferEnrollment(1n, 55n, DEFER_INPUT, DEFER_AUDIT_CTX),
    ).rejects.toMatchObject({
      code: "INVALID_STATE_TRANSITION",
    } as Partial<HncaException>);
    expect(commercial.grantTuitionCredit).not.toHaveBeenCalled();
  });

  it("chưa tới Buổi 3 -> INVALID_STATE_TRANSITION", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findEnrollmentWithContext: jest
        .fn()
        .mockResolvedValue(ACTIVE_ENROLLMENT_BEFORE_SESSION3),
    });
    const commercial = makeCommercial();
    const service = new EnrollmentService(
      prisma,
      repo,
      commercial,
      makeOutbox(),
      makeAudit(),
      makeUsers(),
    );

    await expect(
      service.deferEnrollment(1n, 55n, DEFER_INPUT, DEFER_AUDIT_CTX),
    ).rejects.toMatchObject({
      code: "INVALID_STATE_TRANSITION",
    } as Partial<HncaException>);
    expect(commercial.grantTuitionCredit).not.toHaveBeenCalled();
  });

  it("đã có deferral active/redeemed -> DEFERRAL_ALREADY_USED, không đụng credit", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findEnrollmentWithContext: jest
        .fn()
        .mockResolvedValue(ACTIVE_ENROLLMENT_AFTER_SESSION3),
      findActiveOrRedeemedDeferral: jest.fn().mockResolvedValue(true),
    });
    const commercial = makeCommercial();
    const service = new EnrollmentService(
      prisma,
      repo,
      commercial,
      makeOutbox(),
      makeAudit(),
      makeUsers(),
    );

    await expect(
      service.deferEnrollment(1n, 55n, DEFER_INPUT, DEFER_AUDIT_CTX),
    ).rejects.toMatchObject({
      code: "DEFERRAL_ALREADY_USED",
    } as Partial<HncaException>);
    expect(repo.createDeferral).not.toHaveBeenCalled();
    expect(commercial.grantTuitionCredit).not.toHaveBeenCalled();
  });

  it("race: CAS UPDATE enrollments affected 0 -> INVALID_STATE_TRANSITION, outbox không emit", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findEnrollmentWithContext: jest
        .fn()
        .mockResolvedValue(ACTIVE_ENROLLMENT_AFTER_SESSION3),
      updateStatusDeferredCas: jest.fn().mockResolvedValue(0),
    });
    const outbox = makeOutbox();
    const service = new EnrollmentService(
      prisma,
      repo,
      makeCommercial(),
      outbox,
      makeAudit(),
      makeUsers(),
    );

    await expect(
      service.deferEnrollment(1n, 55n, DEFER_INPUT, DEFER_AUDIT_CTX),
    ).rejects.toMatchObject({
      code: "INVALID_STATE_TRANSITION",
    } as Partial<HncaException>);
    expect(outbox.emit).not.toHaveBeenCalled();
  });
});

/**
 * DR-web-hoc-vien-v1 D15 (PLAN-web-hoc-vien-C Việc 4) — "Khoá có sẵn": MỘT
 * `UPDATE ... WHERE id AND status = <nguồn>` nguyên tử qua
 * `EnrollmentRepository.suspendEnrollmentCas`/`reactivateEnrollmentCas`. Đây là mock-based unit
 * test cho phần rẽ nhánh (404 vs 409, audit trước/sau) — integration thật trên Postgres (CAS
 * atomic + R-40 bị chặn/mở lại) nằm ở `enrollment-suspend.integration.spec.ts`.
 */
describe("EnrollmentService.suspendEnrollment", () => {
  it("active -> suspended: gọi đúng CAS, trả status mới", async () => {
    const { prisma, tx } = makePrisma();
    const repo = makeRepo({
      suspendEnrollmentCas: jest.fn().mockResolvedValue({ id: 1n, status: "suspended" }),
    });
    const service = new EnrollmentService(
      prisma,
      repo,
      makeCommercial(),
      makeOutbox(),
      makeAudit(),
      makeUsers(),
    );

    const result = await service.suspendEnrollment(1n, AUDIT_CTX);

    expect(result).toEqual({ id: "1", status: "suspended" });
    expect(repo.suspendEnrollmentCas).toHaveBeenCalledWith(1n, { tx });
    expect(repo.findEnrollmentStatusById).not.toHaveBeenCalled();
  });

  it("enrollment không tồn tại -> NOT_FOUND, không ghi audit", async () => {
    const { prisma } = makePrisma();
    const audit = makeAudit();
    const repo = makeRepo({
      suspendEnrollmentCas: jest.fn().mockResolvedValue(null),
      findEnrollmentStatusById: jest.fn().mockResolvedValue(null),
    });
    const service = new EnrollmentService(
      prisma,
      repo,
      makeCommercial(),
      makeOutbox(),
      audit,
      makeUsers(),
    );

    await expect(
      service.suspendEnrollment(999n, AUDIT_CTX),
    ).rejects.toMatchObject({ code: "NOT_FOUND" } as Partial<HncaException>);
    expect(audit.write).not.toHaveBeenCalled();
  });

  it("đã suspended từ trước (nguồn sai) -> INVALID_STATE_TRANSITION, không ghi audit", async () => {
    const { prisma } = makePrisma();
    const audit = makeAudit();
    const repo = makeRepo({
      suspendEnrollmentCas: jest.fn().mockResolvedValue(null),
      findEnrollmentStatusById: jest
        .fn()
        .mockResolvedValue({ id: 1n, status: "suspended" }),
    });
    const service = new EnrollmentService(
      prisma,
      repo,
      makeCommercial(),
      makeOutbox(),
      audit,
      makeUsers(),
    );

    await expect(
      service.suspendEnrollment(1n, AUDIT_CTX),
    ).rejects.toMatchObject({
      code: "INVALID_STATE_TRANSITION",
    } as Partial<HncaException>);
    expect(audit.write).not.toHaveBeenCalled();
  });
});

describe("EnrollmentService.reactivateEnrollment", () => {
  it("suspended -> active: gọi đúng CAS, trả status mới", async () => {
    const { prisma, tx } = makePrisma();
    const repo = makeRepo({
      reactivateEnrollmentCas: jest.fn().mockResolvedValue({ id: 1n, status: "active" }),
    });
    const service = new EnrollmentService(
      prisma,
      repo,
      makeCommercial(),
      makeOutbox(),
      makeAudit(),
      makeUsers(),
    );

    const result = await service.reactivateEnrollment(1n, AUDIT_CTX);

    expect(result).toEqual({ id: "1", status: "active" });
    expect(repo.reactivateEnrollmentCas).toHaveBeenCalledWith(1n, { tx });
  });

  it("enrollment không tồn tại -> NOT_FOUND, không ghi audit", async () => {
    const { prisma } = makePrisma();
    const audit = makeAudit();
    const repo = makeRepo({
      reactivateEnrollmentCas: jest.fn().mockResolvedValue(null),
      findEnrollmentStatusById: jest.fn().mockResolvedValue(null),
    });
    const service = new EnrollmentService(
      prisma,
      repo,
      makeCommercial(),
      makeOutbox(),
      audit,
      makeUsers(),
    );

    await expect(
      service.reactivateEnrollment(999n, AUDIT_CTX),
    ).rejects.toMatchObject({ code: "NOT_FOUND" } as Partial<HncaException>);
    expect(audit.write).not.toHaveBeenCalled();
  });

  it("đang active từ trước (chưa từng suspend, nguồn sai) -> INVALID_STATE_TRANSITION", async () => {
    const { prisma } = makePrisma();
    const audit = makeAudit();
    const repo = makeRepo({
      reactivateEnrollmentCas: jest.fn().mockResolvedValue(null),
      findEnrollmentStatusById: jest.fn().mockResolvedValue({ id: 1n, status: "active" }),
    });
    const service = new EnrollmentService(
      prisma,
      repo,
      makeCommercial(),
      makeOutbox(),
      audit,
      makeUsers(),
    );

    await expect(
      service.reactivateEnrollment(1n, AUDIT_CTX),
    ).rejects.toMatchObject({
      code: "INVALID_STATE_TRANSITION",
    } as Partial<HncaException>);
    expect(audit.write).not.toHaveBeenCalled();
  });
});

/**
 * Phase 3 lô 3b — audit trail (`docs/spec/08. SPEC-security.md` §7.3/§7.4,
 * `.ai/PLAN-audit-trail-phase3.md` §3). Cùng pattern
 * `curriculum.service.spec.ts` (SEC-AUDIT-01, lô 3a). Cả hai command ở đây
 * chạm tiền/tuition credit (điều kiện 2 §7.3) — mức rủi ro 🔴.
 */
describe("EnrollmentService audit trail (SEC-AUDIT-01)", () => {
  it("refundEnrollment -> đúng 1 row audit, resource_type='enrollment' (KHÔNG 'refund')", async () => {
    const { prisma, tx } = makePrisma();
    const audit = makeAudit();
    const repo = makeRepo({
      findEnrollmentWithContext: jest
        .fn()
        .mockResolvedValue(ACTIVE_ENROLLMENT_BEFORE_SESSION3),
    });
    const service = new EnrollmentService(
      prisma,
      repo,
      makeCommercial(),
      makeOutbox(),
      audit,
      makeUsers(),
    );

    await service.refundEnrollment(1n, 99n, { reason: "REF-01" }, AUDIT_CTX, "cid-1");

    expect(audit.write).toHaveBeenCalledTimes(1);
    expect(audit.write).toHaveBeenCalledWith(tx, {
      actorId: 99n,
      kenh: "web",
      action: "web.enrollment.refund",
      resourceType: "enrollment",
      resourceId: 1n,
      beforeState: { status: "active" },
      afterState: { status: "refunded" },
      reason: "REF-01",
      ipAddress: "203.0.113.7",
      userAgent: "Mozilla/5.0 (jest)",
    });
  });

  it("refundEnrollment command fail (ALREADY_REFUNDED) -> 0 row audit", async () => {
    const { prisma } = makePrisma();
    const audit = makeAudit();
    const repo = makeRepo({
      findEnrollmentWithContext: jest
        .fn()
        .mockResolvedValue({ ...ACTIVE_ENROLLMENT_BEFORE_SESSION3, status: "refunded" }),
    });
    const service = new EnrollmentService(
      prisma,
      repo,
      makeCommercial(),
      makeOutbox(),
      audit,
      makeUsers(),
    );

    await expect(
      service.refundEnrollment(1n, 99n, { reason: "x" }, AUDIT_CTX),
    ).rejects.toMatchObject({ code: "ALREADY_REFUNDED" });
    expect(audit.write).not.toHaveBeenCalled();
  });

  it("deferEnrollment -> đúng 1 row audit, after_state chứa credit_amount", async () => {
    const { prisma, tx } = makePrisma();
    const audit = makeAudit();
    const DEFER_INPUT = {
      reason: "Bảo lưu K01",
      creditAmount: new Prisma.Decimal("3000000.00"),
      expiresAt: new Date("2027-08-20T00:00:00Z"),
    };
    const repo = makeRepo({
      findEnrollmentWithContext: jest
        .fn()
        .mockResolvedValue(ACTIVE_ENROLLMENT_AFTER_SESSION3),
    });
    const service = new EnrollmentService(
      prisma,
      repo,
      makeCommercial(),
      makeOutbox(),
      audit,
      makeUsers(),
    );

    await service.deferEnrollment(1n, 55n, DEFER_INPUT, DEFER_AUDIT_CTX, "cid-2");

    expect(audit.write).toHaveBeenCalledTimes(1);
    expect(audit.write).toHaveBeenCalledWith(tx, {
      actorId: 55n,
      kenh: "web",
      action: "web.enrollment.defer",
      resourceType: "enrollment",
      resourceId: 1n,
      beforeState: { status: "active" },
      afterState: { status: "deferred", credit_amount: "3000000.00" },
      reason: "Bảo lưu K01",
      ipAddress: "203.0.113.7",
      userAgent: "Mozilla/5.0 (jest)",
    });
  });

  it("suspendEnrollment -> đúng 1 row audit action='web.enrollment.suspend'", async () => {
    const { prisma, tx } = makePrisma();
    const audit = makeAudit();
    const repo = makeRepo({
      suspendEnrollmentCas: jest.fn().mockResolvedValue({ id: 1n, status: "suspended" }),
    });
    const service = new EnrollmentService(
      prisma,
      repo,
      makeCommercial(),
      makeOutbox(),
      audit,
      makeUsers(),
    );

    await service.suspendEnrollment(1n, AUDIT_CTX);

    expect(audit.write).toHaveBeenCalledTimes(1);
    expect(audit.write).toHaveBeenCalledWith(tx, {
      actorId: 99n,
      kenh: "web",
      action: "web.enrollment.suspend",
      resourceType: "enrollment",
      resourceId: 1n,
      beforeState: { status: "active" },
      afterState: { status: "suspended" },
      reason: null,
      ipAddress: "203.0.113.7",
      userAgent: "Mozilla/5.0 (jest)",
    });
  });

  it("reactivateEnrollment -> đúng 1 row audit action='web.enrollment.reactivate'", async () => {
    const { prisma, tx } = makePrisma();
    const audit = makeAudit();
    const repo = makeRepo({
      reactivateEnrollmentCas: jest.fn().mockResolvedValue({ id: 1n, status: "active" }),
    });
    const service = new EnrollmentService(
      prisma,
      repo,
      makeCommercial(),
      makeOutbox(),
      audit,
      makeUsers(),
    );

    await service.reactivateEnrollment(1n, AUDIT_CTX);

    expect(audit.write).toHaveBeenCalledTimes(1);
    expect(audit.write).toHaveBeenCalledWith(tx, {
      actorId: 99n,
      kenh: "web",
      action: "web.enrollment.reactivate",
      resourceType: "enrollment",
      resourceId: 1n,
      beforeState: { status: "suspended" },
      afterState: { status: "active" },
      reason: null,
      ipAddress: "203.0.113.7",
      userAgent: "Mozilla/5.0 (jest)",
    });
  });

  it("audit write throw -> command rollback, outbox KHÔNG emit (không nuốt lỗi, ZT-8)", async () => {
    const { prisma } = makePrisma();
    const outbox = makeOutbox();
    const audit = {
      write: jest.fn().mockRejectedValue(new Error("audit_logs write failed")),
    } as unknown as AuditWriterService;
    const repo = makeRepo({
      findEnrollmentWithContext: jest
        .fn()
        .mockResolvedValue(ACTIVE_ENROLLMENT_BEFORE_SESSION3),
    });
    const service = new EnrollmentService(
      prisma,
      repo,
      makeCommercial(),
      outbox,
      audit,
      makeUsers(),
    );

    await expect(
      service.refundEnrollment(1n, 99n, { reason: "x" }, AUDIT_CTX),
    ).rejects.toThrow("audit_logs write failed");
    expect(outbox.emit).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 7 lệnh khai sinh dữ liệu — lát C (lệnh 7), SPEC-web §8 v4.11 + §8a.
// ---------------------------------------------------------------------------

describe("EnrollmentService.createEnrollment (lệnh 7)", () => {
  const BODY = {
    cohortId: "7",
    email: "hocvien@example.com",
    hoTen: "Nguyễn Văn A",
    sdt: "0900000000",
    dongYNhanTin: false,
  };

  const ENROLLMENT_ROW = {
    id: 900n,
    userId: 50n,
    cohortId: 7n,
    status: "active" as const,
    enrolledAt: new Date("2026-09-05T00:00:00Z"),
    activatedAt: new Date("2026-09-05T00:00:00Z"),
  };

  function build(
    repoOverrides: Record<string, jest.Mock> = {},
    usersOverrides: Record<string, jest.Mock> = {},
  ) {
    const { prisma, tx } = makePrisma();
    const repo = makeRepo({
      lockCohortForUpdate: jest
        .fn()
        .mockResolvedValue({ id: 7n, status: "enrollment_open", capacity: 30 }),
      countConsumedSeats: jest.fn().mockResolvedValue(0),
      createEnrollment: jest.fn().mockResolvedValue(ENROLLMENT_ROW),
      ...repoOverrides,
    });
    const users = makeUsers({
      provisionStudent: jest
        .fn()
        .mockResolvedValue({
          id: 50n,
          email: BODY.email,
          hoTen: BODY.hoTen,
          // `sdt` lấy từ DB, không từ input — xem test "lấy sdt theo DB" dưới.
          sdt: BODY.sdt,
          created: true,
        }),
      ...usersOverrides,
    });
    const outbox = makeOutbox();
    const service = new EnrollmentService(
      prisma,
      repo,
      makeCommercial(),
      outbox,
      makeAudit(),
      users,
    );
    return { service, repo, users, outbox, tx };
  }

  /**
   * ĐÂY LÀ BẤT BIẾN QUAN TRỌNG NHẤT CỦA CẢ LỆNH — §8 gọi row-lock trên
   * `cohorts` là "điểm serialize DUY NHẤT chống overbooking" (INV-006).
   * Đảo thứ tự (đếm rồi mới khoá) là lỗi kinh điển: hai request đồng thời
   * cùng đọc "còn 1 chỗ" rồi cùng ghi ⇒ lớp vượt chỗ, mà KHÔNG CÓ GÌ ĐỎ vì
   * mỗi INSERT lẻ đều hợp lệ. Mock tuần tự không diễn được race thật, nên
   * thứ test được là CƠ CHẾ: khoá có chạy trước phép đếm không.
   */
  it("KHOÁ row cohort TRƯỚC khi đếm sĩ số, và trước khi ghi (INV-006)", async () => {
    const { service, repo, tx } = build();
    await service.createEnrollment(BODY);

    const lock = repo.lockCohortForUpdate as jest.Mock;
    const count = repo.countConsumedSeats as jest.Mock;
    const insert = repo.createEnrollment as jest.Mock;

    expect(lock.mock.invocationCallOrder[0]).toBeLessThan(
      count.mock.invocationCallOrder[0],
    );
    expect(count.mock.invocationCallOrder[0]).toBeLessThan(
      insert.mock.invocationCallOrder[0],
    );
    // Cả ba phải cùng MỘT transaction — khoá ở transaction khác thì nhả ngay,
    // không bảo vệ được gì.
    expect(lock).toHaveBeenCalledWith(7n, { tx });
    expect(count).toHaveBeenCalledWith(7n, { tx });
    expect(insert.mock.calls[0][1]).toEqual({ tx });
  });

  it("tạo user + cấp role + ghi enrollment + phát event, TẤT CẢ cùng một tx", async () => {
    const { service, users, outbox, tx } = build();
    const data = await service.createEnrollment(BODY, "cid-7");

    // Facade UsersModule nhận đúng `tx` — hai transaction lồng nhau sẽ phá
    // tính nguyên tử mà §8 yêu cầu.
    expect((users.provisionStudent as jest.Mock).mock.calls[0][0]).toBe(tx);
    expect((users.provisionStudent as jest.Mock).mock.calls[0][1]).toEqual({
      email: BODY.email,
      hoTen: BODY.hoTen,
      sdt: BODY.sdt,
    });
    expect((outbox.emit as jest.Mock).mock.calls[0][0]).toBe(tx);
    expect(data).toMatchObject({
      id: "900",
      userId: "50",
      cohortId: "7",
      status: "active",
      userCreated: true,
    });
  });

  // Real-capture (lớp 2 chống drift, xem docstring `outbox-event-emit.schemas.ts`).
  it("payload `enrollment.created` khớp schema và MANG email + sđt (v4.12)", async () => {
    const { service, outbox } = build();
    await service.createEnrollment(BODY, "cid-7");

    const emitted = (outbox.emit as jest.Mock).mock.calls[0][1];
    // Lớp 2 chống drift: validate payload EMIT THẬT từ service thật bằng
    // schema — đây mới là lớp phát hiện khi call site đổi payload mà quên sửa
    // schema (lớp 1 chỉ đóng băng shape lúc viết).
    enrollmentCreatedEmitSchema.parse(emitted);
    expect(emitted.eventType).toBe("enrollment.created");
    expect(emitted.aggregateId).toBe(900n);
    expect(emitted.correlationId).toBe("cid-7");
    // v4.12 — Panda chốt 06/09/2026 đưa PII vào payload (đảo ngược lựa chọn
    // trước đó của agent). Test này TRƯỚC ĐÓ khẳng định điều ngược lại; lật nó
    // là phần bắt buộc của quyết định, không phải nới lỏng test. Đánh đổi
    // (outbox không TTL/purge) ghi ở `08. SPEC-security.md` §6.7.
    expect(emitted.payload.email).toBe(BODY.email);
    expect(emitted.payload.sdt).toBe(BODY.sdt);
  });

  /**
   * `email` cũng phải lấy từ DB, và trước bản này KHÔNG có phép đo nào phân biệt
   * được: mock `provisionStudent` trả đúng `BODY.email`, nên `email: input.email`
   * và `email: student.email` cho cùng kết quả — test xanh vì may, không vì đúng
   * (review độc lập vòng 11 bắt).
   *
   * Ca thật làm hai đường khác nhau: `provisionStudent` tìm user theo
   * `lower(trim(email))`, nên học viên đã tồn tại với email viết hoa/có khoảng
   * trắng sẽ trả về email ĐÃ LƯU trong DB, khác chuỗi admin vừa gõ. n8n phải
   * nhận email khớp hồ sơ, không phải chuỗi admin gõ.
   */
  it("payload lấy `email` từ DB, KHÔNG từ input (phân biệt được hai nguồn)", async () => {
    const { service, outbox } = build(
      {},
      {
        provisionStudent: jest.fn().mockResolvedValue({
          id: 50n,
          email: "hocvien.daluu@example.com",
          hoTen: BODY.hoTen,
          sdt: BODY.sdt,
          created: false,
        }),
      },
    );
    await service.createEnrollment(
      { ...BODY, email: "  HocVien.DaLuu@Example.com  " },
      "cid-10",
    );

    const emitted = (outbox.emit as jest.Mock).mock.calls[0][1];
    enrollmentCreatedEmitSchema.parse(emitted);
    expect(emitted.payload.email).toBe("hocvien.daluu@example.com");
    expect(emitted.payload.email).not.toBe("  HocVien.DaLuu@Example.com  ");
  });

  it("payload lấy `sdt` từ DB (giá trị provisionStudent trả về), KHÔNG từ input", async () => {
    // Học viên đã tồn tại: `provisionStudent` CỐ Ý không ghi đè `sdt` cũ. Lấy
    // theo `input` thì payload nói một đằng, DB một nẻo — PII sai người nằm
    // vĩnh viễn trong `outbox_events` và mọi backup (§6.7). Mock trả số khác
    // hẳn input để phép đo phân biệt được hai đường; lấy nhầm nguồn là test
    // đỏ, không phải xanh may mắn.
    //
    // (Bản đầu viết "n8n nhắn vào số KHÔNG có trong hồ sơ" — SAI:
    // `06. SPEC-n8n.md` §5 nói event này CHỈ log ID, không gửi tin. Sửa 06/09.)
    const { service, outbox } = build(
      {},
      {
        provisionStudent: jest.fn().mockResolvedValue({
          id: 50n,
          email: BODY.email,
          hoTen: BODY.hoTen,
          sdt: "0911111111",
          created: false,
        }),
      },
    );
    await service.createEnrollment(BODY, "cid-8");

    const emitted = (outbox.emit as jest.Mock).mock.calls[0][1];
    enrollmentCreatedEmitSchema.parse(emitted);
    expect(emitted.payload.sdt).toBe("0911111111");
    expect(emitted.payload.sdt).not.toBe(BODY.sdt);
  });

  it("học viên không có sđt -> payload.sdt = null, vẫn khớp schema", async () => {
    const { service, outbox } = build(
      {},
      {
        provisionStudent: jest.fn().mockResolvedValue({
          id: 50n,
          email: BODY.email,
          hoTen: BODY.hoTen,
          sdt: null,
          created: true,
        }),
      },
    );
    await service.createEnrollment({ ...BODY, sdt: null }, "cid-9");

    const emitted = (outbox.emit as jest.Mock).mock.calls[0][1];
    enrollmentCreatedEmitSchema.parse(emitted);
    expect(emitted.payload.sdt).toBeNull();
  });

  it("cohort không tồn tại -> 404 COHORT_NOT_FOUND, KHÔNG ghi gì", async () => {
    const { service, repo, users, outbox } = build({
      lockCohortForUpdate: jest.fn().mockResolvedValue(null),
    });
    await expect(service.createEnrollment(BODY)).rejects.toMatchObject({
      code: "COHORT_NOT_FOUND",
      status: 404,
    } as Partial<HncaException>);
    expect(repo.countConsumedSeats).not.toHaveBeenCalled();
    expect(users.provisionStudent).not.toHaveBeenCalled();
    expect(outbox.emit).not.toHaveBeenCalled();
  });

  it.each(["draft", "completed", "archived"])(
    "cohort status %s -> 409 COHORT_NOT_ACCEPTING, và KHÔNG đếm sĩ số",
    async (status) => {
      const { service, repo } = build({
        lockCohortForUpdate: jest
          .fn()
          .mockResolvedValue({ id: 7n, status, capacity: 30 }),
      });
      await expect(service.createEnrollment(BODY)).rejects.toMatchObject({
        code: "COHORT_NOT_ACCEPTING",
        status: 409,
      } as Partial<HncaException>);
      // "Còn bao nhiêu chỗ" là câu hỏi vô nghĩa với lớp chưa mở; báo
      // COHORT_FULL ở đây là nói SAI lý do từ chối.
      expect(repo.countConsumedSeats).not.toHaveBeenCalled();
    },
  );

  it.each(["enrollment_open", "upcoming", "in_progress"])(
    "cohort status %s -> chấp nhận ghi danh (§8 liệt kê đúng 3 trạng thái này)",
    async (status) => {
      const { service } = build({
        lockCohortForUpdate: jest
          .fn()
          .mockResolvedValue({ id: 7n, status, capacity: 30 }),
      });
      await expect(service.createEnrollment(BODY)).resolves.toBeDefined();
    },
  );

  it("đủ chỗ cuối cùng (consumed + 1 == capacity) -> VẪN nhận", async () => {
    const { service } = build({
      countConsumedSeats: jest.fn().mockResolvedValue(29),
    });
    await expect(service.createEnrollment(BODY)).resolves.toBeDefined();
  });

  it("hết chỗ (consumed == capacity) -> 409 COHORT_FULL, KHÔNG tạo user", async () => {
    const { service, users } = build({
      countConsumedSeats: jest.fn().mockResolvedValue(30),
    });
    await expect(service.createEnrollment(BODY)).rejects.toMatchObject({
      code: "COHORT_FULL",
      status: 409,
    } as Partial<HncaException>);
    // Từ chối TRƯỚC khi tạo `nguoi_dung`: tạo row người dùng mồ côi cho một
    // suất học không bao giờ tồn tại là rác vĩnh viễn, không ai dọn.
    expect(users.provisionStudent).not.toHaveBeenCalled();
  });

  it("đã ghi danh lớp này rồi (P2002) -> 409 ALREADY_ENROLLED (INV-005)", async () => {
    const err = Object.create(
      Prisma.PrismaClientKnownRequestError.prototype,
    ) as Prisma.PrismaClientKnownRequestError;
    Object.assign(err, {
      name: "PrismaClientKnownRequestError",
      message: "Unique constraint failed",
      code: "P2002",
      clientVersion: "6.19.3",
    });
    const { service, outbox } = build({
      createEnrollment: jest.fn().mockRejectedValue(err),
    });
    await expect(service.createEnrollment(BODY)).rejects.toMatchObject({
      code: "ALREADY_ENROLLED",
      status: 409,
    } as Partial<HncaException>);
    expect(outbox.emit).not.toHaveBeenCalled();
  });

  /**
   * §8 + §2 SPEC-web: admin KHÔNG BAO GIỜ cấp danh tính. Row được tạo với
   * `auth_user_id = NULL`; học viên tự gắn khi đăng nhập Google lần đầu
   * (Account Claim). Service KHÔNG được truyền `authUserId` xuống facade.
   */
  it("KHÔNG truyền authUserId xuống facade — admin không cấp danh tính", async () => {
    const { service, users } = build();
    await service.createEnrollment(BODY);
    expect((users.provisionStudent as jest.Mock).mock.calls[0][1]).not.toHaveProperty(
      "authUserId",
    );
  });

  it("sdt bỏ trống -> null, không phải undefined", async () => {
    const { service, users } = build();
    await service.createEnrollment({ ...BODY, sdt: undefined });
    expect((users.provisionStudent as jest.Mock).mock.calls[0][1].sdt).toBeNull();
  });

  /**
   * `active` chứ không phải mặc định `pending` của DDL. CONTRA-PENDING ĐÃ
   * ĐÓNG (v4.12, Panda chốt 06/09/2026): §8 dòng `POST /v1/enrollments`
   * (`SPEC-web.md`) nay ghi thẳng `status='active'`, `activated_at=now()`.
   *
   * Lý do vẫn đáng giữ: INV-006 định nghĩa suất chiếm chỗ là
   * `status IN ('active','suspended')`, nên tạo `pending` sẽ làm chính phép
   * đếm sĩ số (mà §8 bắt khoá row để bảo vệ) trở thành vô nghĩa. Đường thanh
   * toán KHÔNG bị chặn: chỗ chừa nằm ở phép đếm — `countConsumedSeats` đã đếm
   * cả `dang_ky.orders` còn hạn giữ chỗ.
   */
  it("tạo với status `active` + activatedAt, không phải `pending`", async () => {
    const { service, repo } = build();
    await service.createEnrollment(BODY);
    const arg = (repo.createEnrollment as jest.Mock).mock.calls[0][0];
    expect(arg.status).toBe("active");
    expect(arg.activatedAt).toBeInstanceOf(Date);
  });
});
