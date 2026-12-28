import { PrismaClient } from "@prisma/client";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { CohortsRepository } from "./cohorts.repository";
import { CohortsService } from "./cohorts.service";
import type { UpcomingSessionRecord } from "./cohorts.types";

/**
 * "Buổi sắp tới" (bot Zalo DM, MCP, trợ lý web, nhóm Zalo lớp) — integration test THẬT trên
 * Postgres. Cổng release nằm trong câu SQL của `findUpcomingSessionsForStudent` /
 * `findUpcomingSessionsForCohort`; spec này đo chính câu SQL đó, không mock repository.
 *
 * Seed bằng `DATABASE_URL` (quyền owner), đọc bằng client `hnca_api_user`
 * (`TEST_HNCA_API_USER_URL`) — cùng role chạy repository trên prod, nên quyền theo cột cũng được kiểm.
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
    "upcoming-sessions-release-gate.integration.spec.ts requires DATABASE_URL and TEST_HNCA_API_USER_URL; do not skip this test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);
assertNotProductionDatabase(API_DATABASE_URL);

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

describe("buổi sắp tới — cổng release trong SQL (integration thật trên PostgreSQL)", () => {
  let owner: PrismaClient;
  let apiClient: PrismaClient;
  let repo: CohortsRepository;
  let service: CohortsService;

  let courseId: bigint;
  let versionId: bigint;
  let otherVersionId: bigint;
  let cohortId: bigint;
  let cohortCode: string;
  const lessonIds: bigint[] = [];
  const userIds: bigint[] = [];

  let activeId: bigint;
  let completedId: bigint;
  let suspendedId: bigint;

  // Mỗi buổi dùng một lesson riêng (UNIQUE(cohort_id, lesson_id)); orderIndex 1..6 = số buổi.
  const URL_NOT_RELEASED = "https://zoom.test.local/j/1111111111";
  const URL_RELEASED = "https://zoom.test.local/j/2222222222";
  const URL_FUTURE_RELEASE = "https://zoom.test.local/j/3333333333";
  const URL_LOCKED = "https://zoom.test.local/j/4444444444";
  const URL_MISMATCH = "https://zoom.test.local/j/5555555555";

  const TITLE = {
    notReleased: "Buổi 1 — tên thật chưa mở",
    released: "Buổi 2 — tên thật đã mở",
    futureRelease: "Buổi 3 — tên thật hẹn giờ mở",
    locked: "Buổi 4 — tên thật bị khoá",
  };

  beforeAll(async () => {
    owner = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    apiClient = new PrismaClient({ datasources: { db: { url: API_DATABASE_URL } } });
    repo = new CohortsRepository(apiClient as never);
    service = new CohortsService(apiClient as never, repo, {} as never, {} as never);

    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const now = Date.now();

    const course = await owner.course.create({ data: { slug: `ugate-course-${suffix}`, title: "Upcoming gate" } });
    courseId = course.id;
    const version = await owner.curriculumVersion.create({
      data: { courseId, versionCode: `ugate-v1-${suffix}`, title: "V1" },
    });
    versionId = version.id;
    const otherVersion = await owner.curriculumVersion.create({
      data: { courseId, versionCode: `ugate-v2-${suffix}`, title: "V2" },
    });
    otherVersionId = otherVersion.id;

    const mkLesson = async (orderIndex: number, title: string, curriculumVersionId = versionId) => {
      const lesson = await owner.lesson.create({
        data: { curriculumVersionId, orderIndex, title },
      });
      lessonIds.push(lesson.id);
      return lesson.id;
    };
    const lessonNotReleased = await mkLesson(1, TITLE.notReleased);
    const lessonReleased = await mkLesson(2, TITLE.released);
    const lessonFutureRelease = await mkLesson(3, TITLE.futureRelease);
    const lessonLocked = await mkLesson(4, TITLE.locked);
    const lessonMismatch = await mkLesson(5, "Buổi 5 — lesson của version khác", otherVersionId);

    cohortCode = `UGATE-${suffix}`;
    const cohort = await owner.cohort.create({
      data: { courseId, curriculumVersionId: versionId, code: cohortCode, title: "Upcoming gate", startDate: new Date() },
    });
    cohortId = cohort.id;

    const mkUser = async (label: string) => {
      const user = await owner.nguoiDung.create({
        data: { email: `ugate-${label}-${suffix}@example.test`, hoTen: label, roles: { create: { role: "student" } } },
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
          calendarEventUid: `ugate-${suffix}-${lessonId}@hnca.test`,
          ...data,
        } as never,
      });

    // 1) Chưa mở: scheduled + released_at NULL, có link thật.
    await mkSession(lessonNotReleased, 24, { releasePolicy: "scheduled", releasedAt: null, meetingUrl: URL_NOT_RELEASED });
    // 2) Đã mở: released_at ở quá khứ.
    const releasedSession = await mkSession(lessonReleased, 48, {
      releasePolicy: "scheduled",
      releasedAt: new Date(now - HOUR),
      meetingUrl: URL_RELEASED,
    });
    await owner.sessionScheduleChange.create({
      data: {
        sessionId: releasedSession.id,
        oldSessionDate: new Date(now + 47 * HOUR),
        newSessionDate: releasedSession.sessionDate,
        reason: "dời lịch để đo is_rescheduled",
        changedBy: activeId,
      },
    });
    // 3) Đã đặt giờ mở nhưng chưa tới giờ: released_at ở tương lai.
    await mkSession(lessonFutureRelease, 72, {
      releasePolicy: "scheduled",
      releasedAt: new Date(now + 12 * HOUR),
      meetingUrl: URL_FUTURE_RELEASE,
    });
    // 4) locked dù released_at đã qua (DB không có CHECK cấm tổ hợp này).
    await mkSession(lessonLocked, 96, {
      releasePolicy: "locked",
      releasedAt: new Date(now - HOUR),
      meetingUrl: URL_LOCKED,
    });
    // 5) lesson thuộc curriculum version khác lớp — buổi không hợp lệ, không được xuất hiện.
    await mkSession(lessonMismatch, 120, {
      releasePolicy: "scheduled",
      releasedAt: new Date(now - HOUR),
      meetingUrl: URL_MISMATCH,
    });
  }, 60_000);

  afterAll(async () => {
    await owner.sessionScheduleChange.deleteMany({ where: { session: { cohortId } } });
    await owner.cohortSession.deleteMany({ where: { cohortId } });
    await owner.enrollment.deleteMany({ where: { userId: { in: userIds } } });
    await owner.cohort.deleteMany({ where: { id: cohortId } });
    await owner.lesson.deleteMany({ where: { id: { in: lessonIds } } });
    await owner.curriculumVersion.deleteMany({ where: { id: { in: [versionId, otherVersionId] } } });
    await owner.course.deleteMany({ where: { id: courseId } });
    await owner.userRole.deleteMany({ where: { userId: { in: userIds } } });
    await owner.nguoiDung.deleteMany({ where: { id: { in: userIds } } });
    await apiClient.$disconnect();
    await owner.$disconnect();
  });

  const bySession = (rows: UpcomingSessionRecord[], n: number): UpcomingSessionRecord => {
    const row = rows.find((r) => r.sessionNumber === n);
    if (!row) throw new Error(`session ${n} missing from result`);
    return row;
  };

  const loadForStudent = async (userId: bigint) => {
    const rows = await repo.findUpcomingSessionsForStudent(userId, null, 10, new Date());
    if (rows === null) throw new Error("expected enrollment rows, got null");
    return rows;
  };

  test("1. buổi chưa mở (released_at NULL), student active: không link, title 'Buổi N'", async () => {
    const row = bySession(await loadForStudent(activeId), 1);
    expect(row.meetingUrl).toBeNull();
    expect(row.title).toBe("Buổi 1");
    expect(row.cohortCode).toBe(cohortCode);
  });

  test("2. buổi đã mở, student active: có link đúng chuỗi, title thật", async () => {
    const row = bySession(await loadForStudent(activeId), 2);
    expect(row.meetingUrl).toBe(URL_RELEASED);
    expect(row.title).toBe(TITLE.released);
  });

  test("3. released_at ở tương lai (chưa tới giờ mở): không link, title 'Buổi N'", async () => {
    const row = bySession(await loadForStudent(activeId), 3);
    expect(row.meetingUrl).toBeNull();
    expect(row.title).toBe("Buổi 3");
  });

  test("4. release_policy='locked' với released_at quá khứ: không link, title 'Buổi N'", async () => {
    const row = bySession(await loadForStudent(activeId), 4);
    expect(row.meetingUrl).toBeNull();
    expect(row.title).toBe("Buổi 4");
  });

  test("5. enrollment suspended, buổi đã mở: vẫn thấy lịch + title thật, không link", async () => {
    const rows = await loadForStudent(suspendedId);
    const released = bySession(rows, 2);
    expect(released.meetingUrl).toBeNull();
    expect(released.title).toBe(TITLE.released);
    // buổi chưa mở vẫn che tên như mọi enrollment khác
    expect(bySession(rows, 1).title).toBe("Buổi 1");
  });

  test("6. enrollment completed, buổi đã mở: có link, title thật", async () => {
    const row = bySession(await loadForStudent(completedId), 2);
    expect(row.meetingUrl).toBe(URL_RELEASED);
    expect(row.title).toBe(TITLE.released);
  });

  test("is_rescheduled chỉ bật ở buổi có lịch sử dời lịch", async () => {
    const rows = await loadForStudent(activeId);
    expect(rows.filter((r) => r.isRescheduled).map((r) => r.sessionNumber)).toEqual([2]);
  });

  test("buổi có lesson thuộc version khác lớp không xuất hiện; không buổi nào lộ link chưa mở", async () => {
    const rows = await loadForStudent(activeId);
    expect(rows.map((r) => r.sessionNumber)).toEqual([1, 2, 3, 4]);
    const leaked = rows.filter((r) =>
      [URL_NOT_RELEASED, URL_FUTURE_RELEASE, URL_LOCKED, URL_MISMATCH].includes(r.meetingUrl ?? ""),
    );
    expect(leaked).toEqual([]);
  });

  test("7a. nhóm Zalo (ForCohort), buổi chưa mở: không link, title 'Buổi N'", async () => {
    const rows = await repo.findUpcomingSessionsForCohort(cohortId, 10, new Date());
    for (const n of [1, 3, 4]) {
      const row = bySession(rows, n);
      expect(row.meetingUrl).toBeNull();
      expect(row.title).toBe(`Buổi ${n}`);
    }
  });

  test("7b. nhóm Zalo (ForCohort), buổi đã mở: có link, title thật", async () => {
    const row = bySession(await repo.findUpcomingSessionsForCohort(cohortId, 10, new Date()), 2);
    expect(row.meetingUrl).toBe(URL_RELEASED);
    expect(row.title).toBe(TITLE.released);
  });

  test("limit cắt theo thứ tự session_date tăng dần", async () => {
    const rows = await repo.findUpcomingSessionsForStudent(activeId, cohortId, 2, new Date());
    expect(rows?.map((r) => r.sessionNumber)).toEqual([1, 2]);
  });

  test("học viên không có enrollment hợp lệ ⇒ null", async () => {
    await expect(repo.findUpcomingSessionsForStudent(999_999_999n, null, 5, new Date())).resolves.toBeNull();
  });

  test("8. qua CohortsService thật: DTO không có key meeting_url khi gate false, có khi đã mở", async () => {
    const dtos = await service.getUpcomingSessionsForStudent(activeId, null, 10);
    const notReleased = dtos.find((d) => d.session_number === 1)!;
    expect(Object.prototype.hasOwnProperty.call(notReleased, "meeting_url")).toBe(false);
    expect(notReleased.title).toBe("Buổi 1");
    const released = dtos.find((d) => d.session_number === 2)!;
    expect(released.meeting_url).toBe(URL_RELEASED);

    const suspendedDtos = await service.getUpcomingSessionsForStudent(suspendedId, null, 10);
    const suspendedReleased = suspendedDtos.find((d) => d.session_number === 2)!;
    expect(Object.prototype.hasOwnProperty.call(suspendedReleased, "meeting_url")).toBe(false);
    expect(suspendedReleased.title).toBe(TITLE.released);

    const groupDtos = await service.getUpcomingSessionsForCohort(cohortId, 10);
    expect(Object.prototype.hasOwnProperty.call(groupDtos.find((d) => d.session_number === 1)!, "meeting_url")).toBe(false);
    expect(groupDtos.find((d) => d.session_number === 2)!.meeting_url).toBe(URL_RELEASED);
  });

  test("NOT_ENROLLED giữ nguyên khi không có enrollment", async () => {
    await expect(service.getUpcomingSessionsForStudent(999_999_999n, null, 5)).rejects.toBeInstanceOf(HncaException);
  });
});
