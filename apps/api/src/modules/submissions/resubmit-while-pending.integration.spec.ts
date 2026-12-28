import { PrismaClient } from "@prisma/client";
import { SubmissionsRepository } from "./submissions.repository";
import { SubmissionsService } from "./submissions.service";
import { StorageRepository } from "../storage/storage.repository";
import { StorageService } from "../storage/storage.service";
import { BotGatewayIngressService } from "../bot-gateway/bot-gateway-ingress.service";
import { CohortsRepository } from "../cohorts/cohorts.repository";
import type { R2Client } from "../storage/r2.client";
import type { OutboxWriterService } from "../events/outbox-writer.service";
import type { AuditWriterService } from "../audit/audit-writer.service";
import type { IdempotencyRepository } from "../../common/idempotency/idempotency.repository";
import type { IdempotencyLockContext } from "../../common/types/request-context.types";
import type { BotGatewayRepo } from "../bot-gateway/bot-gateway.repository";
import type { UsersService } from "../users/users.service";
import type { EnrollmentService } from "../enrollment/enrollment.service";
import type { EscalationsService } from "../escalations/escalations.service";

/**
 * `.ai/DC-nop-lai-khi-cho-cham.md` — nộp lại khi bài đang chờ chấm, trên Postgres THẬT (migration
 * 033). Các ca đua tranh chấm ↔ nộp lại chạy trên HAI kết nối thật, dừng một bên đúng lúc đang giữ
 * khoá dòng để chứng minh bên kia CHỜ chứ không chạy xuyên qua.
 */

const DATABASE_URL = process.env.DATABASE_URL;

function assertNotProductionDatabase(databaseUrl: string | undefined): void {
  const match = /\/([^/?]+)(\?.*)?$/.exec(databaseUrl ?? "");
  const dbName = match?.[1];
  if (!dbName || dbName === "hnca" || !dbName.toLowerCase().includes("test")) {
    throw new Error(
      `DATABASE_URL ("${dbName ?? "?"}") is not unambiguously a test database; refusing integration test.`,
    );
  }
}

