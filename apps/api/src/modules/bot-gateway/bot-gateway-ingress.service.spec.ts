import { Prisma } from "@prisma/client";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { PrismaService } from "../../common/database/prisma.service";
import type { IdempotencyRepository } from "../../common/idempotency/idempotency.repository";
import type { IdempotencyLockContext } from "../../common/types/request-context.types";
import type { UsersService } from "../users/users.service";
import type { CohortsService } from "../cohorts/cohorts.service";
import type { CurriculumService } from "../curriculum/curriculum.service";
import type { EnrollmentService } from "../enrollment/enrollment.service";
import type { EscalationsService } from "../escalations/escalations.service";
import type { NotificationsService } from "../notifications/notifications.service";
import type { RagQueryService } from "../rag/rag-query.service";
import type { StorageService } from "../storage/storage.service";
import type { SubmissionsService } from "../submissions/submissions.service";
import type { BotGatewayRepo } from "./bot-gateway.repository";
import { BotGatewayIngressService } from "./bot-gateway-ingress.service";
import { sha256Hex } from "../../common/utils/crypto.util";
import {
  apiBot01ResponseSchema,
  apiBot02ResponseSchema,
  apiBot03ResponseSchema,
  apiBot04ResponseSchema,
  apiBot05ResponseSchema,
  apiBot06ResponseSchema,
  apiBot07ResponseSchema,
  apiBot08ResponseSchema,
  apiBot09ResponseSchema,
  apiBot10ResponseSchema,
  apiBot11ResponseSchema,
  apiBot12ResponseSchema,
  apiBot13ResponseSchema,
  apiBot14ResponseSchema,
  apiBot15ResponseSchema,
  apiBot16ResponseSchema,
  apiBot17ResponseSchema,
  apiBot18ResponseSchema,
  apiBot19ResponseSchema,
  apiBot20ResponseSchema,
  apiBot21ResponseSchema,
  apiBot22ResponseSchema,
  apiBot23ResponseSchema,
  apiBot24ResponseSchema,
  apiBot25ResponseSchema,
} from "./dto/bot-gateway-response.schemas";
import {
  createBotGatewayIngressHarness,
  makeR2Client,
} from "../../test-utils/bot-gateway-ingress-harness";

/** Cùng pattern `forms.service.spec.ts`/`submissions.service.spec.ts`: `$transaction` mock chạy callback ngay với một `tx` cố định — mock hỗ trợ NHIỀU lần gọi `$transaction` (claimUpdateLease conflict path gọi 2 lần, xem docstring Service). */
function makePrisma(): { prisma: PrismaService; tx: unknown } {
  const tx = { marker: "fake-tx" };
  const prisma = {
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(tx)),
  };
  return { prisma: prisma as unknown as PrismaService, tx };
}

function makeRepo(
  overrides: Partial<Record<keyof BotGatewayRepo, jest.Mock>> = {},
): BotGatewayRepo {
  return {
    createReceipt: jest.fn(),
    findReceipt: jest.fn(),
    reclaimExpiredLease: jest.fn(),
    renewLease: jest.fn(),
    completeReceipt: jest.fn(),
    failReceipt: jest.fn(),
    createBotInteraction: jest.fn().mockResolvedValue(undefined),
    upsertDmContext: jest.fn().mockResolvedValue(undefined),
    findCohortGroupContextByChatId: jest.fn(),
    findCohortGroupContextsByCohortIds: jest.fn().mockResolvedValue([]),
    createJoinRequest: jest.fn(),
    lockJoinRequestForUpdate: jest.fn(),
    markJoinRequestExecuted: jest.fn(),
    lockMembershipRowIfExists: jest.fn().mockResolvedValue(undefined),
    upsertMembership: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as BotGatewayRepo;
}

function makeUsersService(overrides: Partial<Record<keyof UsersService, jest.Mock>> = {}): UsersService {
  return {
    resolveBotActorByTelegramUserId: jest.fn().mockResolvedValue({ status: "not_linked" }),
    linkTelegramAccount: jest.fn(),
    ...overrides,
  } as unknown as UsersService;
}

function makeEnrollmentService(
  overrides: Partial<Record<keyof EnrollmentService, jest.Mock>> = {},
): EnrollmentService {
  return {
    hasActiveEnrollment: jest.fn().mockResolvedValue(false),
    listActiveEnrollmentCohorts: jest.fn().mockResolvedValue([]),
    getStudentProgress: jest.fn().mockResolvedValue({ progress: {} }),
    ...overrides,
  } as unknown as EnrollmentService;
}

function makeCohortsService(
  overrides: Partial<Record<keyof CohortsService, jest.Mock>> = {},
): CohortsService {
  return {
    getUpcomingSessionsForStudent: jest.fn().mockResolvedValue([]),
    getStaffCohortSummary: jest.fn().mockResolvedValue({}),
    ...overrides,
  } as unknown as CohortsService;
}

function makeCurriculumService(
  overrides: Partial<Record<keyof CurriculumService, jest.Mock>> = {},
): CurriculumService {
  return {
    getLessonResources: jest.fn().mockResolvedValue({}),
    getContextCacheDigest: jest.fn().mockResolvedValue({}),
    ...overrides,
  } as unknown as CurriculumService;
}

function makeRagQueryService(
  overrides: Partial<Record<keyof RagQueryService, jest.Mock>> = {},
): RagQueryService {
  return {
    queryKnowledge: jest.fn().mockResolvedValue({ results: [] }),
    ...overrides,
  } as unknown as RagQueryService;
}

function makeNotificationsService(
  overrides: Partial<Record<keyof NotificationsService, jest.Mock>> = {},
): NotificationsService {
  return {
    updatePreferences: jest.fn().mockResolvedValue({
      success: true,
      preferences: {
        notify_reminders: true,
        timezone: "Asia/Ho_Chi_Minh",
        quiet_hours_enabled: false,
        quiet_hours_start: "22:00",
        quiet_hours_end: "07:00",
      },
    }),
    ...overrides,
  } as unknown as NotificationsService;
}

/** B14 — mock tối thiểu, các test route cũ (B12/B13) không chạm 2 service này. */
function makeStorageService(
  overrides: Partial<Record<keyof StorageService, jest.Mock>> = {},
): StorageService {
  return {
    attachUploadsToSubmission: jest.fn(),
    createUploadIntent: jest.fn(),
    ...overrides,
  } as unknown as StorageService;
}

function makeSubmissionsService(
  overrides: Partial<Record<keyof SubmissionsService, jest.Mock>> = {},
): SubmissionsService {
  return {
    submitAssignment: jest.fn(),
    // D23 — `submitAssignmentInTx` (gộp đọc+HEAD+ghi trong một `tx`) đã bị xoá khỏi
    // `SubmissionsService`; `submitAssignmentViaBot` giờ gọi hai hàm công khai tách rời theo ranh
    // giới transaction, xem `describe("BotGatewayIngressService.submitAssignmentViaBot", ...)`.
    resolveSubmissionContext: jest.fn(),
    writeSubmission: jest.fn(),
    reviewSubmission: jest.fn(),
    getOpenAssignments: jest.fn().mockResolvedValue([]),
    ...overrides,
  } as unknown as SubmissionsService;
}

/** B15 — mock tối thiểu, các test route cũ (B12/B13/B14) không chạm module này. */
function makeEscalationsService(
  overrides: Partial<Record<keyof EscalationsService, jest.Mock>> = {},
): EscalationsService {
  return {
    createTicket: jest.fn(),
    resolveStaffReply: jest.fn(),
    assignTicket: jest.fn(),
    reopenTicket: jest.fn(),
    resolveTicket: jest.fn(),
    appendMessage: jest.fn(),
    getOpenTicketsForActor: jest.fn().mockResolvedValue({ tickets: [] }),
    ...overrides,
  } as unknown as EscalationsService;
}

/** Phase 2 (§9.3) — API-BOT-06..08 PHẢI gọi `verifyAndComplete` trong cùng transaction (xem docstring Service, bug thật phát hiện qua review_diff B12 lượt 1). */
function makeIdempotencyRepo(
  overrides: Partial<Record<keyof IdempotencyRepository, jest.Mock>> = {},
): IdempotencyRepository {
  return {
    reserve: jest.fn(),
    verifyLock: jest.fn().mockResolvedValue(undefined),
    verifyAndComplete: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as IdempotencyRepository;
}

/** Giả lập `req.idempotencyLock` do `IdempotencyPreReservationInterceptor` gắn (Phase 1, §9.2) — Controller truyền nguyên trạng vào Service. */
const FAKE_LOCK: IdempotencyLockContext = {
  serviceName: "bot",
  route: "/v1/bot/join-requests/authorize",
  idempotencyKey: "idem-key-1",
  requestHash: "hash-1",
  lockToken: "lock-tok-1",
  lockGeneration: 1n,
};

const P2002 = new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
  code: "P2002",
  clientVersion: "test",
});

describe("BotGatewayIngressService.claimUpdateLease", () => {
  it("update_id chưa từng claim -> INSERT thành công, status=granted", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      createReceipt: jest.fn().mockResolvedValue({
        updateId: 1001n,
        status: "processing",
        leaseToken: "tok-1",
        leaseGeneration: 1n,
        leaseExpiresAt: new Date("2026-08-20T10:00:30.000Z"),
      }),
    });
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      makeIdempotencyRepo(),
    );

    const result = await service.claimUpdateLease({
      updateId: 1001n,
      updateType: "message",
      leaseTtlMs: 30000,
    });

    // review_diff B12 lượt 2: response phải snake_case khớp literal SPEC-api
    // §13.2, KHÔNG phải camelCase nội bộ.
    expect(result).toEqual({
      status: "granted",
      lease_token: "tok-1",
      lease_generation: 1,
      expires_at: "2026-08-20T10:00:30.000Z",
    });
  });

  it("update_id đã completed -> status=ignore (Fast ACK), tách 2 transaction riêng cho nhánh conflict", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      createReceipt: jest.fn().mockRejectedValue(P2002),
      findReceipt: jest.fn().mockResolvedValue({
        updateId: 1001n,
        status: "completed",
        leaseToken: "tok-old",
        leaseGeneration: 1n,
        leaseExpiresAt: new Date(Date.now() - 1000),
      }),
    });
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      makeIdempotencyRepo(),
    );

    const result = await service.claimUpdateLease({
      updateId: 1001n,
      updateType: "message",
      leaseTtlMs: 30000,
    });

    expect(result).toEqual({ status: "ignore" });
    // Bug thật phát hiện qua review_diff B12 lượt 1: KHÔNG được tái dùng
    // transaction đã abort — `$transaction` phải được gọi 2 LẦN riêng biệt
    // (1 lần cho INSERT lỗi P2002, 1 lần MỚI cho SELECT/reclaim).
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
  });

  it("update_id đang processing, lease còn sống -> 409 LEASE_LOST", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      createReceipt: jest.fn().mockRejectedValue(P2002),
      findReceipt: jest.fn().mockResolvedValue({
        updateId: 1001n,
        status: "processing",
        leaseToken: "tok-active",
        leaseGeneration: 1n,
        leaseExpiresAt: new Date(Date.now() + 20000),
      }),
    });
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      makeIdempotencyRepo(),
    );

    await expect(
      service.claimUpdateLease({ updateId: 1001n, updateType: "message", leaseTtlMs: 30000 }),
    ).rejects.toMatchObject({ code: "LEASE_LOST" });
  });

  it("update_id đang processing, lease đã hết hạn -> reclaim thành công, status=granted với generation+1", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      createReceipt: jest.fn().mockRejectedValue(P2002),
      findReceipt: jest.fn().mockResolvedValue({
        updateId: 1001n,
        status: "processing",
        leaseToken: "tok-expired",
        leaseGeneration: 2n,
        leaseExpiresAt: new Date(Date.now() - 5000),
      }),
      reclaimExpiredLease: jest.fn().mockResolvedValue(1),
    });
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      makeIdempotencyRepo(),
    );

    const result = await service.claimUpdateLease({
      updateId: 1001n,
      updateType: "message",
      leaseTtlMs: 30000,
    });

    expect(result.status).toBe("granted");
    if (result.status === "granted") {
      expect(result.lease_generation).toBe(3);
    }
  });

  it("reclaim thua race (affected=0) -> 409 LEASE_LOST", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      createReceipt: jest.fn().mockRejectedValue(P2002),
      findReceipt: jest.fn().mockResolvedValue({
        updateId: 1001n,
        status: "processing",
        leaseToken: "tok-expired",
        leaseGeneration: 2n,
        leaseExpiresAt: new Date(Date.now() - 5000),
      }),
      reclaimExpiredLease: jest.fn().mockResolvedValue(0),
    });
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      makeIdempotencyRepo(),
    );

    await expect(
      service.claimUpdateLease({ updateId: 1001n, updateType: "message", leaseTtlMs: 30000 }),
    ).rejects.toMatchObject({ code: "LEASE_LOST" });
  });
});

describe("BotGatewayIngressService B16 pure adapter", () => {
  function makeB16Service(overrides: {
    cohorts?: CohortsService;
    enrollment?: EnrollmentService;
    curriculum?: CurriculumService;
    notifications?: NotificationsService;
    idempotency?: IdempotencyRepository;
  } = {}) {
    const { prisma, tx } = makePrisma();
    const idempotency = overrides.idempotency ?? makeIdempotencyRepo();
    const service = new BotGatewayIngressService(
      prisma,
      makeRepo(),
      makeUsersService(),
      overrides.enrollment ?? makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      idempotency,
      overrides.cohorts ?? makeCohortsService(),
      overrides.curriculum ?? makeCurriculumService(),
      overrides.notifications ?? makeNotificationsService(),
    );
    return { service, tx, idempotency };
  }

  it("API-BOT-18/19/21/22/23 delegate without adding business logic", async () => {
    const cohorts = makeCohortsService({
      getUpcomingSessionsForStudent: jest.fn().mockResolvedValue([]),
      getStaffCohortSummary: jest.fn().mockResolvedValue({ cohort_id: 7 }),
    });
    const enrollment = makeEnrollmentService({
      getStudentProgress: jest.fn().mockResolvedValue({ progress: { cohort_id: 7 } }),
    });
    const curriculum = makeCurriculumService({
      getLessonResources: jest.fn().mockResolvedValue({ session_order: 1 }),
      getContextCacheDigest: jest.fn().mockResolvedValue({ cohort_id: 7 }),
    });
    const { service } = makeB16Service({ cohorts, enrollment, curriculum });
    await service.getUpcomingSessions({ actorUserId: 42n, cohortId: null, limit: 2 });
    await service.getStudentProgress({ actorUserId: 42n, cohortId: 7n });
    await service.getLessonResources({ actorUserId: 42n, cohortId: 7n, sessionOrder: 1 });
    await service.getContextCacheDigest({ cohortId: 7n });
    await service.getStaffCohortSummary({ actorUserId: 9n, cohortId: 7n, isAdminBypass: true });
    expect(cohorts.getUpcomingSessionsForStudent).toHaveBeenCalledWith(42n, null, 2);
    expect(enrollment.getStudentProgress).toHaveBeenCalledWith(42n, 7n);
    expect(curriculum.getLessonResources).toHaveBeenCalledWith(42n, 7n, 1);
    expect(curriculum.getContextCacheDigest).toHaveBeenCalledWith(7n);
    expect(cohorts.getStaffCohortSummary).toHaveBeenCalledWith(7n, 9n, true);
  });

  it("API-BOT-20 keeps domain write and idempotency completion in same tx and threads correlationId", async () => {
    const notifications = makeNotificationsService();
    const idempotency = makeIdempotencyRepo();
    const { service, tx } = makeB16Service({ notifications, idempotency });
    const result = await service.updatePreferences(
      { actorUserId: 42n, notifyReminders: false },
      FAKE_LOCK,
      "cid-20",
    );
    expect(idempotency.verifyLock).toHaveBeenCalledWith(tx, expect.any(Object));
    expect(notifications.updatePreferences).toHaveBeenCalledWith(
      tx,
      42n,
      expect.objectContaining({ notifyReminders: false }),
      "cid-20",
    );
    expect(idempotency.verifyAndComplete).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ responseStatus: 200, responseBody: result }),
    );
  });
});

