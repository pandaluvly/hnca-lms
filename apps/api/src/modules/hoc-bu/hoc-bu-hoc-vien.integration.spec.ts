import { PrismaClient } from "@prisma/client";
import { Client } from "pg";
import type { ConfigService } from "@nestjs/config";
import type { EnvConfig } from "../../common/config/env.schema";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuditWriterService } from "../audit/audit-writer.service";
import { ChungNhanService } from "../chung-nhan/chung-nhan.service";
import { ChungNhanTaiSanService } from "../chung-nhan/chung-nhan-tai-san";
import { CohortsRepository } from "../cohorts/cohorts.repository";
import { CohortsService } from "../cohorts/cohorts.service";
import { checkinWindowIndex, computeCheckinCode } from "../cohorts/cohorts.types";
import type { CurriculumService } from "../curriculum/curriculum.service";
import type { OutboxWriterService } from "../events/outbox-writer.service";

/**
 * Học bù ở phía học viên và chứng nhận (`.ai/DR-hoc-bu-bat-buoc.md` §B5–§B7): dịch vụ thật, PostgreSQL thật,
 * ghi bằng quyền thật của `hnca_api_user`; fixture đi qua kết nối chủ sở hữu.
 */

function assertTestDatabase(url: string | undefined, name: string): string {
  const dbName = /\/([^/?]+)(\?.*)?$/.exec(url ?? "")?.[1];
  if (!url || !dbName || dbName === "hnca" || !dbName.toLowerCase().includes("test")) {
    throw new Error(`${name} must point at a test database; refusing integration test.`);
  }
  return url;
}
const fixtureUrl = assertTestDatabase(process.env.DATABASE_URL, "DATABASE_URL");
const apiUrl = assertTestDatabase(process.env.TEST_HNCA_API_USER_URL, "TEST_HNCA_API_USER_URL");

const HOUR = 60 * 60_000;
const SECRET = "hoc-bu-checkin-secret-0123456789abcdef";
const fakeOutbox = { emit: async () => undefined } as unknown as OutboxWriterService;
const fakeCurriculum = { signSessionResources: async () => [] } as unknown as CurriculumService;
const fakeConfig = { get: () => "https://app.hoc-bu-test.example" } as unknown as ConfigService<EnvConfig, true>;

jest.setTimeout(120_000);

