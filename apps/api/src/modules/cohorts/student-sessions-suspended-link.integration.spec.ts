import { PrismaClient } from "@prisma/client";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { MeController } from "../me/me.controller";
import { CohortsRepository } from "./cohorts.repository";
import { CohortsService } from "./cohorts.service";

/**
 * R-03 `GET /v1/me/cohorts/:id/sessions` — `meeting_*` theo trạng thái enrollment. Integration
 * THẬT trên Postgres: `MeController.listCohortSessions` → `CohortsService` → `CohortsRepository`
 * thật, không mock repository. Cổng nằm trong câu SQL của `findStudentSessions`; spec này đo
 * chính câu đó bằng role `hnca_api_user` (cùng role chạy trên prod).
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
    "student-sessions-suspended-link.integration.spec.ts requires DATABASE_URL and TEST_HNCA_API_USER_URL; do not skip this test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);
assertNotProductionDatabase(API_DATABASE_URL);

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

describe("R-03 cohorts/:id/sessions — meeting_* theo enrollment (integration thật trên PostgreSQL)", () => {
  let owner: PrismaClient;
  let apiClient: PrismaClient;
  let controller: MeController;

  let courseId: bigint;
  let versionId: bigint;
  let cohortId: bigint;
  const lessonIds: bigint[] = [];
  const userIds: bigint[] = [];

  let activeId: bigint;
  let completedId: bigint;
  let suspendedId: bigint;

  const URL_RELEASED = "https://zoom.test.local/j/7777777777";
  const URL_NOT_RELEASED = "https://zoom.test.local/j/8888888888";
  const PASSCODE_RELEASED = "pass-released";
  const PASSCODE_NOT_RELEASED = "pass-not-released";
  const TITLE_RELEASED = "Buổi 1 — tên thật đã mở";
  const TITLE_NOT_RELEASED = "Buổi 2 — tên thật chưa mở";

  const asUser = (userId: bigint): ResolvedWebUser => ({
    userId: userId.toString(),
    authUserId: `auth_${userId}`,
    email: `u${userId}@example.test`,
    roles: ["student"],
  });

  const listFor = async (userId: bigint) => {
    const res = await controller.listCohortSessions(asUser(userId), { id: cohortId }, { limit: 50 });
    const byOrder = (n: number) => {
      const row = res.data.find((d) => d.lesson.order_index === n);
      if (!row) throw new Error(`session with lesson order ${n} missing from result`);
      return row;
    };
    return { released: byOrder(1), notReleased: byOrder(2), count: res.data.length };
  };

  beforeAll(async () => {
    owner = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    apiClient = new PrismaClient({ datasources: { db: { url: API_DATABASE_URL } } });
    const repo = new CohortsRepository(apiClient as never);
    const cohortsService = new CohortsService(apiClient as never, repo, {} as never, {} as never);
    controller = new MeController(
      {} as never,
      {} as never,
      cohortsService,
      {} as never,
      {} as never,
      {} as never,
    );

    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const now = Date.now();

    const course = await owner.course.create({ data: { slug: `slink-course-${suffix}`, title: "Suspended link" } });
    courseId = course.id;
    const version = await owner.curriculumVersion.create({
      data: { courseId, versionCode: `slink-v1-${suffix}`, title: "V1" },
    });
    versionId = version.id;

    const mkLesson = async (orderIndex: number, title: string) => {
      const lesson = await owner.lesson.create({ data: { curriculumVersionId: versionId, orderIndex, title } });
      lessonIds.push(lesson.id);
      return lesson.id;
    };
    const lessonReleased = await mkLesson(1, TITLE_RELEASED);
    const lessonNotReleased = await mkLesson(2, TITLE_NOT_RELEASED);

    const cohort = await owner.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `SLINK-${suffix}`,
        title: "Suspended link",
        startDate: new Date(),
      },
    });
    cohortId = cohort.id;

    const mkUser = async (label: string) => {
      const user = await owner.nguoiDung.create({
        data: { email: `slink-${label}-${suffix}@example.test`, hoTen: label, roles: { create: { role: "student" } } },
      });
      userIds.push(user.id);
      return user.id;
    };
    activeId = await mkUser("active");
    completedId = await mkUser("completed");
    suspendedId = await mkUser("suspended");
    const activatedAt = new Date(now - 30 * DAY);
    await owner.enrollment.create({ data: { userId: activeId, cohortId, status: "active", activatedAt } });
    await owner.enrollment.create({
      data: { userId: completedId, cohortId, status: "completed", activatedAt, completedAt: new Date() },
    });
    await owner.enrollment.create({ data: { userId: suspendedId, cohortId, status: "suspended", activatedAt } });

    const mkSession = (lessonId: bigint, offsetHours: number, data: Record<string, unknown>) =>
      owner.cohortSession.create({
        data: {
          cohortId,
          lessonId,
          sessionDate: new Date(now + offsetHours * HOUR),
          durationMinutes: 120,
          calendarEventUid: `slink-${suffix}-${lessonId}@hnca.test`,
          releasePolicy: "scheduled",
          assignmentDeadline: new Date(now + 7 * DAY),
          ...data,
        } as never,
      });
    await mkSession(lessonReleased, 24, {
      releasedAt: new Date(now - HOUR),
      meetingProvider: "zoom",
      meetingUrl: URL_RELEASED,
      meetingPasscode: PASSCODE_RELEASED,
    });
    await mkSession(lessonNotReleased, 48, {
      releasedAt: null,
      meetingProvider: "zoom",
      meetingUrl: URL_NOT_RELEASED,
      meetingPasscode: PASSCODE_NOT_RELEASED,
    });
    // location_* chưa có trong Prisma model — đặt bằng SQL thô (cùng cách cohort-session-location).
    await owner.$executeRaw`
      UPDATE lop_hoc.cohort_sessions SET location_name = 'Văn phòng HNCA' WHERE cohort_id = ${cohortId}
    `;
  }, 60_000);

  afterAll(async () => {
    await owner.cohortSession.deleteMany({ where: { cohortId } });
    await owner.enrollment.deleteMany({ where: { userId: { in: userIds } } });
    await owner.cohort.deleteMany({ where: { id: cohortId } });
    await owner.lesson.deleteMany({ where: { id: { in: lessonIds } } });
    await owner.curriculumVersion.deleteMany({ where: { id: versionId } });
    await owner.course.deleteMany({ where: { id: courseId } });
    await owner.userRole.deleteMany({ where: { userId: { in: userIds } } });
    await owner.nguoiDung.deleteMany({ where: { id: { in: userIds } } });
    await apiClient.$disconnect();
    await owner.$disconnect();
  });

  test("1. suspended + buổi đã release: meeting_* null; tên bài thật, is_released true, lịch/deadline/địa điểm vẫn trả", async () => {
    const { released, count } = await listFor(suspendedId);
    expect(count).toBe(2);
    expect(released.is_released).toBe(true);
    expect(released.lesson.title).toBe(TITLE_RELEASED);
    expect(released.meeting_url).toBeNull();
    expect(released.meeting_passcode).toBeNull();
    expect(released.meeting_provider).toBeNull();
    expect(released.assignment_deadline).not.toBeNull();
    expect(released.location?.name).toBe("Văn phòng HNCA");
  });

  test("2. active + cùng buổi đã release: có link, passcode, provider", async () => {
    const { released } = await listFor(activeId);
    expect(released.is_released).toBe(true);
    expect(released.lesson.title).toBe(TITLE_RELEASED);
    expect(released.meeting_url).toBe(URL_RELEASED);
    expect(released.meeting_passcode).toBe(PASSCODE_RELEASED);
    expect(released.meeting_provider).toBe("zoom");
  });

  test("3. suspended + buổi chưa release: meeting_* null, tên 'Buổi N', is_released false", async () => {
    const { notReleased } = await listFor(suspendedId);
    expect(notReleased.is_released).toBe(false);
    expect(notReleased.lesson.title).toBe("Buổi 2");
    expect(notReleased.meeting_url).toBeNull();
    expect(notReleased.meeting_passcode).toBeNull();
    expect(notReleased.meeting_provider).toBeNull();
  });

  test("4. completed + buổi đã release: có link, passcode, provider", async () => {
    const { released } = await listFor(completedId);
    expect(released.meeting_url).toBe(URL_RELEASED);
    expect(released.meeting_passcode).toBe(PASSCODE_RELEASED);
    expect(released.meeting_provider).toBe("zoom");
  });

  test("5. active + buổi chưa release: vẫn không link (cổng release giữ nguyên)", async () => {
    const { notReleased } = await listFor(activeId);
    expect(notReleased.is_released).toBe(false);
    expect(notReleased.meeting_url).toBeNull();
    expect(notReleased.meeting_passcode).toBeNull();
    expect(notReleased.meeting_provider).toBeNull();
  });

  test("6. không chuỗi link/passcode nào của buổi chưa mở lọt vào response của bất kỳ enrollment nào", async () => {
    for (const id of [activeId, completedId, suspendedId]) {
      const res = await controller.listCohortSessions(asUser(id), { id: cohortId }, { limit: 50 });
      const json = JSON.stringify(res);
      expect(json).not.toContain(URL_NOT_RELEASED);
      expect(json).not.toContain(PASSCODE_NOT_RELEASED);
    }
    const res = await controller.listCohortSessions(asUser(suspendedId), { id: cohortId }, { limit: 50 });
    expect(JSON.stringify(res)).not.toContain(URL_RELEASED);
    expect(JSON.stringify(res)).not.toContain(PASSCODE_RELEASED);
  });
});