describe("BotGatewayIngressService.renewUpdateLease", () => {
  it("CAS khớp -> status=renewed", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({ renewLease: jest.fn().mockResolvedValue(1) });
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      makeIdempotencyRepo(),
    );

    const result = await service.renewUpdateLease({
      updateId: 1001n,
      leaseToken: "tok-1",
      leaseGeneration: 1n,
      extendTtlMs: 30000,
    });

    expect(result.status).toBe("renewed");
  });

  it("CAS affected=0 (token/generation lệch) -> 409 LEASE_LOST", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({ renewLease: jest.fn().mockResolvedValue(0) });
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      makeIdempotencyRepo(),
    );

    await expect(
      service.renewUpdateLease({ updateId: 1001n, leaseToken: "tok-1", leaseGeneration: 1n, extendTtlMs: 30000 }),
    ).rejects.toMatchObject({ code: "LEASE_LOST" });
  });
});

describe("BotGatewayIngressService.completeUpdate", () => {
  const HEADERS = {
    telegramUserId: "111",
    telegramChatId: "222",
    messageThreadId: "0",
    telegramUpdateId: "1001",
  };

  it("CAS khớp -> status=completed, INSERT bot_interactions với userId=null (Class B), action KHÔNG bị persist ở BẤT KỲ cột nào", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({ completeReceipt: jest.fn().mockResolvedValue(1) });
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      makeIdempotencyRepo(),
    );

    const result = await service.completeUpdate(
      {
        updateId: 1001n,
        leaseToken: "tok-1",
        leaseGeneration: 1n,
        executionSummary: { action: "reply_schedule", tokensUsed: 42, latencyMs: 120 },
      },
      HEADERS,
      "cid-1",
    );

    expect(result).toEqual({ success: true, status: "completed" });
    expect(repo.createBotInteraction).toHaveBeenCalledWith(
      expect.objectContaining({
        telegramUserId: 111n,
        telegramChatId: 222n,
        messageThreadId: 0n,
        interactionType: "system_event",
        intentClassified: null,
        completionTokens: 42,
        promptTokens: 0,
        correlationId: "cid-1",
      }),
      expect.anything(),
    );
    // Zero Raw BTVN invariant (bug thật phát hiện qua review_diff B12 —
    // lượt 1 bắt summaryContent, lượt 3 chỉ ra cắt độ dài rồi đặt vào
    // intentClassified VẪN là lộ đường) — `execution_summary.action` do
    // client tự chọn KHÔNG được xuất hiện ở BẤT KỲ giá trị nào truyền cho
    // `createBotInteraction`, không chỉ riêng `summaryContent`.
    const call = (repo.createBotInteraction as jest.Mock).mock.calls[0][0] as Record<
      string,
      unknown
    >;
    for (const value of Object.values(call)) {
      if (typeof value === "string") {
        expect(value).not.toContain("reply_schedule");
      }
    }
  });

  it("CAS affected=0 -> 409 LEASE_LOST, KHÔNG insert bot_interactions", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({ completeReceipt: jest.fn().mockResolvedValue(0) });
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      makeIdempotencyRepo(),
    );

    await expect(
      service.completeUpdate(
        {
          updateId: 1001n,
          leaseToken: "tok-1",
          leaseGeneration: 1n,
          executionSummary: { action: "x", tokensUsed: 0, latencyMs: 0 },
        },
        HEADERS,
        "cid-1",
      ),
    ).rejects.toMatchObject({ code: "LEASE_LOST" });
    expect(repo.createBotInteraction).not.toHaveBeenCalled();
  });
});

describe("BotGatewayIngressService.failUpdate", () => {
  it("failure_mode=dead_letter, CAS khớp -> status=dead_letter", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({ failReceipt: jest.fn().mockResolvedValue(1) });
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      makeIdempotencyRepo(),
    );

    const result = await service.failUpdate({
      updateId: 1001n,
      leaseToken: "tok-1",
      leaseGeneration: 1n,
      failureMode: "dead_letter",
      errorMessage: "boom",
    });

    expect(result).toEqual({ success: true, status: "dead_letter" });
  });

  it("failure_mode=retry, CAS khớp -> status=retry (response, KHÔNG phải cột DB literal)", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({ failReceipt: jest.fn().mockResolvedValue(1) });
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      makeIdempotencyRepo(),
    );

    const result = await service.failUpdate({
      updateId: 1001n,
      leaseToken: "tok-1",
      leaseGeneration: 1n,
      failureMode: "retry",
      errorMessage: "timeout",
    });

    expect(result).toEqual({ success: true, status: "retry" });
  });

  it("CAS affected=0 -> 409 LEASE_LOST", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({ failReceipt: jest.fn().mockResolvedValue(0) });
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      makeIdempotencyRepo(),
    );

    await expect(
      service.failUpdate({ updateId: 1001n, leaseToken: "tok-1", leaseGeneration: 1n, failureMode: "retry", errorMessage: "x" }),
    ).rejects.toMatchObject({ code: "LEASE_LOST" });
  });

  it("§11.4 Zero-Sensitive Logging: error_message client-controlled KHÔNG được forward vào failReceipt (chỉ failureMode)", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({ failReceipt: jest.fn().mockResolvedValue(1) });
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      makeIdempotencyRepo(),
    );

    await service.failUpdate({
      updateId: 1001n,
      leaseToken: "tok-1",
      leaseGeneration: 1n,
      failureMode: "dead_letter",
      errorMessage: "line1\nline2\tafter-tab — có thể chứa token/presigned URL",
    });

    // Bug thật phát hiện qua review_diff B12 lượt 5: lượt 4 chỉ "sanitize"
    // (cắt độ dài + gộp control char) nhưng vẫn lưu nguyên nội dung
    // printable do client kiểm soát — trái migration 007 dòng 139
    // ("Sanitized metadata only — KHÔNG chứa nội dung tin nhắn") và §11.4
    // Zero-Sensitive Logging. Fix triệt để: KHÔNG forward `errorMessage`
    // (dù đã sanitize hay chưa) vào `failReceipt` — object truyền vào CHỈ
    // có đúng 1 field `failureMode`.
    expect(repo.failReceipt).toHaveBeenCalledWith(
      1001n,
      "tok-1",
      1n,
      { failureMode: "dead_letter" },
      expect.anything(),
    );
  });
});

describe("BotGatewayIngressService.authorizeJoinRequest", () => {
  const INPUT = { telegramChatId: 222n, telegramUserId: 111n, telegramUpdateId: 1001n };

  it("không có telegram_contexts cohort_group -> decline NO_COHORT_CONTEXT, vẫn verifyAndComplete Phase 2", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findCohortGroupContextByChatId: jest.fn().mockResolvedValue(null),
      createJoinRequest: jest.fn().mockResolvedValue({ id: 500n }),
    });
    const idempotencyRepo = makeIdempotencyRepo();
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      idempotencyRepo,
    );

    const result = await service.authorizeJoinRequest(INPUT, FAKE_LOCK);

    expect(result.decision).toBe("decline");
    expect(result.reason).toBe("NO_COHORT_CONTEXT");
    expect(result.user_id).toBeUndefined();
    // §7 bước 1 — verify SỚM, TRƯỚC business writes (bug thật phát hiện
    // qua review_diff B12 lượt 4: chỉ verify Ở CUỐI, trái thứ tự §7).
    expect(idempotencyRepo.verifyLock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        serviceName: "bot",
        route: FAKE_LOCK.route,
        idempotencyKey: FAKE_LOCK.idempotencyKey,
        lockToken: FAKE_LOCK.lockToken,
        lockGeneration: FAKE_LOCK.lockGeneration,
      }),
    );
    // Phase 2 (§9.3) — bug thật phát hiện qua review_diff B12 lượt 1: thiếu
    // gọi verifyAndComplete khiến idempotency_records không bao giờ
    // 'completed'. PHẢI gọi kể cả nhánh decline (không phải exception).
    expect(idempotencyRepo.verifyAndComplete).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        serviceName: "bot",
        route: FAKE_LOCK.route,
        idempotencyKey: FAKE_LOCK.idempotencyKey,
        lockToken: FAKE_LOCK.lockToken,
        lockGeneration: FAKE_LOCK.lockGeneration,
        responseStatus: 200,
      }),
    );
  });

  it("context cohort_group đã bị deactivate (is_active=false, vd replace_existing) -> decline NO_COHORT_CONTEXT, KHÔNG auto-approve (bug thật review_diff Việc 4)", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findCohortGroupContextByChatId: jest
        .fn()
        .mockResolvedValue({ id: 1n, contextType: "cohort_group", cohortId: 10n, isActive: false }),
      createJoinRequest: jest.fn().mockResolvedValue({ id: 500n }),
    });
    const idempotencyRepo = makeIdempotencyRepo();
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      idempotencyRepo,
    );

    const result = await service.authorizeJoinRequest(INPUT, FAKE_LOCK);

    expect(result.decision).toBe("decline");
    expect(result.reason).toBe("NO_COHORT_CONTEXT");
    expect(result.user_id).toBeUndefined();
  });

  it("có context nhưng telegram_user chưa link -> decline TELEGRAM_ACCOUNT_NOT_LINKED", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findCohortGroupContextByChatId: jest
        .fn()
        .mockResolvedValue({ id: 1n, contextType: "cohort_group", cohortId: 10n, isActive: true }),
      createJoinRequest: jest.fn().mockResolvedValue({ id: 500n }),
    });
    const users = makeUsersService({ resolveBotActorByTelegramUserId: jest.fn().mockResolvedValue({ status: "not_linked" }) });
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      users,
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      makeIdempotencyRepo(),
    );

    const result = await service.authorizeJoinRequest(INPUT, FAKE_LOCK);

    expect(result.reason).toBe("TELEGRAM_ACCOUNT_NOT_LINKED");
  });

  it("linked nhưng không có active enrollment -> decline NO_ACTIVE_ENROLLMENT", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findCohortGroupContextByChatId: jest
        .fn()
        .mockResolvedValue({ id: 1n, contextType: "cohort_group", cohortId: 10n, isActive: true }),
      createJoinRequest: jest.fn().mockResolvedValue({ id: 500n }),
    });
    const users = makeUsersService({
      resolveBotActorByTelegramUserId: jest.fn().mockResolvedValue({ status: "ok", actor: { userId: "42", telegramUserId: "111", roles: [] } }),
    });
    const enrollment = makeEnrollmentService({ hasActiveEnrollment: jest.fn().mockResolvedValue(false) });
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      users,
      enrollment,
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      makeIdempotencyRepo(),
    );

    const result = await service.authorizeJoinRequest(INPUT, FAKE_LOCK);

    expect(result.reason).toBe("NO_ACTIVE_ENROLLMENT");
  });

  /**
   * CHỖ NẶNG NHẤT của lỗ hổng `is_active` (đóng 07/09/2026).
   *
   * Trước bản vá, một học viên ĐÃ BỊ VÔ HIỆU HOÁ mà còn enrollment `active` đi thẳng xuống nhánh
   * `approve` — tức Bot Gateway tự động DUYỆT HỌ VÀO NHÓM Telegram của lớp. Vô hiệu hoá tài khoản
   * không những không đuổi được người ta ra, mà còn không ngăn được họ vào.
   *
   * Từ chối bằng `decline` trong body 200, KHÔNG phải lỗi HTTP: §13.2 đóng băng điều đó
   * ("Normal authorization denial MUST remain HTTP 200 with decision: decline").
   */
  it("BOT-ACTOR-07: đã liên kết nhưng `is_active=false` -> decline ACCOUNT_DEACTIVATED, KHÔNG approve", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findCohortGroupContextByChatId: jest
        .fn()
        .mockResolvedValue({ id: 1n, contextType: "cohort_group", cohortId: 10n, isActive: true }),
      createJoinRequest: jest.fn().mockResolvedValue({ id: 500n }),
    });
    const users = makeUsersService({
      resolveBotActorByTelegramUserId: jest
        .fn()
        .mockResolvedValue({ status: "deactivated", userId: "42" }),
    });
    // Enrollment CÒN active — đây chính là ca cũ đi thẳng tới `approve`.
    const enrollment = makeEnrollmentService({
      hasActiveEnrollment: jest.fn().mockResolvedValue(true),
    });
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      users,
      enrollment,
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      makeIdempotencyRepo(),
    );

    const result = await service.authorizeJoinRequest(INPUT, FAKE_LOCK);

    expect(result.decision).toBe("decline");
    expect(result.reason).toBe("ACCOUNT_DEACTIVATED");
    // KHÔNG được hỏi enrollment nữa: quyết định đã xong ở bước danh tính. Hỏi tiếp là để ngỏ
    // đường cho một lần refactor sau vô tình lật ngược thứ tự và cho `approve` thắng.
    expect(enrollment.hasActiveEnrollment).not.toHaveBeenCalled();
  });

  it("linked + active enrollment -> approve ACTIVE_ENROLLMENT_VERIFIED, trả user_id/cohort_id/decision_nonce (number, snake_case)", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findCohortGroupContextByChatId: jest
        .fn()
        .mockResolvedValue({ id: 1n, contextType: "cohort_group", cohortId: 10n, isActive: true }),
      createJoinRequest: jest.fn().mockResolvedValue({ id: 500n }),
    });
    const users = makeUsersService({
      resolveBotActorByTelegramUserId: jest.fn().mockResolvedValue({ status: "ok", actor: { userId: "42", telegramUserId: "111", roles: [] } }),
    });
    const enrollment = makeEnrollmentService({ hasActiveEnrollment: jest.fn().mockResolvedValue(true) });
    const idempotencyRepo = makeIdempotencyRepo();
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      users,
      enrollment,
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      idempotencyRepo,
    );

    const result = await service.authorizeJoinRequest(INPUT, FAKE_LOCK);

    expect(result.decision).toBe("approve");
    expect(result.reason).toBe("ACTIVE_ENROLLMENT_VERIFIED");
    // `number`, KHÔNG `string` — khớp literal `z.number()` SPEC-api §13.2
    // (khác convention Web BigInt-as-string, xem docstring type).
    expect(result.user_id).toBe(42);
    expect(result.cohort_id).toBe(10);
    expect(typeof result.decision_nonce).toBe("string");
    expect(repo.createJoinRequest).toHaveBeenCalledWith(
      expect.objectContaining({ decision: "approve", userId: 42n, cohortId: 10n }),
      expect.anything(),
    );
    // Phase 2 replay (interceptor `case "replay"`) trả THẲNG lại
    // `response_body` đã lưu — PHẢI là chính object snake_case này, không
    // phải bản camelCase nội bộ nào khác (bug thật phát hiện qua
    // review_diff B12 lượt 2).
    expect(idempotencyRepo.verifyAndComplete).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        responseBody: expect.objectContaining({ user_id: 42, cohort_id: 10 }),
      }),
    );
  });

  it("P2002 trên telegram_update_id (race) -> 409 CONCURRENT_REQUEST_IN_PROGRESS, KHÔNG verifyAndComplete", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findCohortGroupContextByChatId: jest.fn().mockResolvedValue(null),
      createJoinRequest: jest.fn().mockRejectedValue(P2002),
    });
    const idempotencyRepo = makeIdempotencyRepo();
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      idempotencyRepo,
    );

    await expect(service.authorizeJoinRequest(INPUT, FAKE_LOCK)).rejects.toMatchObject({
      code: "CONCURRENT_REQUEST_IN_PROGRESS",
    });
    expect(idempotencyRepo.verifyAndComplete).not.toHaveBeenCalled();
  });
});

