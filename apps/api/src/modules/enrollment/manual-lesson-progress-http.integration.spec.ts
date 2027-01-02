import "reflect-metadata";
import { Module } from "@nestjs/common";
import type { INestApplication } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { PrismaClient } from "@prisma/client";
import { Test } from "@nestjs/testing";
import { PrismaModule } from "../../common/database/prisma.module";
import { HncaExceptionFilter } from "../../common/filters/hnca-exception.filter";
import { AuthGuard } from "../../common/guards/auth.guard";
import { CohortResourceGuard } from "../../common/guards/cohort-resource.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { AuditWriterService } from "../audit/audit-writer.service";
import { AuthService } from "../auth/auth.service";
import { HNCA_AUTH } from "../auth/auth.tokens";
import {
  SESSION_VERIFIER_PORT,
  type SessionVerifierPort,
  type VerifiedSession,
} from "../auth/session-verifier.port";
import { CommercialService } from "../commercial/commercial.service";
import { CohortsController } from "../cohorts/cohorts.controller";
import { CohortsRepository } from "../cohorts/cohorts.repository";
import { CohortsService } from "../cohorts/cohorts.service";
import { CurriculumService } from "../curriculum/curriculum.service";
import { EnrollmentRepository } from "./enrollment.repository";
import { EnrollmentService } from "./enrollment.service";
import { EscalationsService } from "../escalations/escalations.service";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { SubmissionsRepository } from "../submissions/submissions.repository";
import { UsersModule } from "../users/users.module";

const DATABASE_URL = process.env.DATABASE_URL;
const COOKIE = "hnca-manual-progress-session";
const sessions = new Map<string, VerifiedSession>();
const fakeAuth = { $context: Promise.resolve({ authCookies: { sessionToken: { name: COOKIE } } }) };
const fakeVerifier: SessionVerifierPort = { verifySession: async (token) => sessions.get(token) ?? null };

function assertTestDatabase(url: string | undefined): asserts url is string {
  const databaseName = /\/([^/?]+)(?:\?.*)?$/.exec(url ?? "")?.[1];
  if (!databaseName || databaseName === "hnca" || !databaseName.toLowerCase().includes("test")) {
    throw new Error("manual lesson progress HTTP integration requires an explicitly named test DATABASE_URL.");
  }
}

if (!DATABASE_URL) throw new Error("manual-lesson-progress-http.integration.spec.ts requires DATABASE_URL; do not skip this test.");
assertTestDatabase(DATABASE_URL);

/** Production controller and guards run over HTTP; Better Auth is replaced only at its ESM session-verifier seam. */
@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), PrismaModule, UsersModule],
  controllers: [CohortsController],
  providers: [
    AuthGuard,
    RbacGuard,
    CohortResourceGuard,
    AuthService,
    CohortsRepository,
    CohortsService,
    EnrollmentRepository,
    EnrollmentService,
    { provide: AuditWriterService, useValue: { write: async () => undefined } },
    { provide: HNCA_AUTH, useValue: fakeAuth },
    { provide: SESSION_VERIFIER_PORT, useValue: fakeVerifier },
    { provide: CommercialService, useValue: {} },
    { provide: OutboxWriterService, useValue: { emit: async () => undefined } },
    { provide: EscalationsService, useValue: { countOpenTicketsForCohort: async () => 0 } },
    { provide: CurriculumService, useValue: {} },
    { provide: SubmissionsRepository, useValue: {} },
  ],
})
class ManualLessonProgressHttpHarnessModule {}

type ErrorBody = { success: false; error: { code: string } };
type SuccessBody = { success: true; data: { status: string; completed_at: string } };

