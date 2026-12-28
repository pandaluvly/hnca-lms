import type { PrismaService } from "../common/database/prisma.service";
import type { IdempotencyRepository } from "../common/idempotency/idempotency.repository";
import type { BotGatewayRepo } from "../modules/bot-gateway/bot-gateway.repository";
import { BotGatewayIngressService } from "../modules/bot-gateway/bot-gateway-ingress.service";
import { UsersService } from "../modules/users/users.service";
import type { UsersRepository } from "../modules/users/users.repository";
import { CommercialService } from "../modules/commercial/commercial.service";
import type { CommercialRepository } from "../modules/commercial/commercial.repository";
import { EnrollmentService } from "../modules/enrollment/enrollment.service";
import type { EnrollmentRepository } from "../modules/enrollment/enrollment.repository";
import { StorageService } from "../modules/storage/storage.service";
import type { StorageRepository } from "../modules/storage/storage.repository";
import type { R2Client } from "../modules/storage/r2.client";
import { SubmissionsService } from "../modules/submissions/submissions.service";
import type { SubmissionsRepository } from "../modules/submissions/submissions.repository";
import { EscalationsService } from "../modules/escalations/escalations.service";
import type { EscalationsRepository } from "../modules/escalations/escalations.repository";
import { CohortsService } from "../modules/cohorts/cohorts.service";
import type { CohortsRepository } from "../modules/cohorts/cohorts.repository";
import { CurriculumService } from "../modules/curriculum/curriculum.service";
import type { CurriculumRepository } from "../modules/curriculum/curriculum.repository";
import { NotificationsService } from "../modules/notifications/notifications.service";
import type { NotificationsRepository } from "../modules/notifications/notifications.repository";
import { RagQueryService } from "../modules/rag/rag-query.service";
import type { VectorStoreAdapter, EmbeddingClient } from "../modules/rag/rag.types";
import type { OutboxWriterService } from "../modules/events/outbox-writer.service";

type AuditWriter = ConstructorParameters<typeof EscalationsService>[2];

/**
 * Helper tạo mock Prisma transaction client cho unit/ingress test.
 * `$transaction` chạy callback ngay lập tức với `tx` cố định.
 */
export function makePrisma(): { prisma: PrismaService; tx: unknown } {
  const tx = {
    marker: "fake-tx",
    $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
      const sql = strings.join("?");
      if (sql.includes("FROM lop_hoc.enrollments e")) {
        return [{
          completion_policy: "video_and_submission",
          delivery_mode: "self_paced",
          has_video: false,
          has_assignment: true,
          has_attendance: false,
          has_submission: true,
          has_passed_submission: false,
        }];
      }
      if (sql.includes("UPDATE lop_hoc.lesson_progress")) {
        return [{ status: "in_progress", completed_at: null }];
      }
      return [{ id: 1n, status: "not_started", video_percent: 0, completed_at: null }];
    }),
  };
  const prisma = {
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(tx)),
  };
  return { prisma: prisma as unknown as PrismaService, tx };
}