describe("BotGatewayIngressService.completeJoinRequest", () => {
  const nonce = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";

  it("không tìm thấy join request -> 403 INVALID_DECISION_NONCE", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({ lockJoinRequestForUpdate: jest.fn().mockResolvedValue(null) });
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      makeIdempotencyRepo(),
    );

    await expect(
      service.completeJoinRequest(
        {
          joinRequestId: 500n,
          decisionNonce: nonce,
          actionExecuted: "approve",
          executionStatus: "executed_success",
        },
        FAKE_LOCK,
      ),
    ).rejects.toMatchObject({ code: "INVALID_DECISION_NONCE" });
  });

  it("action_executed khác decision đã đóng băng -> 400 ACTION_MISMATCH_WITH_DECISION", async () => {
    const { prisma } = makePrisma();
    const { sha256Hex } = jest.requireActual("../../common/utils/crypto.util");
    const repo = makeRepo({
      lockJoinRequestForUpdate: jest.fn().mockResolvedValue({
        id: 500n,
        telegramUserId: 111n,
        telegramChatId: 222n,
        userId: 42n,
        cohortId: 10n,
        decision: "decline",
        decisionNonceHash: sha256Hex(nonce),
        executionStatus: "pending",
      }),
    });
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      makeIdempotencyRepo(),
    );

    await expect(
      service.completeJoinRequest(
        {
          joinRequestId: 500n,
          decisionNonce: nonce,
          actionExecuted: "approve",
          executionStatus: "executed_success",
        },
        FAKE_LOCK,
      ),
    ).rejects.toMatchObject({ code: "ACTION_MISMATCH_WITH_DECISION" });
  });

  it("approve + executed_success -> upsert membership='member', response membership_status='member', verifyAndComplete Phase 2", async () => {
    const { prisma } = makePrisma();
    const { sha256Hex } = jest.requireActual("../../common/utils/crypto.util");
    const repo = makeRepo({
      lockJoinRequestForUpdate: jest.fn().mockResolvedValue({
        id: 500n,
        telegramUserId: 111n,
        telegramChatId: 222n,
        userId: 42n,
        cohortId: 10n,
        decision: "approve",
        decisionNonceHash: sha256Hex(nonce),
        executionStatus: "pending",
      }),
      markJoinRequestExecuted: jest.fn().mockResolvedValue(1),
    });
    const idempotencyRepo = makeIdempotencyRepo();
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      idempotencyRepo,
    );

    const result = await service.completeJoinRequest(
      {
        joinRequestId: 500n,
        decisionNonce: nonce,
        actionExecuted: "approve",
        executionStatus: "executed_success",
      },
      FAKE_LOCK,
    );

    expect(result).toEqual({ success: true, membership_status: "member" });
    expect(repo.upsertMembership).toHaveBeenCalledWith(
      { userId: 42n, telegramChatId: 222n, membershipStatus: "member" },
      expect.anything(),
    );
    expect(idempotencyRepo.verifyAndComplete).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ serviceName: "bot", responseStatus: 200 }),
    );
  });

  it("decline -> response membershipStatus='rejected', KHÔNG upsert membership", async () => {
    const { prisma } = makePrisma();
    const { sha256Hex } = jest.requireActual("../../common/utils/crypto.util");
    const repo = makeRepo({
      lockJoinRequestForUpdate: jest.fn().mockResolvedValue({
        id: 500n,
        telegramUserId: 111n,
        telegramChatId: 222n,
        userId: null,
        cohortId: null,
        decision: "decline",
        decisionNonceHash: sha256Hex(nonce),
        executionStatus: "pending",
      }),
      markJoinRequestExecuted: jest.fn().mockResolvedValue(1),
    });
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      makeIdempotencyRepo(),
    );

    const result = await service.completeJoinRequest(
      {
        joinRequestId: 500n,
        decisionNonce: nonce,
        actionExecuted: "decline",
        executionStatus: "executed_success",
      },
      FAKE_LOCK,
    );

    expect(result).toEqual({ success: true, membership_status: "rejected" });
    expect(repo.upsertMembership).not.toHaveBeenCalled();
  });

  it("CAS markJoinRequestExecuted affected=0 (đã complete trước) -> 409 CONCURRENT_REQUEST_IN_PROGRESS", async () => {
    const { prisma } = makePrisma();
    const { sha256Hex } = jest.requireActual("../../common/utils/crypto.util");
    const repo = makeRepo({
      lockJoinRequestForUpdate: jest.fn().mockResolvedValue({
        id: 500n,
        telegramUserId: 111n,
        telegramChatId: 222n,
        userId: 42n,
        cohortId: 10n,
        decision: "approve",
        decisionNonceHash: sha256Hex(nonce),
        executionStatus: "executed_success",
      }),
      markJoinRequestExecuted: jest.fn().mockResolvedValue(0),
    });
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      makeIdempotencyRepo(),
    );

    await expect(
      service.completeJoinRequest(
        {
          joinRequestId: 500n,
          decisionNonce: nonce,
          actionExecuted: "approve",
          executionStatus: "executed_success",
        },
        FAKE_LOCK,
      ),
    ).rejects.toMatchObject({ code: "CONCURRENT_REQUEST_IN_PROGRESS" });
  });
});

describe("BotGatewayIngressService.syncMembership", () => {
  it("telegram_user chưa link -> 200 {success:true, updated:false, message} (CONTRA-11 đóng), verifyAndComplete Phase 2 vẫn chạy, KHÔNG upsert/lock membership", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo();
    const users = makeUsersService({ resolveBotActorByTelegramUserId: jest.fn().mockResolvedValue({ status: "not_linked" }) });
    const idempotencyRepo = makeIdempotencyRepo();
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      users,
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      idempotencyRepo,
    );

    const result = await service.syncMembership(
      {
        telegramChatId: 222n,
        telegramUserId: 111n,
        newStatus: "member",
        rawTelegramStatus: "member",
      },
      FAKE_LOCK,
    );

    expect(result).toEqual({
      success: true,
      updated: false,
      message: "Vui lòng liên hệ đội ngũ hỗ trợ.",
    });
    expect(repo.lockMembershipRowIfExists).not.toHaveBeenCalled();
    expect(repo.upsertMembership).not.toHaveBeenCalled();
    expect(idempotencyRepo.verifyAndComplete).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ serviceName: "bot", responseStatus: 200 }),
    );
  });

  it("BOT-ACTOR-08: sync membership với tài khoản `is_active=false` -> no-op 200, KHÔNG upsert", async () => {
    // Đi CHUNG nhánh với người lạ: cả hai đều là "không có ai hợp lệ để gắn membership vào".
    // Giữ nguyên hợp đồng CONTRA-11 (`200 {success:true, updated:false}`) thay vì đẻ mã lỗi mới
    // cho một route SYNC NỘI BỘ — người gọi là Bot Gateway backend, không phải học viên, nên một
    // mã lỗi ở đây chẳng ai đọc mà lại phá contract đã freeze.
    const { prisma } = makePrisma();
    const repo = makeRepo();
    const users = makeUsersService({
      resolveBotActorByTelegramUserId: jest
        .fn()
        .mockResolvedValue({ status: "deactivated", userId: "42" }),
    });
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      users,
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      makeIdempotencyRepo(),
    );

    const result = await service.syncMembership(
      {
        telegramChatId: 222n,
        telegramUserId: 111n,
        newStatus: "member",
        rawTelegramStatus: "member",
      },
      FAKE_LOCK,
    );

    expect(result).toEqual({ success: true, updated: false, message: expect.any(String) });
    // Chốt CẢ HAI: khoá row và ghi row. `lockMembershipRowIfExists` một mình chưa đủ — một bản
    // sửa sau bỏ khoá mà vẫn upsert thì test cũ vẫn xanh trong khi tài khoản bị vô hiệu hoá vẫn
    // được ghi vào nhóm (review độc lập vòng 2 bắt).
    expect(repo.lockMembershipRowIfExists).not.toHaveBeenCalled();
    expect(repo.upsertMembership).not.toHaveBeenCalled();
  });

  it("telegram_user đã link -> upsert membership, success/updated=true, verifyAndComplete Phase 2", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo();
    const users = makeUsersService({
      resolveBotActorByTelegramUserId: jest.fn().mockResolvedValue({ status: "ok", actor: { userId: "42", telegramUserId: "111", roles: [] } }),
    });
    const idempotencyRepo = makeIdempotencyRepo();
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      users,
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      idempotencyRepo,
    );

    const result = await service.syncMembership(
      {
        telegramChatId: 222n,
        telegramUserId: 111n,
        newStatus: "kicked",
        rawTelegramStatus: "kicked",
      },
      FAKE_LOCK,
    );

    expect(result).toEqual({ success: true, updated: true });
    // §18 Row-Lock Matrix — "Telegram Membership Sync" phải lock
    // `telegram_chat_memberships` (bug thật phát hiện qua review_diff B12
    // lượt 4).
    expect(repo.lockMembershipRowIfExists).toHaveBeenCalledWith(
      42n,
      222n,
      expect.anything(),
    );
    expect(repo.upsertMembership).toHaveBeenCalledWith(
      { userId: 42n, telegramChatId: 222n, membershipStatus: "kicked" },
      expect.anything(),
    );
    expect(idempotencyRepo.verifyAndComplete).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ serviceName: "bot", responseStatus: 200 }),
    );
  });
});