describe("POST /v1/cohorts/:cohortId/lessons/:lessonId/progress/:enrollmentId/complete — PostgreSQL HTTP integration", () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let baseUrl: string;
  let courseId: bigint;
  let versionId: bigint;
  let cohortId: bigint;
  let otherCohortId: bigint;
  let lessonId: bigint;
  let blockedEnrollmentId: bigint;
  let adminEnrollmentId: bigint;
  let assignedTrainerEnrollmentId: bigint;
  let wrongTrainerId: bigint;
  let adminId: bigint;
  let assignedTrainerId: bigint;
  let blockedStudentId: bigint;
  let adminStudentId: bigint;
  let assignedTrainerStudentId: bigint;
  const tokens = { wrongTrainer: "manual-wrong-trainer", admin: "manual-admin", assignedTrainer: "manual-assigned-trainer" };

  const complete = (token: string, enrollmentId: bigint) => fetch(
    `${baseUrl}/v1/cohorts/${cohortId}/lessons/${lessonId}/progress/${enrollmentId}/complete`,
    { method: "POST", headers: { Cookie: `${COOKIE}=${token}` } },
  );

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [ManualLessonProgressHttpHarnessModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new HncaExceptionFilter());
    app.setGlobalPrefix("v1", { exclude: ["health", "health/{*path}"] });
    await app.init();
    await app.listen(0);
    const address = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : address}`;

    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const course = await prisma.course.create({ data: { slug: `manual-http-${suffix}`, title: "Manual HTTP" } });
    const version = await prisma.curriculumVersion.create({ data: { courseId: course.id, versionCode: `manual-http-${suffix}`, title: "Manual HTTP" } });
    const [cohort, otherCohort, lesson] = await Promise.all([
      prisma.cohort.create({ data: { courseId: course.id, curriculumVersionId: version.id, code: `MHP-${suffix}`, title: "Manual HTTP", startDate: new Date(), deliveryMode: "self_paced" } }),
      prisma.cohort.create({ data: { courseId: course.id, curriculumVersionId: version.id, code: `MHP-OTHER-${suffix}`, title: "Other", startDate: new Date(), deliveryMode: "self_paced" } }),
      prisma.lesson.create({ data: { curriculumVersionId: version.id, orderIndex: 1, title: "Manual", completionPolicy: "manual" } }),
    ]);
    cohortId = cohort.id;
    otherCohortId = otherCohort.id;
    lessonId = lesson.id;
    courseId = course.id;
    versionId = version.id;
    await prisma.cohortSession.create({ data: { cohortId, lessonId, sessionDate: new Date(), releasedAt: new Date(), calendarEventUid: `manual-http-${suffix}` } });

    const [blockedStudent, adminStudent, trainerStudent, wrongTrainer, admin, assignedTrainer] = await Promise.all([
      prisma.nguoiDung.create({ data: { email: `manual-http-blocked-${suffix}@example.test`, hoTen: "Blocked student" } }),
      prisma.nguoiDung.create({ data: { email: `manual-http-admin-${suffix}@example.test`, hoTen: "Admin student" } }),
      prisma.nguoiDung.create({ data: { email: `manual-http-trainer-${suffix}@example.test`, hoTen: "Trainer student" } }),
      prisma.nguoiDung.create({ data: { email: `manual-http-wrong-${suffix}@example.test`, hoTen: "Wrong trainer", authUserId: `manual-http-wrong-${suffix}`, roles: { create: { role: "trainer" } } } }),
      prisma.nguoiDung.create({ data: { email: `manual-http-admin-actor-${suffix}@example.test`, hoTen: "Admin", authUserId: `manual-http-admin-actor-${suffix}`, roles: { create: { role: "academic_admin" } } } }),
      prisma.nguoiDung.create({ data: { email: `manual-http-assigned-${suffix}@example.test`, hoTen: "Assigned trainer", authUserId: `manual-http-assigned-${suffix}`, roles: { create: { role: "trainer" } } } }),
    ]);
    wrongTrainerId = wrongTrainer.id;
    adminId = admin.id;
    assignedTrainerId = assignedTrainer.id;
    blockedStudentId = blockedStudent.id;
    adminStudentId = adminStudent.id;
    assignedTrainerStudentId = trainerStudent.id;
    [blockedEnrollmentId, adminEnrollmentId, assignedTrainerEnrollmentId] = (await Promise.all(
      [blockedStudent, adminStudent, trainerStudent].map((student) => prisma.enrollment.create({ data: { userId: student.id, cohortId, status: "active", activatedAt: new Date() } })),
    )).map((enrollment) => enrollment.id);
    await prisma.trainerAssignment.createMany({ data: [
      { trainerId: wrongTrainerId, cohortId: otherCohortId },
      { trainerId: assignedTrainerId, cohortId },
    ] });
    sessions.set(tokens.wrongTrainer, { authUserId: wrongTrainer.authUserId!, verifiedEmail: wrongTrainer.email });
    sessions.set(tokens.admin, { authUserId: admin.authUserId!, verifiedEmail: admin.email });
    sessions.set(tokens.assignedTrainer, { authUserId: assignedTrainer.authUserId!, verifiedEmail: assignedTrainer.email });
  });

  afterAll(async () => {
    sessions.clear();
    if (!prisma) {
      if (app) await app.close();
      return;
    }
    const enrollmentIds = [blockedEnrollmentId, adminEnrollmentId, assignedTrainerEnrollmentId];
    await prisma.lessonProgress.deleteMany({ where: { enrollmentId: { in: enrollmentIds } } });
    await prisma.trainerAssignment.deleteMany({ where: { cohortId: { in: [cohortId, otherCohortId] } } });
    await prisma.cohortSession.deleteMany({ where: { cohortId } });
    await prisma.enrollment.deleteMany({ where: { id: { in: enrollmentIds } } });
    await prisma.cohort.deleteMany({ where: { id: { in: [cohortId, otherCohortId] } } });
    await prisma.lesson.delete({ where: { id: lessonId } });
    await prisma.curriculumVersion.delete({ where: { id: versionId } });
    await prisma.course.delete({ where: { id: courseId } });
    const userIds = [blockedStudentId, adminStudentId, assignedTrainerStudentId, wrongTrainerId, adminId, assignedTrainerId];
    await prisma.userRole.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.nguoiDung.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
    await app.close();
  });

  test("trainer được phân lớp khác nhận FORBIDDEN và không tạo lesson_progress", async () => {
    const response = await complete(tokens.wrongTrainer, blockedEnrollmentId);
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ success: false, error: { code: "FORBIDDEN" } } satisfies ErrorBody);
    expect(await prisma.lessonProgress.count({ where: { enrollmentId: blockedEnrollmentId, lessonId } })).toBe(0);
  });

  test("academic_admin lưu trong DB không được phân lớp vẫn hoàn thành manual", async () => {
    const response = await complete(tokens.admin, adminEnrollmentId);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ success: true, data: { status: "completed", completed_at: expect.any(String) } } satisfies SuccessBody);
    expect(await prisma.lessonProgress.findUnique({ where: { enrollmentId_lessonId: { enrollmentId: adminEnrollmentId, lessonId } } })).toMatchObject({ status: "completed" });
  });

  test("trainer đúng lớp hoàn thành manual qua HTTP", async () => {
    const response = await complete(tokens.assignedTrainer, assignedTrainerEnrollmentId);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ success: true, data: { status: "completed", completed_at: expect.any(String) } } satisfies SuccessBody);
    expect(await prisma.lessonProgress.findUnique({ where: { enrollmentId_lessonId: { enrollmentId: assignedTrainerEnrollmentId, lessonId } } })).toMatchObject({ status: "completed" });
  });
});
