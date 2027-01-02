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
import { SESSION_VERIFIER_PORT, type SessionVerifierPort, type VerifiedSession } from "../auth/session-verifier.port";
import { CohortsRepository } from "../cohorts/cohorts.repository";
import { CohortsService } from "../cohorts/cohorts.service";
import { StaffController } from "../cohorts/staff.controller";
import { CurriculumService } from "../curriculum/curriculum.service";
import { EnrollmentService } from "../enrollment/enrollment.service";
import { EscalationsService } from "../escalations/escalations.service";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { MeController } from "../me/me.controller";
import { ThuVienAccessService } from "../thu-vien/thu-vien-access.service";
import { NotificationsService } from "../notifications/notifications.service";
import { StorageService } from "../storage/storage.service";
import { UsersModule } from "../users/users.module";
import { SubmissionsRepository } from "./submissions.repository";
import { SubmissionsService } from "./submissions.service";

const DATABASE_URL = process.env.DATABASE_URL;
const COOKIE = "hnca-staff-submissions-session";
const FILE_KEY = "r18/private/latest.pdf";
const sessions = new Map<string, VerifiedSession>();
const fakeAuth = { $context: Promise.resolve({ authCookies: { sessionToken: { name: COOKIE } } }) };
const fakeVerifier: SessionVerifierPort = { verifySession: async (token) => sessions.get(token) ?? null };
const fakeStorage = { signDownloadUrl: async (key: string) => `https://download.test/${encodeURIComponent(key)}` } as unknown as StorageService;

function assertTestDatabase(url: string | undefined): void {
  const dbName = /\/([^/?]+)(\?.*)?$/.exec(url ?? "")?.[1];
  if (!dbName || dbName === "hnca" || !dbName.toLowerCase().includes("test")) throw new Error("staff submissions integration requires a test DATABASE_URL");
}
if (!DATABASE_URL) throw new Error("staff-submissions.integration.spec.ts requires DATABASE_URL; do not skip this test.");
assertTestDatabase(DATABASE_URL);

/** Production controller and guards are real; only the ESM Better Auth seam and write-only collaborators are replaced. */
@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), PrismaModule, UsersModule],
  controllers: [StaffController, MeController],
  providers: [
    AuthGuard, RbacGuard, CohortResourceGuard, AuthService, CohortsRepository, CohortsService,
    SubmissionsRepository, SubmissionsService, ThuVienAccessService,
    { provide: HNCA_AUTH, useValue: fakeAuth },
    { provide: SESSION_VERIFIER_PORT, useValue: fakeVerifier },
    { provide: StorageService, useValue: fakeStorage },
    { provide: OutboxWriterService, useValue: { emit: async () => undefined } },
    { provide: AuditWriterService, useValue: { write: async () => undefined } },
    { provide: EscalationsService, useValue: { countOpenTicketsForCohort: async () => 0 } },
    { provide: EnrollmentService, useValue: {} },
    { provide: CurriculumService, useValue: {} },
    { provide: NotificationsService, useValue: {} },
  ],
})
class StaffSubmissionsHttpHarnessModule {}

type ErrorBody = { success: false; error: { code: string } };
type ListBody = { success: true; next_cursor: string | null; data: Array<{ student: { user_id: string }; is_late: boolean }> };
type DetailBody = { success: true; data: { can_review: boolean; status: string; history: unknown[] } };
type ProgressBody = { success: true; data: { pending_review_count: number; students_missing_count: number; assignments: Array<{ assignment_id: string; deadline: string | null; is_overdue: boolean }>; students: Array<{ user_id: string; missing_overdue_count: number; passed_count: number }> } };
type MyAssignmentsBody = { success: true; data: Array<{ assignment_id: number }> };

