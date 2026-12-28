import { PrismaClient } from "@prisma/client";
import { EnrollmentRepository } from "./enrollment.repository";

/**
 * D15 (DR §7 D15) + Control addition ghi trong `.dely-dispatch/prompt-C-T6.md`: DR nói
 * "`delivery_mode` đi kèm cohort ở R-02" nhưng không task nào trước đó (T1-T5) implement —
 * task 6 đóng khoảng trống này. `GET /v1/me/enrollments` (R-02, `EnrollmentRepository.findMyEnrollments`)
 * phải trả `cohort.delivery_mode` đọc từ `lop_hoc.cohorts.delivery_mode` (migration 016, task 1).
 *
 * Integration test THẬT trên Postgres (không mock DB) — cùng pattern
 * `cohorts/self-paced-deadline.integration.spec.ts`: gọi THẲNG repository, bỏ qua tầng
 * Service/Controller (đã có unit test riêng cho phần map DTO ở `me.controller.spec.ts`).
 *
 * `delivery_mode` chưa có trong `schema.prisma` (cùng tiền lệ D13 `recording_set_at`, D15
 * `self_paced_pace_days` — task 1/2/3 đều KHÔNG thêm field Prisma cho cột mới của 016) —
 * `findMyEnrollments` tự đọc bằng `$queryRaw`, nên set fixture bằng `$executeRaw` sau khi
 * `prisma.cohort.create` (DEFAULT `delivery_mode='live'`).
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
    "enrollment-delivery-mode.integration.spec.ts requires DATABASE_URL; do not skip this test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);

describe("R-02 GET /v1/me/enrollments — cohort.delivery_mode (integration thật trên PostgreSQL)", () => {
  let prisma: PrismaClient;
  let enrollmentRepo: EnrollmentRepository;

  let courseId: bigint;
  let versionId: bigint;

  let cohortLiveId: bigint; // KHÔNG update delivery_mode — giữ DEFAULT 'live'
  let cohortSelfPacedId: bigint;

  let studentLiveId: bigint;
  let studentSelfPacedId: bigint;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    enrollmentRepo = new EnrollmentRepository(prisma as never);

    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const course = await prisma.course.create({
      data: { slug: `c-t6-course-${suffix}`, title: "C-T6 delivery_mode" },
    });
    courseId = course.id;

    const version = await prisma.curriculumVersion.create({
      data: { courseId, versionCode: `v1-${suffix}`, title: "V1" },
    });
    versionId = version.id;

    const cohortLive = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `C-T6-LIVE-${suffix}`,
        title: "Cohort live (mặc định, R-02 phải trả 'live')",
        startDate: new Date(),
      },
    });
    cohortLiveId = cohortLive.id;

    const cohortSelfPaced = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `C-T6-SELFPACED-${suffix}`,
        title: "Cohort self_paced (R-02 phải trả 'self_paced')",
        startDate: new Date(),
      },
    });
    cohortSelfPacedId = cohortSelfPaced.id;

    // `delivery_mode` chưa có trong schema.prisma (xem docstring đầu file) — set bằng
    // $executeRaw, đủ điều kiện CHECK migration 016 (chk_cohort_pace_only_self_paced không
    // vướng vì không set self_paced_pace_days).
    await prisma.$executeRaw`
      UPDATE lop_hoc.cohorts SET delivery_mode = 'self_paced' WHERE id = ${cohortSelfPacedId}
    `;

    const studentLive = await prisma.nguoiDung.create({
      data: {
        email: `c-t6-student-live-${suffix}@example.test`,
        hoTen: "Student (cohort live)",
        roles: { create: { role: "student" } },
      },
    });
    studentLiveId = studentLive.id;
    const studentSelfPaced = await prisma.nguoiDung.create({
      data: {
        email: `c-t6-student-selfpaced-${suffix}@example.test`,
        hoTen: "Student (cohort self_paced)",
        roles: { create: { role: "student" } },
      },
    });
    studentSelfPacedId = studentSelfPaced.id;

    await prisma.enrollment.create({
      data: { userId: studentLiveId, cohortId: cohortLiveId, status: "active", activatedAt: new Date() },
    });
    await prisma.enrollment.create({
      data: {
        userId: studentSelfPacedId,
        cohortId: cohortSelfPacedId,
        status: "active",
        activatedAt: new Date(),
      },
    });
  }, 60_000);

  afterAll(async () => {
    await prisma.enrollment.deleteMany({
      where: { userId: { in: [studentLiveId, studentSelfPacedId] } },
    });
    await prisma.cohort.deleteMany({ where: { id: { in: [cohortLiveId, cohortSelfPacedId] } } });
    await prisma.curriculumVersion.deleteMany({ where: { id: versionId } });
    await prisma.course.deleteMany({ where: { id: courseId } });
    await prisma.userRole.deleteMany({
      where: { userId: { in: [studentLiveId, studentSelfPacedId] } },
    });
    await prisma.nguoiDung.deleteMany({
      where: { id: { in: [studentLiveId, studentSelfPacedId] } },
    });
    await prisma.$disconnect();
  });

  test("cohort self_paced -> cohort.deliveryMode = 'self_paced'", async () => {
    const rows = await enrollmentRepo.findMyEnrollments(studentSelfPacedId, null);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.cohort.id).toBe(cohortSelfPacedId);
    expect(rows[0]?.cohort.deliveryMode).toBe("self_paced");
  });

  test("cohort hiện có (không set delivery_mode) -> cohort.deliveryMode = 'live'", async () => {
    const rows = await enrollmentRepo.findMyEnrollments(studentLiveId, null);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.cohort.id).toBe(cohortLiveId);
    expect(rows[0]?.cohort.deliveryMode).toBe("live");
  });
});
