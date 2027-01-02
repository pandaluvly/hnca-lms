import "reflect-metadata";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Module } from "@nestjs/common";
import type { INestApplication } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import { PrismaModule } from "../../common/database/prisma.module";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaExceptionFilter } from "../../common/filters/hnca-exception.filter";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { AuthService } from "../auth/auth.service";
import { HNCA_AUTH } from "../auth/auth.tokens";
import { SESSION_VERIFIER_PORT, type SessionVerifierPort, type VerifiedSession } from "../auth/session-verifier.port";
import { UsersModule } from "../users/users.module";
import { AdminOverviewController } from "./admin-overview.controller";
import { AdminOverviewRepository } from "./admin-overview.repository";
import { AdminOverviewService } from "./admin-overview.service";

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL || !/\/[^/?]*test[^/?]*(?:\?.*)?$/i.test(DATABASE_URL) || /\/hnca(?:\?.*)?$/i.test(DATABASE_URL)) {
  throw new Error("admin-overview.integration.spec.ts requires an explicitly named test DATABASE_URL.");
}

const COOKIE = "hnca-admin-overview-session";
const sessions = new Map<string, VerifiedSession>();
const fakeAuth = { $context: Promise.resolve({ authCookies: { sessionToken: { name: COOKIE } } }) };
const sessionVerifier: SessionVerifierPort = { async verifySession(token) { return sessions.get(token) ?? null; } };

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), PrismaModule, UsersModule],
  controllers: [AdminOverviewController],
  providers: [
    AuthGuard, RbacGuard, AuthService, AdminOverviewRepository, AdminOverviewService,
    { provide: HNCA_AUTH, useValue: fakeAuth },
    { provide: SESSION_VERIFIER_PORT, useValue: sessionVerifier },
  ],
})
class AdminOverviewHttpHarnessModule {}

type Overview = {
  generated_at: string;
  running_cohorts: Array<{ id: string; code: string; active_enrollments: number }>;
  upcoming_sessions: Array<{ id: string; cohort_id: string; cohort_code: string; session_date: string; lesson_title: string }>;
  recent_attendance: Array<{
    session_id: string; cohort_id: string; cohort_code: string; session_date: string; lesson_title: string;
    attended_count: number; enrolled_count: number;
  }>;
  attention: {
    sessions_missing_venue: Array<{ session_id: string; cohort_id: string; cohort_code: string; session_date: string }>;
    open_sessions_without_deadline: Array<{ session_id: string; cohort_id: string; cohort_code: string; assignment_title: string }>;
    learners_without_class: { count: number; sample: Array<{ user_id: string; display_name: string }> };
    cohorts_without_documents: Array<{ cohort_id: string; cohort_code: string; title: string }>;
  };
};
type ApiBody = { success: boolean; data: Overview };

