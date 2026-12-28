import { PrismaClient } from "@prisma/client";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { EnrollmentRepository } from "../enrollment/enrollment.repository";
import { MeController } from "../me/me.controller";
import { CohortsRepository } from "./cohorts.repository";
import { CohortsService } from "./cohorts.service";

/**
 * Trạng thái buổi và lớp suy từ thời gian thật. Không có tiến trình nào đổi `cohort_sessions.status` hay
 * `cohorts.status`, nên mọi fixture ở đây giữ `status='scheduled'` / `'enrollment_open'` đúng như prod và chỉ đổi giờ:
 * R-03 (danh sách buổi), R-40 (chi tiết buổi) và R-02 (danh sách ghi danh, trạng thái lớp + số bài đã học) phải trả
 * trạng thái theo giờ; `actual_ended_at` (mỗi lượt Zoom `meeting.ended` ghi một lần) không làm buổi thành đã kết thúc. Integration THẬT trên Postgres, role `hnca_api_user`.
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
    "trang-thai-theo-thoi-gian.integration.spec.ts requires DATABASE_URL and TEST_HNCA_API_USER_URL; do not skip this test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);
assertNotProductionDatabase(API_DATABASE_URL);

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

describe("trạng thái buổi và lớp suy từ thời gian thật (integration thật trên PostgreSQL)", () => {
  let owner: PrismaClient;
  let apiClient: PrismaClient;
  let controller: MeController;
  let enrollments: EnrollmentRepository;

  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let courseId: bigint;
  let versionId: bigint;
  const lessonIds: bigint[] = [];
  const cohortIds: bigint[] = [];
  const userIds: bigint[] = [];
  const sessionIdByName = new Map<string, bigint>();

  let userId: bigint;
  let liveCohortId: bigint;
  let doneCohortId: bigint;
  let futureCohortId: bigint;
  let selfPacedCohortId: bigint;

  const asUser = (id: bigint): ResolvedWebUser => ({
    userId: id.toString(),
    authUserId: `auth_${id}`,
    email: `u${id}@example.test`,
    roles: ["student"],
  });

  const mkLesson = async (orderIndex: number) => {
    const lesson = await owner.lesson.create({ data: { curriculumVersionId: versionId, orderIndex, title: `Bài ${orderIndex}` } });
    lessonIds.push(lesson.id);
    return lesson.id;
  };

  /** Buổi luôn `scheduled`, giống prod: chỉ giờ cho biết nó đã diễn ra hay chưa; `actualEndedHoursAgo` mô phỏng một lượt `meeting.ended`. */
  const mkSession = async (
    cohortId: bigint,
    lessonId: bigint,
    name: string,
    startOffsetHours: number,
    durationMinutes: number,
    extra: { status?: string; actualEndedHoursAgo?: number } = {},
  ) => {
    const session = await owner.cohortSession.create({
      data: {
        cohortId,
        lessonId,
        sessionDate: new Date(Date.now() + startOffsetHours * HOUR),
        durationMinutes,
        calendarEventUid: `ttg-${suffix}-${name}@hnca.test`,
        releasePolicy: "scheduled",
        releasedAt: new Date(Date.now() - 30 * DAY),
        status: extra.status ?? "scheduled",
      } as never,
    });
    if (extra.actualEndedHoursAgo !== undefined) {
      const endedAt = new Date(Date.now() - extra.actualEndedHoursAgo * HOUR);
      await owner.$executeRaw`UPDATE lop_hoc.cohort_sessions SET actual_ended_at = ${endedAt} WHERE id = ${session.id}`;
    }
    sessionIdByName.set(name, session.id);
    return session.id;
  };

  const mkCohort = async (label: string, status: string, deliveryMode: "live" | "self_paced") => {
    const cohort = await owner.cohort.create({
      data: { courseId, curriculumVersionId: versionId, code: `TTG-${label}-${suffix}`, title: `Lớp ${label}`, startDate: new Date(), status } as never,
    });
    if (deliveryMode === "self_paced") {
      await owner.$executeRaw`UPDATE lop_hoc.cohorts SET delivery_mode = 'self_paced' WHERE id = ${cohort.id}`;
    }
    cohortIds.push(cohort.id);
    await owner.enrollment.create({ data: { userId, cohortId: cohort.id, status: "active", activatedAt: new Date(Date.now() - 30 * DAY) } });
    return cohort.id;
  };

  beforeAll(async () => {
    owner = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    apiClient = new PrismaClient({ datasources: { db: { url: API_DATABASE_URL } } });
    const cohortsRepo = new CohortsRepository(apiClient as never);
    // Buổi fixture không có học liệu nên không ký URL R2: `signSessionResources` chỉ trả lại mảng rỗng.
    const curriculum = { signSessionResources: async (resources: unknown) => resources };
    const cohortsService = new CohortsService(
      apiClient as never,
      cohortsRepo,
      {} as never,
      {} as never,
      undefined,
      undefined,
      curriculum as never,
    );
    controller = new MeController({} as never, {} as never, cohortsService, {} as never, {} as never, {} as never);
    enrollments = new EnrollmentRepository(apiClient as never);

    courseId = (await owner.course.create({ data: { slug: `ttg-course-${suffix}`, title: "Trạng thái theo giờ" } })).id;
    versionId = (await owner.curriculumVersion.create({ data: { courseId, versionCode: `ttg-v1-${suffix}`, title: "V1" } })).id;
    const user = await owner.nguoiDung.create({
      data: { email: `ttg-${suffix}@example.test`, hoTen: "Học viên", roles: { create: { role: "student" } } },
    });
    userId = user.id;
    userIds.push(userId);

    const lessons = [await mkLesson(1), await mkLesson(2), await mkLesson(3), await mkLesson(4), await mkLesson(5), await mkLesson(6)];

    // Lớp đang chạy: DB vẫn ghi mọi buổi `scheduled`, lớp vẫn `enrollment_open`.
    liveCohortId = await mkCohort("live", "enrollment_open", "live");
    await mkSession(liveCohortId, lessons[0]!, "da-qua", -48, 120);
    await mkSession(liveCohortId, lessons[1]!, "dang-dien-ra", -0.5, 120);
    await mkSession(liveCohortId, lessons[2]!, "sap-toi", 48, 120);
    await mkSession(liveCohortId, lessons[3]!, "da-huy", -72, 120, { status: "cancelled" });
    // Giảng viên rớt mạng giữa buổi: Zoom ghi actual_ended_at nhưng buổi còn 2 giờ nữa mới hết giờ.
    await mkSession(liveCohortId, lessons[4]!, "ngat-giua-buoi", -2, 240, { actualEndedHoursAgo: 1 });
    // Giảng viên vào thử phòng trước giờ rồi đóng: actual_ended_at đứng trước cả session_date.
    await mkSession(liveCohortId, lessons[5]!, "vao-thu-truoc-gio", 1, 120, { actualEndedHoursAgo: 0.5 });

    // Lớp đã dạy xong mọi buổi, DB vẫn `enrollment_open`.
    doneCohortId = await mkCohort("done", "enrollment_open", "live");
    await mkSession(doneCohortId, lessons[0]!, "xong-1", -96, 120);
    await mkSession(doneCohortId, lessons[1]!, "xong-2", -48, 120);

    // Lớp chưa có buổi nào bắt đầu.
    futureCohortId = await mkCohort("future", "enrollment_open", "live");
    // Có một lượt Zoom đóng trước giờ (giảng viên vào thử): lớp vẫn chưa có buổi nào bắt đầu.
    await mkSession(futureCohortId, lessons[0]!, "tuong-lai-1", 24, 120, { actualEndedHoursAgo: 1 });
    await mkSession(futureCohortId, lessons[1]!, "tuong-lai-2", 72, 120);

    // Lớp tự học: số bài đã học vẫn là tiến độ riêng của học viên, không đếm buổi đã qua giờ.
    selfPacedCohortId = await mkCohort("self", "in_progress", "self_paced");
    await mkSession(selfPacedCohortId, lessons[0]!, "tu-hoc-1", -48, 120);
  }, 60_000);

  afterAll(async () => {
    await owner.cohortSession.deleteMany({ where: { cohortId: { in: cohortIds } } });
    await owner.enrollment.deleteMany({ where: { userId: { in: userIds } } });
    await owner.cohort.deleteMany({ where: { id: { in: cohortIds } } });
    await owner.lesson.deleteMany({ where: { id: { in: lessonIds } } });
    await owner.curriculumVersion.deleteMany({ where: { id: versionId } });
    await owner.course.deleteMany({ where: { id: courseId } });
    await owner.userRole.deleteMany({ where: { userId: { in: userIds } } });
    await owner.nguoiDung.deleteMany({ where: { id: { in: userIds } } });
    await apiClient.$disconnect();
    await owner.$disconnect();
  });

  test("R-03: buổi `scheduled` trong DB trả trạng thái theo giờ; buổi đã huỷ giữ `cancelled`; actual_ended_at không kết thúc buổi", async () => {
    const stored = await owner.cohortSession.findMany({ where: { cohortId: liveCohortId }, select: { status: true } });
    expect(stored.filter((row) => row.status === "scheduled")).toHaveLength(5);

    const res = await controller.listCohortSessions(asUser(userId), { id: liveCohortId }, { limit: 50 });
    const statusOf = (name: string) => res.data.find((row) => BigInt(row.id) === sessionIdByName.get(name))?.status;
    expect(statusOf("da-qua")).toBe("completed");
    expect(statusOf("dang-dien-ra")).toBe("live");
    expect(statusOf("sap-toi")).toBe("scheduled");
    expect(statusOf("da-huy")).toBe("cancelled");
    expect(statusOf("ngat-giua-buoi")).toBe("live");
    expect(statusOf("vao-thu-truoc-gio")).toBe("scheduled");
  });

  test("R-40: chi tiết một buổi cũng trả trạng thái theo giờ", async () => {
    const statusOf = async (name: string) =>
      (await controller.getCohortSessionDetail(asUser(userId), { id: sessionIdByName.get(name)! })).data.status;
    expect(await statusOf("da-qua")).toBe("completed");
    expect(await statusOf("dang-dien-ra")).toBe("live");
    expect(await statusOf("sap-toi")).toBe("scheduled");
    expect(await statusOf("ngat-giua-buoi")).toBe("live");
    expect(await statusOf("vao-thu-truoc-gio")).toBe("scheduled");
  });

  test("R-40/R-03: có actual_ended_at mà chưa tới end_time (rớt mạng giữa buổi, vào thử trước giờ) ⇒ ghi hình vẫn đóng; buổi đã qua giờ thì mở", async () => {
    for (const name of ["ngat-giua-buoi", "vao-thu-truoc-gio", "da-qua"]) {
      await owner.$executeRaw`
        UPDATE lop_hoc.cohort_sessions
           SET meeting_recording_id = 'dQw4w9WgXcQ', recording_set_at = now()
         WHERE id = ${sessionIdByName.get(name)!}`;
    }
    const detailOf = async (name: string) =>
      (await controller.getCohortSessionDetail(asUser(userId), { id: sessionIdByName.get(name)! })).data;
    expect((await detailOf("da-qua")).recording).toEqual({ provider: "youtube", video_id: "dQw4w9WgXcQ" });
    expect((await detailOf("ngat-giua-buoi")).recording).toBeNull();
    expect((await detailOf("vao-thu-truoc-gio")).recording).toBeNull();

    const res = await controller.listCohortSessions(asUser(userId), { id: liveCohortId }, { limit: 50 });
    const recordingSetAtOf = (name: string) => res.data.find((row) => BigInt(row.id) === sessionIdByName.get(name))?.recording_set_at;
    expect(recordingSetAtOf("da-qua")).not.toBeNull();
    expect(recordingSetAtOf("ngat-giua-buoi")).toBeNull();
    expect(recordingSetAtOf("vao-thu-truoc-gio")).toBeNull();
  });

  test("R-02: lớp `enrollment_open` đã có buổi diễn ra ⇒ in_progress; mọi buổi đã xong ⇒ completed; chưa buổi nào ⇒ giữ cột", async () => {
    const rows = await enrollments.findMyEnrollments(userId, null);
    const statusOf = (id: bigint) => rows.find((row) => row.cohort.id === id)?.cohort.status;
    expect(statusOf(liveCohortId)).toBe("in_progress");
    expect(statusOf(doneCohortId)).toBe("completed");
    expect(statusOf(futureCohortId)).toBe("enrollment_open");
  });

  test("R-02: lớp live đếm bài đã học theo buổi đã diễn ra (không tính buổi huỷ, buổi đang diễn ra, buổi sắp tới)", async () => {
    const rows = await enrollments.findMyEnrollments(userId, null);
    const progressOf = (id: bigint) => rows.find((row) => row.cohort.id === id)?.progress.lessonsCompleted;
    expect(progressOf(liveCohortId)).toBe(1); // chỉ da-qua; ngat-giua-buoi và vao-thu-truoc-gio có actual_ended_at nhưng chưa hết giờ
    expect(progressOf(doneCohortId)).toBe(2);
    expect(progressOf(futureCohortId)).toBe(0);
  });

  test("R-02: lớp tự học giữ tiến độ riêng của học viên và trạng thái ở cột dù buổi đã qua giờ", async () => {
    const rows = await enrollments.findMyEnrollments(userId, null);
    const row = rows.find((item) => item.cohort.id === selfPacedCohortId);
    expect(row?.progress.lessonsCompleted).toBe(0);
    expect(row?.cohort.status).toBe("in_progress");
  });
});
