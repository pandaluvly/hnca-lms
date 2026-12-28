import { PrismaClient } from "@prisma/client";
import { AuditWriterService } from "../audit/audit-writer.service";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { CohortsRepository } from "./cohorts.repository";
import { CohortsService } from "./cohorts.service";

/**
 * `GET /v1/staff/cohorts/:id/sessions` (R-39) — `location` (remediation F-INT-REM2, DR-web-hoc-vien-v1
 * §7 D16, PLAN-web-hoc-vien-F-offline Task 5, `.dely-dispatch/prompt-F-INT-REM2.md`).
 *
 * Trước bản này R-39 KHÔNG trả `location`, nên `SessionLocationForm` phía staff LUÔN rỗng dù buổi đã
 * có địa điểm (D16 nói staff cần thấy để SỬA — đọc thẳng ô nhập rỗng thì không sửa được gì, chỉ ghi
 * đè). Test dưới đây đo Ở TẦNG SERVICE (giống `cohort-session-location.integration.spec.ts` đo R-03/
 * R-40): buổi CÓ location trả đúng ba field; buổi KHÔNG có trả `null`; staff KHÔNG được gán KHÔNG
 * thấy buổi (nên cũng không thấy location của nó) — cùng predicate P-STAFF đã có sẵn của R-39, test
 * này chỉ xác nhận field MỚI không vô tình đi vòng qua predicate đó.
 *
 * Integration test THẬT trên Postgres (không mock DB), cùng pattern `cohort-session-location.integration.spec.ts`.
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
    "staff-sessions-location.integration.spec.ts requires DATABASE_URL; do not skip this test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);

describe("GET /v1/staff/cohorts/:id/sessions (R-39) — location (remediation F-INT-REM2) — integration thật trên PostgreSQL", () => {
  let prisma: PrismaClient;
  let repo: CohortsRepository;
  let service: CohortsService;

  let courseId: bigint;
  let versionId: bigint;
  let cohortId: bigint;
  let adminId: bigint;
  let trainerAssignedId: bigint;
  let trainerUnassignedId: bigint;

  let lessonWithLocationId: bigint;
  let lessonWithoutLocationId: bigint;
  let sessionWithLocationId: bigint; // buổi CÓ location — R-39 phải trả đúng ba field
  let sessionWithoutLocationId: bigint; // buổi KHÔNG có location — R-39 phải trả null

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    repo = new CohortsRepository(prisma as never);
    const audit = new AuditWriterService();
    const outbox = new OutboxWriterService();
    service = new CohortsService(prisma as never, repo, outbox, audit);

    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const now = Date.now();

    const course = await prisma.course.create({
      data: { slug: `f-int-rem2-course-${suffix}`, title: "F-INT-REM2 integration course" },
    });
    courseId = course.id;
    const version = await prisma.curriculumVersion.create({
      data: { courseId, versionCode: `f-int-rem2-${suffix}`, title: "F-INT-REM2 version" },
    });
    versionId = version.id;
    const cohort = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `FIR2-${suffix}`,
        title: "F-INT-REM2 cohort",
        startDate: new Date(),
      },
    });
    cohortId = cohort.id;

    const admin = await prisma.nguoiDung.create({
      data: { email: `f-int-rem2-admin-${suffix}@example.test`, hoTen: "F-INT-REM2 Admin" },
    });
    adminId = admin.id;
    const trainerAssigned = await prisma.nguoiDung.create({
      data: { email: `f-int-rem2-trainer-assigned-${suffix}@example.test`, hoTen: "F-INT-REM2 Trainer Assigned" },
    });
    trainerAssignedId = trainerAssigned.id;
    const trainerUnassigned = await prisma.nguoiDung.create({
      data: { email: `f-int-rem2-trainer-unassigned-${suffix}@example.test`, hoTen: "F-INT-REM2 Trainer Unassigned" },
    });
    trainerUnassignedId = trainerUnassigned.id;

    await prisma.trainerAssignment.create({
      data: { trainerId: trainerAssignedId, cohortId, role: "lead_trainer" },
    });
    // trainerUnassignedId CỐ Ý không có row trainer_assignments nào — P-STAFF phải chặn buổi này
    // khỏi tầm nhìn của họ hoàn toàn (nên location cũng không thể rò theo).

    const lessonWithLocation = await prisma.lesson.create({
      data: { curriculumVersionId: versionId, orderIndex: 1, title: "F-INT-REM2 buổi CÓ địa điểm" },
    });
    lessonWithLocationId = lessonWithLocation.id;
    const lessonWithoutLocation = await prisma.lesson.create({
      data: { curriculumVersionId: versionId, orderIndex: 2, title: "F-INT-REM2 buổi KHÔNG địa điểm" },
    });
    lessonWithoutLocationId = lessonWithoutLocation.id;

    const sessionWithLocation = await prisma.cohortSession.create({
      data: {
        cohortId,
        lessonId: lessonWithLocationId,
        sessionDate: new Date(now + 2 * 60 * 60 * 1000),
        durationMinutes: 60,
        calendarEventUid: `f-int-rem2-${suffix}-with-location@hnca.test`,
      },
    });
    sessionWithLocationId = sessionWithLocation.id;
    await prisma.$executeRaw`
      UPDATE lop_hoc.cohort_sessions
      SET location_name = 'Văn phòng HNCA Q1', location_address = '12 Nguyễn Huệ, Q1, TP.HCM',
          location_map_url = 'https://maps.example.test/hnca-q1'
      WHERE id = ${sessionWithLocationId}
    `;

    const sessionWithoutLocation = await prisma.cohortSession.create({
      data: {
        cohortId,
        lessonId: lessonWithoutLocationId,
        sessionDate: new Date(now + 3 * 60 * 60 * 1000),
        durationMinutes: 60,
        calendarEventUid: `f-int-rem2-${suffix}-without-location@hnca.test`,
      },
    });
    sessionWithoutLocationId = sessionWithoutLocation.id;
    // KHÔNG set location_* — cột giữ NULL mặc định (buổi thuần online).
  }, 60_000);

  afterAll(async () => {
    const allSessionIds = [sessionWithLocationId, sessionWithoutLocationId];
    const allLessonIds = [lessonWithLocationId, lessonWithoutLocationId];
    const allUserIds = [adminId, trainerAssignedId, trainerUnassignedId];

    await prisma.cohortSession.deleteMany({ where: { id: { in: allSessionIds } } }).catch(() => undefined);
    await prisma.trainerAssignment.deleteMany({ where: { cohortId } }).catch(() => undefined);
    await prisma.cohort.deleteMany({ where: { id: cohortId } }).catch(() => undefined);
    await prisma.lesson.deleteMany({ where: { id: { in: allLessonIds } } }).catch(() => undefined);
    await prisma.curriculumVersion.deleteMany({ where: { id: versionId } }).catch(() => undefined);
    await prisma.course.deleteMany({ where: { id: courseId } }).catch(() => undefined);
    await prisma.nguoiDung.deleteMany({ where: { id: { in: allUserIds } } }).catch(() => undefined);
    await prisma.$disconnect();
  });

  test("admin bypass: buổi CÓ location -> R-39 trả đúng {name,address,map_url}; buổi KHÔNG có -> null", async () => {
    const { rows } = await service.listStaffCohortSessions(adminId, true, cohortId, 50, null);

    const withLocation = rows.find((r) => r.id === Number(sessionWithLocationId));
    expect(withLocation).toBeDefined();
    expect(withLocation?.location).toEqual({
      name: "Văn phòng HNCA Q1",
      address: "12 Nguyễn Huệ, Q1, TP.HCM",
      map_url: "https://maps.example.test/hnca-q1",
    });

    const withoutLocation = rows.find((r) => r.id === Number(sessionWithoutLocationId));
    expect(withoutLocation).toBeDefined();
    expect(withoutLocation?.location).toBeNull();
  });

  test("trainer ĐÃ được gán cũng thấy đúng location (không riêng admin bypass)", async () => {
    const { rows } = await service.listStaffCohortSessions(trainerAssignedId, false, cohortId, 50, null);

    const withLocation = rows.find((r) => r.id === Number(sessionWithLocationId));
    expect(withLocation?.location).toEqual({
      name: "Văn phòng HNCA Q1",
      address: "12 Nguyễn Huệ, Q1, TP.HCM",
      map_url: "https://maps.example.test/hnca-q1",
    });
  });

  test("trainer KHÔNG được gán -> không thấy buổi nào của lớp (nên cũng không thấy location) — P-STAFF của R-39 vẫn chặn field MỚI", async () => {
    const rows = await repo.findStaffCohortSessions(trainerUnassignedId, false, cohortId, 50, null);
    expect(rows).toHaveLength(0);
  });

  test("MUTATION CHECK: đọc location_* trực tiếp KHÔNG qua P-STAFF vẫn thấy được giá trị thật — chứng minh dữ liệu có tồn tại, không phải fixture rỗng khiến test trên 'xanh giả'", async () => {
    const raw = await prisma.$queryRaw<Array<{ location_name: string | null }>>`
      SELECT location_name FROM lop_hoc.cohort_sessions WHERE id = ${sessionWithLocationId}
    `;
    expect(raw[0]?.location_name).toBe("Văn phòng HNCA Q1");
  });
});