describe("Học bù — học viên và chứng nhận, dịch vụ thật as hnca_api_user", () => {
  let db: Client;
  let prisma: PrismaClient;
  let cohorts: CohortsService;
  let chungNhan: ChungNhanService;
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = { users: [] as string[], cohorts: [] as string[], enrollments: [] as string[], lessons: [] as string[], sessions: [] as string[] };
  let courseId = "";
  let versionId = "";
  const lessonIds: string[] = [];
  let adminId = "";
  let goc: { id: string; sessions: string[] };
  let sau: { id: string; sessions: string[] };
  let buSession = "";
  let buStart = new Date();

  async function q<T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
    return (await db.query<T>(text, values)).rows;
  }
  async function user(label: string): Promise<string> {
    const id = (await q<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id", [`hbhv-${label}-${suffix}@example.test`, `HV ${label}`]))[0]!.id;
    created.users.push(id);
    return id;
  }
  async function cohort(label: string, offsetsHours: number[], lessonOffset = 0) {
    const id = (await q<{ id: string }>(
      "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, status) VALUES ($1, $2, $3, $4, current_date, 'in_progress') RETURNING id",
      [courseId, versionId, `HBHV-${label}-${suffix}`, `Lớp ${label}`],
    ))[0]!.id;
    created.cohorts.push(id);
    const sessions: string[] = [];
    for (const [index, offset] of offsetsHours.entries()) {
      const sid = (await q<{ id: string }>(
        "INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid) VALUES ($1, $2, $3, 60, $4) RETURNING id",
        [id, lessonIds[lessonOffset + index], new Date(Date.now() + offset * HOUR), `hbhv-${label}-${index}-${suffix}`],
      ))[0]!.id;
      sessions.push(sid);
      created.sessions.push(sid);
    }
    return { id, sessions };
  }
  async function enroll(userId: string, cohortId: string, status = "active"): Promise<string> {
    const id = (await q<{ id: string }>("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, $3, now()) RETURNING id", [userId, cohortId, status]))[0]!.id;
    created.enrollments.push(id);
    return id;
  }
  async function hocBu(enrollmentId: string, gocSession: string, buId: string, trangThai = "da_xep"): Promise<string> {
    return (await q<{ id: string }>(
      "INSERT INTO lop_hoc.hoc_bu (enrollment_id, buoi_goc_id, buoi_bu_id, trang_thai, xep_by, huy_by, huy_at) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
      [enrollmentId, gocSession, buId, trangThai, adminId, trangThai === "da_huy" ? adminId : null, trangThai === "da_huy" ? new Date() : null],
    ))[0]!.id;
  }
  async function attend(enrollmentId: string, sessionId: string, status: string): Promise<void> {
    await q("INSERT INTO lop_hoc.attendance_records (enrollment_id, cohort_session_id, status) VALUES ($1, $2, $3)", [enrollmentId, sessionId, status]);
  }
  const code = (sessionId: string, at: Date) => computeCheckinCode(SECRET, BigInt(sessionId), checkinWindowIndex(at));
  async function attendanceRows(sessionId: string) {
    return q<{ enrollment_id: string; status: string }>("SELECT enrollment_id::text, status FROM lop_hoc.attendance_records WHERE cohort_session_id = $1 ORDER BY id", [sessionId]);
  }
  async function expectNotFound(run: () => Promise<unknown>) {
    await expect(run()).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(run()).rejects.toBeInstanceOf(HncaException);
  }

  beforeAll(async () => {
    db = new Client({ connectionString: fixtureUrl });
    await db.connect();
    prisma = new PrismaClient({ datasources: { db: { url: apiUrl } } });
    const repo = new CohortsRepository(prisma as never);
    cohorts = new CohortsService(prisma as never, repo, fakeOutbox, new AuditWriterService(), undefined, undefined, fakeCurriculum);
    chungNhan = new ChungNhanService(
      prisma as never, new AuditWriterService(), fakeOutbox, fakeConfig,
      new ChungNhanTaiSanService({ getObjectOrNull: async () => null } as never),
    );

    courseId = (await q<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Khoá học bù HV') RETURNING id", [`hbhv-course-${suffix}`]))[0]!.id;
    versionId = (await q<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'HBHV v1') RETURNING id", [courseId, `hbhv-${suffix}`]))[0]!.id;
    for (let order = 1; order <= 3; order += 1) {
      lessonIds.push((await q<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, $3) RETURNING id", [versionId, order, `Bài ${order}`]))[0]!.id);
    }
    created.lessons.push(...lessonIds);
    // Bài 1 có bài tập: học viên học bù không được thấy đề của lớp sau.
    await q("INSERT INTO lop_hoc.assignments (lesson_id, title, prompt_markdown) VALUES ($1, 'Bài tập 1', 'Làm bài')", [lessonIds[0]]);
    adminId = await user("admin");

    goc = await cohort("goc", [-72, -48, -24]);
    sau = await cohort("sau", [1, 48, 72]);
    buSession = sau.sessions[0]!;
    buStart = (await q<{ session_date: Date }>("SELECT session_date FROM lop_hoc.cohort_sessions WHERE id = $1", [buSession]))[0]!.session_date;
    await q(
      "UPDATE lop_hoc.cohort_sessions SET location_name = 'Phòng A', checkin_secret = $2, release_policy = 'scheduled', released_at = now() - interval '1 hour', meeting_provider = 'zoom', meeting_url = 'https://example.test/phong-bu' WHERE id = $1",
      [buSession, SECRET],
    );
    const trainer = await user("giang-vien");
    await q("INSERT INTO lop_hoc.trainer_assignments (trainer_id, cohort_id, role) VALUES ($1, $2, 'lead_trainer')", [trainer, goc.id]);
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    if (db) {
      await q("DELETE FROM lop_hoc.hoc_bu WHERE enrollment_id = ANY($1::bigint[])", [created.enrollments]).catch(() => undefined);
      await q("DELETE FROM lop_hoc.attendance_records WHERE enrollment_id = ANY($1::bigint[])", [created.enrollments]);
      await q("DELETE FROM lop_hoc.lesson_progress WHERE enrollment_id = ANY($1::bigint[])", [created.enrollments]);
      await q("DELETE FROM lop_hoc.trainer_assignments WHERE cohort_id = ANY($1::bigint[])", [created.cohorts]);
      await q("DELETE FROM lop_hoc.enrollments WHERE id = ANY($1::bigint[])", [created.enrollments]);
      await q("DELETE FROM lop_hoc.cohort_sessions WHERE cohort_id = ANY($1::bigint[])", [created.cohorts]);
      await q("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [created.cohorts]);
      await q("DELETE FROM lop_hoc.assignments WHERE lesson_id = ANY($1::bigint[])", [created.lessons]);
      await q("DELETE FROM lop_hoc.lessons WHERE id = ANY($1::bigint[])", [created.lessons]);
      await q("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [versionId]);
      await q("DELETE FROM lop_hoc.courses WHERE id = $1", [courseId]);
      await q("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])", [created.users]).catch(() => undefined);
      await db.end();
    }
  });

  test("học viên có lịch học bù xem được chi tiết buổi bù (link vào lớp theo luật release) nhưng không thấy đề bài của lớp sau", async () => {
    const userId = await user("xem");
    const enrollment = await enroll(userId, goc.id);
    await hocBu(enrollment, goc.sessions[0]!, buSession);
    const detail = await cohorts.getStudentSessionDetail(BigInt(userId), BigInt(buSession));
    expect(detail.id).toBe(Number(buSession));
    expect(detail.meeting_url).toBe("https://example.test/phong-bu");
    expect(detail.assignment).toBeNull();

    const own = await enroll(await user("lop-sau"), sau.id);
    expect(own).toBeDefined();
    const ownUser = (await q<{ user_id: string }>("SELECT user_id FROM lop_hoc.enrollments WHERE id = $1", [own]))[0]!.user_id;
    const ownDetail = await cohorts.getStudentSessionDetail(BigInt(ownUser), BigInt(buSession));
    expect(ownDetail.assignment).not.toBeNull();
  });

  test("người lạ, lịch bị huỷ, ghi danh gốc đã rút và lịch của người khác đều không mở được chi tiết hay check-in", async () => {
    const stranger = await user("la");
    const cancelledUser = await user("huy");
    const cancelledEnrollment = await enroll(cancelledUser, goc.id);
    await hocBu(cancelledEnrollment, goc.sessions[0]!, buSession, "da_huy");
    const withdrawnUser = await user("rut");
    const withdrawnEnrollment = await enroll(withdrawnUser, goc.id, "withdrawn");
    await hocBu(withdrawnEnrollment, goc.sessions[0]!, buSession);
    const at = new Date(buStart.getTime() + 5 * 60_000);
    for (const userId of [stranger, cancelledUser, withdrawnUser]) {
      await expectNotFound(() => cohorts.getStudentSessionDetail(BigInt(userId), BigInt(buSession)));
      await expectNotFound(() => cohorts.selfCheckIn(BigInt(userId), BigInt(buSession), code(buSession, at), at));
    }
    expect((await attendanceRows(buSession)).filter((row) => [cancelledEnrollment, withdrawnEnrollment].includes(row.enrollment_id))).toEqual([]);
  });

  test("buổi bù đã bị huỷ (cohort_sessions.status = cancelled) ⇒ lịch da_xep vẫn không mở được chi tiết hay check-in", async () => {
    const huy = await cohort("sau-huy", [1], 1);
    const huySession = huy.sessions[0]!;
    await q(
      "UPDATE lop_hoc.cohort_sessions SET checkin_secret = $2, release_policy = 'scheduled', released_at = now() - interval '1 hour', status = 'cancelled' WHERE id = $1",
      [huySession, SECRET],
    );
    const learner = await user("bu-bi-huy");
    const enrollment = await enroll(learner, goc.id);
    await hocBu(enrollment, goc.sessions[1]!, huySession);
    const at = new Date(Date.now() + 61 * 60_000);
    await expectNotFound(() => cohorts.getStudentSessionDetail(BigInt(learner), BigInt(huySession)));
    await expectNotFound(() => cohorts.selfCheckIn(BigInt(learner), BigInt(huySession), code(huySession, at), at));
    expect(await attendanceRows(huySession)).toEqual([]);
  });

  test("check-in buổi bù ghi điểm danh theo ghi danh GỐC và buổi bù; không tạo ghi danh ở lớp sau, không tính lại tiến độ bài học", async () => {
    const userId = await user("diem-danh");
    const enrollment = await enroll(userId, goc.id);
    await hocBu(enrollment, goc.sessions[1]!, buSession);
    const before = (await q<{ n: number }>("SELECT count(*)::int AS n FROM lop_hoc.enrollments WHERE cohort_id = $1", [sau.id]))[0]!.n;
    const at = new Date(buStart.getTime() + 5 * 60_000);
    const result = await cohorts.selfCheckIn(BigInt(userId), BigInt(buSession), code(buSession, at), at);
    expect(result.status).toBe("present");
    expect((await attendanceRows(buSession)).filter((row) => row.enrollment_id === enrollment)).toEqual([{ enrollment_id: enrollment, status: "present" }]);
    expect((await q<{ n: number }>("SELECT count(*)::int AS n FROM lop_hoc.enrollments WHERE cohort_id = $1", [sau.id]))[0]!.n).toBe(before);
    expect((await q<{ n: number }>("SELECT count(*)::int AS n FROM lop_hoc.lesson_progress WHERE enrollment_id = $1", [enrollment]))[0]!.n).toBe(0);
    const later = new Date(at.getTime() + 60_000);
    const again = await cohorts.selfCheckIn(BigInt(userId), BigInt(buSession), code(buSession, later), later);
    expect(again.status).toBe("present");
    expect((await attendanceRows(buSession)).filter((row) => row.enrollment_id === enrollment)).toHaveLength(1);
  });

  test("ghi danh lớp sau đến SAU khi đã xếp học bù: check-in và chi tiết vẫn đi theo lịch học bù, điểm danh ghi vào ghi danh gốc", async () => {
    const userId = await user("ghi-danh-sau");
    const origin = await enroll(userId, goc.id);
    await hocBu(origin, goc.sessions[1]!, buSession);
    const later = await enroll(userId, sau.id);
    const at = new Date(buStart.getTime() + 5 * 60_000);
    const detail = await cohorts.getStudentSessionDetail(BigInt(userId), BigInt(buSession));
    expect(detail.assignment).toBeNull();
    const result = await cohorts.selfCheckIn(BigInt(userId), BigInt(buSession), code(buSession, at), at);
    expect(result.status).toBe("present");
    const rows = await attendanceRows(buSession);
    expect(rows.filter((row) => row.enrollment_id === origin)).toEqual([{ enrollment_id: origin, status: "present" }]);
    expect(rows.filter((row) => row.enrollment_id === later)).toEqual([]);
  });

  describe("chi tiết buổi trả `cohort` là lớp của ghi danh mở cổng", () => {
    const gocCohort = () => ({ id: Number(goc.id), code: `HBHV-goc-${suffix}`, title: "Lớp goc" });
    const sauCohort = () => ({ id: Number(sau.id), code: `HBHV-sau-${suffix}`, title: "Lớp sau" });

    test("ghi danh thường ⇒ lớp chứa buổi", async () => {
      const learner = await user("cohort-thuong");
      await enroll(learner, sau.id);
      expect((await cohorts.getStudentSessionDetail(BigInt(learner), BigInt(buSession))).cohort).toEqual(sauCohort());
    });

    test("học bù ⇒ lớp GỐC, khác lớp chứa buổi", async () => {
      const learner = await user("cohort-hoc-bu");
      await hocBu(await enroll(learner, goc.id), goc.sessions[1]!, buSession);
      expect((await cohorts.getStudentSessionDetail(BigInt(learner), BigInt(buSession))).cohort).toEqual(gocCohort());
    });

    test("ghi danh cả lớp gốc lẫn lớp chứa buổi và có lịch học bù ⇒ lớp GỐC", async () => {
      const learner = await user("cohort-ca-hai-lop");
      await hocBu(await enroll(learner, goc.id), goc.sessions[2]!, buSession);
      await enroll(learner, sau.id);
      expect((await cohorts.getStudentSessionDetail(BigInt(learner), BigInt(buSession))).cohort).toEqual(gocCohort());
    });

    test("lịch học bù đã huỷ, vẫn ghi danh lớp chứa buổi ⇒ lớp chứa buổi", async () => {
      const learner = await user("cohort-bu-da-huy");
      await hocBu(await enroll(learner, goc.id), goc.sessions[0]!, buSession, "da_huy");
      await enroll(learner, sau.id);
      expect((await cohorts.getStudentSessionDetail(BigInt(learner), BigInt(buSession))).cohort).toEqual(sauCohort());
    });
  });

  test("ghi danh gốc completed có lịch học bù: check-in buổi bù thành công, điểm danh ghi vào ghi danh gốc và buổi bù, lần hai giữ một dòng", async () => {
    const userId = await user("completed-diem-danh");
    const origin = await enroll(userId, goc.id, "completed");
    await attend(origin, goc.sessions[1]!, "absent");
    await hocBu(origin, goc.sessions[1]!, buSession);
    const detail = await cohorts.getStudentSessionDetail(BigInt(userId), BigInt(buSession));
    expect(detail.id).toBe(Number(buSession));
    const at = new Date(buStart.getTime() + 5 * 60_000);
    const result = await cohorts.selfCheckIn(BigInt(userId), BigInt(buSession), code(buSession, at), at);
    expect(result.status).toBe("present");
    const mine = (await attendanceRows(buSession)).filter((row) => row.enrollment_id === origin);
    expect(mine).toEqual([{ enrollment_id: origin, status: "present" }]);
    expect(mine).toHaveLength(1);
    expect((await q<{ n: number }>("SELECT count(*)::int AS n FROM lop_hoc.enrollments WHERE cohort_id = $1 AND user_id = $2", [sau.id, userId]))[0]!.n).toBe(0);
    expect((await q<{ n: number }>("SELECT count(*)::int AS n FROM lop_hoc.lesson_progress WHERE enrollment_id = $1", [origin]))[0]!.n).toBe(0);
    const later = new Date(at.getTime() + 60_000);
    await cohorts.selfCheckIn(BigInt(userId), BigInt(buSession), code(buSession, later), later);
    expect((await attendanceRows(buSession)).filter((row) => row.enrollment_id === origin)).toHaveLength(1);
  });

  test("ghi danh gốc suspended, withdrawn, transferred, refunded có lịch học bù, và người lạ: check-in buổi bù bị từ chối, không có dòng điểm danh", async () => {
    const at = new Date(buStart.getTime() + 5 * 60_000);
    const rejected: string[] = [];
    for (const status of ["suspended", "withdrawn", "transferred", "refunded"]) {
      const userId = await user(`goc-${status}`);
      const origin = await enroll(userId, goc.id, status);
      await hocBu(origin, goc.sessions[1]!, buSession);
      await expectNotFound(() => cohorts.selfCheckIn(BigInt(userId), BigInt(buSession), code(buSession, at), at));
      rejected.push(origin);
    }
    const stranger = await user("la-completed");
    await expectNotFound(() => cohorts.selfCheckIn(BigInt(stranger), BigInt(buSession), code(buSession, at), at));
    expect((await attendanceRows(buSession)).filter((row) => rejected.includes(row.enrollment_id))).toHaveLength(0);
  });

  test("ghi danh gốc completed không có lịch học bù: không check-in được buổi của lớp sau", async () => {
    const userId = await user("completed-khong-bu");
    const origin = await enroll(userId, goc.id, "completed");
    const at = new Date(buStart.getTime() + 5 * 60_000);
    await expectNotFound(() => cohorts.selfCheckIn(BigInt(userId), BigInt(buSession), code(buSession, at), at));
    expect((await attendanceRows(buSession)).filter((row) => row.enrollment_id === origin)).toHaveLength(0);
  });

  test("học viên của lớp sau vẫn check-in bằng ghi danh của chính mình; mã sai vẫn bị từ chối với người học bù", async () => {
    const ownUser = await user("lop-sau-checkin");
    const own = await enroll(ownUser, sau.id);
    const makeUpUser = await user("bu-ma-sai");
    const makeUpEnrollment = await enroll(makeUpUser, goc.id);
    await hocBu(makeUpEnrollment, goc.sessions[2]!, buSession);
    const at = new Date(buStart.getTime() + 5 * 60_000);
    await cohorts.selfCheckIn(BigInt(ownUser), BigInt(buSession), code(buSession, at), at);
    expect((await attendanceRows(buSession)).filter((row) => row.enrollment_id === own)).toEqual([{ enrollment_id: own, status: "present" }]);
    await expect(cohorts.selfCheckIn(BigInt(makeUpUser), BigInt(buSession), "000000", at)).rejects.toMatchObject({ code: "INVALID_CHECKIN_CODE" });
    expect((await attendanceRows(buSession)).filter((row) => row.enrollment_id === makeUpEnrollment)).toEqual([]);
  });

  test("người học bù không liệt kê được buổi của lớp sau; lớp gốc liệt kê lịch học bù của chính họ, không của người khác, không lịch đã huỷ", async () => {
    const userId = await user("danh-sach");
    const enrollment = await enroll(userId, goc.id);
    const active = await hocBu(enrollment, goc.sessions[0]!, buSession);
    await hocBu(enrollment, goc.sessions[1]!, sau.sessions[1]!, "da_huy");
    await expect(cohorts.listStudentSessions(BigInt(userId), BigInt(sau.id), 10, null)).rejects.toMatchObject({ code: "COHORT_NOT_FOUND" });
    const items = await cohorts.listStudentHocBu(BigInt(userId), BigInt(goc.id));
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: active, buoi_goc: { so_thu_tu: 1, ten_buoi: "Bài 1" }, buoi_bu: { id: Number(buSession) } });
    const other = await user("danh-sach-khac");
    await enroll(other, goc.id);
    expect(await cohorts.listStudentHocBu(BigInt(other), BigInt(goc.id))).toEqual([]);
    expect(await cohorts.listStudentHocBu(BigInt(userId), BigInt(sau.id))).toEqual([]);
  });

  describe("chứng nhận", () => {
    let certCohort: { id: string; sessions: string[] };
    let makeUp: { id: string; sessions: string[] };

    beforeAll(async () => {
      certCohort = await cohort("cert", [-72, -48, -24]);
      // Bài 1 có bài tập; các ca dưới đây chỉ đo điểm danh nên tắt cờ bắt buộc của buổi 1.
      await q("UPDATE lop_hoc.cohort_sessions SET bai_tap_bat_buoc = false WHERE id = $1", [certCohort.sessions[0]]);
      makeUp = await cohort("cert-bu", [-10], 1);
      const trainer = await user("gv-cert");
      await q("INSERT INTO lop_hoc.trainer_assignments (trainer_id, cohort_id, role) VALUES ($1, $2, 'lead_trainer')", [trainer, certCohort.id]);
    });

    async function verdict(enrollment: string) {
      const view = await chungNhan.list(BigInt(certCohort.id));
      const learner = view.learners.find((row) => row.enrollment_id === enrollment)!;
      return [learner.du_dieu_kien, learner.ly_do];
    }
    async function missing(label: string): Promise<string> {
      const enrollment = await enroll(await user(label), certCohort.id);
      await attend(enrollment, certCohort.sessions[0]!, "present");
      await attend(enrollment, certCohort.sessions[2]!, "present");
      await attend(enrollment, certCohort.sessions[1]!, "excused");
      return enrollment;
    }

    test("vắng buổi 2 chưa học bù ⇒ chưa đủ, ghi rõ trạng thái học bù chua_xep", async () => {
      const enrollment = await missing("cert-chua");
      expect(await verdict(enrollment)).toEqual([false, [{ code: "thieu_diem_danh", buoi: 2, ten_buoi: "Bài 2", trang_thai: "excused", hoc_bu: "chua_xep", hoc_bu_buoi: null }]]);
    });

    test("đã xếp học bù ở lớp sau ⇒ lý do ghi buổi nợ, trạng thái da_xep kèm lớp và thời điểm buổi bù", async () => {
      const sau = await cohort("cert-bu-sau", [48], 1);
      const enrollment = await missing("cert-da-xep");
      await hocBu(enrollment, certCohort.sessions[1]!, sau.sessions[0]!);
      const [thoiDiem] = await q<{ thoi_diem: Date }>("SELECT session_date AS thoi_diem FROM lop_hoc.cohort_sessions WHERE id = $1", [sau.sessions[0]]);
      expect((await verdict(enrollment))[1]).toEqual([
        {
          code: "thieu_diem_danh",
          buoi: 2,
          ten_buoi: "Bài 2",
          trang_thai: "excused",
          hoc_bu: "da_xep",
          hoc_bu_buoi: { lop_id: sau.id, ten_lop: "Lớp cert-bu-sau", thoi_diem: thoiDiem!.thoi_diem.toISOString(), timezone: "Asia/Ho_Chi_Minh" },
        },
      ]);
    });

    test("lý do học bù mang timezone của lớp chứa buổi bù", async () => {
      const tokyo = await cohort("cert-tokyo", [48], 1);
      await q("UPDATE lop_hoc.cohorts SET timezone = 'Asia/Tokyo' WHERE id = $1", [tokyo.id]);
      const enrollment = await missing("cert-tokyo");
      await hocBu(enrollment, certCohort.sessions[1]!, tokyo.sessions[0]!);
      const reasons = (await verdict(enrollment))[1] as Array<{ hoc_bu_buoi: { timezone: string } | null }>;
      expect(reasons.map((reason) => reason.hoc_bu_buoi?.timezone)).toEqual(["Asia/Tokyo"]);
    });

    test("vắng ở buổi bù ⇒ lý do vẫn mang lớp và thời điểm buổi bù để quản trị thấy buổi đã vắng", async () => {
      const enrollment = await missing("cert-vang-chi-tiet");
      await hocBu(enrollment, certCohort.sessions[1]!, makeUp.sessions[0]!);
      const reasons = (await verdict(enrollment))[1] as Array<{ hoc_bu: string; hoc_bu_buoi: { lop_id: string; ten_lop: string } | null }>;
      expect(reasons[0]).toMatchObject({ hoc_bu: "vang_buoi_bu", hoc_bu_buoi: { lop_id: makeUp.id, ten_lop: "Lớp cert-bu" } });
    });

    test("có mặt ở buổi bù ⇒ đủ điều kiện; đi muộn cũng được", async () => {
      for (const status of ["present", "late"]) {
        const enrollment = await missing(`cert-${status}`);
        await hocBu(enrollment, certCohort.sessions[1]!, makeUp.sessions[0]!);
        await attend(enrollment, makeUp.sessions[0]!, status);
        expect(await verdict(enrollment)).toEqual([true, []]);
      }
    });

    test("vắng ở buổi bù (đã kết thúc, không điểm danh hoặc absent) ⇒ vẫn nợ, trạng thái vang_buoi_bu", async () => {
      const noRow = await missing("cert-vang-1");
      await hocBu(noRow, certCohort.sessions[1]!, makeUp.sessions[0]!);
      const absent = await missing("cert-vang-2");
      await hocBu(absent, certCohort.sessions[1]!, makeUp.sessions[0]!);
      await attend(absent, makeUp.sessions[0]!, "absent");
      for (const enrollment of [noRow, absent]) {
        expect((await verdict(enrollment))[1]).toEqual([expect.objectContaining({ code: "thieu_diem_danh", buoi: 2, hoc_bu: "vang_buoi_bu" })]);
      }
    });

    test("buổi bù bị huỷ (status cancelled) không cộng điểm dù lịch còn da_xep và có dòng present; trạng thái buoi_bu_bi_huy", async () => {
      const huy = await cohort("cert-bu-huy", [-10], 1);
      await q("UPDATE lop_hoc.cohort_sessions SET status = 'cancelled' WHERE id = $1", [huy.sessions[0]]);
      const enrollment = await missing("cert-bu-huy");
      await hocBu(enrollment, certCohort.sessions[1]!, huy.sessions[0]!);
      await attend(enrollment, huy.sessions[0]!, "present");
      expect(await verdict(enrollment)).toEqual([false, [expect.objectContaining({ code: "thieu_diem_danh", buoi: 2, hoc_bu: "buoi_bu_bi_huy" })]]);
    });

    test("lịch học bù đã huỷ không cộng điểm dù có dòng điểm danh ở buổi đó; buổi bù chỉ cộng cho đúng buổi vắng đã xếp", async () => {
      const cancelled = await missing("cert-huy");
      await hocBu(cancelled, certCohort.sessions[1]!, makeUp.sessions[0]!, "da_huy");
      await attend(cancelled, makeUp.sessions[0]!, "present");
      expect((await verdict(cancelled))[0]).toBe(false);

      const wrongSession = await enroll(await user("cert-sai-buoi"), certCohort.id);
      await attend(wrongSession, certCohort.sessions[0]!, "present");
      await attend(wrongSession, certCohort.sessions[1]!, "absent");
      await attend(wrongSession, certCohort.sessions[2]!, "absent");
      await hocBu(wrongSession, certCohort.sessions[1]!, makeUp.sessions[0]!);
      await attend(wrongSession, makeUp.sessions[0]!, "present");
      expect(await verdict(wrongSession)).toEqual([false, [{ code: "thieu_diem_danh", buoi: 3, ten_buoi: "Bài 3", trang_thai: "absent", hoc_bu: "chua_xep", hoc_bu_buoi: null }]]);
    });
  });
});