describe("Admin overview — HTTP thật qua AuthGuard+RbacGuard, đọc PostgreSQL thật", () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let baseUrl: string;
  const tag = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const ids = {
    users: [] as bigint[], courses: [] as bigint[], versions: [] as bigint[], cohorts: [] as bigint[], lessons: [] as bigint[],
    sessions: [] as bigint[], assignments: [] as bigint[], documents: [] as bigint[], enrollments: [] as bigint[],
    attendance: [] as bigint[],
  };
  const tokens = { admin: "overview-admin", super: "overview-super", trainer: "overview-trainer", mentor: "overview-mentor", student: "overview-student" };
  let runningCohortId: bigint;
  let upcomingSoonId: bigint;
  let upcomingLaterId: bigint;
  let upcomingCohortSessionId: bigint;
  let completedCohortSessionId: bigint;
  let venueMissingId: bigint;
  let venueUrlId: bigint;
  let venueLocationId: bigint;
  let selfPacedVenueId: bigint;
  let cancelledVenueId: bigint;
  let beyondWeekVenueId: bigint;
  let deadlineOpenId: bigint;
  let deadlineUnreleasedId: bigint;
  let deadlineNoAssignmentId: bigint;
  let deadlineSetId: bigint;
  let learnerWithPendingId: bigint;
  let learnerWithActiveId: bigint;
  let learnerWithdrawnId: bigint;
  let pendingDocumentCohortId: bigint;
  let courseDocumentCohortId: bigint;
  let cohortDocumentCohortId: bigint;
  let globalDocumentCohortId: bigint;
  let otherCourseDocumentCohortId: bigint;
  let attendanceCohortId: bigint;
  let attendedPastId: bigint;
  let noCheckinPastId: bigint;
  let beyondWeekPastId: bigint;
  let attendanceTomorrowId: bigint;
  let cancelledPastId: bigint;
  let completedPastId: bigint;
  const lifecycleStatuses = ["enrollment_open", "upcoming", "in_progress", "draft", "archived"] as const;
  type LifecycleStatus = typeof lifecycleStatuses[number];
  const lifecycle = {} as Record<LifecycleStatus, { cohortId: bigint; futureId: bigint; pastId: bigint }>;

  async function call(token: string | null): Promise<{ status: number; json: ApiBody }> {
    const headers: Record<string, string> = {};
    if (token) headers.Cookie = `${COOKIE}=${token}`;
    const response = await fetch(`${baseUrl}/v1/admin/overview`, { headers });
    return { status: response.status, json: await response.json() as ApiBody };
  }

  async function createUser(label: string, role: "academic_admin" | "super_admin" | "trainer" | "mentor" | "student") {
    const user = await prisma.nguoiDung.create({
      data: {
        email: `admin-overview-${label}-${tag}@example.test`, hoTen: `Admin overview ${label}`,
        authUserId: `admin-overview-auth-${label}-${tag}`, roles: { create: { role } },
      },
    });
    ids.users.push(user.id);
    return user;
  }

  async function createCohort(label: string, options: { status?: string; deliveryMode?: "live" | "self_paced" } = {}) {
    const course = await prisma.course.create({ data: { slug: `admin-overview-${label}-${tag}`, title: `Course ${label}` } });
    const version = await prisma.curriculumVersion.create({ data: { courseId: course.id, versionCode: `admin-overview-${label}-${tag}`, title: `Version ${label}` } });
    const cohort = await prisma.cohort.create({
      data: {
        courseId: course.id, curriculumVersionId: version.id, code: `OV-${label}-${tag}`, title: `Cohort ${label}`,
        startDate: new Date(), status: options.status ?? "in_progress",
      },
    });
    if (options.deliveryMode === "self_paced") {
      await prisma.$executeRaw`UPDATE lop_hoc.cohorts SET delivery_mode = 'self_paced' WHERE id = ${cohort.id}`;
    }
    ids.courses.push(course.id); ids.versions.push(version.id); ids.cohorts.push(cohort.id);
    return { course, version, cohort };
  }

  async function createLesson(cohort: { version: { id: bigint } }, label: string, order: number, withAssignment = false) {
    const lesson = await prisma.lesson.create({ data: { curriculumVersionId: cohort.version.id, orderIndex: order, title: `Lesson ${label}` } });
    ids.lessons.push(lesson.id);
    let assignment: { id: bigint; title: string } | null = null;
    if (withAssignment) {
      assignment = await prisma.assignment.create({ data: { lessonId: lesson.id, title: `Assignment ${label}`, promptMarkdown: "Complete the exercise." } });
      ids.assignments.push(assignment.id);
    }
    return { lesson, assignment };
  }

  async function createSession(input: { cohort: { cohort: { id: bigint }; version: { id: bigint } }; label: string; order: number; at: Date; withAssignment?: boolean; releasedAt?: Date | null; assignmentDeadline?: Date | null; status?: string; meetingUrl?: string | null; location?: string | null }) {
    const { lesson, assignment } = await createLesson(input.cohort, input.label, input.order, input.withAssignment);
    const session = await prisma.cohortSession.create({
      data: {
        cohortId: input.cohort.cohort.id, lessonId: lesson.id, sessionDate: input.at, calendarEventUid: `admin-overview-${input.label}-${tag}`,
        ...(input.releasedAt === undefined ? {} : { releasedAt: input.releasedAt }),
        ...(input.assignmentDeadline === undefined ? {} : { assignmentDeadline: input.assignmentDeadline }),
        ...(input.status === undefined ? {} : { status: input.status }),
        ...(input.meetingUrl === undefined ? {} : { meetingUrl: input.meetingUrl }),
      },
    });
    if (input.location !== undefined) {
      await prisma.$executeRaw`UPDATE lop_hoc.cohort_sessions SET location_name = ${input.location} WHERE id = ${session.id}`;
    }
    ids.sessions.push(session.id);
    return { session, assignment };
  }

  /**
   * Đếm độc lập theo đúng định nghĩa hợp đồng: user có role `student`, không có enrollment
   * `pending`/`active`. Kèm cờ cho ba học viên fixture để biết từng người có nằm trong tập không.
   */
  async function learnersWithoutClassInDb() {
    const [row] = await prisma.$queryRaw<Array<{ count: number; withdrawn: boolean; pending: boolean; active: boolean }>>`
      SELECT COUNT(*)::int AS count,
             COALESCE(bool_or(u.id = ${learnerWithdrawnId}), false) AS withdrawn,
             COALESCE(bool_or(u.id = ${learnerWithPendingId}), false) AS pending,
             COALESCE(bool_or(u.id = ${learnerWithActiveId}), false) AS active
        FROM he_thong.nguoi_dung u
       WHERE EXISTS (SELECT 1 FROM he_thong.user_roles role WHERE role.user_id = u.id AND role.role = 'student')
         AND NOT EXISTS (
           SELECT 1 FROM lop_hoc.enrollments enrollment
            WHERE enrollment.user_id = u.id AND enrollment.status IN ('pending', 'active')
         )`;
    return row!;
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AdminOverviewHttpHarnessModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new HncaExceptionFilter());
    app.setGlobalPrefix("v1", { exclude: ["health", "health/{*path}"] });
    await app.init(); await app.listen(0);
    const address = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : address}`;
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });

    const [admin, superAdmin, trainer, mentor, student, withdrawnStudent, pendingStudent] = await Promise.all([
      createUser("admin", "academic_admin"), createUser("super", "super_admin"), createUser("trainer", "trainer"),
      createUser("mentor", "mentor"), createUser("student", "student"), createUser("withdrawn", "student"), createUser("pending", "student"),
    ]);
    learnerWithPendingId = pendingStudent.id;
    learnerWithActiveId = student.id;
    learnerWithdrawnId = withdrawnStudent.id;
    for (const [token, user] of [[tokens.admin, admin], [tokens.super, superAdmin], [tokens.trainer, trainer], [tokens.mentor, mentor], [tokens.student, student]] as const) {
      sessions.set(token, { authUserId: user.authUserId!, verifiedEmail: user.email });
    }

    const running = await createCohort("running");
    runningCohortId = running.cohort.id;
    const upcoming = await createCohort("upcoming", { status: "upcoming" });
    const completed = await createCohort("completed", { status: "completed" });
    const selfPaced = await createCohort("self-paced", { deliveryMode: "self_paced" });
    const pendingDocument = await createCohort("document-pending"); pendingDocumentCohortId = pendingDocument.cohort.id;
    const courseDocument = await createCohort("document-course"); courseDocumentCohortId = courseDocument.cohort.id;
    const cohortDocument = await createCohort("document-cohort"); cohortDocumentCohortId = cohortDocument.cohort.id;
    const globalDocument = await createCohort("document-global"); globalDocumentCohortId = globalDocument.cohort.id;
    const otherCourseDocument = await createCohort("document-other-course"); otherCourseDocumentCohortId = otherCourseDocument.cohort.id;
    const documentElsewhere = await createCohort("document-elsewhere");
    const now = Date.now();
    upcomingSoonId = (await createSession({ cohort: running, label: "upcoming-soon", order: 1, at: new Date(now + 24 * 60 * 60 * 1000) })).session.id;
    upcomingLaterId = (await createSession({ cohort: running, label: "upcoming-later", order: 2, at: new Date(now + 2 * 24 * 60 * 60 * 1000) })).session.id;
    venueMissingId = (await createSession({ cohort: running, label: "venue-missing", order: 3, at: new Date(now + 3 * 24 * 60 * 60 * 1000), meetingUrl: "", location: "" })).session.id;
    venueUrlId = (await createSession({ cohort: running, label: "venue-url", order: 4, at: new Date(now + 4 * 24 * 60 * 60 * 1000), meetingUrl: "https://meet.example.test" })).session.id;
    venueLocationId = (await createSession({ cohort: running, label: "venue-location", order: 5, at: new Date(now + 5 * 24 * 60 * 60 * 1000), location: "Room 1" })).session.id;
    cancelledVenueId = (await createSession({ cohort: running, label: "venue-cancelled", order: 6, at: new Date(now + 6 * 24 * 60 * 60 * 1000), status: "cancelled" })).session.id;
    beyondWeekVenueId = (await createSession({ cohort: running, label: "venue-beyond-week", order: 7, at: new Date(now + 8 * 24 * 60 * 60 * 1000) })).session.id;
    selfPacedVenueId = (await createSession({ cohort: selfPaced, label: "venue-self-paced", order: 1, at: new Date(now + 3 * 24 * 60 * 60 * 1000) })).session.id;
    upcomingCohortSessionId = (await createSession({ cohort: upcoming, label: "upcoming-cohort", order: 1, at: new Date(now + 24 * 60 * 60 * 1000) })).session.id;
    completedCohortSessionId = (await createSession({ cohort: completed, label: "completed-cohort", order: 1, at: new Date(now + 24 * 60 * 60 * 1000) })).session.id;
    deadlineOpenId = (await createSession({ cohort: running, label: "deadline-open", order: 8, at: new Date(now + 24 * 60 * 60 * 1000), withAssignment: true, releasedAt: new Date(now - 60_000), assignmentDeadline: null })).session.id;
    deadlineUnreleasedId = (await createSession({ cohort: running, label: "deadline-unreleased", order: 9, at: new Date(now + 24 * 60 * 60 * 1000), withAssignment: true, releasedAt: null, assignmentDeadline: null })).session.id;
    deadlineNoAssignmentId = (await createSession({ cohort: running, label: "deadline-no-assignment", order: 10, at: new Date(now + 24 * 60 * 60 * 1000), releasedAt: new Date(now - 60_000), assignmentDeadline: null })).session.id;
    deadlineSetId = (await createSession({ cohort: running, label: "deadline-set", order: 11, at: new Date(now + 24 * 60 * 60 * 1000), withAssignment: true, releasedAt: new Date(now - 60_000), assignmentDeadline: new Date(now + 48 * 60 * 60 * 1000) })).session.id;
    const activeEnrollment = await prisma.enrollment.create({ data: { userId: student.id, cohortId: running.cohort.id, status: "active", activatedAt: new Date() } });
    const withdrawnEnrollment = await prisma.enrollment.create({ data: { userId: withdrawnStudent.id, cohortId: running.cohort.id, status: "withdrawn" } });
    const pendingEnrollment = await prisma.enrollment.create({ data: { userId: pendingStudent.id, cohortId: running.cohort.id, status: "pending" } });
    ids.enrollments.push(activeEnrollment.id, withdrawnEnrollment.id, pendingEnrollment.id);
    const documentRows = await Promise.all([
      prisma.$queryRaw<{ id: bigint }[]>`INSERT INTO lop_hoc.knowledge_documents (scope, cohort_id, title, storage_key, mime_type, file_size_bytes, uploaded_by, ingest_status) VALUES ('cohort', ${pendingDocument.cohort.id}, 'pending', ${`overview/pending-${tag}`}, 'text/plain', 1, ${admin.id}, 'pending') RETURNING id`,
      prisma.$queryRaw<{ id: bigint }[]>`INSERT INTO lop_hoc.knowledge_documents (scope, course_id, title, storage_key, mime_type, file_size_bytes, uploaded_by, ingest_status) VALUES ('course', ${courseDocument.course.id}, 'course', ${`overview/course-${tag}`}, 'text/plain', 1, ${admin.id}, 'ingested') RETURNING id`,
      prisma.$queryRaw<{ id: bigint }[]>`INSERT INTO lop_hoc.knowledge_documents (scope, cohort_id, title, storage_key, mime_type, file_size_bytes, uploaded_by, ingest_status) VALUES ('cohort', ${cohortDocument.cohort.id}, 'cohort', ${`overview/cohort-${tag}`}, 'text/plain', 1, ${admin.id}, 'ingested') RETURNING id`,
      prisma.$queryRaw<{ id: bigint }[]>`INSERT INTO lop_hoc.knowledge_documents (scope, title, storage_key, mime_type, file_size_bytes, uploaded_by, ingest_status) VALUES ('global', 'global', ${`overview/global-${tag}`}, 'text/plain', 1, ${admin.id}, 'ingested') RETURNING id`,
      prisma.$queryRaw<{ id: bigint }[]>`INSERT INTO lop_hoc.knowledge_documents (scope, course_id, title, storage_key, mime_type, file_size_bytes, uploaded_by, ingest_status) VALUES ('course', ${documentElsewhere.course.id}, 'elsewhere', ${`overview/elsewhere-${tag}`}, 'text/plain', 1, ${admin.id}, 'ingested') RETURNING id`,
    ]);
    ids.documents.push(...documentRows.map((rows) => rows[0]!.id));

    const attendance = await createCohort("attendance");
    attendanceCohortId = attendance.cohort.id;
    const day = 24 * 60 * 60 * 1000;
    attendedPastId = (await createSession({ cohort: attendance, label: "attendance-3-days-ago", order: 1, at: new Date(now - 3 * day) })).session.id;
    noCheckinPastId = (await createSession({ cohort: attendance, label: "attendance-1-day-ago", order: 2, at: new Date(now - day) })).session.id;
    beyondWeekPastId = (await createSession({ cohort: attendance, label: "attendance-8-days-ago", order: 3, at: new Date(now - 8 * day) })).session.id;
    attendanceTomorrowId = (await createSession({ cohort: attendance, label: "attendance-tomorrow", order: 4, at: new Date(now + day) })).session.id;
    cancelledPastId = (await createSession({ cohort: attendance, label: "attendance-cancelled", order: 5, at: new Date(now - 2 * day), status: "cancelled" })).session.id;
    completedPastId = (await createSession({ cohort: completed, label: "attendance-completed-cohort", order: 2, at: new Date(now - 3 * day) })).session.id;
    const attendees = await Promise.all(["att-a", "att-b", "att-c", "att-d", "att-withdrawn", "att-pending"].map((label) => createUser(label, "student")));
    const attendeeEnrollments = [];
    for (const [index, user] of attendees.entries()) {
      const status = index === 4 ? "withdrawn" : index === 5 ? "pending" : "active";
      const enrollment = await prisma.enrollment.create({
        data: { userId: user.id, cohortId: attendance.cohort.id, status, ...(status === "active" ? { activatedAt: new Date() } : {}) },
      });
      ids.enrollments.push(enrollment.id);
      attendeeEnrollments.push(enrollment);
    }
    const records: Array<[number, bigint, string]> = [
      [0, attendedPastId, "present"], [1, attendedPastId, "present"], [2, attendedPastId, "late"], [3, attendedPastId, "absent"],
      [0, beyondWeekPastId, "present"], [0, cancelledPastId, "present"],
    ];
    for (const [index, sessionId, status] of records) {
      const record = await prisma.attendanceRecord.create({ data: { enrollmentId: attendeeEnrollments[index]!.id, cohortSessionId: sessionId, status } });
      ids.attendance.push(record.id);
    }

    // Cùng một dạng lớp ở từng trạng thái vòng đời: buổi tới (thiếu link/địa điểm, bài đã mở thiếu hạn),
    // buổi 2 ngày trước có 1/2 học viên có mặt. Trạng thái nào vào tổng quan được kiểm ở test riêng.
    for (const status of lifecycleStatuses) {
      const cohort = await createCohort(`life-${status}`, { status });
      const future = await createSession({
        cohort, label: `life-${status}-future`, order: 1, at: new Date(now + day), withAssignment: true,
        releasedAt: new Date(now - 60_000), assignmentDeadline: null, meetingUrl: "", location: "",
      });
      const past = await createSession({ cohort, label: `life-${status}-past`, order: 2, at: new Date(now - 2 * day) });
      const learners = await Promise.all([`life-${status}-a`, `life-${status}-b`].map((label) => createUser(label, "student")));
      const enrollments = [];
      for (const user of learners) {
        const enrollment = await prisma.enrollment.create({ data: { userId: user.id, cohortId: cohort.cohort.id, status: "active", activatedAt: new Date() } });
        ids.enrollments.push(enrollment.id);
        enrollments.push(enrollment);
      }
      const record = await prisma.attendanceRecord.create({ data: { enrollmentId: enrollments[0]!.id, cohortSessionId: past.session.id, status: "present" } });
      ids.attendance.push(record.id);
      lifecycle[status] = { cohortId: cohort.cohort.id, futureId: future.session.id, pastId: past.session.id };
    }
  }, 60_000);

  afterAll(async () => {
    sessions.clear();
    if (prisma) {
      for (const id of ids.documents) await prisma.$executeRaw`DELETE FROM lop_hoc.knowledge_documents WHERE id = ${id}`;
      await prisma.attendanceRecord.deleteMany({ where: { id: { in: ids.attendance } } });
      await prisma.cohortSession.deleteMany({ where: { id: { in: ids.sessions } } });
      await prisma.enrollment.deleteMany({ where: { id: { in: ids.enrollments } } });
      await prisma.assignment.deleteMany({ where: { id: { in: ids.assignments } } });
      await prisma.lesson.deleteMany({ where: { id: { in: ids.lessons } } });
      await prisma.cohort.deleteMany({ where: { id: { in: ids.cohorts } } });
      await prisma.curriculumVersion.deleteMany({ where: { id: { in: ids.versions } } });
      await prisma.course.deleteMany({ where: { id: { in: ids.courses } } });
      await prisma.userRole.deleteMany({ where: { userId: { in: ids.users } } });
      await prisma.nguoiDung.deleteMany({ where: { id: { in: ids.users } } });
      await prisma.$disconnect();
    }
    await app?.close();
  });

  test("chỉ academic_admin và super_admin có thể đọc overview", async () => {
    expect((await call(null)).status).toBe(401);
    for (const token of [tokens.trainer, tokens.mentor, tokens.student]) expect((await call(token)).status).toBe(403);
    expect((await call(tokens.admin)).status).toBe(200);
    expect((await call(tokens.super)).status).toBe(200);
  });

  test("AppModule đăng ký admin overview module", () => {
    const source = readFileSync(resolve(__dirname, "../../app.module.ts"), "utf8");
    expect(source).toContain('import { AdminOverviewModule } from "./modules/admin-overview/admin-overview.module";');
    const imports = source.slice(source.indexOf("imports: ["), source.indexOf("providers: ["));
    expect(imports).toContain("AdminOverviewModule,");
  });

  test("running, upcoming và venue chỉ nhận lớp đang mở (enrollment_open/upcoming/in_progress) và đúng điều kiện buổi", async () => {
    const response = await call(tokens.admin);
    expect(response.status).toBe(200);
    const data = response.json.data;
    expect(() => new Date(data.generated_at).toISOString()).not.toThrow();
    const runningIds = data.running_cohorts.map((row) => row.id);
    const runningCodes = data.running_cohorts.map((row) => row.code);
    expect(runningIds).toContain(runningCohortId.toString());
    expect(runningCodes.some((code) => code.startsWith("OV-completed-"))).toBe(false);
    expect(data.running_cohorts.find((row) => row.id === runningCohortId.toString())?.active_enrollments).toBe(1);
    const upcomingIds = data.upcoming_sessions.map((row) => row.id);
    expect(upcomingIds).toEqual(expect.arrayContaining([upcomingSoonId.toString(), upcomingLaterId.toString(), venueMissingId.toString()]));
    expect(upcomingIds).not.toContain(cancelledVenueId.toString());
    expect(upcomingIds).not.toContain(beyondWeekVenueId.toString());
    expect(upcomingIds).toContain(upcomingCohortSessionId.toString());
    expect(upcomingIds).not.toContain(completedCohortSessionId.toString());
    expect(data.upcoming_sessions.map((row) => row.session_date)).toEqual([...data.upcoming_sessions.map((row) => row.session_date)].sort());
    const venueIds = data.attention.sessions_missing_venue.map((row) => row.session_id);
    expect(venueIds).toContain(venueMissingId.toString());
    for (const id of [venueUrlId, venueLocationId, selfPacedVenueId, cancelledVenueId, beyondWeekVenueId]) {
      expect(venueIds).not.toContain(id.toString());
    }
  });

  test("deadline và learner attention lọc theo release, assignment và enrollment hợp lệ", async () => {
    const data = (await call(tokens.admin)).json.data;
    const deadlineIds = data.attention.open_sessions_without_deadline.map((row) => row.session_id);
    expect(deadlineIds).toContain(deadlineOpenId.toString());
    for (const id of [deadlineUnreleasedId, deadlineNoAssignmentId, deadlineSetId]) expect(deadlineIds).not.toContain(id.toString());
    const learnerIds = data.attention.learners_without_class.sample.map((row) => row.user_id);
    expect(learnerIds).not.toContain(learnerWithPendingId.toString());
    expect(learnerIds).not.toContain(learnerWithActiveId.toString());
    expect(JSON.stringify(data)).not.toMatch(/@example\.test|"sdt"|"phone"|"email"/i);
  });

  test("learners_without_class.count bằng số học viên không lớp của cả DB: tính học viên withdrawn, bỏ pending và active", async () => {
    const fixture = await learnersWithoutClassInDb();
    expect(fixture).toMatchObject({ withdrawn: true, pending: false, active: false });

    // Bộ đếm phủ cả DB, và suite khác chạy song song tạo/xoá học viên. Chỉ so khi số đếm độc lập
    // ngay trước và ngay sau lời gọi API bằng nhau — DB đứng yên trong cửa sổ đó.
    const attempts: Array<{ before: number; api: number; after: number }> = [];
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const before = (await learnersWithoutClassInDb()).count;
      const learners = (await call(tokens.admin)).json.data.attention.learners_without_class;
      const after = (await learnersWithoutClassInDb()).count;
      attempts.push({ before, api: learners.count, after });
      if (before === after && learners.count === before) {
        // `count` và `sample` là hai truy vấn riêng trong API; suite song song chèn/xoá học viên giữa hai
        // truy vấn thì độ dài mẫu lệch `min(count, 20)`. Cửa sổ yên chỉ bảo đảm `count`, nên mẫu chỉ so theo
        // cận không lệch được: không quá 20, không rỗng (học viên withdrawn của fixture luôn thuộc tập này), không trùng.
        const sampleIds = learners.sample.map((row) => row.user_id);
        expect(sampleIds.length).toBeLessThanOrEqual(20);
        expect(sampleIds.length).toBeGreaterThanOrEqual(1);
        expect(new Set(sampleIds).size).toBe(sampleIds.length);
        return;
      }
      await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error(`learners_without_class.count không khớp số đếm độc lập ở cửa sổ yên nào: ${JSON.stringify(attempts)}`);
  });

  test("document attention ignores pending, global and another course while accepting matching ingested scope", async () => {
    const rows = (await call(tokens.admin)).json.data.attention.cohorts_without_documents;
    const cohortIds = rows.map((row) => row.cohort_id);
    expect(cohortIds).toEqual(expect.arrayContaining([pendingDocumentCohortId.toString(), globalDocumentCohortId.toString(), otherCourseDocumentCohortId.toString()]));
    expect(cohortIds).not.toContain(courseDocumentCohortId.toString());
    expect(cohortIds).not.toContain(cohortDocumentCohortId.toString());
  });

  test("recent_attendance: buổi 7 ngày qua của lớp đang chạy, đếm present+late, sĩ số theo active_enrollments", async () => {
    const data = (await call(tokens.admin)).json.data;
    const rows = data.recent_attendance;
    const rowIds = rows.map((row) => row.session_id);
    const attended = rows.find((row) => row.session_id === attendedPastId.toString());
    expect(attended).toMatchObject({
      cohort_id: attendanceCohortId.toString(), cohort_code: expect.stringContaining("OV-attendance-"),
      lesson_title: "Lesson attendance-3-days-ago", attended_count: 3, enrolled_count: 4,
    });
    expect(attended?.enrolled_count).toBe(data.running_cohorts.find((row) => row.id === attendanceCohortId.toString())?.active_enrollments);
    expect(rows.find((row) => row.session_id === noCheckinPastId.toString())).toMatchObject({ attended_count: 0, enrolled_count: 4 });
    for (const id of [beyondWeekPastId, attendanceTomorrowId, cancelledPastId, completedPastId, upcomingSoonId]) {
      expect(rowIds).not.toContain(id.toString());
    }
    expect(rows.length).toBeLessThanOrEqual(10);
    expect(rows.map((row) => row.session_date)).toEqual([...rows.map((row) => row.session_date)].sort().reverse());
    for (const row of rows) expect(new Date(row.session_date).getTime()).toBeLessThanOrEqual(Date.now());
  });

  test("lớp enrollment_open, upcoming và in_progress hiện ở lớp đang mở, buổi tới, thiếu địa điểm, thiếu hạn, thiếu tài liệu", async () => {
    const data = (await call(tokens.admin)).json.data;
    for (const status of ["enrollment_open", "upcoming", "in_progress"] as const) {
      const { cohortId, futureId } = lifecycle[status];
      const label = `lớp ${status}`;
      expect({ label, found: data.running_cohorts.find((row) => row.id === cohortId.toString())?.active_enrollments }).toEqual({ label, found: 2 });
      expect({ label, found: data.upcoming_sessions.some((row) => row.id === futureId.toString()) }).toEqual({ label, found: true });
      expect({ label, found: data.attention.sessions_missing_venue.some((row) => row.session_id === futureId.toString()) }).toEqual({ label, found: true });
      expect({ label, found: data.attention.open_sessions_without_deadline.some((row) => row.session_id === futureId.toString()) }).toEqual({ label, found: true });
      expect({ label, found: data.attention.cohorts_without_documents.some((row) => row.cohort_id === cohortId.toString()) }).toEqual({ label, found: true });
    }
  });

  test("lớp enrollment_open, upcoming và in_progress có buổi 7 ngày qua hiện ở điểm danh, sĩ số = active enrollments", async () => {
    const data = (await call(tokens.admin)).json.data;
    for (const status of ["enrollment_open", "upcoming", "in_progress"] as const) {
      const { cohortId, pastId } = lifecycle[status];
      const label = `lớp ${status}`;
      expect({ label, found: data.recent_attendance.find((row) => row.session_id === pastId.toString()) }).toEqual({
        label, found: expect.objectContaining({ cohort_id: cohortId.toString(), attended_count: 1, enrolled_count: 2 }),
      });
    }
  });

  test("lớp draft và archived cùng dạng không hiện ở lát nào", async () => {
    const data = (await call(tokens.admin)).json.data;
    for (const status of ["draft", "archived"] as const) {
      const { cohortId, futureId, pastId } = lifecycle[status];
      const label = `lớp ${status}`;
      expect({ label, found: data.running_cohorts.some((row) => row.id === cohortId.toString()) }).toEqual({ label, found: false });
      expect({ label, found: data.upcoming_sessions.some((row) => row.id === futureId.toString()) }).toEqual({ label, found: false });
      expect({ label, found: data.recent_attendance.some((row) => row.session_id === pastId.toString()) }).toEqual({ label, found: false });
      expect({ label, found: data.attention.sessions_missing_venue.some((row) => row.session_id === futureId.toString()) }).toEqual({ label, found: false });
      expect({ label, found: data.attention.open_sessions_without_deadline.some((row) => row.session_id === futureId.toString()) }).toEqual({ label, found: false });
      expect({ label, found: data.attention.cohorts_without_documents.some((row) => row.cohort_id === cohortId.toString()) }).toEqual({ label, found: false });
    }
  });

  test("overview chạy số truy vấn cố định, không thêm truy vấn theo từng buổi", async () => {
    const prismaService = app.get(PrismaService);
    const spy = jest.spyOn(prismaService, "$queryRaw");
    try {
      const data = (await call(tokens.admin)).json.data;
      expect(data.recent_attendance.length).toBeGreaterThanOrEqual(2);
      expect(spy).toHaveBeenCalledTimes(8);
    } finally {
      spy.mockRestore();
    }
  });
});
