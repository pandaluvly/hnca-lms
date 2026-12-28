import { PrismaClient } from "@prisma/client";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { AuditContext } from "../audit/audit.types";
import { AuditWriterService } from "../audit/audit-writer.service";
import type { CommercialService } from "../commercial/commercial.service";
import type { OutboxWriterService } from "../events/outbox-writer.service";
import type { UsersService } from "../users/users.service";
import type { CurriculumService } from "../curriculum/curriculum.service";
import { CohortsRepository } from "../cohorts/cohorts.repository";
import { CohortsService } from "../cohorts/cohorts.service";
import { EnrollmentRepository } from "./enrollment.repository";
import { EnrollmentService } from "./enrollment.service";

/**
 * `POST /v1/enrollments/:id/suspend` và `…/reactivate` (T4) — DR-web-hoc-vien-v1 D15,
 * PLAN-web-hoc-vien-C Việc 4 (`.dely-dispatch/prompt-C-T4.md`).
 *
 * Integration test THẬT trên Postgres (không mock DB) — cùng pattern
 * `cohort-session-recording.integration.spec.ts`: dựng `EnrollmentRepository`/`EnrollmentService`
 * bằng tay với `PrismaClient` thật, `AuditWriterService` cũng THẬT (không mock) để kiểm được đúng
 * "audit có đúng một dòng" bằng cách đọc lại `he_thong.audit_logs`.
 *
 * Cũng dựng `CohortsService` (chỉ ĐỌC, không sửa file module `cohorts` — nằm trong Allowed scope
 * plan C nhưng KHÔNG thuộc file của Việc 4) để gọi THẬT `getStudentSessionDetail` (R-40) — Acceptance
 * row "Học viên bị khoá không xem được" gắn CẢ (T1, T4): T1 đã đóng gate SQL
 * (`CohortsRepository.findStudentSessionDetail`, `e.status IN ('active','completed')`), việc của
 * T4 là chứng minh suspend/reactivate CỦA CHÍNH NÓ thật sự đổi `enrollments.status` khiến gate đó
 * đóng/mở đúng lúc — không phải chỉ đổi một cột rồi tin suông R-40 sẽ thấy.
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
    "enrollment-suspend.integration.spec.ts requires DATABASE_URL; do not skip this CAS integration test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);

const fakeOutbox = {
  emit: async () => undefined,
} as unknown as OutboxWriterService;
const fakeCommercial = {} as CommercialService;
const fakeUsers = {} as UsersService;
// Fixture không có `lesson_resources` nào -> ký mảng rỗng, cùng lý do
// `cohort-session-recording.integration.spec.ts` không cần `CurriculumService` thật.
const fakeCurriculum = {
  signSessionResources: async () => [],
} as unknown as CurriculumService;

const AUDIT_CTX: AuditContext = {
  actorId: null, // gán lại đúng actor thật trong từng test trước khi gọi service
  kenh: "web",
  ipAddress: "203.0.113.11",
  userAgent: "Mozilla/5.0 (jest-integration)",
};

describe("POST /v1/enrollments/:id/suspend|reactivate (T4) — integration thật trên PostgreSQL", () => {
  let prisma: PrismaClient;
  let enrollmentRepo: EnrollmentRepository;
  let cohortsRepo: CohortsRepository;
  let audit: AuditWriterService;
  let enrollmentService: EnrollmentService;
  let cohortsService: CohortsService;

  let courseId: bigint;
  let versionId: bigint;
  let cohortId: bigint;
  let lessonId: bigint;
  let sessionId: bigint;
  let adminId: bigint;
  let studentAId: bigint;
  let studentBId: bigint;
  let enrollmentAId: bigint;
  let enrollmentBId: bigint;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    enrollmentRepo = new EnrollmentRepository(prisma as never);
    cohortsRepo = new CohortsRepository(prisma as never);
    audit = new AuditWriterService();
    enrollmentService = new EnrollmentService(
      prisma as never,
      enrollmentRepo,
      fakeCommercial,
      fakeOutbox,
      audit,
      fakeUsers,
    );
    cohortsService = new CohortsService(
      prisma as never,
      cohortsRepo,
      fakeOutbox,
      audit,
      undefined,
      undefined,
      fakeCurriculum,
    );

    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const course = await prisma.course.create({
      data: { slug: `t4-course-${suffix}`, title: "T4 integration course" },
    });
    courseId = course.id;
    const version = await prisma.curriculumVersion.create({
      data: { courseId, versionCode: `t4-${suffix}`, title: "T4 version" },
    });
    versionId = version.id;
    const cohort = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `T4-${suffix}`,
        title: "T4 cohort",
        startDate: new Date(),
      },
    });
    cohortId = cohort.id;
    const lesson = await prisma.lesson.create({
      data: { curriculumVersionId: versionId, orderIndex: 1, title: "T4 buổi 1" },
    });
    lessonId = lesson.id;
    const session = await prisma.cohortSession.create({
      data: {
        cohortId,
        lessonId,
        sessionDate: new Date(),
        calendarEventUid: `t4-${suffix}@hnca.test`,
      },
    });
    sessionId = session.id;

    const admin = await prisma.nguoiDung.create({
      data: { email: `t4-admin-${suffix}@example.test`, hoTen: "T4 Admin" },
    });
    adminId = admin.id;
    const studentA = await prisma.nguoiDung.create({
      data: { email: `t4-student-a-${suffix}@example.test`, hoTen: "T4 Student A" },
    });
    studentAId = studentA.id;
    const studentB = await prisma.nguoiDung.create({
      data: { email: `t4-student-b-${suffix}@example.test`, hoTen: "T4 Student B" },
    });
    studentBId = studentB.id;

    const enrollmentA = await prisma.enrollment.create({
      data: {
        userId: studentAId,
        cohortId,
        status: "active",
        activatedAt: new Date(),
      },
    });
    enrollmentAId = enrollmentA.id;
    const enrollmentB = await prisma.enrollment.create({
      data: {
        userId: studentBId,
        cohortId,
        status: "active",
        activatedAt: new Date(),
      },
    });
    enrollmentBId = enrollmentB.id;
  }, 60_000);

  afterAll(async () => {
    // `he_thong.audit_logs` append-only (migration 010) — không xoá được, cùng cách
    // `cohort-session-recording.integration.spec.ts` xử lý: mọi lệnh dưới đây `.catch(() =>
    // undefined)` vì `nguoiDung`/`enrollments` có thể đã bị audit_logs tham chiếu (actor_id).
    await prisma.enrollment
      .deleteMany({ where: { id: { in: [enrollmentAId, enrollmentBId] } } })
      .catch(() => undefined);
    await prisma.cohortSession.deleteMany({ where: { id: sessionId } }).catch(() => undefined);
    await prisma.lesson.deleteMany({ where: { id: lessonId } }).catch(() => undefined);
    await prisma.cohort.deleteMany({ where: { id: cohortId } }).catch(() => undefined);
    await prisma.curriculumVersion.deleteMany({ where: { id: versionId } }).catch(() => undefined);
    await prisma.course.deleteMany({ where: { id: courseId } }).catch(() => undefined);
    await prisma.nguoiDung
      .deleteMany({ where: { id: { in: [adminId, studentAId, studentBId] } } })
      .catch(() => undefined);
    await prisma.$disconnect();
  });

  test("suspend rồi R-40 -> 404 NOT_FOUND; reactivate rồi R-40 -> 200 lại, DB status đúng từng bước", async () => {
    // Bước 0 — trước khi suspend, R-40 thấy được (enrollment `active`).
    await expect(
      cohortsService.getStudentSessionDetail(studentAId, sessionId),
    ).resolves.toBeDefined();

    // Bước 1 — suspend.
    const suspended = await enrollmentService.suspendEnrollment(enrollmentAId, {
      ...AUDIT_CTX,
      actorId: adminId,
    });
    expect(suspended).toEqual({ id: enrollmentAId.toString(), status: "suspended" });
    const rowAfterSuspend = await prisma.enrollment.findUniqueOrThrow({
      where: { id: enrollmentAId },
    });
    expect(rowAfterSuspend.status).toBe("suspended");

    // Bước 2 — R-40 phải chặn (404) NGAY SAU suspend, chứng minh gate T1 và CAS T4 nối đúng nhau.
    await expect(
      cohortsService.getStudentSessionDetail(studentAId, sessionId),
    ).rejects.toMatchObject({ code: "NOT_FOUND" } satisfies Partial<HncaException>);

    // Bước 3 — reactivate.
    const reactivated = await enrollmentService.reactivateEnrollment(enrollmentAId, {
      ...AUDIT_CTX,
      actorId: adminId,
    });
    expect(reactivated).toEqual({ id: enrollmentAId.toString(), status: "active" });
    const rowAfterReactivate = await prisma.enrollment.findUniqueOrThrow({
      where: { id: enrollmentAId },
    });
    expect(rowAfterReactivate.status).toBe("active");

    // Bước 4 — R-40 thấy được lại.
    await expect(
      cohortsService.getStudentSessionDetail(studentAId, sessionId),
    ).resolves.toBeDefined();
  });

  test("suspend hai lần -> lần hai 409 INVALID_STATE_TRANSITION, audit đúng MỘT dòng suspend", async () => {
    await enrollmentService.suspendEnrollment(enrollmentBId, {
      ...AUDIT_CTX,
      actorId: adminId,
    });

    await expect(
      enrollmentService.suspendEnrollment(enrollmentBId, { ...AUDIT_CTX, actorId: adminId }),
    ).rejects.toMatchObject({
      code: "INVALID_STATE_TRANSITION",
    } satisfies Partial<HncaException>);

    const rows = await prisma.auditLog.findMany({
      where: { resourceId: enrollmentBId, action: "web.enrollment.suspend" },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.actorId).toBe(adminId);
    expect(rows[0]?.beforeState).toEqual({ status: "active" });
    expect(rows[0]?.afterState).toEqual({ status: "suspended" });

    const row = await prisma.enrollment.findUniqueOrThrow({ where: { id: enrollmentBId } });
    expect(row.status).toBe("suspended");
  });

  test("reactivate một enrollment không tồn tại -> 404 NOT_FOUND", async () => {
    await expect(
      enrollmentService.reactivateEnrollment(999999999n, { ...AUDIT_CTX, actorId: adminId }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" } satisfies Partial<HncaException>);
  });
});
