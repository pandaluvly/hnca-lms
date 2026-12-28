import { createHash } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { SubmissionsRepository } from "./submissions.repository";
import { SubmissionsService } from "./submissions.service";
import { StorageRepository } from "../storage/storage.repository";
import { StorageService } from "../storage/storage.service";
import type { R2Client } from "../storage/r2.client";
import type { OutboxWriterService } from "../events/outbox-writer.service";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { IdempotencyRepository } from "../../common/idempotency/idempotency.repository";
import { BotGatewayIngressService } from "../bot-gateway/bot-gateway-ingress.service";
import type { BotGatewayRepo } from "../bot-gateway/bot-gateway.repository";
import type { UsersService } from "../users/users.service";
import type { EnrollmentService } from "../enrollment/enrollment.service";
import type { EscalationsService } from "../escalations/escalations.service";
import type { IdempotencyRepository as IdempotencyRepositoryType } from "../../common/idempotency/idempotency.repository";
import type { IdempotencyLockContext } from "../../common/types/request-context.types";

/**
 * Mọi đường ghi bài nộp chỉ nhận assignment đã release cho ĐÚNG lớp của học viên, theo CÙNG định
 * nghĩa release mà đường đọc dùng (`findOpenAssignmentsForUser` — R-05, lọc bằng
 * `ASSIGNMENT_VISIBLE_TO_STUDENT_SQL` + `ASSIGNMENT_CURRICULUM_VERSION_SQL`). Chưa release ⇒
 * `403 NOT_ENROLLED`, cùng mã gate xin upload/nháp trả, không tạo bài nộp.
 *
 * Mỗi ca kiểm HAI phía trên CÙNG một fixture: đường đọc thấy assignment ⇔ đường ghi nhận bài. Các
 * ca được chọn để tách định nghĩa release đúng khỏi các bản kiểm sai gần giống:
 *  - `released_at` trong tương lai: kiểm `released_at IS NOT NULL` mà quên `<= now()` sẽ cho qua.
 *  - `release_policy = 'locked'` dù `released_at` đã qua: kiểm mỗi `released_at` sẽ cho qua.
 *  - buổi đã release ở lớp KHÁC, chưa release ở lớp của học viên: kiểm theo lesson (không theo
 *    `cohort_sessions` của đúng lớp) sẽ cho qua.
 *  - lớp chưa có buổi nào cho lesson đó: `LEFT JOIN` không kiểm release sẽ cho qua.
 *
 * Integration thật trên Postgres bằng role `hnca_api_user` cho service (cùng quyền production),
 * role `postgres` chỉ để dựng/dọn fixture.
 */

const DATABASE_URL = process.env.DATABASE_URL;
const API_DATABASE_URL = process.env.TEST_HNCA_API_USER_URL;

function assertNotProductionDatabase(databaseUrl: string | undefined): void {
  const match = /\/([^/?]+)(\?.*)?$/.exec(databaseUrl ?? "");
  const dbName = match?.[1];
  if (!dbName || dbName === "hnca" || !dbName.toLowerCase().includes("test")) {
    throw new Error(
      `DATABASE_URL ("${dbName ?? "?"}") is not unambiguously a test database; refusing integration test.`,
    );
  }
}

