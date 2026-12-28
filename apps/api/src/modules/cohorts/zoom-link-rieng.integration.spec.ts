import { PrismaClient } from "@prisma/client";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { MeController } from "../me/me.controller";
import { CurriculumRepository } from "../curriculum/curriculum.repository";
import { CurriculumService } from "../curriculum/curriculum.service";
import type { StorageService } from "../storage/storage.service";
import { CohortsRepository } from "./cohorts.repository";
import { CohortsService } from "./cohorts.service";

/**
 * Link vào lớp riêng của Zoom tự động (`cohort_sessions.meeting_url` NULL, link nằm ở
 * `zoom_registrants.join_url` của từng ghi danh). Integration THẬT trên Postgres bằng role
 * `hnca_api_user`: `MeController`/`CohortsService` → `CohortsRepository` thật, không mock repository.
 * Cả ba đường đọc của học viên phải trả `COALESCE(cs.meeting_url, zr.join_url)` theo CHÍNH ghi danh
 * của người gọi, sau đúng các cổng đã có: buổi đã mở, ghi danh không `suspended` (danh sách và buổi sắp tới).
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
    "zoom-link-rieng.integration.spec.ts requires DATABASE_URL and TEST_HNCA_API_USER_URL; do not skip this test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);
assertNotProductionDatabase(API_DATABASE_URL);

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

describe("link Zoom riêng của từng học viên (integration thật trên PostgreSQL)", () => {
  let owner: PrismaClient;
  let apiClient: PrismaClient;
  let controller: MeController;
  let service: CohortsService;

  let courseId: bigint;
  let versionId: bigint;
  const cohortIds: bigint[] = [];
  const lessonIds: bigint[] = [];
  const userIds: bigint[] = [];
  const sessionIds: bigint[] = [];
  const enrollmentIds: bigint[] = [];

  let cohortId: bigint;
  let userA: bigint;
  let userB: bigint;
  let userSuspended: bigint;
  let userPending: bigint;
  let userNone: bigint;
  let userMakeUp: bigint;
  let enrollmentOf: Map<bigint, bigint>;

  // Buổi 1 đã mở, Zoom tự động (meeting_url NULL). Buổi 2 chưa mở. Buổi 3 đã mở, link nhập tay. Buổi 4 đã mở, link nhập tay VÀ registrant.
  let sessionReleased: bigint;
  let sessionNotReleased: bigint;
  let sessionManualWithRegistrant: bigint;
  let sessionMakeUp: bigint;
  let makeUpCohortId: bigint;

  const URL_A = "https://zoom.test.local/w/111?tk=token-A&pwd=pa";
  const URL_B = "https://zoom.test.local/w/111?tk=token-B&pwd=pb";
  const URL_SUSPENDED = "https://zoom.test.local/w/111?tk=token-S&pwd=ps";
  const URL_NOT_RELEASED_A = "https://zoom.test.local/w/222?tk=token-A2&pwd=pa2";
  const URL_MANUAL = "https://zoom.test.local/j/manual-shared";
  const URL_MANUAL_REGISTRANT_A = "https://zoom.test.local/w/444?tk=token-A4&pwd=pa4";
  const URL_MAKEUP_ORIGIN = "https://zoom.test.local/w/555?tk=token-M&pwd=pm";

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
    return { json: JSON.stringify(res), s1: byOrder(1), s2: byOrder(2), s3: byOrder(3), s4: byOrder(4) };
  };

  beforeAll(async () => {
    owner = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    apiClient = new PrismaClient({ datasources: { db: { url: API_DATABASE_URL } } });
    const repo = new CohortsRepository(apiClient as never);
    const curriculumService = new CurriculumService(
      apiClient as never,
      new CurriculumRepository(apiClient as never),
      {} as never,
      {} as never,
      { signDownloadUrl: async () => "https://r2.test.local/signed" } as unknown as StorageService,
    );
    service = new CohortsService(apiClient as never, repo, {} as never, {} as never, undefined, undefined, curriculumService);
    controller = new MeController({} as never, {} as never, service, {} as never, {} as never, {} as never);

    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const now = Date.now();

    const course = await owner.course.create({ data: { slug: `zlr-course-${suffix}`, title: "Zoom link riêng" } });
    courseId = course.id;
    const version = await owner.curriculumVersion.create({
      data: { courseId, versionCode: `zlr-v1-${suffix}`, title: "V1" },
    });
    versionId = version.id;
    const mkLesson = async (orderIndex: number) => {
      const lesson = await owner.lesson.create({ data: { curriculumVersionId: versionId, orderIndex, title: `Bài ${orderIndex}` } });
      lessonIds.push(lesson.id);
      return lesson.id;
    };
    const lessons = [await mkLesson(1), await mkLesson(2), await mkLesson(3), await mkLesson(4), await mkLesson(5)];
    // Học bù: lớp gốc của người học bù dùng lớp RIÊNG (khác `cohortId`), buổi bù thuộc `cohortId`.
    const mkCohort = async (code: string) => {
      const cohort = await owner.cohort.create({
        data: { courseId, curriculumVersionId: versionId, code: `${code}-${suffix}`, title: code, startDate: new Date() },
      });
      cohortIds.push(cohort.id);
      return cohort.id;
    };
    cohortId = await mkCohort("ZLR");
    makeUpCohortId = await mkCohort("ZLR-GOC");

    const mkUser = async (label: string) => {
      const user = await owner.nguoiDung.create({
        data: { email: `zlr-${label}-${suffix}@example.test`, hoTen: label, roles: { create: { role: "student" } } },
      });
      userIds.push(user.id);
      return user.id;
    };
    userA = await mkUser("a");
    userB = await mkUser("b");
    userSuspended = await mkUser("suspended");
    userPending = await mkUser("pending");
    userNone = await mkUser("none");
    userMakeUp = await mkUser("makeup");

    enrollmentOf = new Map();
    const activatedAt = new Date(now - 30 * DAY);
    const enroll = async (userId: bigint, targetCohort: bigint, status = "active") => {
      const enrollment = await owner.enrollment.create({ data: { userId, cohortId: targetCohort, status, activatedAt } });
      enrollmentIds.push(enrollment.id);
      enrollmentOf.set(userId, enrollment.id);
      return enrollment.id;
    };
    await enroll(userA, cohortId);
    await enroll(userB, cohortId);
    await enroll(userSuspended, cohortId, "suspended");
    await enroll(userPending, cohortId);
    await enroll(userNone, cohortId);
    const makeUpOrigin = await enroll(userMakeUp, makeUpCohortId);

    const mkSession = async (targetCohort: bigint, lessonId: bigint, offsetHours: number, data: Record<string, unknown>) => {
      const session = await owner.cohortSession.create({
        data: {
          cohortId: targetCohort,
          lessonId,
          sessionDate: new Date(now + offsetHours * HOUR),
          durationMinutes: 120,
          calendarEventUid: `zlr-${suffix}-${targetCohort}-${lessonId}-${offsetHours}@hnca.test`,
          releasePolicy: "scheduled",
          assignmentDeadline: new Date(now + 7 * DAY),
          ...data,
        } as never,
      });
      sessionIds.push(session.id);
      return session.id;
    };
    const zoomAuto = { meetingProvider: "zoom", meetingId: `zlr-meeting-${suffix}`, meetingUrl: null };
    sessionReleased = await mkSession(cohortId, lessons[0]!, 24, { ...zoomAuto, releasedAt: new Date(now - HOUR) });
    sessionNotReleased = await mkSession(cohortId, lessons[1]!, 48, { ...zoomAuto, releasedAt: null });
    await mkSession(cohortId, lessons[2]!, 72, {
      meetingProvider: "zoom", meetingUrl: URL_MANUAL, releasedAt: new Date(now - HOUR),
    });
    sessionManualWithRegistrant = await mkSession(cohortId, lessons[3]!, 96, {
      meetingProvider: "zoom", meetingUrl: URL_MANUAL, releasedAt: new Date(now - HOUR),
    });
    // Buổi bù ở lớp `cohortId` (bài 5, cùng bài với buổi vắng ở lớp gốc): người học bù vào bằng ghi danh GỐC ở lớp khác nên không có registrant.
    sessionMakeUp = await mkSession(cohortId, lessons[4]!, 30, { ...zoomAuto, releasedAt: new Date(now - HOUR) });
    const missed = await mkSession(makeUpCohortId, lessons[4]!, -48, { status: "completed" });
    await owner.$executeRaw`
      INSERT INTO lop_hoc.hoc_bu (enrollment_id, buoi_goc_id, buoi_bu_id, xep_by)
      VALUES (${makeUpOrigin}, ${missed}, ${sessionMakeUp}, ${userMakeUp})
    `;

    const registrant = (userId: bigint, sessionId: bigint, joinUrl: string | null, status: string) =>
      owner.$executeRaw`
        INSERT INTO lop_hoc.zoom_registrants (cohort_session_id, enrollment_id, registrant_id, join_url, status)
        VALUES (${sessionId}, ${enrollmentOf.get(userId)!}, ${joinUrl === null ? null : `reg-${suffix}-${userId}-${sessionId}`}, ${joinUrl}, ${status})
      `;
    await registrant(userA, sessionReleased, URL_A, "created");
    await registrant(userB, sessionReleased, URL_B, "created");
    await registrant(userSuspended, sessionReleased, URL_SUSPENDED, "created");
    await registrant(userPending, sessionReleased, null, "pending");
    await registrant(userA, sessionNotReleased, URL_NOT_RELEASED_A, "created");
    await registrant(userA, sessionManualWithRegistrant, URL_MANUAL_REGISTRANT_A, "created");
    // Ghi danh gốc của người học bù có registrant cho buổi của lớp KHÁC chứ không phải buổi bù này.
    await registrant(userMakeUp, missed, URL_MAKEUP_ORIGIN, "created");
  }, 60_000);

  afterAll(async () => {
    await owner.$executeRaw`DELETE FROM lop_hoc.zoom_registrants WHERE enrollment_id = ANY(${enrollmentIds}::bigint[])`;
    await owner.$executeRaw`DELETE FROM lop_hoc.hoc_bu WHERE enrollment_id = ANY(${enrollmentIds}::bigint[])`;
    await owner.cohortSession.deleteMany({ where: { id: { in: sessionIds } } });
    await owner.enrollment.deleteMany({ where: { id: { in: enrollmentIds } } });
    await owner.cohort.deleteMany({ where: { id: { in: cohortIds } } });
    await owner.lesson.deleteMany({ where: { id: { in: lessonIds } } });
    await owner.curriculumVersion.deleteMany({ where: { id: versionId } });
    await owner.course.deleteMany({ where: { id: courseId } });
    await owner.userRole.deleteMany({ where: { userId: { in: userIds } } });
    await owner.nguoiDung.deleteMany({ where: { id: { in: userIds } } });
    await apiClient.$disconnect();
    await owner.$disconnect();
  });

  describe("R-03 GET /v1/me/cohorts/:id/sessions", () => {
    test("1. mỗi học viên thấy link riêng của chính mình ở buổi đã mở, không bao giờ thấy link người khác", async () => {
      const a = await listFor(userA);
      const b = await listFor(userB);
      expect(a.s1.meeting_url).toBe(URL_A);
      expect(b.s1.meeting_url).toBe(URL_B);
      expect(a.json).not.toContain("token-B");
      expect(a.json).not.toContain("token-S");
      expect(b.json).not.toContain("token-A");
      expect(b.json).not.toContain("token-S");
    });

    test("2. buổi chưa mở: không link, kể cả khi registrant đã có (cổng release giữ nguyên)", async () => {
      const a = await listFor(userA);
      expect(a.s2.is_released).toBe(false);
      expect(a.s2.meeting_url).toBeNull();
      expect(a.json).not.toContain("token-A2");
    });

    test("3. ghi danh suspended: không link dù registrant created (khoá là khoá thật)", async () => {
      const s = await listFor(userSuspended);
      expect(s.s1.is_released).toBe(true);
      expect(s.s1.meeting_url).toBeNull();
      expect(s.json).not.toContain("token-S");
    });

    test("4. registrant chưa created hoặc chưa có registrant: không link", async () => {
      expect((await listFor(userPending)).s1.meeting_url).toBeNull();
      expect((await listFor(userNone)).s1.meeting_url).toBeNull();
    });

    test("5. link nhập tay của buổi thắng link riêng; buổi nhập tay không registrant vẫn trả link chung", async () => {
      const a = await listFor(userA);
      expect(a.s4.meeting_url).toBe(URL_MANUAL);
      expect(a.json).not.toContain("token-A4");
      const none = await listFor(userNone);
      expect(none.s3.meeting_url).toBe(URL_MANUAL);
    });
  });

  describe("R-40 GET /v1/me/cohort-sessions/:id (chi tiết buổi)", () => {
    test("6. mỗi học viên thấy link riêng của mình, không thấy của người khác", async () => {
      const a = await service.getStudentSessionDetail(userA, sessionReleased);
      const b = await service.getStudentSessionDetail(userB, sessionReleased);
      expect(a.meeting_url).toBe(URL_A);
      expect(b.meeting_url).toBe(URL_B);
      expect(JSON.stringify(a)).not.toContain("token-B");
      expect(JSON.stringify(b)).not.toContain("token-A");
    });

    test("7. buổi chưa mở: không link; registrant pending/vắng: không link; link nhập tay thắng", async () => {
      expect((await service.getStudentSessionDetail(userA, sessionNotReleased)).meeting_url).toBeNull();
      expect((await service.getStudentSessionDetail(userPending, sessionReleased)).meeting_url).toBeNull();
      expect((await service.getStudentSessionDetail(userNone, sessionReleased)).meeting_url).toBeNull();
      expect((await service.getStudentSessionDetail(userA, sessionManualWithRegistrant)).meeting_url).toBe(URL_MANUAL);
    });

    test("8. học bù: ghi danh gốc ở lớp khác không có registrant của buổi bù ⇒ không link, và không lấy link nào của người khác", async () => {
      const dto = await service.getStudentSessionDetail(userMakeUp, sessionMakeUp);
      expect(dto.meeting_url).toBeNull();
      expect(JSON.stringify(dto)).not.toContain("token-");
    });
  });

  describe("buổi sắp tới của học viên (bot DM, MCP)", () => {
    const upcomingFor = async (userId: bigint) => {
      const rows = await service.getUpcomingSessionsForStudent(userId, cohortId, 20);
      return { rows, json: JSON.stringify(rows), byId: (id: bigint) => rows.find((r) => r.cohort_session_id === Number(id)) };
    };

    test("9. mỗi học viên nhận link riêng của mình; không lọt link người khác", async () => {
      const a = await upcomingFor(userA);
      const b = await upcomingFor(userB);
      expect(a.byId(sessionReleased)?.meeting_url).toBe(URL_A);
      expect(b.byId(sessionReleased)?.meeting_url).toBe(URL_B);
      expect(a.json).not.toContain("token-B");
      expect(a.json).not.toContain("token-A2");
      expect(b.json).not.toContain("token-A");
    });

    test("10. suspended, pending, chưa có registrant: không meeting_url; link nhập tay thắng", async () => {
      expect((await upcomingFor(userSuspended)).byId(sessionReleased)?.meeting_url).toBeUndefined();
      expect((await upcomingFor(userPending)).byId(sessionReleased)?.meeting_url).toBeUndefined();
      expect((await upcomingFor(userNone)).byId(sessionReleased)?.meeting_url).toBeUndefined();
      expect((await upcomingFor(userA)).byId(sessionManualWithRegistrant)?.meeting_url).toBe(URL_MANUAL);
    });

    test("11. buổi chưa mở: không meeting_url", async () => {
      expect((await upcomingFor(userA)).byId(sessionNotReleased)?.meeting_url).toBeUndefined();
    });

    test("12. bản đọc theo lớp (nhóm Zalo) không bao giờ mang link riêng", async () => {
      const rows = await service.getUpcomingSessionsForCohort(cohortId, 20);
      const json = JSON.stringify(rows);
      expect(json).not.toContain("token-");
      expect(rows.find((r) => r.cohort_session_id === Number(sessionReleased))?.meeting_url).toBeUndefined();
    });
  });
});