describe("BotGatewayIngressService.linkTelegramAccount", () => {
  const LINK_INPUT = {
    linkToken: "a".repeat(20),
    telegramUserId: 987654321n,
    telegramUsername: "hung_ai",
  };

  it("link thành công, active enrollment có cohort_group context -> allowed_contexts khớp cohort, Phase 2 completion", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findCohortGroupContextsByCohortIds: jest.fn().mockResolvedValue([
        { cohortId: 12n, telegramChatId: -1001987654321n, title: "HNCA K01 - Lớp Học Chính" },
      ]),
    });
    const users = makeUsersService({
      linkTelegramAccount: jest.fn().mockResolvedValue({
        userId: 105n,
        hoTen: "Nguyễn Hưng",
        email: "hung@example.com",
      }),
    });
    const enrollment = makeEnrollmentService({
      listActiveEnrollmentCohorts: jest
        .fn()
        .mockResolvedValue([{ cohortId: 12n, cohortCode: "HNCA-K01" }]),
    });
    const idempotencyRepo = makeIdempotencyRepo();
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      users,
      enrollment,
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      idempotencyRepo,
    );

    const result = await service.linkTelegramAccount(LINK_INPUT, FAKE_LOCK);

    // Khớp NGUYÊN VĂN response example SPEC-cross-core-bot.md §"API-BOT-01".
    expect(result).toEqual({
      success: true,
      user_id: 105,
      ho_ten: "Nguyễn Hưng",
      email: "hung@example.com",
      allowed_contexts: [
        {
          cohort_id: 12,
          cohort_code: "HNCA-K01",
          telegram_chat_id: -1001987654321,
          context_type: "cohort_group",
          title: "HNCA K01 - Lớp Học Chính",
        },
      ],
    });
    expect(users.linkTelegramAccount).toHaveBeenCalledWith(
      expect.anything(),
      LINK_INPUT,
    );
    expect(enrollment.listActiveEnrollmentCohorts).toHaveBeenCalledWith(
      expect.anything(),
      105n,
    );
    expect(idempotencyRepo.verifyAndComplete).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ serviceName: "bot", responseStatus: 200 }),
    );
  });

  it("B-TG-CTX (Việc 4): ghi context_type='dm' cùng transaction, telegramChatId=telegramUserId, messageThreadId=0", async () => {
    const { prisma, tx } = makePrisma();
    const repo = makeRepo();
    const users = makeUsersService({
      linkTelegramAccount: jest.fn().mockResolvedValue({
        userId: 105n,
        hoTen: "Nguyễn Hưng",
        email: "hung@example.com",
      }),
    });
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      users,
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      makeIdempotencyRepo(),
    );

    await service.linkTelegramAccount(LINK_INPUT, FAKE_LOCK);

    expect(repo.upsertDmContext).toHaveBeenCalledWith(
      { telegramChatId: LINK_INPUT.telegramUserId, messageThreadId: 0n },
      { tx },
    );
  });

  it("§9.2/§9.3 Phase 1/2 ordering: verifyLock chạy SỚM NHẤT (trước cả write nghiệp vụ), verifyAndComplete chạy CUỐI CÙNG (sau read allowed_contexts), upsertDmContext ngay sau khi link account (Việc 4) — cùng nguyên tắc bug thật B12 lượt 1/4", async () => {
    const { prisma } = makePrisma();
    const callOrder: string[] = [];
    const repo = makeRepo({
      upsertDmContext: jest.fn(async () => {
        callOrder.push("botGatewayRepo.upsertDmContext");
      }),
      findCohortGroupContextsByCohortIds: jest.fn(async () => {
        callOrder.push("findCohortGroupContextsByCohortIds");
        return [];
      }),
    });
    const users = makeUsersService({
      linkTelegramAccount: jest.fn(async () => {
        callOrder.push("usersService.linkTelegramAccount");
        return { userId: 105n, hoTen: "Nguyễn Hưng", email: "hung@example.com" };
      }),
    });
    const enrollment = makeEnrollmentService({
      listActiveEnrollmentCohorts: jest.fn(async () => {
        callOrder.push("enrollmentService.listActiveEnrollmentCohorts");
        return [];
      }),
    });
    const idempotencyRepo = makeIdempotencyRepo({
      verifyLock: jest.fn(async () => {
        callOrder.push("idempotencyRepo.verifyLock");
      }),
      verifyAndComplete: jest.fn(async () => {
        callOrder.push("idempotencyRepo.verifyAndComplete");
      }),
    });
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      users,
      enrollment,
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      idempotencyRepo,
    );

    await service.linkTelegramAccount(LINK_INPUT, FAKE_LOCK);

    expect(callOrder).toEqual([
      "idempotencyRepo.verifyLock",
      "usersService.linkTelegramAccount",
      "botGatewayRepo.upsertDmContext",
      "enrollmentService.listActiveEnrollmentCohorts",
      "findCohortGroupContextsByCohortIds",
      "idempotencyRepo.verifyAndComplete",
    ]);
  });

  it("không có active enrollment nào -> allowed_contexts rỗng (findCohortGroupContextsByCohortIds vẫn được gọi với mảng cohortIds rỗng, tự short-circuit ở Repository)", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo();
    const users = makeUsersService({
      linkTelegramAccount: jest.fn().mockResolvedValue({
        userId: 105n,
        hoTen: "Nguyễn Hưng",
        email: "hung@example.com",
      }),
    });
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      users,
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      makeIdempotencyRepo(),
    );

    const result = await service.linkTelegramAccount(LINK_INPUT, FAKE_LOCK);

    expect(result.allowed_contexts).toEqual([]);
  });

  it("`title` NULL ở DDL -> fallback về cohort_code (không trả field trống)", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findCohortGroupContextsByCohortIds: jest
        .fn()
        .mockResolvedValue([{ cohortId: 12n, telegramChatId: -100n, title: null }]),
    });
    const users = makeUsersService({
      linkTelegramAccount: jest.fn().mockResolvedValue({
        userId: 105n,
        hoTen: "Nguyễn Hưng",
        email: "hung@example.com",
      }),
    });
    const enrollment = makeEnrollmentService({
      listActiveEnrollmentCohorts: jest
        .fn()
        .mockResolvedValue([{ cohortId: 12n, cohortCode: "HNCA-K01" }]),
    });
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      users,
      enrollment,
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      makeIdempotencyRepo(),
    );

    const result = await service.linkTelegramAccount(LINK_INPUT, FAKE_LOCK);

    expect(result.allowed_contexts[0].title).toBe("HNCA-K01");
  });

  it("UsersService.linkTelegramAccount throw (vd token invalid) -> propagate, KHÔNG gọi verifyAndComplete", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo();
    const users = makeUsersService({
      linkTelegramAccount: jest
        .fn()
        .mockRejectedValue(
          new HncaException({ code: "INVALID_OR_EXPIRED_TOKEN", message: "x" }),
        ),
    });
    const idempotencyRepo = makeIdempotencyRepo();
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      users,
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      idempotencyRepo,
    );

    await expect(
      service.linkTelegramAccount(LINK_INPUT, FAKE_LOCK),
    ).rejects.toMatchObject({ code: "INVALID_OR_EXPIRED_TOKEN" });
    expect(idempotencyRepo.verifyAndComplete).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// B14 — API-BOT-09..11 + shared Class C context resolver
// ---------------------------------------------------------------------------

describe("BotGatewayIngressService.resolveTelegramContext", () => {
  it("context tìm thấy -> map sang ResolvedTelegramContext (id/cohortId/cohortSessionId thành string)", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findContextByChatAndThread: jest.fn().mockResolvedValue({
        id: 9n,
        contextType: "dm",
        cohortId: null,
        cohortSessionId: null,
      }),
    });
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      makeIdempotencyRepo(),
    );

    const result = await service.resolveTelegramContext(-100123n, 0n);

    expect(result).toEqual({
      id: "9",
      contextType: "dm",
      cohortId: null,
      cohortSessionId: null,
    });
    expect(repo.findContextByChatAndThread).toHaveBeenCalledWith(-100123n, 0n);
  });

  it("context không tồn tại -> null (KHÔNG mở transaction, đọc thuần)", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findContextByChatAndThread: jest.fn().mockResolvedValue(null),
    });
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      makeIdempotencyRepo(),
    );

    const result = await service.resolveTelegramContext(-100999n, 5n);

    expect(result).toBeNull();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("cohortId/cohortSessionId non-null -> cũng convert sang string (không chỉ null)", async () => {
    const { prisma } = makePrisma();
    const repo = makeRepo({
      findContextByChatAndThread: jest.fn().mockResolvedValue({
        id: 11n,
        contextType: "cohort_group",
        cohortId: 12n,
        cohortSessionId: 34n,
      }),
    });
    const service = new BotGatewayIngressService(
      prisma,
      repo,
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      makeIdempotencyRepo(),
    );

    const result = await service.resolveTelegramContext(-1001987654321n, 0n);

    expect(result).toEqual({
      id: "11",
      contextType: "cohort_group",
      cohortId: "12",
      cohortSessionId: "34",
    });
  });
});

describe("BotGatewayIngressService.requestPresignedUpload", () => {
  const INPUT = {
    actorUserId: 42n,
    assignmentId: 201n,
    cohortId: 7n,
    fileName: "btvn_buoi2.pdf",
    fileSizeBytes: 1_048_576,
    mimeType: "application/pdf",
  };

  it("không có active enrollment -> throw NOT_ENROLLED, KHÔNG gọi StorageService/verifyAndComplete", async () => {
    const { prisma } = makePrisma();
    const enrollment = makeEnrollmentService({
      hasActiveEnrollment: jest.fn().mockResolvedValue(false),
    });
    const storage = makeStorageService();
    const idempotencyRepo = makeIdempotencyRepo();
    const service = new BotGatewayIngressService(
      prisma,
      makeRepo(),
      makeUsersService(),
      enrollment,
      storage,
      makeSubmissionsService(),
      makeEscalationsService(),
      idempotencyRepo,
    );

    await expect(
      service.requestPresignedUpload(INPUT, FAKE_LOCK),
    ).rejects.toMatchObject({ code: "NOT_ENROLLED" });
    expect(storage.createUploadIntent).not.toHaveBeenCalled();
    expect(idempotencyRepo.verifyAndComplete).not.toHaveBeenCalled();
  });

  it("có active enrollment -> gọi StorageService.createUploadIntent trong CÙNG tx, trả 201, Phase 2 completion", async () => {
    const { prisma, tx } = makePrisma();
    const enrollment = makeEnrollmentService({
      hasActiveEnrollment: jest.fn().mockResolvedValue(true),
    });
    const storage = makeStorageService({
      createUploadIntent: jest.fn().mockResolvedValue({
        uploadId: "u-1",
        uploadUrl: "https://r2.example.com/presigned-put",
        expiresAt: new Date("2026-08-21T10:15:00.000Z"),
        maxSizeBytes: 26214400,
      }),
    });
    const idempotencyRepo = makeIdempotencyRepo();
    const service = new BotGatewayIngressService(
      prisma,
      makeRepo(),
      makeUsersService(),
      enrollment,
      storage,
      makeSubmissionsService(),
      makeEscalationsService(),
      idempotencyRepo,
    );

    const result = await service.requestPresignedUpload(INPUT, FAKE_LOCK);

    expect(enrollment.hasActiveEnrollment).toHaveBeenCalledWith(tx, 42n, 7n);
    expect(storage.createUploadIntent).toHaveBeenCalledWith(tx, {
      userId: 42n,
      assignmentId: 201n,
      cohortId: 7n,
      fileName: "btvn_buoi2.pdf",
      fileSizeBytes: 1_048_576,
      mimeType: "application/pdf",
    });
    expect(result).toEqual({
      upload_id: "u-1",
      upload_url: "https://r2.example.com/presigned-put",
      expires_at: "2026-08-21T10:15:00.000Z",
      max_size_bytes: 26214400,
    });
    expect(idempotencyRepo.verifyAndComplete).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ serviceName: "bot", responseStatus: 201, responseBody: result }),
    );
  });
});

/**
 * D23 (`.ai/DR-web-hoc-vien-v1.md` §8, `.ai/PLAN-web-hoc-vien-G.md` task 4, sửa 12/09/2026) —
 * remediation 2 điểm Blocking của integration review G (`.dely-dispatch/review-G-integration.md`):
 * `submitAssignmentViaBot` giờ gọi `SubmissionsService.resolveSubmissionContext` (đọc + HEAD R2,
 * KHÔNG tx) TRƯỚC KHI mở `this.prisma.$transaction`, rồi `verifyLock` → `writeSubmission` (ghi,
 * TRONG tx) → `verifyAndComplete`. `input.cohortId` forward xuống CẢ HAI hàm đó (bug cũ: bị bỏ
 * khi build input, đường bot luôn resolve theo luật tất định bất kể client khai lớp nào).
 * `submitAssignmentInTx` (hàm cũ, gộp đọc+HEAD+ghi trong MỘT `tx`) đã bị xoá khỏi
 * `SubmissionsService` — không còn cách nào gọi HEAD bên trong transaction từ đường bot.
 */
describe("BotGatewayIngressService.submitAssignmentViaBot", () => {
  const INPUT = {
    actorUserId: 42n,
    assignmentId: 201n,
    cohortId: 7n,
    uploadIds: ["u1", "u2"],
    submissionText: null,
    externalUrl: null,
  };

  const FAKE_RESOLVED = {
    enrollment: { enrollmentId: 5n, cohortId: 7n, assignmentDeadline: null },
    attemptNo: 1,
    filesMeta: null,
    verifiedUploadIds: ["u1", "u2"],
  };

  it("resolveSubmissionContext (cohortId forward, TRƯỚC $transaction) rồi writeSubmission (TRONG tx), convert submissionId string->number, Phase 2 completion 200", async () => {
    const { prisma, tx } = makePrisma();
    const callOrder: string[] = [];
    const submissions = makeSubmissionsService({
      resolveSubmissionContext: jest.fn().mockImplementation(async () => {
        callOrder.push("resolve");
        return FAKE_RESOLVED;
      }),
      writeSubmission: jest.fn().mockImplementation(async () => {
        callOrder.push("write");
        return {
          submissionId: "501",
          attemptNo: 1,
          status: "submitted",
          isLate: false,
          submittedAt: "2026-08-21T09:00:00.000Z",
        };
      }),
    });
    const idempotencyRepo = makeIdempotencyRepo();
    const service = new BotGatewayIngressService(
      prisma,
      makeRepo(),
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      submissions,
      makeEscalationsService(),
      idempotencyRepo,
    );

    const result = await service.submitAssignmentViaBot(
      INPUT,
      FAKE_LOCK,
      "corr-1",
    );

    // D23 — resolve (đọc + HEAD) chạy TRƯỚC $transaction mở; write chạy TRONG $transaction. Mutation
    // "gọi phần đọc/HEAD bên trong $transaction" đảo ngược thứ tự này ⇒ đỏ.
    expect(callOrder).toEqual(["resolve", "write"]);
    // D23 — `input.cohortId` PHẢI forward xuống cả hai hàm. Mutation "ingress bỏ truyền cohortId" ⇒ đỏ.
    expect(submissions.resolveSubmissionContext).toHaveBeenCalledWith(201n, 42n, {
      uploadIds: ["u1", "u2"],
      submissionText: null,
      externalUrl: null,
      cohortId: 7n,
    });
    expect(submissions.writeSubmission).toHaveBeenCalledWith(
      tx,
      201n,
      42n,
      { uploadIds: ["u1", "u2"], submissionText: null, externalUrl: null, cohortId: 7n },
      "corr-1",
      FAKE_RESOLVED,
    );
    expect(result).toEqual({
      submission_id: 501,
      attempt_no: 1,
      status: "submitted",
      is_late: false,
      submitted_at: "2026-08-21T09:00:00.000Z",
    });
    expect(idempotencyRepo.verifyAndComplete).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ serviceName: "bot", responseStatus: 200, responseBody: result }),
    );
  });

  it("resolveSubmissionContext throw (vd NOT_ENROLLED/FILE_NOT_VERIFIED_ON_STORAGE) -> propagate, KHÔNG mở $transaction, KHÔNG gọi verifyLock/verifyAndComplete", async () => {
    const { prisma } = makePrisma();
    const submissions = makeSubmissionsService({
      resolveSubmissionContext: jest
        .fn()
        .mockRejectedValue(new HncaException({ code: "NOT_ENROLLED", message: "x" })),
    });
    const idempotencyRepo = makeIdempotencyRepo();
    const service = new BotGatewayIngressService(
      prisma,
      makeRepo(),
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      submissions,
      makeEscalationsService(),
      idempotencyRepo,
    );

    await expect(
      service.submitAssignmentViaBot(INPUT, FAKE_LOCK),
    ).rejects.toMatchObject({ code: "NOT_ENROLLED" });
    // Thất bại ở phần ĐỌC (trước $transaction) — không transaction/idempotency-lock nào được mở.
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(idempotencyRepo.verifyLock).not.toHaveBeenCalled();
    expect(idempotencyRepo.verifyAndComplete).not.toHaveBeenCalled();
  });

  it("writeSubmission throw (vd MAX_ATTEMPTS_REACHED) SAU khi resolve xong -> propagate, KHÔNG gọi verifyAndComplete", async () => {
    const { prisma } = makePrisma();
    const submissions = makeSubmissionsService({
      resolveSubmissionContext: jest.fn().mockResolvedValue(FAKE_RESOLVED),
      writeSubmission: jest
        .fn()
        .mockRejectedValue(new HncaException({ code: "MAX_ATTEMPTS_REACHED", message: "x" })),
    });
    const idempotencyRepo = makeIdempotencyRepo();
    const service = new BotGatewayIngressService(
      prisma,
      makeRepo(),
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      submissions,
      makeEscalationsService(),
      idempotencyRepo,
    );

    await expect(
      service.submitAssignmentViaBot(INPUT, FAKE_LOCK),
    ).rejects.toMatchObject({ code: "MAX_ATTEMPTS_REACHED" });
    expect(idempotencyRepo.verifyLock).toHaveBeenCalled();
    expect(idempotencyRepo.verifyAndComplete).not.toHaveBeenCalled();
  });
});