if (!DATABASE_URL) {
  throw new Error(
    "resubmit-while-pending.integration.spec.ts requires DATABASE_URL; do not skip this test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);
// Đường ghi (nộp, nộp lại, chấm) chạy bằng quyền thật của `hnca_api_user`; fixture dùng DATABASE_URL.
const API_DATABASE_URL = process.env.TEST_HNCA_API_USER_URL;
if (!API_DATABASE_URL) {
  throw new Error("resubmit-while-pending.integration.spec.ts requires TEST_HNCA_API_USER_URL; do not skip least-privilege proof.");
}
assertNotProductionDatabase(API_DATABASE_URL);

const fakeR2Client = {
  createPresignedPutUrl: async () => "https://r2.test.local/put",
  createPresignedGetUrl: async () => "https://r2.test.local/get",
  headObject: async () => null,
} as unknown as R2Client;
const fakeOutbox = { emit: async () => undefined } as unknown as OutboxWriterService;
const fakeAudit = { write: async () => undefined } as unknown as AuditWriterService;
const AUDIT_CONTEXT = { actorId: 0n, ipAddress: null, userAgent: null } as never;

function makeServiceOnOwnConnection(): {
  prisma: PrismaClient;
  repo: SubmissionsRepository;
  service: SubmissionsService;
} {
  const prisma = new PrismaClient({ datasources: { db: { url: API_DATABASE_URL } } });
  const repo = new SubmissionsRepository(prisma as never);
  const storageService = new StorageService(new StorageRepository(prisma as never), fakeR2Client);
  const service = new SubmissionsService(prisma as never, repo, storageService, fakeOutbox, fakeAudit);
  return { prisma, repo, service };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function isStillPending(p: Promise<unknown>, withinMs: number): Promise<boolean> {
  const sentinel = Symbol("still-pending");
  const raced = await Promise.race([
    p.then(() => "resolved" as const).catch(() => "rejected" as const),
    delay(withinMs).then(() => sentinel),
  ]);
  return raced === sentinel;
}

/** Một cổng: `wait()` treo tới khi `open()`. */
function gate(): { wait: () => Promise<void>; open: () => void; reached: Promise<void> } {
  let open!: () => void;
  let markReached!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  const reached = new Promise<void>((resolve) => (markReached = resolve));
  return {
    wait: async () => {
      markReached();
      await opened;
    },
    open,
    reached,
  };
}

describe("Nộp lại khi chờ chấm — Postgres thật", () => {
  const A = makeServiceOnOwnConnection();
  const B = makeServiceOnOwnConnection();
  const prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });

  let courseId: bigint;
  let versionId: bigint;
  let cohortId: bigint;
  let studentId: bigint;
  let trainerId: bigint;
  let enrollmentId: bigint;
  const assignmentIds: bigint[] = [];
  let lessonSeq = 0;

  const DAY_MS = 24 * 60 * 60 * 1000;
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  async function mkAssignment(maxAttempts: number): Promise<bigint> {
    lessonSeq += 1;
    const lesson = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionId,
        orderIndex: lessonSeq,
        title: `Buổi ${lessonSeq}`,
        assignment: { create: { title: `BTVN ${lessonSeq}`, promptMarkdown: "Đề.", maxAttempts } },
      },
      include: { assignment: true },
    });
    await prisma.cohortSession.create({
      data: {
        cohortId,
        lessonId: lesson.id,
        sessionDate: new Date(Date.now() - 3 * 60 * 60 * 1000),
        durationMinutes: 120,
        releasePolicy: "manual_open",
        releasedAt: new Date(Date.now() - DAY_MS),
        calendarEventUid: `resubmit-${suffix}-${lessonSeq}@hnca.test`,
      },
    });
    assignmentIds.push(lesson.assignment!.id);
    return lesson.assignment!.id;
  }

  function submit(service: SubmissionsService, assignmentId: bigint, text: string) {
    return service.submitAssignment(assignmentId, studentId, {
      uploadIds: [],
      submissionText: text,
      externalUrl: null,
      cohortId,
    });
  }

  function review(service: SubmissionsService, submissionId: string, status: "passed" | "needs_revision") {
    return service.reviewSubmission(
      BigInt(submissionId),
      trainerId,
      { status, score: null, feedbackText: "Nhận xét." } as never,
      AUDIT_CONTEXT,
    );
  }

  async function rowsOf(assignmentId: bigint) {
    return prisma.assignmentSubmission.findMany({
      where: { enrollmentId, assignmentId },
      orderBy: { id: "asc" },
      select: { id: true, attemptNo: true, status: true, supersededAt: true, submissionText: true },
    });
  }

  beforeAll(async () => {
    const course = await prisma.course.create({ data: { slug: `resubmit-${suffix}`, title: "Nộp lại" } });
    courseId = course.id;
    versionId = (await prisma.curriculumVersion.create({ data: { courseId, versionCode: `v1-${suffix}`, title: "V1" } })).id;
    cohortId = (
      await prisma.cohort.create({
        data: { courseId, curriculumVersionId: versionId, code: `RS-${suffix}`, title: "Lớp nộp lại", startDate: new Date() },
      })
    ).id;
    studentId = (
      await prisma.nguoiDung.create({
        data: { email: `rs-student-${suffix}@example.test`, hoTen: "Học viên nộp lại", roles: { create: { role: "student" } } },
      })
    ).id;
    trainerId = (
      await prisma.nguoiDung.create({
        data: { email: `rs-trainer-${suffix}@example.test`, hoTen: "Giảng viên", roles: { create: { role: "trainer" } } },
      })
    ).id;
    await prisma.trainerAssignment.create({ data: { trainerId, cohortId, role: "lead_trainer" } });
    enrollmentId = (
      await prisma.enrollment.create({ data: { userId: studentId, cohortId, status: "active", activatedAt: new Date() } })
    ).id;
  }, 60_000);

  afterAll(async () => {
    await prisma.submissionReview.deleteMany({ where: { submission: { enrollmentId } } });
    await prisma.assignmentSubmissionDraft.deleteMany({ where: { enrollmentId } });
    await prisma.assignmentSubmission.deleteMany({ where: { enrollmentId } });
    await prisma.cohortSession.deleteMany({ where: { cohortId } });
    await prisma.trainerAssignment.deleteMany({ where: { cohortId } });
    await prisma.enrollment.deleteMany({ where: { id: enrollmentId } });
    await prisma.cohort.deleteMany({ where: { id: cohortId } });
    await prisma.assignment.deleteMany({ where: { id: { in: assignmentIds } } });
    await prisma.lesson.deleteMany({ where: { curriculumVersionId: versionId } });
    await prisma.curriculumVersion.deleteMany({ where: { id: versionId } });
    await prisma.course.deleteMany({ where: { id: courseId } });
    await prisma.userRole.deleteMany({ where: { userId: { in: [studentId, trainerId] } } });
    await prisma.nguoiDung.deleteMany({ where: { id: { in: [studentId, trainerId] } } });
    await A.prisma.$disconnect();
    await B.prisma.$disconnect();
    await prisma.$disconnect();
  });

  test("nộp → nộp lại khi chờ chấm: 1 submitted + 1 superseded cùng attempt_no, lượt không đổi, hàng đợi chỉ thấy bản mới", async () => {
    const assignmentId = await mkAssignment(3);
    const first = await submit(A.service, assignmentId, "bản 1");
    const second = await submit(A.service, assignmentId, "bản 2");

    expect(second.attemptNo).toBe(1);
    const rows = await rowsOf(assignmentId);
    expect(rows.map((r) => [r.id.toString(), r.attemptNo, r.status])).toEqual([
      [first.submissionId, 1, "superseded"],
      [second.submissionId, 1, "submitted"],
    ]);
    expect(rows[0]!.supersededAt).not.toBeNull();
    expect(rows[1]!.supersededAt).toBeNull();

    const summary = await A.repo.findAttemptsSummary(enrollmentId, assignmentId);
    expect(summary).toMatchObject({ attemptsCount: 1, rowsCount: 2, hasPendingReview: true });

    const queue = await A.repo.findLatestStaffCohortSubmissions(cohortId, "submitted", 50, null);
    const queueForAssignment = queue.filter((r) => r.assignmentId === assignmentId).map((r) => r.id.toString());
    expect(queueForAssignment).toEqual([second.submissionId]);
    const pendingCount = await A.repo.countLatestStaffCohortSubmissions(cohortId, "submitted");
    expect(pendingCount).toBe(queue.length);

    const open = await A.repo.findOpenAssignmentsForUser(studentId, cohortId, ["active"]);
    const mine = open!.find((r) => r.assignmentId === assignmentId)!;
    expect(mine.currentAttempts).toBe(1);
    expect(mine.latestSubmission?.id.toString()).toBe(second.submissionId);

    const history = await A.repo.findMySubmissionsForAssignment(enrollmentId, assignmentId);
    expect(history.map((h) => h.status)).toEqual(["superseded", "submitted"]);

    await expect(review(A.service, first.submissionId, "passed")).rejects.toMatchObject({
      code: "SUBMISSION_ALREADY_REVIEWED",
    });
    expect(await prisma.submissionReview.count({ where: { submissionId: BigInt(first.submissionId) } })).toBe(0);
  });

  test("đã dùng lượt cuối vẫn nộp lại được khi chờ chấm; chấm needs_revision rồi thì hết lượt như cũ", async () => {
    const assignmentId = await mkAssignment(1);
    await submit(A.service, assignmentId, "bản 1");
    const second = await submit(A.service, assignmentId, "bản 2");
    expect(second.attemptNo).toBe(1);

    await review(A.service, second.submissionId, "needs_revision");
    await expect(submit(A.service, assignmentId, "bản 3")).rejects.toMatchObject({ code: "MAX_ATTEMPTS_REACHED" });
  });

  test("needs_revision còn lượt ⇒ lượt mới (tính lượt), không đụng bản cũ", async () => {
    const assignmentId = await mkAssignment(3);
    const first = await submit(A.service, assignmentId, "bản 1");
    await review(A.service, first.submissionId, "needs_revision");
    const second = await submit(A.service, assignmentId, "bản 2");

    expect(second.attemptNo).toBe(2);
    const rows = await rowsOf(assignmentId);
    expect(rows.map((r) => r.status)).toEqual(["needs_revision", "submitted"]);
  });

  test("nộp lặp lại ĐÚNG nội dung bản đang chờ ⇒ trả chính bản đó, không thêm dòng; nội dung khác ⇒ nộp lại thật", async () => {
    const assignmentId = await mkAssignment(3);
    const first = await submit(A.service, assignmentId, "bản 1");
    const again = await submit(B.service, assignmentId, "bản 1");
    expect(again.submissionId).toBe(first.submissionId);
    expect((await rowsOf(assignmentId)).map((r) => r.status)).toEqual(["submitted"]);

    const changed = await submit(A.service, assignmentId, "bản 1 sửa");
    expect(changed.submissionId).not.toBe(first.submissionId);
    expect((await rowsOf(assignmentId)).map((r) => r.status)).toEqual(["superseded", "submitted"]);
  });

  test("passed ⇒ từ chối ALREADY_SUBMITTED dù còn lượt", async () => {
    const assignmentId = await mkAssignment(3);
    const first = await submit(A.service, assignmentId, "bản 1");
    await review(A.service, first.submissionId, "passed");
    await expect(submit(A.service, assignmentId, "bản 2")).rejects.toMatchObject({ code: "ALREADY_SUBMITTED" });
    expect((await rowsOf(assignmentId)).map((r) => r.status)).toEqual(["passed"]);
  });

  test("chấm đang giữ dòng ⇒ nộp lại CHỜ; chấm xong needs_revision ⇒ nộp lại thành lượt mới, điểm ở bản đã chấm", async () => {
    const assignmentId = await mkAssignment(3);
    const first = await submit(A.service, assignmentId, "bản 1");

    const g = gate();
    const realLock = A.repo.lockSubmissionRow.bind(A.repo);
    const spy = jest.spyOn(A.repo, "lockSubmissionRow").mockImplementation(async (id, ctx) => {
      await realLock(id, ctx);
      await g.wait();
    });
    try {
      const reviewing = review(A.service, first.submissionId, "needs_revision");
      await g.reached;
      const resubmitting = submit(B.service, assignmentId, "bản 2");
      expect(await isStillPending(resubmitting, 800)).toBe(true);
      g.open();
      await reviewing;
      const second = await resubmitting;
      expect(second.attemptNo).toBe(2);
    } finally {
      spy.mockRestore();
    }

    const rows = await rowsOf(assignmentId);
    expect(rows.map((r) => [r.attemptNo, r.status])).toEqual([
      [1, "needs_revision"],
      [2, "submitted"],
    ]);
    const reviewed = await prisma.submissionReview.findMany({ select: { submissionId: true }, where: { submission: { enrollmentId, assignmentId } } });
    expect(reviewed.map((r) => r.submissionId.toString())).toEqual([first.submissionId]);
  });

  test("nộp lại đang giữ dòng (đã CAS superseded) ⇒ chấm CHỜ, rồi bị từ chối — không có điểm nào gắn bản cũ", async () => {
    const assignmentId = await mkAssignment(3);
    const first = await submit(A.service, assignmentId, "bản 1");

    const g = gate();
    const realCas = A.repo.supersedeSubmissionCas.bind(A.repo);
    const spy = jest.spyOn(A.repo, "supersedeSubmissionCas").mockImplementation(async (id, ctx) => {
      const affected = await realCas(id, ctx);
      await g.wait();
      return affected;
    });
    try {
      const resubmitting = submit(A.service, assignmentId, "bản 2");
      await g.reached;
      const reviewing = review(B.service, first.submissionId, "passed");
      expect(await isStillPending(reviewing, 800)).toBe(true);
      g.open();
      const second = await resubmitting;
      expect(second.attemptNo).toBe(1);
      await expect(reviewing).rejects.toMatchObject({ code: "SUBMISSION_ALREADY_REVIEWED" });
    } finally {
      spy.mockRestore();
    }

    const rows = await rowsOf(assignmentId);
    expect(rows.map((r) => r.status)).toEqual(["superseded", "submitted"]);
    expect(await prisma.submissionReview.count({ where: { submission: { enrollmentId, assignmentId } } })).toBe(0);
  });

  test("hai lượt nộp lại song song ⇒ tuần tự, đúng một bản submitted, mọi bản cùng attempt_no", async () => {
    const assignmentId = await mkAssignment(3);
    await submit(A.service, assignmentId, "bản 1");

    await Promise.all([submit(A.service, assignmentId, "bản 2a"), submit(B.service, assignmentId, "bản 2b")]);

    const rows = await rowsOf(assignmentId);
    expect(rows).toHaveLength(3);
    expect(rows.filter((r) => r.status === "submitted")).toHaveLength(1);
    expect(new Set(rows.map((r) => r.attemptNo))).toEqual(new Set([1]));
  });

  test("tiến độ lớp (staff): lượt mới nhất của mỗi bài không bao giờ là bản superseded", async () => {
    const assignmentId = await mkAssignment(3);
    await submit(A.service, assignmentId, "bản 1");
    const second = await submit(A.service, assignmentId, "bản 2");

    const cohort = await new CohortsRepository(A.prisma as never).findStaffCohortProgress(cohortId);
    const mine = cohort!.enrollments.find((e) => e.id === enrollmentId)!;
    const forAssignment = mine.submissions.filter((s) => s.assignmentId === assignmentId);
    expect(forAssignment.map((s) => s.status)).toEqual(["submitted"]);
    expect(second.attemptNo).toBe(1);
  });

  test("DB chặn hai bản chưa bị thay cùng attempt_no; superseded phải kèm superseded_at", async () => {
    const assignmentId = await mkAssignment(3);
    const first = await submit(A.service, assignmentId, "bản 1");

    await expect(
      prisma.assignmentSubmission.create({
        data: { enrollmentId, assignmentId, attemptNo: 1, submissionText: "trùng", status: "needs_revision" },
      }),
    ).rejects.toMatchObject({ code: "P2002" });

    await expect(
      prisma.assignmentSubmission.update({ where: { id: BigInt(first.submissionId) }, data: { status: "superseded" } }),
    ).rejects.toThrow(/assignment_submissions_superseded_at_consistent/);
  });

  test("nháp: attempts_seen là số dòng lịch sử — PUT cũ (trước lượt nộp lại) nhận DRAFT_STALE", async () => {
    const assignmentId = await mkAssignment(3);
    await submit(A.service, assignmentId, "bản 1");
    await submit(A.service, assignmentId, "bản 2");

    await expect(
      A.service.putMyAssignmentDraft(studentId, assignmentId, cohortId, {
        submissionText: "nháp cũ",
        externalUrl: null,
        attemptsSeen: 1,
      }),
    ).rejects.toMatchObject({ code: "DRAFT_STALE" });
    await expect(
      A.service.putMyAssignmentDraft(studentId, assignmentId, cohortId, {
        submissionText: "nháp mới",
        externalUrl: null,
        attemptsSeen: 2,
      }),
    ).resolves.toMatchObject({ submission_text: "nháp mới" });
  });

  test("bot gateway: nộp lại khi chờ chấm đi cùng đường ghi", async () => {
    const assignmentId = await mkAssignment(1);
    const lock: IdempotencyLockContext = {
      serviceName: "bot",
      route: "/v1/bot/assignments/submit",
      idempotencyKey: `rs-${suffix}`,
      requestHash: "rs-request-hash",
      lockToken: "rs-lock-token",
      lockGeneration: 1n,
    };
    const bot = new BotGatewayIngressService(
      A.prisma as never,
      {} as unknown as BotGatewayRepo,
      {} as unknown as UsersService,
      {} as unknown as EnrollmentService,
      new StorageService(new StorageRepository(A.prisma as never), fakeR2Client),
      A.service,
      {} as unknown as EscalationsService,
      { verifyLock: async () => undefined, verifyAndComplete: async () => undefined } as unknown as IdempotencyRepository,
    );
    const input = { actorUserId: studentId, assignmentId, cohortId, uploadIds: [], submissionText: "bot", externalUrl: null };

    const first = await bot.submitAssignmentViaBot(input, lock);
    const second = await bot.submitAssignmentViaBot({ ...input, submissionText: "bot 2" }, lock);

    expect(second.attempt_no).toBe(1);
    const rows = await rowsOf(assignmentId);
    expect(rows.map((r) => [r.id, r.status])).toEqual([
      [BigInt(first.submission_id), "superseded"],
      [BigInt(second.submission_id), "submitted"],
    ]);
  });
});