if (!DATABASE_URL || !API_DATABASE_URL) {
  throw new Error(
    "unreleased-assignment-submission.integration.spec.ts requires DATABASE_URL and TEST_HNCA_API_USER_URL; do not skip this test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);
assertNotProductionDatabase(API_DATABASE_URL);

const DAY_MS = 24 * 60 * 60 * 1000;

const fakeR2 = {
  createPresignedPutUrl: async (input: { storageKey: string }) =>
    `https://r2.test.local/put/${encodeURIComponent(input.storageKey)}`,
  createPresignedGetUrl: async (input: { storageKey: string }) =>
    `https://r2.test.local/get/${encodeURIComponent(input.storageKey)}`,
  headObject: async () => null,
} as unknown as R2Client;

const fakeOutbox = { emit: async () => undefined } as unknown as OutboxWriterService;

const FAKE_BOT_IDEMPOTENCY_LOCK: IdempotencyLockContext = {
  serviceName: "bot",
  route: "/v1/bot/assignments/submit",
  idempotencyKey: "unreleased-idem-key",
  requestHash: "unreleased-request-hash",
  lockToken: "unreleased-lock-token",
  lockGeneration: 1n,
};

type SessionSpec =
  | { kind: "none" }
  | { kind: "session"; releasePolicy: "scheduled" | "manual_open" | "locked"; releasedAtOffsetMs: number | null };

interface CaseSpec {
  name: string;
  /** Buổi của lesson ở lớp học viên ghi danh. */
  own: SessionSpec;
  /** Buổi của CÙNG lesson ở lớp khác (học viên không ghi danh). */
  other: SessionSpec;
  released: boolean;
}

const CASES: CaseSpec[] = [
  {
    name: "đã release (manual_open, released_at hôm qua)",
    own: { kind: "session", releasePolicy: "manual_open", releasedAtOffsetMs: -DAY_MS },
    other: { kind: "none" },
    released: true,
  },
  {
    name: "chưa release (scheduled, released_at NULL)",
    own: { kind: "session", releasePolicy: "scheduled", releasedAtOffsetMs: null },
    other: { kind: "none" },
    released: false,
  },
  {
    name: "hẹn release ngày mai (scheduled, released_at tương lai)",
    own: { kind: "session", releasePolicy: "scheduled", releasedAtOffsetMs: 2 * DAY_MS },
    other: { kind: "none" },
    released: false,
  },
  {
    name: "khoá (locked) dù released_at đã qua",
    own: { kind: "session", releasePolicy: "locked", releasedAtOffsetMs: -DAY_MS },
    other: { kind: "none" },
    released: false,
  },
  {
    name: "đã release ở lớp khác, lớp của học viên chưa release",
    own: { kind: "session", releasePolicy: "scheduled", releasedAtOffsetMs: null },
    other: { kind: "session", releasePolicy: "manual_open", releasedAtOffsetMs: -DAY_MS },
    released: false,
  },
  {
    name: "lớp của học viên chưa có buổi cho lesson này (lớp khác đã release)",
    own: { kind: "none" },
    other: { kind: "session", releasePolicy: "manual_open", releasedAtOffsetMs: -DAY_MS },
    released: false,
  },
];

function expectNotEnrolled(err: unknown): void {
  expect(err).toBeInstanceOf(HncaException);
  expect((err as HncaException).code).toBe("NOT_ENROLLED");
}

async function captureError(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (err) {
    return err;
  }
  throw new Error("expected the call to be rejected, but it succeeded");
}

describe("Nộp bài chỉ cho assignment đã release cho lớp của học viên (integration thật trên PostgreSQL)", () => {
  let prisma: PrismaClient;
  let apiPrisma: PrismaClient;
  let repo: SubmissionsRepository;
  let service: SubmissionsService;
  let botIngress: BotGatewayIngressService;

  let courseId: bigint;
  let versionId: bigint;
  let cohortOwnId: bigint;
  let cohortOtherId: bigint;
  let studentId: bigint;
  const assignmentByCase = new Map<string, bigint>();
  const assistantKeys: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    apiPrisma = new PrismaClient({ datasources: { db: { url: API_DATABASE_URL } } });
    repo = new SubmissionsRepository(apiPrisma as never);
    const storageService = new StorageService(new StorageRepository(apiPrisma as never), fakeR2);
    service = new SubmissionsService(
      apiPrisma as never,
      repo,
      storageService,
      fakeOutbox,
      {} as never,
      new IdempotencyRepository(apiPrisma as never),
    );
    botIngress = new BotGatewayIngressService(
      apiPrisma as never,
      {} as unknown as BotGatewayRepo,
      {} as unknown as UsersService,
      {} as unknown as EnrollmentService,
      storageService,
      service,
      {} as unknown as EscalationsService,
      {
        verifyLock: async () => undefined,
        verifyAndComplete: async () => undefined,
      } as unknown as IdempotencyRepositoryType,
    );

    const now = Date.now();
    const suffix = `${now}-${Math.random().toString(36).slice(2, 8)}`;
    const course = await prisma.course.create({
      data: { slug: `unreleased-${suffix}`, title: "Nộp bài buổi chưa mở" },
    });
    courseId = course.id;
    const version = await prisma.curriculumVersion.create({
      data: { courseId, versionCode: `v1-${suffix}`, title: "V1" },
    });
    versionId = version.id;

    const cohortOwn = await prisma.cohort.create({
      data: { courseId, curriculumVersionId: versionId, code: `UNREL-OWN-${suffix}`, title: "Lớp học viên", startDate: new Date() },
    });
    cohortOwnId = cohortOwn.id;
    const cohortOther = await prisma.cohort.create({
      data: { courseId, curriculumVersionId: versionId, code: `UNREL-OTHER-${suffix}`, title: "Lớp khác", startDate: new Date() },
    });
    cohortOtherId = cohortOther.id;

    const student = await prisma.nguoiDung.create({
      data: {
        email: `unreleased-student-${suffix}@example.test`,
        hoTen: "Học viên nộp bài buổi chưa mở",
        roles: { create: { role: "student" } },
      },
    });
    studentId = student.id;
    await prisma.enrollment.create({
      data: { userId: studentId, cohortId: cohortOwnId, status: "active", activatedAt: new Date(now - 10 * DAY_MS) },
    });

    for (const [index, c] of CASES.entries()) {
      const lesson = await prisma.lesson.create({
        data: {
          curriculumVersionId: versionId,
          orderIndex: index + 1,
          title: `Buổi ${index + 1}`,
          assignment: { create: { title: `BTVN ${index + 1}`, promptMarkdown: `Đề ${index + 1}.`, maxAttempts: 5 } },
        },
        include: { assignment: true },
      });
      assignmentByCase.set(c.name, lesson.assignment!.id);
      for (const [cohortId, spec, tag] of [
        [cohortOwnId, c.own, "own"],
        [cohortOtherId, c.other, "other"],
      ] as const) {
        if (spec.kind === "none") continue;
        await prisma.cohortSession.create({
          data: {
            cohortId,
            lessonId: lesson.id,
            sessionDate: new Date(now - 3 * 60 * 60 * 1000),
            durationMinutes: 120,
            releasePolicy: spec.releasePolicy,
            releasedAt: spec.releasedAtOffsetMs === null ? null : new Date(now + spec.releasedAtOffsetMs),
            calendarEventUid: `unreleased-${suffix}-${index}-${tag}@hnca.test`,
          },
        });
      }
    }
  }, 60_000);

  afterAll(async () => {
    const assignmentIds = [...assignmentByCase.values()];
    if (assistantKeys.length > 0) {
      await prisma.$executeRaw`DELETE FROM he_thong.idempotency_records
        WHERE service_name = 'assistant' AND idempotency_key = ANY(${assistantKeys}::text[])`;
    }
    const submissions = await prisma.assignmentSubmission.findMany({
      where: { assignmentId: { in: assignmentIds } },
      select: { id: true },
    });
    await prisma.outboxEvent.deleteMany({ where: { aggregateId: { in: submissions.map((s) => s.id) } } });
    await prisma.assignmentSubmissionDraft.deleteMany({ where: { assignmentId: { in: assignmentIds } } });
    await prisma.assignmentSubmission.deleteMany({ where: { assignmentId: { in: assignmentIds } } });
    await prisma.uploadIntent.deleteMany({ where: { userId: studentId } });
    await prisma.cohortSession.deleteMany({ where: { cohortId: { in: [cohortOwnId, cohortOtherId] } } });
    await prisma.enrollment.deleteMany({ where: { userId: studentId } });
    await prisma.cohort.deleteMany({ where: { id: { in: [cohortOwnId, cohortOtherId] } } });
    await prisma.assignment.deleteMany({ where: { id: { in: assignmentIds } } });
    await prisma.lesson.deleteMany({ where: { curriculumVersionId: versionId } });
    await prisma.curriculumVersion.deleteMany({ where: { id: versionId } });
    await prisma.course.deleteMany({ where: { id: courseId } });
    await prisma.userRole.deleteMany({ where: { userId: studentId } });
    await prisma.nguoiDung.deleteMany({ where: { id: studentId } });
    await apiPrisma.$disconnect();
    await prisma.$disconnect();
  });

  async function visibleOnReadPath(assignmentId: bigint, cohortId: bigint | null): Promise<boolean> {
    const open = await repo.findOpenAssignmentsForUser(studentId, cohortId, ["active"]);
    return (open ?? []).some((a) => a.assignmentId === assignmentId);
  }

  async function submissionCount(assignmentId: bigint): Promise<number> {
    return prisma.assignmentSubmission.count({ where: { assignmentId } });
  }

  async function markReviewed(assignmentId: bigint): Promise<void> {
    await prisma.assignmentSubmission.updateMany({
      where: { assignmentId, status: "submitted" },
      data: { status: "needs_revision" },
    });
  }

  function assistantLinkInput(assignmentId: bigint, turn: string) {
    assistantKeys.push(createHash("sha256").update(`${studentId}:${turn}`).digest("hex"));
    return {
      actorUserId: studentId,
      assignmentId,
      cohortId: cohortOwnId,
      externalUrl: "https://docs.google.com/document/d/unreleased/edit",
      linkAccessUnverified: false,
      confirmationTurn: turn,
    };
  }

  describe.each(CASES.filter((c) => !c.released))("chưa release cho lớp học viên — $name", (c) => {
    let assignmentId: bigint;
    beforeAll(() => {
      assignmentId = assignmentByCase.get(c.name)!;
    });

    test("đường đọc không thấy assignment (có và không khai lớp)", async () => {
      expect(await visibleOnReadPath(assignmentId, cohortOwnId)).toBe(false);
      expect(await visibleOnReadPath(assignmentId, null)).toBe(false);
    });

    test("REST submitAssignment ⇒ 403 NOT_ENROLLED, không tạo bài nộp (có và không khai lớp)", async () => {
      for (const cohortId of [cohortOwnId, null]) {
        const err = await captureError(() =>
          service.submitAssignment(assignmentId, studentId, {
            uploadIds: [],
            submissionText: "Nộp bài buổi chưa mở.",
            externalUrl: null,
            cohortId,
          }),
        );
        expectNotEnrolled(err);
      }
      expect(await submissionCount(assignmentId)).toBe(0);
    });

    test("bot submitAssignmentViaBot ⇒ 403 NOT_ENROLLED, không tạo bài nộp", async () => {
      const err = await captureError(() =>
        botIngress.submitAssignmentViaBot(
          {
            actorUserId: studentId,
            assignmentId,
            cohortId: cohortOwnId,
            uploadIds: [],
            submissionText: "Nộp qua bot buổi chưa mở.",
            externalUrl: null,
          },
          FAKE_BOT_IDEMPOTENCY_LOCK,
          "cid-unreleased-bot",
        ),
      );
      expectNotEnrolled(err);
      expect(await submissionCount(assignmentId)).toBe(0);
    });

    test("trợ lý submitFromAssistantLink ⇒ 403 NOT_ENROLLED, không tạo bài nộp", async () => {
      const err = await captureError(() =>
        service.submitFromAssistantLink(assistantLinkInput(assignmentId, `unreleased-link-${assignmentId}`)),
      );
      expectNotEnrolled(err);
      expect(await submissionCount(assignmentId)).toBe(0);
    });

    test("xin upload-intent và nháp ⇒ cùng 403 NOT_ENROLLED", async () => {
      expectNotEnrolled(
        await captureError(() =>
          service.createUploadIntentForMyAssignment(studentId, assignmentId, cohortOwnId, {
            fileName: "bai.pdf",
            fileSizeBytes: 1024,
            mimeType: "application/pdf",
          }),
        ),
      );
      expectNotEnrolled(await captureError(() => service.getMyAssignmentDraft(studentId, assignmentId, cohortOwnId)));
      expectNotEnrolled(
        await captureError(() =>
          service.putMyAssignmentDraft(studentId, assignmentId, cohortOwnId, {
            submissionText: "nháp",
            externalUrl: null,
            attemptsSeen: 0,
          }),
        ),
      );
    });
  });

  describe("đã release cho lớp học viên — hành vi giữ nguyên", () => {
    let assignmentId: bigint;
    beforeAll(() => {
      assignmentId = assignmentByCase.get(CASES.find((c) => c.released)!.name)!;
    });

    test("đường đọc thấy assignment", async () => {
      expect(await visibleOnReadPath(assignmentId, cohortOwnId)).toBe(true);
    });

    test("REST, bot và trợ lý đều nộp được", async () => {
      const rest = await service.submitAssignment(assignmentId, studentId, {
        uploadIds: [],
        submissionText: "Nộp bài buổi đã mở.",
        externalUrl: null,
        cohortId: cohortOwnId,
      });
      expect(rest.status).toBe("submitted");
      expect(rest.attemptNo).toBe(1);
      await markReviewed(assignmentId);

      const bot = await botIngress.submitAssignmentViaBot(
        {
          actorUserId: studentId,
          assignmentId,
          cohortId: cohortOwnId,
          uploadIds: [],
          submissionText: "Nộp qua bot buổi đã mở.",
          externalUrl: null,
        },
        FAKE_BOT_IDEMPOTENCY_LOCK,
        "cid-released-bot",
      );
      expect(bot.status).toBe("submitted");
      await markReviewed(assignmentId);

      const link = await service.submitFromAssistantLink(
        assistantLinkInput(assignmentId, `released-link-${assignmentId}`),
      );
      expect(link.status).toBe("submitted");
      expect(link.replayed).toBe(false);

      expect(await submissionCount(assignmentId)).toBe(3);
    });
  });
});