describe("BotGatewayIngressService.getOpenAssignments", () => {
  it("read-only — gọi SubmissionsService.getOpenAssignments, bọc kết quả trong { assignments }, KHÔNG mở transaction/idempotency", async () => {
    const { prisma } = makePrisma();
    const rows = [
      {
        assignment_id: 201,
        cohort_id: 7,
        title: "BTVN Buổi 2",
        deadline: "2026-08-25T00:00:00.000Z",
        is_overdue: false,
        max_attempts: 3,
        current_attempts: 0,
        status: "not_submitted",
      },
    ];
    const submissions = makeSubmissionsService({
      getOpenAssignments: jest.fn().mockResolvedValue(rows),
    });
    const idempotencyRepo = makeIdempotencyRepo();
    const service = new BotGatewayIngressService(
      prisma,
      makeRepo(),
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      submissions,
      makeEscalationsService(),
      idempotencyRepo,
    );

    const result = await service.getOpenAssignments({ actorUserId: 42n, cohortId: 7n });

    expect(submissions.getOpenAssignments).toHaveBeenCalledWith(42n, 7n);
    expect(result).toEqual({ assignments: rows });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(idempotencyRepo.verifyLock).not.toHaveBeenCalled();
  });

  it("cohortId=null (không filter theo cohort cụ thể) -> truyền thẳng null xuống SubmissionsService", async () => {
    const { prisma } = makePrisma();
    const submissions = makeSubmissionsService({
      getOpenAssignments: jest.fn().mockResolvedValue([]),
    });
    const service = new BotGatewayIngressService(
      prisma,
      makeRepo(),
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      submissions,
      makeEscalationsService(),
      makeIdempotencyRepo(),
    );

    await service.getOpenAssignments({ actorUserId: 42n, cohortId: null });

    expect(submissions.getOpenAssignments).toHaveBeenCalledWith(42n, null);
  });
});

// ---------------------------------------------------------------------------
// B15 — API-BOT-12..17 (Escalations orchestration)
// ---------------------------------------------------------------------------

describe("BotGatewayIngressService.createEscalation", () => {
  it("có active enrollment -> gọi EscalationsService.createTicket, verifyAndComplete responseStatus=201", async () => {
    const { prisma, tx } = makePrisma();
    const enrollment = makeEnrollmentService({ hasActiveEnrollment: jest.fn().mockResolvedValue(true) });
    const escalations = makeEscalationsService({
      createTicket: jest.fn().mockResolvedValue({
        ticket_id: 501,
        status: "open",
        created_at: "2026-08-21T00:00:00.000Z",
        staff_context: { telegram_chat_id: 999, message_thread_id: 0 },
      }),
    });
    const idempotencyRepo = makeIdempotencyRepo();
    const service = new BotGatewayIngressService(
      prisma,
      makeRepo(),
      makeUsersService(),
      enrollment,
      makeStorageService(),
      makeSubmissionsService(),
      escalations,
      idempotencyRepo,
    );

    const result = await service.createEscalation(
      { actorUserId: 42n, cohortId: 7n, question: "câu hỏi", reason: "cau_kho", contextSummary: null },
      FAKE_LOCK,
      "cid-esc-1",
    );

    // §6.5 Correlation ID & Distributed Tracing Contract (SPEC-cross-core-bot,
    // highest SSoT) — correlationId PHẢI truyền xuyên suốt vào outbox event
    // qua EscalationsService, KHÔNG được rơi rụng ở tầng ingress (review độc
    // lập 2026-08-21, lần 5).
    expect(escalations.createTicket).toHaveBeenCalledWith(
      tx,
      {
        actorUserId: 42n,
        cohortId: 7n,
        question: "câu hỏi",
        reason: "cau_kho",
        contextSummary: null,
      },
      "cid-esc-1",
    );
    expect(idempotencyRepo.verifyAndComplete).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ responseStatus: 201 }),
    );
    expect(result.ticket_id).toBe(501);
  });

  it("KHÔNG có active enrollment -> NOT_ENROLLED, KHÔNG gọi EscalationsService", async () => {
    const { prisma } = makePrisma();
    const enrollment = makeEnrollmentService({ hasActiveEnrollment: jest.fn().mockResolvedValue(false) });
    const escalations = makeEscalationsService();
    const service = new BotGatewayIngressService(
      prisma,
      makeRepo(),
      makeUsersService(),
      enrollment,
      makeStorageService(),
      makeSubmissionsService(),
      escalations,
      makeIdempotencyRepo(),
    );

    await expect(
      service.createEscalation(
        { actorUserId: 42n, cohortId: 7n, question: "câu hỏi", reason: "cau_kho", contextSummary: null },
        FAKE_LOCK,
      ),
    ).rejects.toMatchObject({ code: "NOT_ENROLLED" });
    expect(escalations.createTicket).not.toHaveBeenCalled();
  });
});

describe("BotGatewayIngressService.resolveStaffReplyEscalation", () => {
  it("lắp student_telegram_user_id qua UsersService.resolveTelegramUserId", async () => {
    const { prisma, tx } = makePrisma();
    const users = makeUsersService({
      resolveTelegramUserId: jest.fn().mockResolvedValue(123456789n),
    });
    const escalations = makeEscalationsService({
      resolveStaffReply: jest.fn().mockResolvedValue({
        ticketId: 501n,
        studentUserId: 42n,
        ticketStatus: "answered",
        answerText: "trả lời của mentor",
      }),
    });
    const service = new BotGatewayIngressService(
      prisma,
      makeRepo(),
      users,
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      escalations,
      makeIdempotencyRepo(),
    );

    const result = await service.resolveStaffReplyEscalation(
      {
        actorUserId: 77n,
        isAdminBypass: false,
        staffTelegramChatId: 999n,
        staffMessageThreadId: 0n,
        replyToTelegramMessageId: 12345n,
        replyText: "trả lời của mentor",
        staffTelegramUserId: 555n,
      },
      FAKE_LOCK,
      "cid-esc-answer",
    );

    expect(escalations.resolveStaffReply).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ actorUserId: 77n }),
      "cid-esc-answer",
    );
    expect(users.resolveTelegramUserId).toHaveBeenCalledWith(tx, 42n);
    expect(result).toEqual({
      ticket_id: 501,
      student_user_id: 42,
      student_telegram_user_id: 123456789,
      ticket_status: "answered",
      answer_text: "trả lời của mentor",
    });
  });

  it("student chưa link Telegram (không thể xảy ra thật, data integrity gap) -> INTERNAL_SERVER_ERROR (contract §13.2 API-BOT-13 bắt buộc non-null)", async () => {
    const { prisma } = makePrisma();
    const users = makeUsersService({ resolveTelegramUserId: jest.fn().mockResolvedValue(null) });
    const escalations = makeEscalationsService({
      resolveStaffReply: jest.fn().mockResolvedValue({
        ticketId: 501n,
        studentUserId: 42n,
        ticketStatus: "answered",
        answerText: "trả lời",
      }),
    });
    const service = new BotGatewayIngressService(
      prisma,
      makeRepo(),
      users,
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      escalations,
      makeIdempotencyRepo(),
    );

    await expect(
      service.resolveStaffReplyEscalation(
        {
          actorUserId: 77n,
          isAdminBypass: false,
          staffTelegramChatId: 999n,
          staffMessageThreadId: 0n,
          replyToTelegramMessageId: 12345n,
          replyText: "trả lời",
          staffTelegramUserId: 555n,
        },
        FAKE_LOCK,
      ),
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
  });
});

describe("BotGatewayIngressService.assignEscalation", () => {
  it("truyền đúng tham số xuống EscalationsService.assignTicket, verifyAndComplete responseStatus=200", async () => {
    const { prisma, tx } = makePrisma();
    const escalations = makeEscalationsService({
      assignTicket: jest.fn().mockResolvedValue({
        ticket_id: 501,
        status: "assigned",
        assigned_to: 88,
      }),
    });
    const idempotencyRepo = makeIdempotencyRepo();
    const service = new BotGatewayIngressService(
      prisma,
      makeRepo(),
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      escalations,
      idempotencyRepo,
    );

    const result = await service.assignEscalation(
      {
        ticketId: 501n,
        actorUserId: 77n,
        assigneeUserId: 88n,
        isAdminBypass: true,
      },
      FAKE_LOCK,
      "cid-esc-assign",
    );

    expect(escalations.assignTicket).toHaveBeenCalledWith(
      tx,
      {
        ticketId: 501n,
        actorUserId: 77n,
        assigneeUserId: 88n,
        isAdminBypass: true,
      },
      "cid-esc-assign",
    );
    expect(idempotencyRepo.verifyLock).toHaveBeenCalledWith(tx, expect.anything());
    expect(idempotencyRepo.verifyAndComplete).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ responseStatus: 200, responseBody: result }),
    );
    expect(result).toEqual({
      ticket_id: 501,
      status: "assigned",
      assigned_to: 88,
    });
    expect(() => apiBot25ResponseSchema.parse(result)).not.toThrow();
  });
});