export function makeIdempotencyRepo(
  overrides: Partial<Record<keyof IdempotencyRepository, jest.Mock>> = {},
): IdempotencyRepository {
  return {
    verifyLock: jest.fn().mockResolvedValue(undefined),
    verifyAndComplete: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as IdempotencyRepository;
}

export function makeBotGatewayRepo(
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

export function makeOutboxWriterService(
  overrides: Partial<Record<keyof OutboxWriterService, jest.Mock>> = {},
): OutboxWriterService {
  return {
    emit: jest.fn().mockResolvedValue({ eventId: "evt-fake" }),
    ...overrides,
  } as unknown as OutboxWriterService;
}

export function makeAuditWriterService(
  overrides: Partial<Record<keyof AuditWriter, jest.Mock>> = {},
): AuditWriter {
  return {
    write: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as AuditWriter;
}

export function makeUsersRepo(
  overrides: Partial<Record<keyof UsersRepository, jest.Mock>> = {},
): UsersRepository {
  return {
    resolveBotActorByTelegramUserId: jest.fn().mockResolvedValue({ status: "not_linked" }),
    findByTelegramUserId: jest.fn().mockResolvedValue(null),
    resolveTelegramUserId: jest.fn().mockResolvedValue(null),
    findByAuthUserId: jest.fn().mockResolvedValue(null),
    findById: jest.fn().mockResolvedValue(null),
    claimAccountAtomic: jest.fn().mockResolvedValue(0),
    findLinkToken: jest.fn().mockResolvedValue(null),
    lockLinkTokenByHash: jest.fn().mockResolvedValue(null),
    markLinkTokenUsed: jest.fn().mockResolvedValue(0),
    findTelegramUserIdByUserId: jest.fn().mockResolvedValue(null),
    createTelegramAccount: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as UsersRepository;
}

export function makeCommercialRepo(
  overrides: Partial<Record<keyof CommercialRepository, jest.Mock>> = {},
): CommercialRepository {
  return {
    findOrderForRefund: jest.fn(),
    createRefund: jest.fn(),
    updateOrderStatusCas: jest.fn(),
    findTuitionCreditAccount: jest.fn(),
    createTuitionCreditTransaction: jest.fn(),
    ...overrides,
  } as unknown as CommercialRepository;
}

export function makeEnrollmentRepo(
  overrides: Partial<Record<keyof EnrollmentRepository, jest.Mock>> = {},
): EnrollmentRepository {
  return {
    hasActiveEnrollment: jest.fn().mockResolvedValue(false),
    findActiveEnrollmentCohorts: jest.fn().mockResolvedValue([]),
    listActiveEnrollmentCohorts: jest.fn().mockResolvedValue([]),
    findStudentProgress: jest.fn().mockResolvedValue(null),
    findEnrollmentWithContext: jest.fn(),
    updateEnrollmentStatusCas: jest.fn(),
    createEnrollmentDeferral: jest.fn(),
    ...overrides,
  } as unknown as EnrollmentRepository;
}

export function makeStorageRepo(
  overrides: Partial<Record<keyof StorageRepository, jest.Mock>> = {},
): StorageRepository {
  return {
    attachOneCas: jest.fn().mockResolvedValue(1),
    createUploadIntent: jest.fn().mockResolvedValue({ id: 1n }),
    isAssignmentInCohortCurriculum: jest.fn().mockResolvedValue(true),
    findUploadIntentForReplay: jest.fn().mockResolvedValue(null),
    ...overrides,
  } as unknown as StorageRepository;
}

export function makeR2Client(
  overrides: Partial<Record<keyof R2Client, jest.Mock>> = {},
): R2Client {
  return {
    createPresignedPutUrl: jest
      .fn()
      .mockResolvedValue("https://r2.example.com/presigned-put"),
    createPresignedGetUrl: jest
      .fn()
      .mockResolvedValue("https://r2.example.com/presigned-get"),
    // D23 (`.ai/DR-web-hoc-vien-v1.md` §8, `.ai/PLAN-web-hoc-vien-G.md` task 4, sửa 12/09/2026,
    // remediation review G Blocking 3) — mặc định TRƯỚC bản này resolve một object hợp lệ khớp
    // sẵn fixture `uploadId: "100"` của API-BOT-10 — nghĩa là BẤT KỲ test nào gọi
    // `submitAssignmentViaBot` với `uploadIds` không rỗng mà QUÊN stub `headObject` vẫn xanh ÂM
    // THẦM (harness tự giả "có file", không phải test đó thật sự chứng minh gì). D23 điểm 4 đóng
    // lỗ này: mặc định giờ NÉM LỖI — test nào cần `uploadIds` không rỗng BẮT BUỘC tự override
    // `headObject` tường minh qua `BotGatewayIngressHarnessOverrides.r2Client` (xem
    // `bot-gateway-ingress.service.spec.ts`, test API-BOT-10).
    headObject: jest.fn().mockRejectedValue(
      new Error(
        "makeR2Client(): headObject chưa được stub cho test này — truyền `r2Client` override " +
          "(qua `BotGatewayIngressHarnessOverrides.r2Client` hoặc tham số `overrides` của chính " +
          "`makeR2Client`) với `headObject` trả về giá trị mong muốn. Không dùng mặc định (trước " +
          "đây luôn trả object hợp lệ) — D23 điểm 4.",
      ),
    ),
    ...overrides,
  } as unknown as R2Client;
}

export function makeSubmissionsRepo(
  overrides: Partial<Record<keyof SubmissionsRepository, jest.Mock>> = {},
): SubmissionsRepository {
  return {
    findAssignmentContext: jest.fn(),
    findActiveEnrollmentForAssignment: jest.fn(),
    findAttemptsSummary: jest
      .fn()
      .mockResolvedValue({ attemptsCount: 0, rowsCount: 0, hasPendingReview: false, hasPassed: false, pending: null }),
    findUploadsForVerification: jest.fn().mockResolvedValue([]),
    createSubmission: jest.fn(),
    findSubmissionForReview: jest.fn(),
    createReview: jest.fn().mockResolvedValue({ id: 800n }),
    updateSubmissionStatusCas: jest.fn().mockResolvedValue(1),
    findOpenAssignmentsForUser: jest.fn().mockResolvedValue([]),
    findOpenAssignmentsForStudent: jest.fn().mockResolvedValue([]),
    // H1 (`.ai/DR-web-hoc-vien-v1.md` §9 D27) — `writeSubmission` (dùng chung bot/web) xoá nháp
    // trong CÙNG `tx` sau khi ghi bài nộp. Mặc định no-op cho harness bot-gateway.
    deleteDraft: jest.fn().mockResolvedValue(undefined),
    // H4 (`.ai/DR-web-hoc-vien-v1.md` §10 D29, `.ai/PLAN-web-hoc-vien-H.md` Task H4, 12/09/2026
    // tối) — `writeSubmission` giữ khoá advisory TRƯỚC `deleteDraft` (dùng chung bot/web). Mặc
    // định no-op cho harness bot-gateway: hành vi bot KHÔNG đổi, mock không giữ khoá thật nào (chỉ
    // integration test Postgres thật mới chứng minh khoá THẬT có tác dụng — xem
    // `draft-submit-lock.integration.spec.ts`).
    lockAssignmentSubmissionDraft: jest.fn().mockResolvedValue(undefined),
    // DC nộp lại khi chờ chấm — CAS `submitted -> superseded` và khoá dòng trước khi chấm.
    supersedeSubmissionCas: jest.fn().mockResolvedValue(1),
    findIdenticalPendingSubmission: jest.fn().mockResolvedValue(null),
    lockSubmissionRow: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as SubmissionsRepository;
}

export function makeEscalationsRepo(
  overrides: Partial<Record<keyof EscalationsRepository, jest.Mock>> = {},
): EscalationsRepository {
  return {
    createTicket: jest.fn(),
    findStaffOperationsContextByCohortId: jest.fn(),
    createPendingThread: jest.fn().mockResolvedValue(undefined),
    findTicketOwnedByStudent: jest.fn(),
    findTicketById: jest.fn(),
    findTicketByIdForAssignedStaff: jest.fn(),
    findTrainerAssignment: jest.fn(),
    updateTicketAssignedCas: jest.fn(),
    updateTicketAnsweredCas: jest.fn(),
    updateTicketReopenedCas: jest.fn(),
    updateTicketResolvedCas: jest.fn(),
    findOpenTicketsForActor: jest.fn().mockResolvedValue([]),
    countOpenTicketsForCohort: jest.fn().mockResolvedValue(0),
    createMessage: jest.fn(),
    findTicketIdByMessageReply: jest.fn(),
    findTicketIdByRootThread: jest.fn(),
    ...overrides,
  } as unknown as EscalationsRepository;
}

export function makeCohortsRepo(
  overrides: Partial<Record<keyof CohortsRepository, jest.Mock>> = {},
): CohortsRepository {
  return {
    findUpcomingSessionsForStudent: jest.fn().mockResolvedValue([]),
    findStaffCohortSummary: jest.fn().mockResolvedValue(null),
    findCohortWithCurriculumStatus: jest.fn(),
    openEnrollmentCas: jest.fn(),
    findSessionById: jest.fn(),
    rescheduleSessionCas: jest.fn(),
    createScheduleChange: jest.fn(),
    findCohortIdIfExists: jest.fn().mockResolvedValue({ id: 1n }),
    findTelegramContextByChatThread: jest.fn().mockResolvedValue(null),
    findActiveTelegramContextForCohort: jest.fn().mockResolvedValue(null),
    deactivateTelegramContext: jest.fn().mockResolvedValue(undefined),
    upsertTelegramContext: jest.fn().mockResolvedValue(undefined),
    updateCohortTelegramGroupId: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as CohortsRepository;
}

export function makeCurriculumRepo(
  overrides: Partial<Record<keyof CurriculumRepository, jest.Mock>> = {},
): CurriculumRepository {
  return {
    findVersionById: jest.fn(),
    countLessons: jest.fn(),
    publishVersionCas: jest.fn(),
    createVersion: jest.fn(),
    findLessonsWithChildren: jest.fn(),
    createLesson: jest.fn(),
    createAssignment: jest.fn(),
    createLessonResource: jest.fn(),
    resolveActiveEnrollmentForResources: jest.fn(),
    findReleasedLessonResourcesForStudent: jest.fn().mockResolvedValue([]),
    findContextCacheDigestSource: jest.fn(),
    findAllowedLessonIdsForRag: jest.fn(),
    ...overrides,
  } as unknown as CurriculumRepository;
}

export function makeNotificationsRepo(
  overrides: Partial<Record<keyof NotificationsRepository, jest.Mock>> = {},
): NotificationsRepository {
  return {
    userExists: jest.fn().mockResolvedValue(true),
    findBotReminderPreferences: jest.fn().mockResolvedValue([]),
    upsertBotReminderPreference: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as NotificationsRepository;
}

export function makeVectorStore(
  overrides: Partial<Record<keyof VectorStoreAdapter, jest.Mock>> = {},
): VectorStoreAdapter {
  return {
    search: jest.fn().mockResolvedValue([]),
    ...overrides,
  } as unknown as VectorStoreAdapter;
}

export function makeEmbeddingClient(
  overrides: Partial<Record<keyof EmbeddingClient, jest.Mock>> = {},
): EmbeddingClient {
  return {
    embedQuery: jest.fn().mockResolvedValue([0.1, 0.2, 0.3]),
    ...overrides,
  } as unknown as EmbeddingClient;
}

export interface BotGatewayIngressHarnessOverrides {
  prisma?: PrismaService;
  tx?: unknown;
  idempotencyRepo?: IdempotencyRepository;
  botGatewayRepo?: BotGatewayRepo;
  outbox?: OutboxWriterService;
  audit?: AuditWriter;
  usersRepo?: UsersRepository;
  commercialRepo?: CommercialRepository;
  enrollmentRepo?: EnrollmentRepository;
  storageRepo?: StorageRepository;
  r2Client?: R2Client;
  submissionsRepo?: SubmissionsRepository;
  escalationsRepo?: EscalationsRepository;
  cohortsRepo?: CohortsRepository;
  curriculumRepo?: CurriculumRepository;
  notificationsRepo?: NotificationsRepository;
  vectorStore?: VectorStoreAdapter;
  embeddingClient?: EmbeddingClient;

  // Service overrides if custom domain service is needed
  usersService?: UsersService;
  commercialService?: CommercialService;
  enrollmentService?: EnrollmentService;
  storageService?: StorageService;
  submissionsService?: SubmissionsService;
  escalationsService?: EscalationsService;
  cohortsService?: CohortsService;
  curriculumService?: CurriculumService;
  notificationsService?: NotificationsService;
  ragQueryService?: RagQueryService;
}

export interface BotGatewayIngressHarness {
  service: BotGatewayIngressService;
  prisma: PrismaService;
  tx: unknown;
  idempotencyRepo: IdempotencyRepository;
  botGatewayRepo: BotGatewayRepo;
  outbox: OutboxWriterService;
  audit: AuditWriter;
  usersRepo: UsersRepository;
  commercialRepo: CommercialRepository;
  enrollmentRepo: EnrollmentRepository;
  storageRepo: StorageRepository;
  r2Client: R2Client;
  submissionsRepo: SubmissionsRepository;
  escalationsRepo: EscalationsRepository;
  cohortsRepo: CohortsRepository;
  curriculumRepo: CurriculumRepository;
  notificationsRepo: NotificationsRepository;
  vectorStore: VectorStoreAdapter;
  embeddingClient: EmbeddingClient;

  usersService: UsersService;
  commercialService: CommercialService;
  enrollmentService: EnrollmentService;
  storageService: StorageService;
  submissionsService: SubmissionsService;
  escalationsService: EscalationsService;
  cohortsService: CohortsService;
  curriculumService: CurriculumService;
  notificationsService: NotificationsService;
  ragQueryService: RagQueryService;
}

/**
 * Dựng BotGatewayIngressService với các service domain THẬT (Task 2b).
 * Chỉ mock ở ranh giới repository / DB / outbox / audit / r2 / qdrant / gemini.
 */
export function createBotGatewayIngressHarness(
  overrides: BotGatewayIngressHarnessOverrides = {},
): BotGatewayIngressHarness {
  const { prisma: defaultPrisma, tx: defaultTx } = makePrisma();
  const prisma = overrides.prisma ?? defaultPrisma;
  const tx = overrides.tx ?? defaultTx;

  const idempotencyRepo = overrides.idempotencyRepo ?? makeIdempotencyRepo();
  const botGatewayRepo = overrides.botGatewayRepo ?? makeBotGatewayRepo();
  const outbox = overrides.outbox ?? makeOutboxWriterService();
  const audit = overrides.audit ?? makeAuditWriterService();

  const usersRepo = overrides.usersRepo ?? makeUsersRepo();
  const commercialRepo = overrides.commercialRepo ?? makeCommercialRepo();
  const enrollmentRepo = overrides.enrollmentRepo ?? makeEnrollmentRepo();
  const storageRepo = overrides.storageRepo ?? makeStorageRepo();
  const r2Client = overrides.r2Client ?? makeR2Client();
  const submissionsRepo = overrides.submissionsRepo ?? makeSubmissionsRepo();
  const escalationsRepo = overrides.escalationsRepo ?? makeEscalationsRepo();
  const cohortsRepo = overrides.cohortsRepo ?? makeCohortsRepo();
  const curriculumRepo = overrides.curriculumRepo ?? makeCurriculumRepo();
  const notificationsRepo = overrides.notificationsRepo ?? makeNotificationsRepo();
  const vectorStore = overrides.vectorStore ?? makeVectorStore();
  const embeddingClient = overrides.embeddingClient ?? makeEmbeddingClient();

  // Wire REAL domain services
  const usersService =
    overrides.usersService ??
    new UsersService(usersRepo, prisma);

  const commercialService =
    overrides.commercialService ??
    new CommercialService(commercialRepo);

  const enrollmentService =
    overrides.enrollmentService ??
    new EnrollmentService(
      prisma,
      enrollmentRepo,
      commercialService,
      outbox,
      audit,
      usersService,
    );

  const storageService =
    overrides.storageService ??
    new StorageService(storageRepo, r2Client);

  const submissionsService =
    overrides.submissionsService ??
    new SubmissionsService(prisma, submissionsRepo, storageService, outbox, audit);

  const escalationsService =
    overrides.escalationsService ??
    new EscalationsService(escalationsRepo, outbox, audit);

  const cohortsService =
    overrides.cohortsService ??
    new CohortsService(prisma, cohortsRepo, outbox, audit, escalationsService);

  const curriculumService =
    overrides.curriculumService ??
    new CurriculumService(prisma, curriculumRepo, outbox, audit, storageService);

  const notificationsService =
    overrides.notificationsService ??
    new NotificationsService(notificationsRepo);

  const ragQueryService =
    overrides.ragQueryService ??
    new RagQueryService(prisma, enrollmentService, curriculumService, vectorStore, embeddingClient);

  const service = new BotGatewayIngressService(
    prisma,
    botGatewayRepo,
    usersService,
    enrollmentService,
    storageService,
    submissionsService,
    escalationsService,
    idempotencyRepo,
    cohortsService,
    curriculumService,
    notificationsService,
    ragQueryService,
  );

  return {
    service,
    prisma,
    tx,
    idempotencyRepo,
    botGatewayRepo,
    outbox,
    audit,
    usersRepo,
    commercialRepo,
    enrollmentRepo,
    storageRepo,
    r2Client,
    submissionsRepo,
    escalationsRepo,
    cohortsRepo,
    curriculumRepo,
    notificationsRepo,
    vectorStore,
    embeddingClient,
    usersService,
    commercialService,
    enrollmentService,
    storageService,
    submissionsService,
    escalationsService,
    cohortsService,
    curriculumService,
    notificationsService,
    ragQueryService,
  };
}
