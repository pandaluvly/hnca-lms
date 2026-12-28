import { PrismaClient } from "@prisma/client";
import { CohortsRepository } from "./cohorts.repository";

/**
 * D15 (DR §7, `.dely-dispatch/prompt-C-T3.md`, Plan C task 3) — hạn mềm theo nhịp cho lớp tự học,
 * phía R-40 (`GET /v1/me/cohort-sessions/:id`, field `assignment_deadline`/`assignment.deadline`).
 * Cùng `EFFECTIVE_ASSIGNMENT_DEADLINE_SQL` được R-05 (`SubmissionsRepository.findOpenAssignmentsForUser`)
 * và luồng nộp bài (`findActiveEnrollmentForAssignment`) dùng — hai route đó có test riêng ở
 * `apps/api/src/modules/submissions/self-paced-deadline.integration.spec.ts`.
 *
 * Integration test THẬT trên Postgres (không mock DB) — cùng pattern
 * `cohort-session-detail.integration.spec.ts`: gọi THẲNG `CohortsRepository.findStudentSessionDetail`
 * (bỏ qua tầng Service/ký presigned URL, không liên quan tới điều đang kiểm ở đây).
 *
 * `cohorts.delivery_mode`/`self_paced_pace_days` CHƯA có trong `schema.prisma` (migration 016,
 * task 1 — cùng tiền lệ `recording_set_at` của task 2: cột mới chỉ đọc/ghi bằng `$queryRaw`/
 * `$executeRaw`, không thêm field Prisma nào cho tới khi có code path THẬT cần ORM access) — set
 * bằng `$executeRaw` sau khi `prisma.cohort.create` (DEFAULT `delivery_mode='live'`).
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
    "self-paced-deadline.integration.spec.ts (cohorts) requires DATABASE_URL; do not skip this test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);

const DAY_MS = 24 * 60 * 60 * 1000;

describe("D15 — hạn mềm theo nhịp cho lớp tự học, R-40 assignment_deadline (integration thật trên PostgreSQL)", () => {
  let prisma: PrismaClient;
  let cohortsRepo: CohortsRepository;

  let courseId: bigint;
  let versionId: bigint;
  let lessonId: bigint; // orderIndex = 2 — MỘT lesson dùng chung cho cả ba cohort dưới đây.

  let cohortPacedId: bigint; // self_paced, pace_days = 3
  let cohortNoPaceId: bigint; // self_paced, pace_days = NULL — không hạn
  let cohortLiveId: bigint; // delivery_mode mặc định 'live' — hạn KHÔNG đổi

  let studentXId: bigint; // cohortPaced, activated LÂU rồi -> hạn đã QUA
  let studentYId: bigint; // cohortPaced, activated MỚI đây -> hạn CHƯA tới — khác studentX
  let studentZId: bigint; // cohortNoPace
  let studentWId: bigint; // cohortLive

  let sessionPacedId: bigint;
  let sessionNoPaceId: bigint;
  let sessionLiveId: bigint;

  let activatedXAt: Date;
  let activatedYAt: Date;
  const LIVE_RAW_DEADLINE = new Date(Date.now() - 5 * DAY_MS); // hạn "cũ" của lớp live — cột thô

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    cohortsRepo = new CohortsRepository(prisma as never);

    const fixedNow = Date.now();
    activatedXAt = new Date(fixedNow - 10 * DAY_MS); // kích hoạt 10 ngày trước
    activatedYAt = new Date(fixedNow - 1 * DAY_MS); // kích hoạt 1 ngày trước — LỆCH với X

    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const course = await prisma.course.create({
      data: { slug: `c-t3-course-${suffix}`, title: "C-T3 self-paced deadline" },
    });
    courseId = course.id;

    const version = await prisma.curriculumVersion.create({
      data: { courseId, versionCode: `v1-${suffix}`, title: "V1" },
    });
    versionId = version.id;

    // order_index = 2 (KHÔNG phải 1) — nhân tử *k* phải THẬT SỰ tham gia công thức, không phải
    // trùng ngẫu nhiên với "hạn = activated_at + pace_days" (k=1).
    const lesson = await prisma.lesson.create({
      data: { curriculumVersionId: versionId, orderIndex: 2, title: "Buổi 2 (order_index=2)" },
    });
    lessonId = lesson.id;

    const cohortPaced = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `C-T3-PACED-${suffix}`,
        title: "Cohort self_paced, pace=3",
        startDate: new Date(),
      },
    });
    cohortPacedId = cohortPaced.id;
    const cohortNoPace = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `C-T3-NOPACE-${suffix}`,
        title: "Cohort self_paced, pace=NULL",
        startDate: new Date(),
      },
    });
    cohortNoPaceId = cohortNoPace.id;
    const cohortLive = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `C-T3-LIVE-${suffix}`,
        title: "Cohort live (mặc định) — hạn không đổi",
        startDate: new Date(),
      },
    });
    cohortLiveId = cohortLive.id;

    // `delivery_mode`/`self_paced_pace_days` chưa có trong schema.prisma (xem docstring đầu file)
    // — set bằng $executeRaw, ĐỦ điều kiện CHECK migration 016 (`chk_cohort_pace_only_self_paced`,
    // `chk_cohort_pace_days_positive`).
    await prisma.$executeRaw`
      UPDATE lop_hoc.cohorts SET delivery_mode = 'self_paced', self_paced_pace_days = 3
      WHERE id = ${cohortPacedId}
    `;
    await prisma.$executeRaw`
      UPDATE lop_hoc.cohorts SET delivery_mode = 'self_paced', self_paced_pace_days = NULL
      WHERE id = ${cohortNoPaceId}
    `;
    // cohortLive giữ nguyên DEFAULT ('live', pace NULL) — không cần UPDATE gì.

    const studentX = await prisma.nguoiDung.create({
      data: {
        email: `c-t3-student-x-${suffix}@example.test`,
        hoTen: "Student X (paced, activated lâu)",
        roles: { create: { role: "student" } },
      },
    });
    studentXId = studentX.id;
    const studentY = await prisma.nguoiDung.create({
      data: {
        email: `c-t3-student-y-${suffix}@example.test`,
        hoTen: "Student Y (paced, activated mới)",
        roles: { create: { role: "student" } },
      },
    });
    studentYId = studentY.id;
    const studentZ = await prisma.nguoiDung.create({
      data: {
        email: `c-t3-student-z-${suffix}@example.test`,
        hoTen: "Student Z (no-pace)",
        roles: { create: { role: "student" } },
      },
    });
    studentZId = studentZ.id;
    const studentW = await prisma.nguoiDung.create({
      data: {
        email: `c-t3-student-w-${suffix}@example.test`,
        hoTen: "Student W (live)",
        roles: { create: { role: "student" } },
      },
    });
    studentWId = studentW.id;

    await prisma.enrollment.create({
      data: { userId: studentXId, cohortId: cohortPacedId, status: "active", activatedAt: activatedXAt },
    });
    await prisma.enrollment.create({
      data: { userId: studentYId, cohortId: cohortPacedId, status: "active", activatedAt: activatedYAt },
    });
    await prisma.enrollment.create({
      data: {
        userId: studentZId,
        cohortId: cohortNoPaceId,
        status: "active",
        activatedAt: new Date(fixedNow - 100 * DAY_MS),
      },
    });
    await prisma.enrollment.create({
      data: { userId: studentWId, cohortId: cohortLiveId, status: "active", activatedAt: new Date() },
    });

    const pastReleasedAt = new Date(fixedNow - DAY_MS);

    const sessionPaced = await prisma.cohortSession.create({
      data: {
        cohortId: cohortPacedId,
        lessonId,
        sessionDate: new Date(),
        durationMinutes: 60,
        releasePolicy: "manual_open",
        releasedAt: pastReleasedAt,
        calendarEventUid: `c-t3-${suffix}-paced@hnca.test`,
      },
    });
    sessionPacedId = sessionPaced.id;
    const sessionNoPace = await prisma.cohortSession.create({
      data: {
        cohortId: cohortNoPaceId,
        lessonId,
        sessionDate: new Date(),
        durationMinutes: 60,
        releasePolicy: "manual_open",
        releasedAt: pastReleasedAt,
        calendarEventUid: `c-t3-${suffix}-nopace@hnca.test`,
      },
    });
    sessionNoPaceId = sessionNoPace.id;
    const sessionLive = await prisma.cohortSession.create({
      data: {
        cohortId: cohortLiveId,
        lessonId,
        // Buổi trước hạn thô (CHECK 051: hạn nộp không trước giờ buổi).
        sessionDate: new Date(LIVE_RAW_DEADLINE.getTime() - DAY_MS),
        durationMinutes: 60,
        releasePolicy: "scheduled",
        releasedAt: pastReleasedAt,
        assignmentDeadline: LIVE_RAW_DEADLINE,
        calendarEventUid: `c-t3-${suffix}-live@hnca.test`,
      },
    });
    sessionLiveId = sessionLive.id;
  }, 60_000);

  afterAll(async () => {
    await prisma.cohortSession.deleteMany({
      where: { cohortId: { in: [cohortPacedId, cohortNoPaceId, cohortLiveId] } },
    });
    await prisma.enrollment.deleteMany({
      where: { userId: { in: [studentXId, studentYId, studentZId, studentWId] } },
    });
    await prisma.cohort.deleteMany({
      where: { id: { in: [cohortPacedId, cohortNoPaceId, cohortLiveId] } },
    });
    await prisma.lesson.deleteMany({ where: { id: lessonId } });
    await prisma.curriculumVersion.deleteMany({ where: { id: versionId } });
    await prisma.course.deleteMany({ where: { id: courseId } });
    await prisma.userRole.deleteMany({
      where: { userId: { in: [studentXId, studentYId, studentZId, studentWId] } },
    });
    await prisma.nguoiDung.deleteMany({
      where: { id: { in: [studentXId, studentYId, studentZId, studentWId] } },
    });
    await prisma.$disconnect();
  });

  test("hai học viên CÙNG lớp tự học, kích hoạt LỆCH ngày -> assignment_deadline khác nhau, đúng công thức activated_at + order_index * pace_days", async () => {
    const rowX = await cohortsRepo.findStudentSessionDetail(studentXId, sessionPacedId);
    const rowY = await cohortsRepo.findStudentSessionDetail(studentYId, sessionPacedId);
    expect(rowX).not.toBeNull();
    expect(rowY).not.toBeNull();

    const expectedX = new Date(activatedXAt.getTime() + 2 * 3 * DAY_MS); // order_index=2, pace=3
    const expectedY = new Date(activatedYAt.getTime() + 2 * 3 * DAY_MS);

    expect(rowX!.assignmentDeadline?.getTime()).toBe(expectedX.getTime());
    expect(rowY!.assignmentDeadline?.getTime()).toBe(expectedY.getTime());
    // Sanity — hai hạn PHẢI khác nhau (mốc kích hoạt lệch nhau 9 ngày).
    expect(rowX!.assignmentDeadline?.getTime()).not.toBe(rowY!.assignmentDeadline?.getTime());
  });

  test("lớp tự học pace=NULL -> assignment_deadline luôn null (không hạn), bất kể kích hoạt bao lâu rồi", async () => {
    const row = await cohortsRepo.findStudentSessionDetail(studentZId, sessionNoPaceId);
    expect(row).not.toBeNull();
    expect(row!.assignmentDeadline).toBeNull();
  });

  test("lớp live -> assignment_deadline ĐÚNG cột assignment_deadline thô (cs.assignment_deadline), không đổi theo công thức nhịp", async () => {
    const row = await cohortsRepo.findStudentSessionDetail(studentWId, sessionLiveId);
    expect(row).not.toBeNull();
    expect(row!.assignmentDeadline?.getTime()).toBe(LIVE_RAW_DEADLINE.getTime());
  });
});