describe("Bot Gateway Ingress Real Domain Harness Suite (Task 2b: API-BOT-01..25 — real domain services, mock repositories)", () => {
  // API-BOT-01
    it("API-BOT-01: linkTelegramAccount qua UsersService thật (hash token, CAS mark used, create account) -> 200", async () => {
      const harness = createBotGatewayIngressHarness();
      const token = "a".repeat(20);
      const tokenHash = sha256Hex(token);
      (harness.usersRepo.lockLinkTokenByHash as jest.Mock).mockResolvedValue({
        id: 10n,
        userId: 105n,
        expiresAt: new Date(Date.now() + 60000),
        usedAt: null,
        usedByTelegramId: null,
      });
      (harness.usersRepo.markLinkTokenUsed as jest.Mock).mockResolvedValue(1);
      (harness.usersRepo.createTelegramAccount as jest.Mock).mockResolvedValue(undefined);
      (harness.usersRepo.findById as jest.Mock).mockResolvedValue({
        id: 105n,
        authUserId: "auth-105",
        email: "hung@example.com",
        hoTen: "Nguyễn Hưng",
        isActive: true,
        roles: ["student"],
      });
      (harness.enrollmentRepo.findActiveEnrollmentCohorts as jest.Mock).mockResolvedValue([
        { cohortId: 7n, cohortCode: "K01" },
      ]);
      (harness.botGatewayRepo.findCohortGroupContextsByCohortIds as jest.Mock).mockResolvedValue([
        {
          cohortId: 7n,
          cohortCode: "K01",
          telegramChatId: -1001234567890n,
          contextType: "cohort_group",
          title: "K01 - Group lớp",
        },
      ]);

      const result = await harness.service.linkTelegramAccount(
        {
          linkToken: token,
          telegramUserId: 987654321n,
          telegramUsername: "hung_ai",
        },
        FAKE_LOCK,
      );

      expect(harness.usersRepo.lockLinkTokenByHash).toHaveBeenCalledWith(tokenHash, { tx: harness.tx });
      expect(harness.usersRepo.markLinkTokenUsed).toHaveBeenCalledWith(10n, 987654321n, { tx: harness.tx });
      expect(harness.usersRepo.createTelegramAccount).toHaveBeenCalledWith(
        { userId: 105n, telegramUserId: 987654321n, telegramUsername: "hung_ai" },
        { tx: harness.tx },
      );
      expect(result).toEqual({
        success: true,
        user_id: 105,
        ho_ten: "Nguyễn Hưng",
        email: "hung@example.com",
        allowed_contexts: [
          {
            cohort_id: 7,
            cohort_code: "K01",
            telegram_chat_id: -1001234567890,
            context_type: "cohort_group",
            title: "K01 - Group lớp",
          },
        ],
      });
      expect(() => apiBot01ResponseSchema.parse(result)).not.toThrow();
    });

    // API-BOT-02
    it("API-BOT-02: claimUpdateLease nhận update mới -> granted lease", async () => {
      const harness = createBotGatewayIngressHarness();
      const expires = new Date(Date.now() + 30000);
      (harness.botGatewayRepo.findReceipt as jest.Mock).mockResolvedValue(null);
      (harness.botGatewayRepo.createReceipt as jest.Mock).mockResolvedValue({
        updateId: 10543298n,
        leaseToken: "11111111-1111-4111-8111-111111111111",
        leaseGeneration: 1n,
        leaseExpiresAt: expires,
        status: "processing",
      });

      const result = await harness.service.claimUpdateLease({
        updateId: 10543298n,
        updateType: "message",
        leaseTtlMs: 30000,
      });

      expect(result).toEqual({
        status: "granted",
        lease_token: "11111111-1111-4111-8111-111111111111",
        lease_generation: 1,
        expires_at: expires.toISOString(),
      });
      expect(() => apiBot02ResponseSchema.parse(result)).not.toThrow();
    });

    it("API-BOT-02: claimUpdateLease với update đã hoàn thành -> ignore duplicate_update", async () => {
      const harness = createBotGatewayIngressHarness();
      (harness.botGatewayRepo.createReceipt as jest.Mock).mockRejectedValue(P2002);
      (harness.botGatewayRepo.findReceipt as jest.Mock).mockResolvedValue({
        updateId: 10543298n,
        status: "completed",
        leaseToken: "11111111-1111-4111-8111-111111111111",
        leaseGeneration: 1n,
        leaseExpiresAt: new Date(),
      });

      const result = await harness.service.claimUpdateLease({
        updateId: 10543298n,
        updateType: "message",
        leaseTtlMs: 30000,
      });

      expect(result).toEqual({
        status: "ignore",
      });
      expect(() => apiBot02ResponseSchema.parse(result)).not.toThrow();
    });

    // API-BOT-03
    it("API-BOT-03: renewUpdateLease gia hạn thành công -> trả new_expires_at & new generation", async () => {
      const harness = createBotGatewayIngressHarness();
      (harness.botGatewayRepo.renewLease as jest.Mock).mockResolvedValue(1);

      const result = await harness.service.renewUpdateLease({
        updateId: 101n,
        leaseToken: "11111111-1111-4111-8111-111111111111",
        leaseGeneration: 1n,
        extendTtlMs: 30000,
      });

      expect(result).toEqual({
        status: "renewed",
        expires_at: expect.any(String),
      });
      expect(() => apiBot03ResponseSchema.parse(result)).not.toThrow();
    });

    // API-BOT-04
    it("API-BOT-04: completeUpdate hoàn tất receipt, ghi interaction & dm context -> success true", async () => {
      const harness = createBotGatewayIngressHarness();
      (harness.botGatewayRepo.completeReceipt as jest.Mock).mockResolvedValue(1);

      const HEADERS = {
        telegramUserId: "987654321",
        telegramChatId: "-1001234567890",
        messageThreadId: "0",
        telegramUpdateId: "101",
      };

      const result = await harness.service.completeUpdate(
        {
          updateId: 101n,
          leaseToken: "11111111-1111-4111-8111-111111111111",
          leaseGeneration: 1n,
          executionSummary: { action: "reply_schedule", tokensUsed: 42, latencyMs: 120 },
        },
        HEADERS,
        "cid-4",
      );

      expect(result).toEqual({ success: true, status: "completed" });
      expect(() => apiBot04ResponseSchema.parse(result)).not.toThrow();
    });

    // API-BOT-05
    it("API-BOT-05: failUpdate ghi nhận lỗi -> success true, retry", async () => {
      const harness = createBotGatewayIngressHarness();
      (harness.botGatewayRepo.failReceipt as jest.Mock).mockResolvedValue(1);

      const result = await harness.service.failUpdate({
        updateId: 101n,
        leaseToken: "11111111-1111-4111-8111-111111111111",
        leaseGeneration: 1n,
        failureMode: "retry",
        errorMessage: "Network error",
      });

      expect(result).toEqual({ success: true, status: "retry" });
      expect(() => apiBot05ResponseSchema.parse(result)).not.toThrow();
    });

    // API-BOT-06
    it("API-BOT-06: authorizeJoinRequest qua UsersService & EnrollmentService thật -> approved", async () => {
      const harness = createBotGatewayIngressHarness();
      (harness.usersRepo.findByTelegramUserId as jest.Mock).mockResolvedValue({
        id: 42n,
        roles: ["student"],
        email: "user@example.com",
        hoTen: "User",
        isActive: true,
      });
      (harness.botGatewayRepo.findCohortGroupContextByChatId as jest.Mock).mockResolvedValue({
        cohortId: 7n,
        isActive: true,
        contextType: "cohort_group",
      });
      (harness.enrollmentRepo.hasActiveEnrollment as jest.Mock).mockResolvedValue(true);
      (harness.botGatewayRepo.createJoinRequest as jest.Mock).mockResolvedValue({
        id: 500n,
        decisionNonce: "nonce-12345",
      });

      const result = await harness.service.authorizeJoinRequest(
        {
          telegramUserId: 987654321n,
          telegramChatId: -1001234567890n,
          telegramUpdateId: 10543298n,
        },
        FAKE_LOCK,
      );

      expect(result).toEqual({
        decision: "approve",
        reason: "ACTIVE_ENROLLMENT_VERIFIED",
        user_id: 42,
        cohort_id: 7,
        join_request_id: 500,
        decision_nonce: expect.any(String),
      });
      expect(() => apiBot06ResponseSchema.parse(result)).not.toThrow();
    });

    // API-BOT-07
    it("API-BOT-07: completeJoinRequest mark join request executed & upsert membership -> success true", async () => {
      const harness = createBotGatewayIngressHarness();
      const nonce = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
      (harness.botGatewayRepo.lockJoinRequestForUpdate as jest.Mock).mockResolvedValue({
        id: 500n,
        telegramUserId: 987654321n,
        telegramChatId: -1001234567890n,
        userId: 42n,
        cohortId: 7n,
        decision: "approve",
        decisionNonceHash: sha256Hex(nonce),
        executionStatus: "pending",
      });
      (harness.botGatewayRepo.markJoinRequestExecuted as jest.Mock).mockResolvedValue(1);

      const result = await harness.service.completeJoinRequest(
        {
          joinRequestId: 500n,
          decisionNonce: nonce,
          actionExecuted: "approve",
          executionStatus: "executed_success",
        },
        FAKE_LOCK,
      );

      expect(result).toEqual({ success: true, membership_status: "member" });
      expect(() => apiBot07ResponseSchema.parse(result)).not.toThrow();
    });

    // API-BOT-08
    it("API-BOT-08: syncMembership qua UsersService thật -> success true, updated true", async () => {
      const harness = createBotGatewayIngressHarness();
      (harness.usersRepo.findByTelegramUserId as jest.Mock).mockResolvedValue({
        id: 42n,
        roles: ["student"],
        email: "user@example.com",
        hoTen: "User",
        isActive: true,
      });

      const result = await harness.service.syncMembership(
        {
          telegramUserId: 987654321n,
          telegramChatId: -1001234567890n,
          newStatus: "member",
          rawTelegramStatus: "member",
        },
        FAKE_LOCK,
      );

      expect(result).toEqual({ success: true, updated: true });
      expect(() => apiBot08ResponseSchema.parse(result)).not.toThrow();
    });

    // API-BOT-09
    it("API-BOT-09: requestPresignedUpload qua StorageService thật -> trả presigned put url", async () => {
      const harness = createBotGatewayIngressHarness();
      const expires = new Date(Date.now() + 900000);
      (harness.enrollmentRepo.hasActiveEnrollment as jest.Mock).mockResolvedValue(true);
      (harness.storageRepo.isAssignmentInCohortCurriculum as jest.Mock).mockResolvedValue(true);
      (harness.storageRepo.createUploadIntent as jest.Mock).mockResolvedValue({
        id: 100n,
        storageKey: "cohort_7/u100.pdf",
        expiresAt: expires,
      });
      (harness.r2Client.createPresignedPutUrl as jest.Mock).mockResolvedValue(
        "https://r2.example.com/presigned-put-100",
      );

      const result = await harness.service.requestPresignedUpload(
        {
          actorUserId: 42n,
          cohortId: 7n,
          assignmentId: 21n,
          fileName: "bai_tap.pdf",
          fileSizeBytes: 1024,
          mimeType: "application/pdf",
        },
        FAKE_LOCK,
      );

      expect(result).toEqual({
        upload_id: expect.any(String),
        upload_url: "https://r2.example.com/presigned-put-100",
        expires_at: expect.any(String),
        max_size_bytes: 26214400,
      });
      expect(() => apiBot09ResponseSchema.parse(result)).not.toThrow();
    });

    // API-BOT-10
    it("API-BOT-10: submitAssignmentViaBot qua SubmissionsService thật -> verify submission created + outbox emit", async () => {
      // D23 điểm 4 — harness mặc định NÉM LỖI cho `headObject` (không còn âm thầm trả "có file");
      // test này CẦN `uploadIds` không rỗng đi qua HEAD thật nên stub tường minh ở đây, khớp
      // ĐÚNG fixture `uploadId: "100"` (`expectedSizeBytes: 1024n`, `expectedMime:
      // "application/pdf"`) dùng bên dưới.
      const harness = createBotGatewayIngressHarness({
        r2Client: makeR2Client({
          headObject: jest
            .fn()
            .mockResolvedValue({ sizeBytes: 1024, contentType: "application/pdf" }),
        }),
      });
      const submittedAt = new Date();
      (harness.submissionsRepo.findAssignmentContext as jest.Mock).mockResolvedValue({
        id: 21n,
        maxAttempts: 3,
        lessonId: 71n,
        curriculumVersionId: 1n,
      });
      (harness.submissionsRepo.findActiveEnrollmentForAssignment as jest.Mock).mockResolvedValue({
        enrollmentId: 5n,
        cohortId: 7n,
        assignmentDeadline: new Date(Date.now() + 86400000),
      });
      (harness.submissionsRepo.findOpenAssignmentsForUser as jest.Mock).mockResolvedValue([{ assignmentId: 21n }]);
      (harness.submissionsRepo.findAttemptsSummary as jest.Mock).mockResolvedValue({
        attemptsCount: 0,
        rowsCount: 0,
        hasPendingReview: false, hasPassed: false,
        pending: null,
      });
      (harness.submissionsRepo.findUploadsForVerification as jest.Mock).mockResolvedValue([
        {
          uploadId: "100",
          userId: 42n,
          assignmentId: 21n,
          cohortId: 7n,
          status: "verified",
          expiresAt: new Date(Date.now() + 60000),
          storageKey: "cohort_7/u100.pdf",
          fileName: "bai_tap.pdf",
          expectedSizeBytes: 1024n,
          expectedMime: "application/pdf",
        },
      ]);
      (harness.storageRepo.attachOneCas as jest.Mock).mockResolvedValue(1);
      (harness.submissionsRepo.createSubmission as jest.Mock).mockResolvedValue({
        id: 501n,
        attemptNo: 1,
        status: "submitted",
        isLate: false,
        submittedAt,
      });

      const result = await harness.service.submitAssignmentViaBot(
        {
          actorUserId: 42n,
          assignmentId: 21n,
          cohortId: 7n,
          uploadIds: ["100"],
          submissionText: null,
          externalUrl: null,
        },
        FAKE_LOCK,
        "cid-submit-10",
      );

      expect(harness.outbox.emit).toHaveBeenCalledWith(
        harness.tx,
        expect.objectContaining({
          eventType: "submission.created",
          aggregateId: 501n,
        }),
      );
      expect(result).toEqual({
        submission_id: 501,
        attempt_no: 1,
        status: "submitted",
        is_late: false,
        submitted_at: submittedAt.toISOString(),
      });
      expect(() => apiBot10ResponseSchema.parse(result)).not.toThrow();
    });

    /**
     * D23 điểm 4 (`.ai/DR-web-hoc-vien-v1.md` §8, `.ai/PLAN-web-hoc-vien-G.md` task 4) — harness
     * mặc định (`makeR2Client()` không override) giờ NÉM LỖI cho `headObject`, KHÔNG còn âm thầm
     * trả "có file hợp lệ". `SubmissionsService.verifyUploadedFileOnStorage` bọc MỌI lỗi
     * `headObject` (kể cả lỗi "chưa stub" của harness) thành `503 UPSTREAM_UNAVAILABLE` (không lộ
     * message gốc ra ngoài — đúng thiết kế D21, xem docstring hàm đó) — quan sát được ở tầng test
     * là: gọi `submitAssignmentViaBot` với `uploadIds` không rỗng mà KHÔNG stub `headObject` ⇒
     * THẤT BẠI RÕ RÀNG (`UPSTREAM_UNAVAILABLE`, không tạo submission), KHÔNG âm thầm xanh bằng một
     * mock mặc định giả định file luôn hợp lệ (mutation "mock mặc định trả object hợp lệ" sẽ làm
     * test này đỏ theo chiều ngược lại: resolve thành công, tạo submission).
     */
    it("API-BOT-10 — uploadIds không rỗng mà KHÔNG stub headObject (harness mặc định) -> UPSTREAM_UNAVAILABLE, KHÔNG âm thầm coi là có file", async () => {
      const harness = createBotGatewayIngressHarness();
      (harness.submissionsRepo.findAssignmentContext as jest.Mock).mockResolvedValue({
        assignmentId: 21n,
        cohortId: 7n,
        maxAttempts: 3,
        deadline: new Date(Date.now() + 86400000),
      });
      (harness.submissionsRepo.findActiveEnrollmentForAssignment as jest.Mock).mockResolvedValue({
        enrollmentId: 5n,
        userId: 42n,
      });
      (harness.submissionsRepo.findOpenAssignmentsForUser as jest.Mock).mockResolvedValue([{ assignmentId: 21n }]);
      (harness.submissionsRepo.findAttemptsSummary as jest.Mock).mockResolvedValue({
        attemptsCount: 0,
        rowsCount: 0,
        hasPendingReview: false, hasPassed: false,
        pending: null,
      });
      (harness.submissionsRepo.findUploadsForVerification as jest.Mock).mockResolvedValue([
        {
          uploadId: "100",
          userId: 42n,
          assignmentId: 21n,
          status: "verified",
          expiresAt: new Date(Date.now() + 60000),
          storageKey: "cohort_7/u100.pdf",
          fileName: "bai_tap.pdf",
          expectedSizeBytes: 1024n,
          expectedMime: "application/pdf",
        },
      ]);

      await expect(
        harness.service.submitAssignmentViaBot(
          {
            actorUserId: 42n,
            assignmentId: 21n,
            cohortId: 7n,
            uploadIds: ["100"],
            submissionText: null,
            externalUrl: null,
          },
          FAKE_LOCK,
          "cid-submit-10-unstubbed",
        ),
      ).rejects.toMatchObject({ code: "UPSTREAM_UNAVAILABLE" });
      expect(harness.submissionsRepo.createSubmission).not.toHaveBeenCalled();
    });

    // API-BOT-11
    it("API-BOT-11: getOpenAssignments qua SubmissionsService thật -> danh sách bài tập mở", async () => {
      const harness = createBotGatewayIngressHarness();
      const deadline = new Date(Date.now() + 86400000);
      (harness.submissionsRepo.findOpenAssignmentsForUser as jest.Mock).mockResolvedValue([
        {
          assignmentId: 21n,
          cohortId: 7n,
          title: "Bài tập 1",
          deadline,
          maxAttempts: 3,
          currentAttempts: 0,
          status: "not_submitted",
        },
      ]);

      const result = await harness.service.getOpenAssignments({
        actorUserId: 42n,
        cohortId: 7n,
      });

      expect(result).toEqual({
        assignments: [
          {
            assignment_id: 21,
            cohort_id: 7,
            title: "Bài tập 1",
            deadline: deadline.toISOString(),
            is_overdue: false,
            max_attempts: 3,
            current_attempts: 0,
            status: "not_submitted",
          },
        ],
      });
      expect(() => apiBot11ResponseSchema.parse(result)).not.toThrow();
    });

    // API-BOT-12
    it("API-BOT-12: createEscalation qua EnrollmentService & EscalationsService thật -> ticket open + staff_context + outbox emit", async () => {
      const harness = createBotGatewayIngressHarness();
      (harness.enrollmentRepo.hasActiveEnrollment as jest.Mock).mockResolvedValue(true);
      (harness.escalationsRepo.findStaffOperationsContextByCohortId as jest.Mock).mockResolvedValue({
        telegramChatId: -1001234567890n,
        messageThreadId: 10n,
      });
      (harness.escalationsRepo.createTicket as jest.Mock).mockResolvedValue({
        id: 501n,
        status: "open",
        createdAt: new Date(),
      });

      const result = await harness.service.createEscalation(
        {
          actorUserId: 42n,
          cohortId: 7n,
          question: "Em có câu hỏi",
          reason: "cau_kho",
          contextSummary: null,
        },
        FAKE_LOCK,
        "cid-esc-12",
      );

      expect(harness.outbox.emit).toHaveBeenCalledWith(
        harness.tx,
        expect.objectContaining({
          eventType: "escalation.created",
          aggregateId: 501n,
        }),
      );
      expect(result).toEqual({
        ticket_id: 501,
        status: "open",
        created_at: expect.any(String),
        staff_context: {
          telegram_chat_id: -1001234567890,
          message_thread_id: 10,
        },
      });
      expect(() => apiBot12ResponseSchema.parse(result)).not.toThrow();
    });

    // API-BOT-13
    it("API-BOT-13: resolveStaffReplyEscalation qua EscalationsService & UsersService thật -> answered + outbox emit", async () => {
      const harness = createBotGatewayIngressHarness();
      (harness.escalationsRepo.findTicketIdByMessageReply as jest.Mock).mockResolvedValue(501n);
      (harness.escalationsRepo.findTicketByIdForAssignedStaff as jest.Mock).mockResolvedValue({
        id: 501n,
        userId: 42n,
        cohortId: 7n,
        status: "open",
        reopenCount: 0,
        assignedTo: 77n,
      });
      (harness.escalationsRepo.createMessage as jest.Mock).mockResolvedValue({
        id: 101n,
        messageSeq: 1,
        createdAt: new Date(),
      });
      (harness.escalationsRepo.updateTicketAnsweredCas as jest.Mock).mockResolvedValue(1);
      (harness.usersRepo.findTelegramUserIdByUserId as jest.Mock).mockResolvedValue(987654321n);

      const result = await harness.service.resolveStaffReplyEscalation(
        {
          actorUserId: 77n,
          isAdminBypass: false,
          staffTelegramChatId: -1001234567890n,
          staffMessageThreadId: 0n,
          replyToTelegramMessageId: 9999n,
          replyText: "Câu trả lời của mentor",
          staffTelegramUserId: 555n,
        },
        FAKE_LOCK,
        "cid-staff-reply-13",
      );

      expect(harness.outbox.emit).toHaveBeenCalledWith(
        harness.tx,
        expect.objectContaining({
          eventType: "escalation.answered",
          aggregateId: 501n,
        }),
      );
      expect(result).toEqual({
        ticket_id: 501,
        student_user_id: 42,
        student_telegram_user_id: 987654321,
        ticket_status: "answered",
        answer_text: "Câu trả lời của mentor",
      });
      expect(() => apiBot13ResponseSchema.parse(result)).not.toThrow();
    });

    // API-BOT-14
    it("API-BOT-14: reopenEscalation qua EscalationsService thật -> open + outbox emit", async () => {
      const harness = createBotGatewayIngressHarness();
      (harness.escalationsRepo.findTicketById as jest.Mock).mockResolvedValue({
        id: 501n,
        userId: 42n,
        cohortId: 7n,
        status: "answered",
        reopenCount: 0,
        assignedTo: 77n,
        answeredAt: new Date(),
      });
      (harness.escalationsRepo.createMessage as jest.Mock).mockResolvedValue({
        id: 102n,
        messageSeq: 2,
        createdAt: new Date(),
      });
      (harness.escalationsRepo.updateTicketReopenedCas as jest.Mock).mockResolvedValue(1);

      const result = await harness.service.reopenEscalation(
        {
          ticketId: 501n,
          actorUserId: 42n,
          followUpText: "Vẫn chưa hiểu phần 2",
        },
        FAKE_LOCK,
        "cid-reopen-14",
      );

      expect(harness.outbox.emit).toHaveBeenCalledWith(
        harness.tx,
        expect.objectContaining({
          eventType: "escalation.reopened",
          aggregateId: 501n,
        }),
      );
      expect(result).toEqual({
        ticket_id: 501,
        status: "open",
      });
      expect(() => apiBot14ResponseSchema.parse(result)).not.toThrow();
    });

    // API-BOT-15
    it("API-BOT-15: resolveEscalation qua EscalationsService thật -> closed + outbox emit", async () => {
      const harness = createBotGatewayIngressHarness();
      (harness.escalationsRepo.findTicketById as jest.Mock).mockResolvedValue({
        id: 501n,
        userId: 42n,
        cohortId: 7n,
        status: "answered",
        reopenCount: 0,
        assignedTo: 77n,
      });
      (harness.escalationsRepo.updateTicketResolvedCas as jest.Mock).mockResolvedValue(1);

      const result = await harness.service.resolveEscalation(
        {
          ticketId: 501n,
          actorUserId: 42n,
        },
        FAKE_LOCK,
        "cid-resolve-15",
      );

      expect(harness.outbox.emit).toHaveBeenCalledWith(
        harness.tx,
        expect.objectContaining({
          eventType: "escalation.closed",
          aggregateId: 501n,
        }),
      );
      expect(result).toEqual({
        ticket_id: 501,
        status: "closed",
      });
      expect(() => apiBot15ResponseSchema.parse(result)).not.toThrow();
    });

    // API-BOT-16
    it("API-BOT-16: appendEscalationMessage qua EscalationsService thật -> trả message_id & message_seq", async () => {
      const harness = createBotGatewayIngressHarness();
      const createdAt = new Date();
      (harness.escalationsRepo.findTicketOwnedByStudent as jest.Mock).mockResolvedValue({
        id: 501n,
        userId: 42n,
        cohortId: 7n,
        status: "open",
        reopenCount: 0,
        assignedTo: null,
      });
      (harness.escalationsRepo.createMessage as jest.Mock).mockResolvedValue({
        id: 103n,
        messageSeq: 3,
        createdAt,
      });

      const result = await harness.service.appendEscalationMessage(
        {
          ticketId: 501n,
          actorUserId: 42n,
          isStaffActor: false,
          messageText: "Bổ sung thêm log lỗi",
          attachmentKeys: [],
        },
        FAKE_LOCK,
        "cid-append-16",
      );

      expect(result).toEqual({
        message_id: 103,
        created_at: createdAt.toISOString(),
      });
      expect(() => apiBot16ResponseSchema.parse(result)).not.toThrow();
    });

    // API-BOT-17
    it("API-BOT-17: getOpenEscalations qua EscalationsService thật -> danh sách tickets mở", async () => {
      const harness = createBotGatewayIngressHarness();
      const now = new Date();
      (harness.escalationsRepo.findOpenTicketsForActor as jest.Mock).mockResolvedValue([
        {
          id: 501n,
          cohortId: 7n,
          question: "Câu hỏi ban đầu",
          status: "open",
          createdAt: now,
        },
      ]);

      const result = await harness.service.getOpenEscalations({
        actorUserId: 42n,
      });

      expect(result).toEqual({
        tickets: [
          {
            ticket_id: 501,
            cohort_id: 7,
            question: "Câu hỏi ban đầu",
            status: "open",
            created_at: now.toISOString(),
          },
        ],
      });
      expect(() => apiBot17ResponseSchema.parse(result)).not.toThrow();
    });

    // API-BOT-18
    it("API-BOT-18: getUpcomingSessions qua CohortsService thật -> danh sách buổi học sắp tới", async () => {
      const harness = createBotGatewayIngressHarness();
      const startsAt = new Date(Date.now() + 3600000);
      (harness.cohortsRepo.findUpcomingSessionsForStudent as jest.Mock).mockResolvedValue([
        {
          cohortSessionId: 1n,
          cohortId: 7n,
          cohortCode: "K01",
          sessionNumber: 1,
          title: "Buổi 1 - Khởi động",
          sessionDate: startsAt,
          durationMinutes: 60,
          meetingUrl: "https://meet.google.com/abc",
          isRescheduled: false,
        },
      ]);

      const result = await harness.service.getUpcomingSessions({
        actorUserId: 42n,
        cohortId: null,
        limit: 5,
      });

      expect(result).toEqual({
        sessions: [
          {
            cohort_session_id: 1,
            cohort_id: 7,
            cohort_code: "K01",
            session_number: 1,
            title: "Buổi 1 - Khởi động",
            start_time: startsAt.toISOString(),
            end_time: new Date(startsAt.getTime() + 60 * 60000).toISOString(),
            meeting_url: "https://meet.google.com/abc",
            is_rescheduled: false,
          },
        ],
      });
      expect(() => apiBot18ResponseSchema.parse(result)).not.toThrow();
    });

    // API-BOT-19
    it("API-BOT-19: getStudentProgress qua EnrollmentService thật -> tiến độ học tập", async () => {
      const harness = createBotGatewayIngressHarness();
      (harness.enrollmentRepo.findStudentProgress as jest.Mock).mockResolvedValue({
        cohortId: 7n,
        cohortCode: "K01",
        totalSessions: 9,
        attendedSessions: 7,
        totalAssignments: 5,
        passedAssignments: 4,
      });

      const result = await harness.service.getStudentProgress({
        actorUserId: 42n,
        cohortId: 7n,
      });

      expect(result).toEqual({
        progress: {
          cohort_id: 7,
          cohort_code: "K01",
          total_sessions: 9,
          attended_sessions: 7,
          total_assignments: 5,
          passed_assignments: 4,
          pending_assignments: 1,
          attendance_rate_percent: 78,
        },
      });
      expect(() => apiBot19ResponseSchema.parse(result)).not.toThrow();
    });

    // API-BOT-20
    it("API-BOT-20: updatePreferences qua NotificationsService thật -> cập nhật preferences reminder", async () => {
      const harness = createBotGatewayIngressHarness();
      const existing = [
        {
          notificationType: "assignment_deadline_24h",
          telegramEnabled: true,
          timezone: "Asia/Ho_Chi_Minh",
          quietHoursEnabled: true,
          quietHoursStart: new Date("1970-01-01T22:00:00Z"),
          quietHoursEnd: new Date("1970-01-01T07:00:00Z"),
        },
        {
          notificationType: "session_reminder_15m",
          telegramEnabled: true,
          timezone: "Asia/Ho_Chi_Minh",
          quietHoursEnabled: true,
          quietHoursStart: new Date("1970-01-01T22:00:00Z"),
          quietHoursEnd: new Date("1970-01-01T07:00:00Z"),
        },
        {
          notificationType: "session_reminder_24h",
          telegramEnabled: true,
          timezone: "Asia/Ho_Chi_Minh",
          quietHoursEnabled: true,
          quietHoursStart: new Date("1970-01-01T22:00:00Z"),
          quietHoursEnd: new Date("1970-01-01T07:00:00Z"),
        },
        {
          notificationType: "session_reminder_2h",
          telegramEnabled: true,
          timezone: "Asia/Ho_Chi_Minh",
          quietHoursEnabled: true,
          quietHoursStart: new Date("1970-01-01T22:00:00Z"),
          quietHoursEnd: new Date("1970-01-01T07:00:00Z"),
        },
      ];
      (harness.notificationsRepo.userExists as jest.Mock).mockResolvedValue(true);
      (harness.notificationsRepo.findBotReminderPreferences as jest.Mock)
        .mockResolvedValueOnce(existing)
        .mockResolvedValue(existing.map((r) => ({ ...r, telegramEnabled: false })));

      const result = await harness.service.updatePreferences(
        {
          actorUserId: 42n,
          notifyReminders: false,
        },
        FAKE_LOCK,
      );

      expect(result).toEqual({
        success: true,
        preferences: {
          notify_reminders: false,
          timezone: "Asia/Ho_Chi_Minh",
          quiet_hours_enabled: true,
          quiet_hours_start: "22:00",
          quiet_hours_end: "07:00",
        },
      });
      expect(() => apiBot20ResponseSchema.parse(result)).not.toThrow();
    });

    // API-BOT-21
    it("API-BOT-21: getLessonResources qua CurriculumService thật -> tài liệu kèm signed download url", async () => {
      const harness = createBotGatewayIngressHarness();
      (harness.curriculumRepo.resolveActiveEnrollmentForResources as jest.Mock).mockResolvedValue({
        cohortId: 7n,
        curriculumVersionId: 70n,
      });
      (harness.curriculumRepo.findReleasedLessonResourcesForStudent as jest.Mock).mockResolvedValue({
        lessonTitle: "Slide bài giảng",
        resources: [
          {
            title: "Slide bài giảng",
            resourceType: "slide",
            storageKey: "resources/slide.pdf",
            externalUrl: null,
          },
        ],
      });
      (harness.r2Client.createPresignedGetUrl as jest.Mock).mockResolvedValue(
        "https://r2.example.com/presigned-get-slide.pdf",
      );

      const result = await harness.service.getLessonResources({
        actorUserId: 42n,
        cohortId: 7n,
        sessionOrder: 1,
      });

      expect(result).toEqual({
        session_order: 1,
        lesson_title: "Slide bài giảng",
        resources: [
          {
            title: "Slide bài giảng",
            resource_type: "slide",
            url: "https://r2.example.com/presigned-get-slide.pdf",
          },
        ],
      });
      expect(() => apiBot21ResponseSchema.parse(result)).not.toThrow();
    });

    // API-BOT-22
    it("API-BOT-22: getContextCacheDigest qua CurriculumService thật -> digest source & metadata", async () => {
      const harness = createBotGatewayIngressHarness();
      (harness.curriculumRepo.findContextCacheDigestSource as jest.Mock).mockResolvedValue({
        cohortId: 7n,
        curriculumVersionId: 70n,
        versionTag: "v1.0",
        releasedSessions: [1, 2],
      });

      const result = await harness.service.getContextCacheDigest({
        cohortId: 7n,
      });

      expect(result).toEqual({
        cohort_id: 7,
        curriculum_version_id: 70,
        version_tag: "v1.0",
        released_sessions: [1, 2],
        cache_digest: expect.any(String),
      });
      expect(() => apiBot22ResponseSchema.parse(result)).not.toThrow();
    });

    // API-BOT-23
    it("API-BOT-23: getStaffCohortSummary qua CohortsService thật -> tổng quan cohort cho staff", async () => {
      const harness = createBotGatewayIngressHarness();
      const nextSession = new Date(Date.now() + 86400000);
      (harness.cohortsRepo.findStaffCohortSummary as jest.Mock).mockResolvedValue({
        cohortId: 7n,
        cohortCode: "K01",
        activeStudentsCount: 28,
        submissionsPendingReviewCount: 15,
        nextSessionTime: nextSession,
      });
      (harness.escalationsRepo.countOpenTicketsForCohort as jest.Mock).mockResolvedValue(2);

      const result = await harness.service.getStaffCohortSummary({
        actorUserId: 77n,
        cohortId: 7n,
        isAdminBypass: true,
      });

      expect(result).toEqual({
        cohort_id: 7,
        cohort_code: "K01",
        active_students_count: 28,
        submissions_pending_review_count: 15,
        open_escalations_count: 2,
        next_session_time: nextSession.toISOString(),
      });
      expect(() => apiBot23ResponseSchema.parse(result)).not.toThrow();
    });

    // API-BOT-24
    it("API-BOT-24: queryRagKnowledge qua RagQueryService thật -> tra cứu tri thức RAG kèm citation", async () => {
      const harness = createBotGatewayIngressHarness();
      (harness.enrollmentRepo.hasActiveEnrollment as jest.Mock).mockResolvedValue(true);
      (harness.curriculumRepo.findAllowedLessonIdsForRag as jest.Mock).mockResolvedValue({
        curriculumVersionId: 70n,
        allowedLessonIds: [301n, 302n],
      });
      (harness.embeddingClient.embedQuery as jest.Mock).mockResolvedValue([0.1, 0.2, 0.3]);
      (harness.vectorStore.search as jest.Mock).mockResolvedValue([
        {
          chunkId: "c1",
          curriculumVersionId: 70n,
          lessonId: 301n,
          sessionNumber: 1,
          lessonTitle: "Tổng quan",
          resourceId: 1n,
          resourceType: "slide_pdf",
          sectionTitle: "Section 1",
          contentChunk: "Nội dung học về AI",
          pageNumber: null,
          videoTimestampSeconds: null,
          similarityScore: 0.85,
        },
      ]);

      const result = await harness.service.queryRagKnowledge({
        actorUserId: 42n,
        cohortId: 7n,
        queryText: "AI là gì",
      });

      expect(result).toEqual({
        results: [
          {
            lesson_id: 301,
            lesson_title: "Tổng quan",
            section_title: "Section 1",
            content_chunk: "Nội dung học về AI",
            citation: "[Bài 1: Tổng quan]",
            similarity_score: 0.85,
          },
        ],
      });
      expect(() => apiBot24ResponseSchema.parse(result)).not.toThrow();
    });

    // API-BOT-25
    it("API-BOT-25: admin bypass gán ticket open -> EscalationsService thật chạy CAS + outbox.emit -> verify response schema literal", async () => {
      const harness = createBotGatewayIngressHarness();
      (harness.escalationsRepo.findTicketById as jest.Mock).mockResolvedValue({
        id: 501n,
        userId: 42n,
        cohortId: 7n,
        status: "open",
        reopenCount: 0,
        assignedTo: null,
      });
      (harness.escalationsRepo.findTrainerAssignment as jest.Mock).mockResolvedValue({
        trainerId: 88n,
        cohortId: 7n,
        assignedRole: "mentor",
      });
      (harness.escalationsRepo.updateTicketAssignedCas as jest.Mock).mockResolvedValue(1);

      const result = await harness.service.assignEscalation(
        {
          ticketId: 501n,
          actorUserId: 77n,
          assigneeUserId: 88n,
          isAdminBypass: true,
        },
        FAKE_LOCK,
        "cid-esc-assign",
      );

      expect(harness.escalationsRepo.findTicketById).toHaveBeenCalledWith(501n, { tx: harness.tx });
      expect(harness.escalationsRepo.findTrainerAssignment).toHaveBeenCalledWith(88n, 7n, { tx: harness.tx });
      expect(harness.escalationsRepo.updateTicketAssignedCas).toHaveBeenCalledWith(501n, 88n, {
        tx: harness.tx,
        allowReassign: true,
      });
      expect(harness.outbox.emit).toHaveBeenCalledWith(
        harness.tx,
        expect.objectContaining({
          eventType: "escalation.assigned",
          aggregateId: 501n,
          payload: {
            ticket_id: "501",
            assigned_to_user_id: "88",
            assigned_by_user_id: "77",
            cohort_id: "7",
          },
          correlationId: "cid-esc-assign",
        }),
      );
      expect(harness.idempotencyRepo.verifyLock).toHaveBeenCalledWith(harness.tx, expect.anything());
      expect(harness.idempotencyRepo.verifyAndComplete).toHaveBeenCalledWith(
        harness.tx,
        expect.objectContaining({ responseStatus: 200, responseBody: result }),
      );
      expect(result).toEqual({
        ticket_id: 501,
        status: "assigned",
        assigned_to: 88,
      });
      expect(() => apiBot25ResponseSchema.parse(result)).not.toThrow();
    });

    it("API-BOT-25: staff tự nhận ticket (assignee === actor, non-bypass) -> findTicketByIdForAssignedStaff -> update CAS allowReassign=false + outbox.emit", async () => {
      const harness = createBotGatewayIngressHarness();
      (harness.escalationsRepo.findTicketByIdForAssignedStaff as jest.Mock).mockResolvedValue({
        id: 501n,
        userId: 42n,
        cohortId: 7n,
        status: "open",
        reopenCount: 0,
        assignedTo: null,
      });
      (harness.escalationsRepo.findTrainerAssignment as jest.Mock).mockResolvedValue({
        trainerId: 77n,
        cohortId: 7n,
        assignedRole: "mentor",
      });
      (harness.escalationsRepo.updateTicketAssignedCas as jest.Mock).mockResolvedValue(1);

      const result = await harness.service.assignEscalation(
        {
          ticketId: 501n,
          actorUserId: 77n,
          assigneeUserId: 77n,
          isAdminBypass: false,
        },
        FAKE_LOCK,
        "cid-esc-self",
      );

      expect(harness.escalationsRepo.findTicketByIdForAssignedStaff).toHaveBeenCalledWith(501n, 77n, {
        tx: harness.tx,
      });
      expect(harness.escalationsRepo.updateTicketAssignedCas).toHaveBeenCalledWith(501n, 77n, {
        tx: harness.tx,
        allowReassign: false,
      });
      expect(harness.outbox.emit).toHaveBeenCalledWith(
        harness.tx,
        expect.objectContaining({
          eventType: "escalation.assigned",
          aggregateId: 501n,
          payload: {
            ticket_id: "501",
            assigned_to_user_id: "77",
            assigned_by_user_id: "77",
            cohort_id: "7",
          },
          correlationId: "cid-esc-self",
        }),
      );
      expect(result).toEqual({
        ticket_id: 501,
        status: "assigned",
        assigned_to: 77,
      });
      expect(() => apiBot25ResponseSchema.parse(result)).not.toThrow();
    });

    it("API-BOT-25: no-op khi ticket đã assigned đúng người -> 200 không emit outbox", async () => {
      const harness = createBotGatewayIngressHarness();
      (harness.escalationsRepo.findTicketById as jest.Mock).mockResolvedValue({
        id: 501n,
        userId: 42n,
        cohortId: 7n,
        status: "assigned",
        reopenCount: 0,
        assignedTo: 88n,
      });
      (harness.escalationsRepo.findTrainerAssignment as jest.Mock).mockResolvedValue({
        trainerId: 88n,
        cohortId: 7n,
        assignedRole: "mentor",
      });
      (harness.escalationsRepo.updateTicketAssignedCas as jest.Mock).mockResolvedValue(0);

      const result = await harness.service.assignEscalation(
        {
          ticketId: 501n,
          actorUserId: 77n,
          assigneeUserId: 88n,
          isAdminBypass: true,
        },
        FAKE_LOCK,
      );

      expect(result).toEqual({
        ticket_id: 501,
        status: "assigned",
        assigned_to: 88,
      });
      expect(() => apiBot25ResponseSchema.parse(result)).not.toThrow();
      expect(harness.outbox.emit).not.toHaveBeenCalled();
    });

    it("API-BOT-25: từ chối gán ticket đã closed -> INVALID_STATE_TRANSITION", async () => {
      const harness = createBotGatewayIngressHarness();
      (harness.escalationsRepo.findTicketById as jest.Mock)
        .mockResolvedValueOnce({
          id: 501n,
          userId: 42n,
          cohortId: 7n,
          status: "closed",
          reopenCount: 0,
          assignedTo: 88n,
        })
        .mockResolvedValueOnce({
          id: 501n,
          userId: 42n,
          cohortId: 7n,
          status: "closed",
          reopenCount: 0,
          assignedTo: 88n,
        });
      (harness.escalationsRepo.findTrainerAssignment as jest.Mock).mockResolvedValue({
        trainerId: 88n,
        cohortId: 7n,
        assignedRole: "mentor",
      });
      (harness.escalationsRepo.updateTicketAssignedCas as jest.Mock).mockResolvedValue(0);

      await expect(
        harness.service.assignEscalation(
          {
            ticketId: 501n,
            actorUserId: 77n,
            assigneeUserId: 88n,
            isAdminBypass: true,
          },
          FAKE_LOCK,
        ),
      ).rejects.toMatchObject({ code: "INVALID_STATE_TRANSITION" });
    });

    it("API-BOT-25: staff cố cướp ticket người khác mà không có admin bypass -> THREAD_NOT_FOUND", async () => {
      const harness = createBotGatewayIngressHarness();
      (harness.escalationsRepo.findTicketByIdForAssignedStaff as jest.Mock).mockResolvedValue({
        id: 501n,
        userId: 42n,
        cohortId: 7n,
        status: "open",
        reopenCount: 0,
        assignedTo: null,
      });

      await expect(
        harness.service.assignEscalation(
          {
            ticketId: 501n,
            actorUserId: 77n,
            assigneeUserId: 88n,
            isAdminBypass: false,
          },
          FAKE_LOCK,
        ),
      ).rejects.toMatchObject({ code: "THREAD_NOT_FOUND" });
    });
  });

