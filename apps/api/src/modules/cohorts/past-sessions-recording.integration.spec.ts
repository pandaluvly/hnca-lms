import { PrismaClient } from "@prisma/client";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { CohortsRepository } from "./cohorts.repository";
import { CohortsService } from "./cohorts.service";

/**
 * "Buổi đã học" kèm trạng thái bản ghi (tool `xem_buoi_da_hoc` của trợ lý) — integration test THẬT trên
 * Postgres. Đo chính câu SQL của `findPastSessionsForStudent` / `findPastSessionsForCohort` /
 * `findRecordingFilesForSessions` và luật trạng thái bản ghi của `CohortsService`.
 *
 * Seed bằng `DATABASE_URL` (quyền owner), đọc bằng client `hnca_api_user` (`TEST_HNCA_API_USER_URL`).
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
    "past-sessions-recording.integration.spec.ts requires DATABASE_URL and TEST_HNCA_API_USER_URL; do not skip this test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);
assertNotProductionDatabase(API_DATABASE_URL);

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

describe("buổi đã học + trạng thái bản ghi (integration thật trên PostgreSQL)", () => {
  let owner: PrismaClient;
  let apiClient: PrismaClient;
  let repo: CohortsRepository;
  let service: CohortsService;

  let courseId: bigint;
  let versionId: bigint;
  let cohortId: bigint;
  let otherCohortId: bigint;
  let cohortCode: string;
  const lessonIds: bigint[] = [];
  const userIds: bigint[] = [];
  const sessionIds: bigint[] = [];
  let studentId: bigint;
  let strangerId: bigint;

  const TITLE = { copied: "Buổi 1 — có bản ghi", copying: "Buổi 2 — đang chép", none: "Buổi 3 — chưa có bản ghi", locked: "Buổi 4 — bị khoá", running: "Buổi 5 — đang diễn ra", future: "Buổi 6 — sắp tới", cancelled: "Buổi 7 — đã huỷ", otherCohort: "Buổi 1 — lớp khác" };
  let sessionByNumber: Map<number, bigint>;

  beforeAll(async () => {
    owner = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    apiClient = new PrismaClient({ datasources: { db: { url: API_DATABASE_URL } } });
    repo = new CohortsRepository(apiClient as never);
    service = new CohortsService(apiClient as never, repo, {} as never, {} as never);

    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const now = Date.now();

    courseId = (await owner.course.create({ data: { slug: `pastrec-course-${suffix}`, title: "Past recording" } })).id;
    versionId = (await owner.curriculumVersion.create({ data: { courseId, versionCode: `pastrec-v1-${suffix}`, title: "V1" } })).id;

    const mkLesson = async (orderIndex: number, title: string) => {
      const lesson = await owner.lesson.create({ data: { curriculumVersionId: versionId, orderIndex, title } });
      lessonIds.push(lesson.id);
      return lesson.id;
    };
    const lessons: Record<number, bigint> = {};
    for (const [n, title] of [[1, TITLE.copied], [2, TITLE.copying], [3, TITLE.none], [4, TITLE.locked], [5, TITLE.running], [6, TITLE.future], [7, TITLE.cancelled]] as const) {
      lessons[n] = await mkLesson(n, title);
    }
    const otherLesson = await mkLesson(8, TITLE.otherCohort);

    cohortCode = `PASTREC-${suffix}`;
    cohortId = (await owner.cohort.create({ data: { courseId, curriculumVersionId: versionId, code: cohortCode, title: "Past recording", startDate: new Date() } })).id;
    otherCohortId = (await owner.cohort.create({ data: { courseId, curriculumVersionId: versionId, code: `PASTREC-O-${suffix}`, title: "Lớp khác", startDate: new Date() } })).id;

    const mkUser = async (label: string) => {
      const user = await owner.nguoiDung.create({
        data: { email: `pastrec-${label}-${suffix}@example.test`, hoTen: label, roles: { create: { role: "student" } } },
      });
      userIds.push(user.id);
      return user.id;
    };
    studentId = await mkUser("student");
    strangerId = await mkUser("stranger");
    await owner.enrollment.create({ data: { userId: studentId, cohortId, status: "active", activatedAt: new Date(now - 30 * DAY) } });
    // Học viên khác chỉ ghi danh lớp thứ hai: buổi của lớp thứ nhất không được lộ cho họ.
    await owner.enrollment.create({ data: { userId: strangerId, cohortId: otherCohortId, status: "active", activatedAt: new Date(now - 30 * DAY) } });

    const mkSession = async (cohort: bigint, lessonId: bigint, offsetHours: number, data: Record<string, unknown>) =>
      (
        await owner.cohortSession.create({
          data: {
            cohortId: cohort,
            lessonId,
            sessionDate: new Date(now + offsetHours * HOUR),
            durationMinutes: 120,
            calendarEventUid: `pastrec-${suffix}-${lessonId}@hnca.test`,
            releasePolicy: "scheduled",
            releasedAt: new Date(now - 10 * DAY),
            ...data,
          } as never,
        })
      ).id;
    sessionByNumber = new Map<number, bigint>();
    sessionByNumber.set(1, await mkSession(cohortId, lessons[1]!, -10 * 24, {}));
    sessionByNumber.set(2, await mkSession(cohortId, lessons[2]!, -9 * 24, {}));
    sessionByNumber.set(3, await mkSession(cohortId, lessons[3]!, -8 * 24, {}));
    sessionByNumber.set(4, await mkSession(cohortId, lessons[4]!, -7 * 24, { releasePolicy: "locked" }));
    // Đang diễn ra: bắt đầu 1 giờ trước, kéo dài 120 phút.
    sessionByNumber.set(5, await mkSession(cohortId, lessons[5]!, -1, {}));
    sessionByNumber.set(6, await mkSession(cohortId, lessons[6]!, 48, {}));
    sessionByNumber.set(7, await mkSession(cohortId, lessons[7]!, -6 * 24, { status: "cancelled" }));
    const otherSession = await mkSession(otherCohortId, otherLesson, -5 * 24, {});
    sessionIds.push(...sessionByNumber.values(), otherSession);

    const mkFile = (sessionNumber: number | bigint, spec: { status: string; r2Key?: string | null; uuid: string; fileType?: string; nextAttempt?: boolean }) =>
      owner.$executeRawUnsafe(
        `INSERT INTO lop_hoc.zoom_recording_files
           (cohort_session_id, meeting_uuid, zoom_file_id, file_type, status, r2_key, copied_at, next_attempt_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        typeof sessionNumber === "bigint" ? sessionNumber : sessionByNumber.get(sessionNumber)!,
        spec.uuid,
        `${spec.uuid}-${suffix}-${Math.random().toString(36).slice(2, 6)}`,
        spec.fileType ?? "MP4",
        spec.status,
        spec.status === "copied" ? (spec.r2Key ?? `zoom-recordings/${suffix}/${spec.uuid}.mp4`) : null,
        spec.status === "copied" ? new Date() : null,
        spec.nextAttempt ? new Date(now + HOUR) : null,
      );
    // Buổi 1: một dòng đã chép xong. Buổi 2: chỉ dòng đang chép. Buổi 3: dòng failed hết lượt thử (không còn gì chờ).
    await mkFile(1, { status: "copied", uuid: `a-${suffix}` });
    await mkFile(2, { status: "copying", uuid: `b-${suffix}` });
    await mkFile(3, { status: "failed", uuid: `c-${suffix}` });
    // Buổi bị khoá và buổi đang diễn ra có file đã chép nhưng web không cho xem ⇒ không được báo "co".
    await mkFile(4, { status: "copied", uuid: `d-${suffix}` });
    await mkFile(5, { status: "copied", uuid: `e-${suffix}` });
    await mkFile(otherSession, { status: "copied", uuid: `f-${suffix}` });
    // Hồ sơ cắt đầu/cuối: buổi 1 và buổi lớp khác đã mở (`bo_qua`); buổi khoá/đang diễn ra chưa có hồ sơ.
    for (const id of [sessionByNumber.get(1)!, otherSession]) {
      await owner.$executeRawUnsafe("INSERT INTO lop_hoc.zoom_video_cat (cohort_session_id, trang_thai, mo_luc) VALUES ($1, 'bo_qua', now())", id);
    }
  }, 60_000);

  afterAll(async () => {
    await owner.$executeRawUnsafe("DELETE FROM lop_hoc.zoom_video_cat WHERE cohort_session_id = ANY($1::bigint[])", sessionIds);
    await owner.$executeRawUnsafe("DELETE FROM lop_hoc.zoom_recording_files WHERE cohort_session_id = ANY($1::bigint[])", sessionIds);
    await owner.cohortSession.deleteMany({ where: { cohortId: { in: [cohortId, otherCohortId] } } });
    await owner.enrollment.deleteMany({ where: { userId: { in: userIds } } });
    await owner.cohort.deleteMany({ where: { id: { in: [cohortId, otherCohortId] } } });
    await owner.lesson.deleteMany({ where: { id: { in: lessonIds } } });
    await owner.curriculumVersion.deleteMany({ where: { id: versionId } });
    await owner.course.deleteMany({ where: { id: courseId } });
    await owner.userRole.deleteMany({ where: { userId: { in: userIds } } });
    await owner.nguoiDung.deleteMany({ where: { id: { in: userIds } } });
    await apiClient.$disconnect();
    await owner.$disconnect();
  });

  test("học viên: chỉ buổi đã diễn ra, không huỷ, gần nhất trước; buổi tương lai và buổi huỷ không có", async () => {
    const rows = await service.getPastSessionsForStudent(studentId, 20);
    expect(rows.map((r) => r.session_number)).toEqual([5, 4, 3, 2, 1]);
    expect(rows.every((r) => r.cohort_code === cohortCode && r.cohort_id === Number(cohortId))).toBe(true);
  });

  test("trạng thái bản ghi: co / dang_xu_ly / chua_co đúng luật ZoomRecordingService", async () => {
    const rows = await service.getPastSessionsForStudent(studentId, 20);
    const state = (n: number) => rows.find((r) => r.session_number === n)!.recording;
    expect(state(1)).toBe("co");
    expect(state(2)).toBe("dang_xu_ly");
    expect(state(3)).toBe("chua_co");
  });

  test("cắt đầu/cuối: buổi có file chép xong mà hồ sơ cắt chưa mở (hoặc chưa có) ⇒ dang_xu_ly, không bao giờ co", async () => {
    const session1 = sessionByNumber.get(1)!;
    try {
      for (const trangThai of ["cho_duyet", "cho_file"]) {
        await owner.$executeRawUnsafe("UPDATE lop_hoc.zoom_video_cat SET trang_thai = $2, mo_luc = NULL WHERE cohort_session_id = $1", session1, trangThai);
        expect((await service.getPastSessionsForStudent(studentId, 20)).find((r) => r.session_number === 1)!.recording).toBe("dang_xu_ly");
      }
      await owner.$executeRawUnsafe("DELETE FROM lop_hoc.zoom_video_cat WHERE cohort_session_id = $1", session1);
      expect((await service.getPastSessionsForCohort(cohortId, 20)).find((r) => r.session_number === 1)!.recording).toBe("dang_xu_ly");
    } finally {
      await owner.$executeRawUnsafe(
        "INSERT INTO lop_hoc.zoom_video_cat (cohort_session_id, trang_thai, mo_luc) VALUES ($1, 'bo_qua', now()) ON CONFLICT (cohort_session_id) DO UPDATE SET trang_thai = 'bo_qua', mo_luc = now()",
        session1,
      );
    }
    expect((await service.getPastSessionsForStudent(studentId, 20)).find((r) => r.session_number === 1)!.recording).toBe("co");
  });

  test("buổi bị khoá hoặc chưa kết thúc: ban_ghi chua_co dù đã có file chép xong; buổi khoá che tên thật", async () => {
    const rows = await service.getPastSessionsForStudent(studentId, 20);
    const locked = rows.find((r) => r.session_number === 4)!;
    expect(locked.recording).toBe("chua_co");
    expect(locked.title).toBe("Buổi 4");
    expect(rows.find((r) => r.session_number === 5)!.recording).toBe("chua_co");
    expect(rows.find((r) => r.session_number === 1)!.title).toBe(TITLE.copied);
  });

  test("học viên chỉ thấy lớp của mình: lớp khác không lọt vào, người không ghi danh lớp này không thấy buổi của lớp này", async () => {
    const mine = await service.getPastSessionsForStudent(studentId, 20);
    expect(mine.some((r) => r.cohort_id === Number(otherCohortId))).toBe(false);
    const stranger = await service.getPastSessionsForStudent(strangerId, 20);
    expect(stranger.map((r) => r.cohort_id)).toEqual([Number(otherCohortId)]);
    expect(stranger[0]!.recording).toBe("co");
  });

  test("limit cắt theo buổi gần nhất; không ghi danh active ⇒ NOT_ENROLLED", async () => {
    expect((await service.getPastSessionsForStudent(studentId, 2)).map((r) => r.session_number)).toEqual([5, 4]);
    await expect(service.getPastSessionsForStudent(999_999_999n, 5)).rejects.toBeInstanceOf(HncaException);
    await expect(repo.findPastSessionsForStudent(999_999_999n, 5, new Date())).resolves.toBeNull();
  });

  test("nhóm lớp: chỉ buổi của đúng lớp đó, cùng trạng thái bản ghi", async () => {
    const rows = await service.getPastSessionsForCohort(cohortId, 20);
    expect(rows.map((r) => r.session_number)).toEqual([5, 4, 3, 2, 1]);
    expect(rows.every((r) => r.cohort_id === Number(cohortId))).toBe(true);
    expect(rows.find((r) => r.session_number === 1)!.recording).toBe("co");
    const other = await service.getPastSessionsForCohort(otherCohortId, 20);
    expect(other.map((r) => r.cohort_id)).toEqual([Number(otherCohortId)]);
  });

  test("findRecordingFilesForSessions: chỉ MP4 của đúng các buổi được hỏi, mảng rỗng không gọi DB", async () => {
    await expect(repo.findRecordingFilesForSessions([])).resolves.toEqual([]);
    const files = await repo.findRecordingFilesForSessions([sessionByNumber.get(1)!, sessionByNumber.get(2)!]);
    expect(files.map((f) => [f.cohortSessionId, f.status])).toEqual([
      [sessionByNumber.get(1)!, "copied"],
      [sessionByNumber.get(2)!, "copying"],
    ]);
  });
});