describe("R-18/R-19 staff submissions — PostgreSQL HTTP integration", () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let baseUrl: string;
  let courseId: bigint, versionId: bigint, cohortXId: bigint, cohortYId: bigint, assignmentOneId: bigint, assignmentTwoId: bigint;
  let activeId: bigint, completedId: bigint, thirdId: bigint, suspendedId: bigint, revisionId: bigint, revisionLaterId: bigint, withdrawnId: bigint, otherId: bigint;
  let reviewerId: bigint, trainerId: bigint, dualTrainerId: bigint, adminId: bigint;
  let submittedXId: bigint, passedXId: bigint, submittedYId: bigint;
  const tokens = { trainer: "r18-trainer", dual: "r18-dual", student: "r18-student", admin: "r18-admin" };
  const get = (token: string, path: string) => fetch(`${baseUrl}${path}`, { headers: { Cookie: `${COOKIE}=${token}` } });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [StaffSubmissionsHttpHarnessModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new HncaExceptionFilter());
    app.setGlobalPrefix("v1", { exclude: ["health", "health/{*path}"] });
    await app.init(); await app.listen(0);
    const address = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : address}`;
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const course = await prisma.course.create({ data: { slug: `r18-${suffix}`, title: "R18" } }); courseId = course.id;
    const version = await prisma.curriculumVersion.create({ data: { courseId, versionCode: `r18-${suffix}`, title: "R18" } }); versionId = version.id;
    const [lessonOne, lessonTwo] = await Promise.all([1, 2].map((orderIndex) => prisma.lesson.create({ data: { curriculumVersionId: versionId, orderIndex, title: `Assignment ${orderIndex}`, assignment: { create: { title: `Assignment ${orderIndex}`, promptMarkdown: "Prompt" } } }, include: { assignment: true } })));
    assignmentOneId = lessonOne!.assignment!.id; assignmentTwoId = lessonTwo!.assignment!.id;
    const [x, y] = await Promise.all(["X", "Y"].map((label) => prisma.cohort.create({ data: { courseId, curriculumVersionId: versionId, code: `R18-${label}-${suffix}`, title: `Cohort ${label}`, startDate: new Date() } })));
    cohortXId = x!.id; cohortYId = y!.id;
    await prisma.cohortSession.createMany({ data: [
      { cohortId: cohortXId, lessonId: lessonOne!.id, sessionDate: new Date("2026-09-01T00:00:00.000Z"), assignmentDeadline: new Date("2026-09-01T10:30:00.000Z"), calendarEventUid: `r18-x-1-${suffix}` },
      { cohortId: cohortXId, lessonId: lessonTwo!.id, sessionDate: new Date("2026-09-02T00:00:00.000Z"), calendarEventUid: `r18-x-2-${suffix}` },
      { cohortId: cohortYId, lessonId: lessonOne!.id, sessionDate: new Date("2026-09-03T00:00:00.000Z"), calendarEventUid: `r18-y-${suffix}` },
    ] });
    const labels = ["Active", "Completed", "Third", "Suspended", "Revision", "RevisionLater", "Withdrawn", "Other"];
    const students = await Promise.all(labels.map((name) => prisma.nguoiDung.create({ data: { email: `r18-${name}-${suffix}@example.test`, hoTen: name, authUserId: `r18-${name.toLowerCase()}-${suffix}`, roles: { create: { role: "student" } } } })));
    [activeId, completedId, thirdId, suspendedId, revisionId, revisionLaterId, withdrawnId, otherId] = students.map((user) => user.id);
    reviewerId = (await prisma.nguoiDung.create({ data: { email: `r18-reviewer-${suffix}@example.test`, hoTen: "Reviewer" } })).id;
    const trainer = await prisma.nguoiDung.create({ data: { email: `r18-trainer-${suffix}@example.test`, hoTen: "Trainer", authUserId: `r18-trainer-${suffix}`, roles: { create: { role: "trainer" } } } }); trainerId = trainer.id;
    const dual = await prisma.nguoiDung.create({ data: { email: `r18-dual-${suffix}@example.test`, hoTen: "Dual", authUserId: `r18-dual-${suffix}`, roles: { create: { role: "trainer" } } } }); dualTrainerId = dual.id;
    const admin = await prisma.nguoiDung.create({ data: { email: `r18-admin-${suffix}@example.test`, hoTen: "Admin", authUserId: `r18-admin-${suffix}`, roles: { create: { role: "academic_admin" } } } }); adminId = admin.id;
    await prisma.trainerAssignment.createMany({ data: [
      { trainerId, cohortId: cohortXId, role: "lead_trainer" },
      { trainerId: dualTrainerId, cohortId: cohortXId, role: "lead_trainer" },
      { trainerId: dualTrainerId, cohortId: cohortYId, role: "lead_trainer" },
    ] });
    const enrollmentData: Array<[bigint, bigint, "active" | "completed" | "suspended" | "withdrawn"]> = [
      [activeId, cohortXId, "active"], [completedId, cohortXId, "completed"], [thirdId, cohortXId, "active"], [suspendedId, cohortXId, "suspended"], [revisionId, cohortXId, "active"], [revisionLaterId, cohortXId, "active"], [withdrawnId, cohortXId, "withdrawn"], [otherId, cohortYId, "active"],
    ];
    const enrollments = await Promise.all(enrollmentData.map(([userId, cohortId, status]) => prisma.enrollment.create({ data: { userId, cohortId, status, activatedAt: new Date(), ...(status === "completed" ? { completedAt: new Date() } : {}) } })));
    await prisma.assignmentSubmission.createMany({ data: [
      { enrollmentId: enrollments[0]!.id, assignmentId: assignmentOneId, attemptNo: 1, status: "needs_revision", submissionText: "old", submittedAt: new Date("2026-09-01T10:00:00.000Z"), isLate: false },
      { enrollmentId: enrollments[0]!.id, assignmentId: assignmentOneId, attemptNo: 2, status: "submitted", submissionText: "latest", submittedAt: new Date("2026-09-01T11:00:00.000Z"), isLate: true, filesMeta: { files: [{ file_name: "latest.pdf", size_bytes: "12", storage_key: FILE_KEY }] } },
      { enrollmentId: enrollments[1]!.id, assignmentId: assignmentTwoId, attemptNo: 1, status: "submitted", submissionText: "completed", submittedAt: new Date("2026-09-01T12:00:00.000Z"), isLate: false },
      { enrollmentId: enrollments[2]!.id, assignmentId: assignmentTwoId, attemptNo: 1, status: "submitted", submissionText: "third", submittedAt: new Date("2026-09-01T13:00:00.000Z"), isLate: false },
      { enrollmentId: enrollments[3]!.id, assignmentId: assignmentTwoId, attemptNo: 1, status: "passed", submissionText: "passed", submittedAt: new Date("2026-09-01T14:00:00.000Z"), isLate: false },
      { enrollmentId: enrollments[4]!.id, assignmentId: assignmentTwoId, attemptNo: 1, status: "needs_revision", submissionText: "revision", submittedAt: new Date("2026-09-01T15:00:00.000Z"), isLate: false },
      { enrollmentId: enrollments[5]!.id, assignmentId: assignmentOneId, attemptNo: 1, status: "needs_revision", submissionText: "revision-later", submittedAt: new Date("2026-09-01T16:00:00.000Z"), isLate: true },
      { enrollmentId: enrollments[6]!.id, assignmentId: assignmentTwoId, attemptNo: 1, status: "submitted", submissionText: "withdrawn", submittedAt: new Date("2026-09-01T17:00:00.000Z"), isLate: false },
      { enrollmentId: enrollments[7]!.id, assignmentId: assignmentOneId, attemptNo: 1, status: "submitted", submissionText: "other", submittedAt: new Date("2026-09-01T09:00:00.000Z"), isLate: false },
    ] });
    const reviewed = await prisma.assignmentSubmission.findMany({ where: { status: { in: ["needs_revision", "passed"] }, enrollmentId: { in: enrollments.map((row) => row.id) } }, select: { id: true, status: true } });
    await prisma.submissionReview.createMany({ data: reviewed.map((row) => ({ submissionId: row.id, reviewerId, status: row.status as "needs_revision" | "passed", feedbackText: "Reviewed" })) });
    const ids = await prisma.assignmentSubmission.findMany({ where: { enrollmentId: { in: enrollments.map((row) => row.id) }, submissionText: { in: ["latest", "passed", "other"] } }, select: { id: true, submissionText: true } });
    submittedXId = ids.find((row) => row.submissionText === "latest")!.id; passedXId = ids.find((row) => row.submissionText === "passed")!.id; submittedYId = ids.find((row) => row.submissionText === "other")!.id;
    sessions.set(tokens.trainer, { authUserId: trainer.authUserId!, verifiedEmail: trainer.email });
    sessions.set(tokens.dual, { authUserId: dual.authUserId!, verifiedEmail: dual.email });
    sessions.set(tokens.student, { authUserId: students[0]!.authUserId!, verifiedEmail: students[0]!.email });
    sessions.set(tokens.admin, { authUserId: admin.authUserId!, verifiedEmail: admin.email });
  }, 60_000);

  afterAll(async () => {
    sessions.clear();
    if (!prisma) {
      if (app) await app.close();
      return;
    }
    await prisma.assignmentSubmission.deleteMany({ where: { assignmentId: { in: [assignmentOneId, assignmentTwoId] } } });
    await prisma.enrollment.deleteMany({ where: { cohortId: { in: [cohortXId, cohortYId] } } });
    await prisma.trainerAssignment.deleteMany({ where: { cohortId: { in: [cohortXId, cohortYId] } } });
    await prisma.cohortSession.deleteMany({ where: { cohortId: { in: [cohortXId, cohortYId] } } }); await prisma.cohort.deleteMany({ where: { id: { in: [cohortXId, cohortYId] } } });
    await prisma.assignment.deleteMany({ where: { id: { in: [assignmentOneId, assignmentTwoId] } } }); await prisma.lesson.deleteMany({ where: { curriculumVersionId: versionId } }); await prisma.curriculumVersion.deleteMany({ where: { id: versionId } }); await prisma.course.deleteMany({ where: { id: courseId } });
    const userIds = [activeId, completedId, thirdId, suspendedId, revisionId, revisionLaterId, withdrawnId, otherId, reviewerId, trainerId, dualTrainerId, adminId];
    await prisma.userRole.deleteMany({ where: { userId: { in: userIds } } }); await prisma.nguoiDung.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect(); await app.close();
  });

  test("A1/A2/A4: guards thật chặn trainer sai lớp, student đúng lớp; admin không gán được đọc", async () => {
    const trainer = await get(tokens.trainer, `/v1/staff/cohorts/${cohortYId}/submissions`); expect(trainer.status).toBe(403); expect((await trainer.json() as ErrorBody).error.code).toBe("FORBIDDEN");
    const student = await get(tokens.student, `/v1/staff/cohorts/${cohortXId}/submissions`); expect(student.status).toBe(403); expect((await student.json() as ErrorBody).error.code).toBe("FORBIDDEN");
    expect((await get(tokens.admin, `/v1/staff/cohorts/${cohortYId}/submissions`)).status).toBe(200);
  });

  test("A-T3 A1/A2/A4: progress đi qua HTTP và guard thật", async () => {
    expect((await get(tokens.trainer, `/v1/staff/cohorts/${cohortYId}/progress`)).status).toBe(403);
    expect((await get(tokens.student, `/v1/staff/cohorts/${cohortXId}/progress`)).status).toBe(403);
    expect((await get(tokens.admin, `/v1/staff/cohorts/${cohortYId}/progress`)).status).toBe(200);
  });

  test("A5/A6/A7/A13: cohort isolation, latest attempt, feasible late fixture and ordered pagination", async () => {
    const firstResponse = await get(tokens.dual, `/v1/staff/cohorts/${cohortXId}/submissions?limit=2`); expect(firstResponse.status).toBe(200); const first = await firstResponse.json() as ListBody;
    expect(first.data.map((row) => row.student.user_id)).toEqual([activeId.toString(), completedId.toString()]); expect(first.data[0]?.is_late).toBe(true); expect(first.next_cursor).not.toBeNull();
    const secondResponse = await get(tokens.dual, `/v1/staff/cohorts/${cohortXId}/submissions?limit=2&cursor=${encodeURIComponent(first.next_cursor!)}`); expect(secondResponse.status).toBe(200); const second = await secondResponse.json() as ListBody;
    expect(second.data.map((row) => row.student.user_id)).toEqual([thirdId.toString()]);
    const ids = [...first.data, ...second.data].map((row) => row.student.user_id); expect(ids).not.toContain(withdrawnId.toString()); expect(ids).not.toContain(otherId.toString());
    const revisions = await get(tokens.dual, `/v1/staff/cohorts/${cohortXId}/submissions?status=needs_revision&limit=10`); expect(revisions.status).toBe(200); expect((await revisions.json() as ListBody).data.map((row) => row.student.user_id)).toEqual([revisionLaterId.toString(), revisionId.toString()]);
  });

  test("A-T2 A1/A3: detail HTTP returns the same NOT_ASSIGNED 403 for another cohort and missing id, while student is FORBIDDEN", async () => {
    const other = await get(tokens.trainer, `/v1/staff/submissions/${submittedYId}`); const missing = await get(tokens.trainer, "/v1/staff/submissions/999999999"); const student = await get(tokens.student, `/v1/staff/submissions/${submittedXId}`);
    expect(other.status).toBe(403); expect(missing.status).toBe(403); expect((await other.json() as ErrorBody).error.code).toBe("NOT_ASSIGNED"); expect((await missing.json() as ErrorBody).error.code).toBe("NOT_ASSIGNED");
    expect(student.status).toBe(403); expect((await student.json() as ErrorBody).error.code).toBe("FORBIDDEN");
  });

  test("A-T2 A12: only assigned trainer can review submitted; passed and admin cannot", async () => {
    const trainerSubmitted = await get(tokens.trainer, `/v1/staff/submissions/${submittedXId}`); expect(trainerSubmitted.status).toBe(200); const submitted = await trainerSubmitted.json() as DetailBody; expect(submitted.data).toMatchObject({ can_review: true, status: "submitted" }); expect(submitted.data.history).toHaveLength(1); expect(JSON.stringify(submitted.data)).not.toContain(FILE_KEY);
    const passed = await get(tokens.trainer, `/v1/staff/submissions/${passedXId}`); expect(passed.status).toBe(200); expect((await passed.json() as DetailBody).data.can_review).toBe(false);
    const admin = await get(tokens.admin, `/v1/staff/submissions/${submittedXId}`); expect(admin.status).toBe(200); expect((await admin.json() as DetailBody).data.can_review).toBe(false);
  });

  test("A9/A10/A11: progress only counts released work, overdue missing students, and the same pending set as R-18", async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const cohort = await prisma.cohort.create({ data: { courseId, curriculumVersionId: versionId, code: `R18-P-${suffix}`, title: "Progress", startDate: new Date() } });
    const lessons = await Promise.all([20, 21, 22].map((orderIndex) => prisma.lesson.create({ data: { curriculumVersionId: versionId, orderIndex, title: `Progress ${orderIndex}`, assignment: { create: { title: `Progress ${orderIndex}`, promptMarkdown: "Prompt" } } }, include: { assignment: true } })));
    const [overdue, future, hidden] = lessons;
    await prisma.cohortSession.createMany({ data: [
      { cohortId: cohort.id, lessonId: overdue!.id, sessionDate: new Date("2026-01-01T00:00:00.000Z"), assignmentDeadline: new Date("2026-01-02T00:00:00.000Z"), releasePolicy: "scheduled", releasedAt: new Date("2026-01-01T00:00:00.000Z"), calendarEventUid: `p-o-${suffix}` },
      { cohortId: cohort.id, lessonId: future!.id, sessionDate: new Date("2026-01-03T00:00:00.000Z"), assignmentDeadline: new Date("2099-01-02T00:00:00.000Z"), releasePolicy: "scheduled", releasedAt: new Date("2026-01-01T00:00:00.000Z"), calendarEventUid: `p-f-${suffix}` },
      { cohortId: cohort.id, lessonId: hidden!.id, sessionDate: new Date("2026-01-04T00:00:00.000Z"), assignmentDeadline: new Date("2026-01-05T00:00:00.000Z"), calendarEventUid: `p-h-${suffix}` },
    ] });
    const users = await Promise.all(["Zulu", "Alpha", "Mike", "Suspended"].map((hoTen) => prisma.nguoiDung.create({ data: { email: `r18-p-${hoTen}-${suffix}@example.test`, hoTen, roles: { create: { role: "student" } } } })));
    const enrollments = await Promise.all(users.map((user, index) => prisma.enrollment.create({ data: { userId: user.id, cohortId: cohort.id, status: index === 3 ? "suspended" : "active", activatedAt: new Date() } })));
    await prisma.assignmentSubmission.createMany({ data: [
      { enrollmentId: enrollments[0]!.id, assignmentId: overdue!.assignment!.id, attemptNo: 1, status: "submitted", submissionText: "overdue", submittedAt: new Date("2026-01-01T01:00:00.000Z"), isLate: false },
      { enrollmentId: enrollments[0]!.id, assignmentId: future!.assignment!.id, attemptNo: 1, status: "submitted", submissionText: "future a", submittedAt: new Date("2026-01-01T01:00:00.000Z"), isLate: false },
      { enrollmentId: enrollments[1]!.id, assignmentId: future!.assignment!.id, attemptNo: 1, status: "submitted", submissionText: "future b", submittedAt: new Date("2026-01-01T01:00:00.000Z"), isLate: false },
    ] });
    try {
      const progressResponse = await get(tokens.admin, `/v1/staff/cohorts/${cohort.id}/progress`); expect(progressResponse.status).toBe(200);
      const progress = await progressResponse.json() as { data: { pending_review_count: number; students_missing_count: number; assignments: Array<{ assignment_id: string; missing: Array<{ user_id: string }> }>; students: Array<{ user_id: string; ho_ten: string }> } };
      const submissions = await get(tokens.admin, `/v1/staff/cohorts/${cohort.id}/submissions?status=submitted&limit=10`); expect(submissions.status).toBe(200);
      expect(progress.data.pending_review_count).toBe((await submissions.json() as ListBody).data.length);
      expect(progress.data.students_missing_count).toBe(2);
      expect(progress.data.assignments).toHaveLength(2);
      const overdueRow = progress.data.assignments.find((row) => row.assignment_id === overdue!.assignment!.id.toString())!;
      const futureRow = progress.data.assignments.find((row) => row.assignment_id === future!.assignment!.id.toString())!;
      expect(overdueRow.missing.map((row) => row.user_id).sort()).toEqual([users[1]!.id.toString(), users[2]!.id.toString()].sort());
      expect(futureRow.missing.map((row) => row.user_id)).toEqual([users[2]!.id.toString()]);
      expect(progress.data.students.map((row) => row.ho_ten)).toEqual(["Alpha", "Mike", "Zulu"]);
      expect(progress.data.students.map((row) => row.user_id)).not.toContain(users[3]!.id.toString());
    } finally {
      await prisma.assignmentSubmission.deleteMany({ where: { enrollmentId: { in: enrollments.map((row) => row.id) } } });
      await prisma.enrollment.deleteMany({ where: { id: { in: enrollments.map((row) => row.id) } } });
      await prisma.cohortSession.deleteMany({ where: { cohortId: cohort.id } }); await prisma.cohort.delete({ where: { id: cohort.id } });
      await prisma.assignment.deleteMany({ where: { id: { in: lessons.map((lesson) => lesson!.assignment!.id) } } }); await prisma.lesson.deleteMany({ where: { id: { in: lessons.map((lesson) => lesson!.id) } } });
      await prisma.userRole.deleteMany({ where: { userId: { in: users.map((user) => user.id) } } }); await prisma.nguoiDung.deleteMany({ where: { id: { in: users.map((user) => user.id) } } });
    }
  });

  test("A-T3 self-paced progress uses each enrollment activation date for overdue missing counts", async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const now = Date.now();
    const tokenOld = `r18-self-paced-old-${suffix}`;
    const tokenRecent = `r18-self-paced-recent-${suffix}`;
    const cohort = await prisma.cohort.create({ data: { courseId, curriculumVersionId: versionId, code: `R18-SP-${suffix}`, title: "Progress self paced", startDate: new Date() } });
    const lesson = await prisma.lesson.create({ data: { curriculumVersionId: versionId, orderIndex: 3, title: "Self-paced overdue", assignment: { create: { title: "Self-paced overdue", promptMarkdown: "Prompt" } } }, include: { assignment: true } });
    const [oldStudent, recentStudent] = await Promise.all(["Old", "Recent"].map((name) => prisma.nguoiDung.create({ data: { email: `r18-sp-${name}-${suffix}@example.test`, hoTen: name, authUserId: `r18-sp-${name}-${suffix}`, roles: { create: { role: "student" } } } })));
    await prisma.$executeRaw`UPDATE lop_hoc.cohorts SET delivery_mode = 'self_paced', self_paced_pace_days = 1 WHERE id = ${cohort.id}`;
    const enrollments = await Promise.all([
      prisma.enrollment.create({ data: { userId: oldStudent!.id, cohortId: cohort.id, status: "active", activatedAt: new Date(now - 10 * 24 * 60 * 60 * 1000) } }),
      prisma.enrollment.create({ data: { userId: recentStudent!.id, cohortId: cohort.id, status: "active", activatedAt: new Date(now - 24 * 60 * 60 * 1000) } }),
    ]);
    await prisma.cohortSession.create({ data: { cohortId: cohort.id, lessonId: lesson.id, sessionDate: new Date(), assignmentDeadline: new Date(now + 30 * 24 * 60 * 60 * 1000), releasePolicy: "manual_open", releasedAt: new Date(now - 60_000), calendarEventUid: `r18-sp-${suffix}` } });
    sessions.set(tokenOld, { authUserId: oldStudent!.authUserId!, verifiedEmail: oldStudent!.email });
    sessions.set(tokenRecent, { authUserId: recentStudent!.authUserId!, verifiedEmail: recentStudent!.email });
    try {
      const response = await get(tokens.admin, `/v1/staff/cohorts/${cohort.id}/progress`); expect(response.status).toBe(200);
      const progress = await response.json() as ProgressBody;
      expect(progress.data.assignments).toEqual([expect.objectContaining({ assignment_id: lesson.assignment!.id.toString(), deadline: null, is_overdue: false })]);
      expect(progress.data.students_missing_count).toBe(1);
      expect(progress.data.students.map((student) => ({ user_id: student.user_id, missing_overdue_count: student.missing_overdue_count }))).toEqual([
        { user_id: oldStudent!.id.toString(), missing_overdue_count: 1 },
        { user_id: recentStudent!.id.toString(), missing_overdue_count: 0 },
      ]);
    } finally {
      sessions.delete(tokenOld); sessions.delete(tokenRecent);
      await prisma.enrollment.deleteMany({ where: { id: { in: enrollments.map((enrollment) => enrollment.id) } } });
      await prisma.cohortSession.deleteMany({ where: { cohortId: cohort.id } }); await prisma.cohort.delete({ where: { id: cohort.id } });
      await prisma.assignment.delete({ where: { id: lesson.assignment!.id } }); await prisma.lesson.delete({ where: { id: lesson.id } });
      await prisma.userRole.deleteMany({ where: { userId: { in: [oldStudent!.id, recentStudent!.id] } } }); await prisma.nguoiDung.deleteMany({ where: { id: { in: [oldStudent!.id, recentStudent!.id] } } });
    }
  });

  test("A-T3 shared visibility excludes locked and future-release assignments from both progress and R-05", async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const token = `r18-visibility-${suffix}`;
    const now = Date.now();
    const cohort = await prisma.cohort.create({ data: { courseId, curriculumVersionId: versionId, code: `R18-V-${suffix}`, title: "Progress visibility", startDate: new Date() } });
    const [lockedLesson, futureLesson] = await Promise.all([40, 41].map((orderIndex) => prisma.lesson.create({ data: { curriculumVersionId: versionId, orderIndex, title: `Hidden ${orderIndex}`, assignment: { create: { title: `Hidden ${orderIndex}`, promptMarkdown: "Prompt" } } }, include: { assignment: true } })));
    const student = await prisma.nguoiDung.create({ data: { email: `r18-visibility-${suffix}@example.test`, hoTen: "Visibility Student", authUserId: `r18-visibility-${suffix}`, roles: { create: { role: "student" } } } });
    const enrollment = await prisma.enrollment.create({ data: { userId: student.id, cohortId: cohort.id, status: "active", activatedAt: new Date(now - 24 * 60 * 60 * 1000) } });
    const lockedPassedSubmission = await prisma.assignmentSubmission.create({ data: { enrollmentId: enrollment.id, assignmentId: lockedLesson!.assignment!.id, attemptNo: 1, status: "passed", submissionText: "Hidden passed", submittedAt: new Date(now - 60_000), isLate: false } });
    await prisma.cohortSession.createMany({ data: [
      { cohortId: cohort.id, lessonId: lockedLesson!.id, sessionDate: new Date(now - 120_000), assignmentDeadline: new Date(now - 60_000), releasePolicy: "locked", releasedAt: new Date(now - 60_000), calendarEventUid: `r18-locked-${suffix}` },
      { cohortId: cohort.id, lessonId: futureLesson!.id, sessionDate: new Date(now - 120_000), assignmentDeadline: new Date(now - 60_000), releasePolicy: "scheduled", releasedAt: new Date(now + 24 * 60 * 60 * 1000), calendarEventUid: `r18-future-${suffix}` },
    ] });
    sessions.set(token, { authUserId: student.authUserId!, verifiedEmail: student.email });
    const hiddenIds = [lockedLesson!.assignment!.id.toString(), futureLesson!.assignment!.id.toString()];
    try {
      const [progressResponse, assignmentsResponse] = await Promise.all([
        get(tokens.admin, `/v1/staff/cohorts/${cohort.id}/progress`),
        get(token, `/v1/me/assignments?cohort_id=${cohort.id}`),
      ]);
      expect(progressResponse.status).toBe(200); expect(assignmentsResponse.status).toBe(200);
      const progress = await progressResponse.json() as ProgressBody;
      const assignments = await assignmentsResponse.json() as MyAssignmentsBody;
      expect({
        progress: progress.data.assignments.map((assignment) => assignment.assignment_id).filter((id) => hiddenIds.includes(id)),
        r05: assignments.data.map((assignment) => assignment.assignment_id.toString()).filter((id) => hiddenIds.includes(id)),
        passed_count: progress.data.students.find((row) => row.user_id === student.id.toString())?.passed_count,
      }).toEqual({ progress: [], r05: [], passed_count: 0 });
    } finally {
      sessions.delete(token);
      await prisma.assignmentSubmission.delete({ where: { id: lockedPassedSubmission.id } });
      await prisma.enrollment.delete({ where: { id: enrollment.id } });
      await prisma.cohortSession.deleteMany({ where: { cohortId: cohort.id } }); await prisma.cohort.delete({ where: { id: cohort.id } });
      await prisma.assignment.deleteMany({ where: { id: { in: [lockedLesson!.assignment!.id, futureLesson!.assignment!.id] } } }); await prisma.lesson.deleteMany({ where: { id: { in: [lockedLesson!.id, futureLesson!.id] } } });
      await prisma.userRole.deleteMany({ where: { userId: student.id } }); await prisma.nguoiDung.delete({ where: { id: student.id } });
    }
  });

  test("A-T3 pending_review_count is the same manual count of 3 as A-T1 submitted", async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const version = await prisma.curriculumVersion.create({ data: { courseId, versionCode: `R18-other-${suffix}`, title: "Other curriculum" } });
    const lesson = await prisma.lesson.create({ data: { curriculumVersionId: version.id, orderIndex: 1, title: "Other curriculum assignment", assignment: { create: { title: "Other curriculum assignment", promptMarkdown: "Prompt" } } }, include: { assignment: true } });
    const enrollment = await prisma.enrollment.findFirstOrThrow({ where: { userId: activeId, cohortId: cohortXId } });
    const submission = await prisma.assignmentSubmission.create({ data: { enrollmentId: enrollment.id, assignmentId: lesson.assignment!.id, attemptNo: 1, status: "submitted", submissionText: "other curriculum", submittedAt: new Date(), isLate: false } });
    try {
      const expectedSubmittedCount = 3; // latest submitted + completed submitted + third submitted; withdrawn and other-curriculum are excluded.
      const [progressResponse, listResponse] = await Promise.all([
        get(tokens.dual, `/v1/staff/cohorts/${cohortXId}/progress`),
        get(tokens.dual, `/v1/staff/cohorts/${cohortXId}/submissions?status=submitted&limit=10`),
      ]);
      expect(progressResponse.status).toBe(200); expect(listResponse.status).toBe(200);
      const progress = await progressResponse.json() as ProgressBody;
      const list = await listResponse.json() as ListBody;
      expect({ pending_review_count: progress.data.pending_review_count, r18_submitted_rows: list.data.length }).toEqual({ pending_review_count: expectedSubmittedCount, r18_submitted_rows: expectedSubmittedCount });
    } finally {
      await prisma.assignmentSubmission.delete({ where: { id: submission.id } });
      await prisma.assignment.delete({ where: { id: lesson.assignment!.id } }); await prisma.lesson.delete({ where: { id: lesson.id } }); await prisma.curriculumVersion.delete({ where: { id: version.id } });
    }
  });
});