describe("BotGatewayIngressService.reopenEscalation / resolveEscalation / appendEscalationMessage / getOpenEscalations", () => {
  it("reopenEscalation truyền đúng tham số xuống EscalationsService.reopenTicket", async () => {
    const { prisma, tx } = makePrisma();
    const escalations = makeEscalationsService({
      reopenTicket: jest.fn().mockResolvedValue({ ticket_id: 501, status: "open" }),
    });
    const service = new BotGatewayIngressService(
      prisma,
      makeRepo(),
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      escalations,
      makeIdempotencyRepo(),
    );

    const result = await service.reopenEscalation(
      { actorUserId: 42n, ticketId: 501n, followUpText: "hỏi thêm" },
      FAKE_LOCK,
      "cid-esc-2",
    );

    expect(escalations.reopenTicket).toHaveBeenCalledWith(tx, 501n, 42n, "hỏi thêm", "cid-esc-2");
    expect(result).toEqual({ ticket_id: 501, status: "open" });
  });

  it("resolveEscalation truyền đúng tham số xuống EscalationsService.resolveTicket", async () => {
    const { prisma, tx } = makePrisma();
    const escalations = makeEscalationsService({
      resolveTicket: jest.fn().mockResolvedValue({ ticket_id: 501, status: "closed" }),
    });
    const service = new BotGatewayIngressService(
      prisma,
      makeRepo(),
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      escalations,
      makeIdempotencyRepo(),
    );

    const result = await service.resolveEscalation(
      { actorUserId: 42n, ticketId: 501n },
      FAKE_LOCK,
      "cid-esc-3",
    );

    expect(escalations.resolveTicket).toHaveBeenCalledWith(tx, 501n, 42n, "cid-esc-3");
    expect(result).toEqual({ ticket_id: 501, status: "closed" });
  });

  it("appendEscalationMessage truyền đúng isStaffActor xuống EscalationsService.appendMessage", async () => {
    const { prisma, tx } = makePrisma();
    const escalations = makeEscalationsService({
      appendMessage: jest.fn().mockResolvedValue({ message_id: 9001, created_at: "2026-08-21T01:00:00.000Z" }),
    });
    const service = new BotGatewayIngressService(
      prisma,
      makeRepo(),
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      escalations,
      makeIdempotencyRepo(),
    );

    await service.appendEscalationMessage(
      { actorUserId: 999n, isStaffActor: true, ticketId: 501n, messageText: "text", attachmentKeys: [] },
      FAKE_LOCK,
      "cid-esc-4",
    );

    expect(escalations.appendMessage).toHaveBeenCalledWith(
      tx,
      501n,
      999n,
      true,
      "text",
      [],
      "cid-esc-4",
    );
  });

  it("getOpenEscalations -> read-only, KHÔNG mở transaction/idempotency", async () => {
    const { prisma } = makePrisma();
    const escalations = makeEscalationsService({
      getOpenTicketsForActor: jest.fn().mockResolvedValue({
        tickets: [{ ticket_id: 501, cohort_id: 7, question: "q", status: "open", created_at: "2026-08-21T00:00:00.000Z" }],
      }),
    });
    const idempotencyRepo = makeIdempotencyRepo();
    const service = new BotGatewayIngressService(
      prisma,
      makeRepo(),
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      escalations,
      idempotencyRepo,
    );

    const result = await service.getOpenEscalations({ actorUserId: 42n });

    expect(escalations.getOpenTicketsForActor).toHaveBeenCalledWith(42n);
    expect(result.tickets).toHaveLength(1);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(idempotencyRepo.verifyLock).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// B-RAG — API-BOT-24 (queryRagKnowledge, "Pure Adapter" delegation only)
// ---------------------------------------------------------------------------

describe("BotGatewayIngressService.queryRagKnowledge", () => {
  it("delegate nguyên vẹn sang RagQueryService.queryKnowledge -> read-only, KHÔNG mở transaction/idempotency", async () => {
    const { prisma } = makePrisma();
    const rag = makeRagQueryService({
      queryKnowledge: jest.fn().mockResolvedValue({
        results: [
          {
            lesson_id: 3,
            lesson_title: "Buổi 3",
            section_title: "Phút 05:00 – 06:30",
            content_chunk: "Nội dung...",
            citation: "[Bài 3: Buổi 3 - Phút 05:00]",
            similarity_score: 0.8,
          },
        ],
      }),
    });
    const idempotencyRepo = makeIdempotencyRepo();
    const service = new BotGatewayIngressService(
      prisma,
      makeRepo(),
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      idempotencyRepo,
      makeCohortsService(),
      makeCurriculumService(),
      makeNotificationsService(),
      rag,
    );

    const result = await service.queryRagKnowledge({
      actorUserId: 42n,
      cohortId: 7n,
      queryText: "prompt engineering là gì",
    });

    expect(rag.queryKnowledge).toHaveBeenCalledWith({
      actorUserId: 42n,
      cohortId: 7n,
      queryText: "prompt engineering là gì",
    });
    expect(result.results).toHaveLength(1);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(idempotencyRepo.verifyLock).not.toHaveBeenCalled();
  });

  it("RagQueryService không được inject (module thiếu) -> INTERNAL_SERVER_ERROR, không gọi gì thêm", async () => {
    const { prisma } = makePrisma();
    const service = new BotGatewayIngressService(
      prisma,
      makeRepo(),
      makeUsersService(),
      makeEnrollmentService(),
      makeStorageService(),
      makeSubmissionsService(),
      makeEscalationsService(),
      makeIdempotencyRepo(),
      makeCohortsService(),
      makeCurriculumService(),
      makeNotificationsService(),
      // ragQueryService cố ý bỏ trống — mô phỏng thiếu binding DI.
    );

    await expect(
      service.queryRagKnowledge({ actorUserId: 42n, cohortId: 7n, queryText: "q" }),
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" } as Partial<HncaException>);
  });
});
