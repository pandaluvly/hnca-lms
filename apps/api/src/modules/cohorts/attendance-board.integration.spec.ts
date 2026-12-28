import "reflect-metadata";
import { Module, type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import { Client } from "pg";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaExceptionFilter } from "../../common/filters/hnca-exception.filter";
import { AuditWriterService } from "../audit/audit-writer.service";
import { AuthService } from "../auth/auth.service";
import { HNCA_AUTH } from "../auth/auth.tokens";
import { EnrollmentService } from "../enrollment/enrollment.service";
import type { OutboxWriterService } from "../events/outbox-writer.service";
import { CohortSessionsController } from "./cohort-sessions.controller";
import { CohortsRepository } from "./cohorts.repository";
import { CohortsService } from "./cohorts.service";

/**
 * `GET /v1/cohort-sessions/:id/diem-danh` (`.ai/DC-sua-tay-diem-danh.md` T3) qua route HTTP thật, đọc bằng quyền thật của
 * `hnca_api_user`; ghi (ghi đè, chứng nhận, khoảng) dựng bằng `DATABASE_URL` hoặc bằng chính route ghi của T1.
 */

const DATABASE_URL = process.env.DATABASE_URL;
const API_DATABASE_URL = process.env.TEST_HNCA_API_USER_URL;

function assertTestDatabase(url: string | undefined, name: string): string {
  const dbName = /\/([^/?]+)(\?.*)?$/.exec(url ?? "")?.[1];
  if (!url || !dbName || dbName === "hnca" || !dbName.toLowerCase().includes("test")) {
    throw new Error(`${name} must point at a test database; refusing integration test.`);
  }
  return url;
}
const fixtureUrl = assertTestDatabase(DATABASE_URL, "DATABASE_URL");
const apiUrl = assertTestDatabase(API_DATABASE_URL, "TEST_HNCA_API_USER_URL");

const actor = { userId: 0n, email: "admin@example.test", roles: ["academic_admin"] as string[] };
const fakeAuth = { $context: Promise.resolve({ authCookies: { sessionToken: { name: "hnca-test-session" } } }) };
const fakeAuthService = { resolveSessionActor: async () => ({ ...actor }) };
const fakeOutbox = { emit: async () => undefined } as unknown as OutboxWriterService;
const apiPrisma = new PrismaClient({ datasources: { db: { url: apiUrl } } });

@Module({
  controllers: [CohortSessionsController],
  providers: [
    { provide: PrismaService, useValue: apiPrisma },
    CohortsRepository,
    AuditWriterService,
    {
      provide: CohortsService,
      inject: [PrismaService, CohortsRepository, AuditWriterService],
      useFactory: (prisma: PrismaService, repo: CohortsRepository, audit: AuditWriterService) =>
        new CohortsService(prisma, repo, fakeOutbox, audit),
    },
    { provide: EnrollmentService, useValue: {} },
    { provide: AuthService, useValue: fakeAuthService },
    { provide: HNCA_AUTH, useValue: fakeAuth },
  ],
})
class HarnessModule {}

interface BoardLearner {
  enrollment_id: string;
  ho_ten: string;
  status: string | null;
  source: string | null;
  attendance_minutes: number | null;
  vao_luc: string | null;
  checkin_luc: string | null;
  sua_tay: { boi: string; ly_do: string | null; luc: string } | null;
  chung_nhan: { da_cap: boolean; khong_con_du_dieu_kien: boolean; mat_dieu_kien_neu: string[] };
}

interface BoardInterval {
  id: string;
  enrollment_id: string;
  ho_ten: string;
  display_name: string | null;
  gan_tay: { boi: string } | null;
}

interface BoardData {
  buoi: { id: string; da_ket_thuc: boolean; ket_thuc_luc: string; co_zoom: boolean; hoc_qua_zoom: boolean; attendance_status: string | null };
  tong_hop: Record<string, number>;
  hoc_vien: BoardLearner[];
  khoang_chua_khop: unknown[];
  khoang_da_khop: BoardInterval[];
}

interface ApiResponse {
  status: number;
  headers: Headers;
  json: { success: boolean; data?: BoardData; error?: { code: string } };
}

const MA_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

describe("Thẻ Điểm danh của trang buổi quản trị — GET /v1/cohort-sessions/:id/diem-danh, Postgres thật, role hnca_api_user", () => {
  let app: INestApplication;
  let baseUrl: string;
  let db: Client;
  const marker = `sdt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let seq = 0;
  const next = (label: string): string => `${marker}-${label}-${++seq}`;
  let courseId = "";
  let versionId = "";
  const lessonIds: string[] = [];
  let adminUserId = 0n;
  const ADMIN_NAME = "Admin xem điểm danh";
  let trainerUserId = "";
  const cohortIds: string[] = [];
  const sessionIds: string[] = [];
  const userIds: string[] = [];

  beforeAll(async () => {
    db = new Client({ connectionString: fixtureUrl });
    await db.connect();
    actor.userId = BigInt(
      (await db.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id", [`${marker}@example.test`, ADMIN_NAME])).rows[0]!.id,
    );
    adminUserId = actor.userId;
    trainerUserId = (await db.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Giảng viên') RETURNING id", [`${marker}-gv@example.test`])).rows[0]!.id;
    userIds.push(trainerUserId);
    courseId = (await db.query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id", [`${marker}-course`, marker])).rows[0]!.id;
    versionId = (await db.query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $3) RETURNING id", [courseId, `${marker}-v1`, marker])).rows[0]!.id;
    for (const order of [1, 2]) {
      lessonIds.push((await db.query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, $3) RETURNING id", [versionId, order, `B${order}`])).rows[0]!.id);
    }

    const moduleRef = await Test.createTestingModule({ imports: [HarnessModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new HncaExceptionFilter());
    app.setGlobalPrefix("v1");
    await app.listen(0);
    const address = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : address}`;
  });

  afterAll(async () => {
    await app?.close();
    await apiPrisma.$disconnect();
    await db.query("DELETE FROM lop_hoc.chung_nhan WHERE enrollment_id IN (SELECT id FROM lop_hoc.enrollments WHERE cohort_id = ANY($1::bigint[]))", [cohortIds]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.attendance_records WHERE cohort_session_id = ANY($1::bigint[])", [sessionIds]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.zoom_participant_intervals WHERE cohort_session_id = ANY($1::bigint[])", [sessionIds]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.cohort_sessions WHERE id = ANY($1::bigint[])", [sessionIds]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.enrollments WHERE cohort_id = ANY($1::bigint[])", [cohortIds]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [cohortIds]).catch(() => undefined);
    await db.query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])", [userIds]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.lessons WHERE curriculum_version_id = $1", [versionId]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [versionId]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.courses WHERE id = $1", [courseId]).catch(() => undefined);
    await db.end();
  });

  beforeEach(() => {
    actor.userId = adminUserId;
    actor.roles = ["academic_admin"];
  });

  // ---------------------------------------------------------------------------------------------------------------
  // Fixture
  // ---------------------------------------------------------------------------------------------------------------

  async function makeCohort(): Promise<string> {
    const id = (
      await db.query<{ id: string }>(
        "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, $3, DATE '2026-10-16') RETURNING id",
        [courseId, versionId, next("C")],
      )
    ).rows[0]!.id;
    cohortIds.push(id);
    return id;
  }

  /** Buổi thứ `lessonIndex` của lớp. `ended`: kết thúc 1 giờ trước; `zoom`: có `actual_ended_at`. */
  async function makeSession(cohortId: string, options: { lessonIndex?: number; ended?: boolean; zoom?: boolean; status?: "final" | "provisional" | "pending" | null; dayOffset?: number; meetingProvider?: string | null } = {}): Promise<string> {
    const ended = options.ended ?? true;
    const zoom = options.zoom ?? true;
    const status = options.status === undefined ? "final" : options.status;
    const offset = options.dayOffset ?? 0;
    const sessionDate = ended ? `now() - interval '3 hours' + interval '${offset} days'` : "now() + interval '1 day'";
    const id = (
      await db.query<{ id: string }>(
        `INSERT INTO lop_hoc.cohort_sessions
           (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid, status,
            actual_started_at, actual_ended_at, attendance_status, attendance_finalized_at, meeting_provider)
         VALUES ($1, $2, ${sessionDate}, 120, $3, 'scheduled',
            ${zoom ? "now() - interval '2 hours 30 minutes'" : "NULL"}, ${zoom ? "now() - interval '1 hour'" : "NULL"},
            $4, ${status === "final" ? "now() - interval '30 minutes'" : "NULL"}, $5)
         RETURNING id`,
        [cohortId, lessonIds[(options.lessonIndex ?? 1) - 1], next("s"), status, options.meetingProvider ?? null],
      )
    ).rows[0]!.id;
    sessionIds.push(id);
    return id;
  }

  async function makeEnrollment(cohortId: string, name: string, status = "active"): Promise<string> {
    const userId = (await db.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id", [`${next("u")}@example.test`, name])).rows[0]!.id;
    userIds.push(userId);
    return (await db.query<{ id: string }>("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, $3, now()) RETURNING id", [userId, cohortId, status])).rows[0]!.id;
  }

  async function makeAttendance(sessionId: string, enrollmentId: string, status: string, source: string, minutes = 0): Promise<void> {
    await db.query(
      "INSERT INTO lop_hoc.attendance_records (enrollment_id, cohort_session_id, status, source, attendance_minutes) VALUES ($1, $2, $3, $4, $5)",
      [enrollmentId, sessionId, status, source, minutes],
    );
  }

  async function makeInterval(
    sessionId: string,
    options: { enrollmentId?: string; assignedBy?: bigint; name?: string | null; joinMinutesAgo?: number } = {},
  ): Promise<string> {
    const joinMinutesAgo = options.joinMinutesAgo ?? 120;
    return (
      await db.query<{ id: string }>(
        `INSERT INTO lop_hoc.zoom_participant_intervals
           (cohort_session_id, meeting_uuid, enrollment_id, participant_key, display_name, join_at, leave_at, source, assigned_by)
         VALUES ($1, $2, $3, $4, $5, now() - make_interval(mins => $6), now() - make_interval(mins => $7), 'report', $8)
         RETURNING id`,
        [
          sessionId,
          `${marker}-uuid`,
          options.enrollmentId ?? null,
          next("pk"),
          options.name === undefined ? "Khoa iPhone" : options.name,
          joinMinutesAgo,
          joinMinutesAgo - 30,
          options.assignedBy === undefined ? null : options.assignedBy.toString(),
        ],
      )
    ).rows[0]!.id;
  }

  async function makeCertificate(enrollmentId: string, hoTen: string, revoked = false): Promise<void> {
    const ma = Array.from({ length: 12 }, () => MA_ALPHABET[Math.floor(Math.random() * MA_ALPHABET.length)]).join("").replace(/(.{4})(.{4})(.{4})/, "$1-$2-$3");
    await db.query(
      `INSERT INTO lop_hoc.chung_nhan
         (enrollment_id, ma, ho_ten, ten_khoa, ten_lop, so_buoi, ngay_bat_dau, ngay_ket_thuc, ngay_cap, nguoi_ky, pdf, cap_by,
          trang_thai, thu_hoi_at, thu_hoi_by, ly_do_thu_hoi)
       VALUES ($1, $2, $3, 'Khoá', 'Lớp', 2, DATE '2026-10-16', DATE '2026-10-23', DATE '2026-10-24',
               '[{"ho_ten":"Giảng viên","chuc_danh":"Giảng viên"}]'::jsonb, '\\x01'::bytea, $4,
               $5, ${revoked ? "now()" : "NULL"}, ${revoked ? "$4" : "NULL"}, ${revoked ? "'Cấp nhầm'" : "NULL"})`,
      [enrollmentId, ma, hoTen, adminUserId.toString(), revoked ? "da_thu_hoi" : "hieu_luc"],
    );
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Gọi
  // ---------------------------------------------------------------------------------------------------------------

  async function call(method: string, path: string, body?: unknown): Promise<ApiResponse> {
    const response = await fetch(`${baseUrl}/v1${path}`, {
      method,
      headers: { "Content-Type": "application/json", Cookie: "hnca-test-session=session" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, headers: response.headers, json: (await response.json()) as ApiResponse["json"] };
  }

  const board = (sessionId: string): Promise<ApiResponse> => call("GET", `/cohort-sessions/${sessionId}/diem-danh`);
  const override = (sessionId: string, enrollmentId: string, body: unknown): Promise<ApiResponse> =>
    call("PUT", `/cohort-sessions/${sessionId}/attendance/${enrollmentId}`, body);

  function learnerOf(res: ApiResponse, enrollmentId: string): BoardLearner {
    const found = res.json.data!.hoc_vien.find((learner) => learner.enrollment_id === enrollmentId);
    expect(found).toBeDefined();
    return found!;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Đủ trường
  // ---------------------------------------------------------------------------------------------------------------

  test("buổi Zoom có cả bốn loại dòng: đủ trường, tổng hợp, hai danh sách khoảng, sắp theo họ tên", async () => {
    const cohortId = await makeCohort();
    const sessionId = await makeSession(cohortId, { status: "provisional" });
    const bao = await makeEnrollment(cohortId, "Bảo Nguyễn"); // Zoom, present
    const chau = await makeEnrollment(cohortId, "Châu Trần"); // Zoom, late
    const dung = await makeEnrollment(cohortId, "Dũng Lê"); // manual excused (qua route)
    const em = await makeEnrollment(cohortId, "Em Phạm"); // self_checkin absent
    const phuc = await makeEnrollment(cohortId, "Phúc Võ"); // không có dòng
    const giang = await makeEnrollment(cohortId, "Giang Đỗ"); // unknown
    await makeEnrollment(cohortId, "Hà Bị Đình Chỉ", "suspended");
    await makeAttendance(sessionId, bao, "present", "zoom_webhook", 88);
    await makeAttendance(sessionId, chau, "late", "zoom_webhook", 70);
    await makeAttendance(sessionId, em, "absent", "self_checkin", 0);
    await makeAttendance(sessionId, giang, "unknown", "zoom_webhook", 0);
    await makeAttendance(sessionId, dung, "absent", "zoom_webhook", 0);
    expect((await override(sessionId, dung, { status: "excused", ly_do: "Xin nghỉ ốm" })).status).toBe(200);
    // Ghi đè không đổi trạng thái buổi: buổi vẫn `provisional`.
    const free1 = await makeInterval(sessionId, { name: "Galaxy A54", joinMinutesAgo: 100 });
    const registrant = await makeInterval(sessionId, { enrollmentId: bao, name: null, joinMinutesAgo: 140 });
    const registrant2 = await makeInterval(sessionId, { enrollmentId: bao, joinMinutesAgo: 110 });
    const manual = await makeInterval(sessionId, { enrollmentId: chau, assignedBy: adminUserId, name: "Mai Lê", joinMinutesAgo: 90 });

    const res = await board(sessionId);

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const data = res.json.data!;
    expect(data.buoi).toEqual({
      id: sessionId,
      da_ket_thuc: true,
      ket_thuc_luc: expect.any(String),
      co_zoom: true,
      hoc_qua_zoom: false,
      attendance_status: "provisional",
    });
    expect(data.tong_hop).toEqual({ so_hoc_vien: 6, co_mat: 1, muon: 1, vang: 1, co_phep: 1, chua_ro: 2 });
    expect(data.hoc_vien.map((learner) => learner.ho_ten)).toEqual([
      "Bảo Nguyễn", "Châu Trần", "Dũng Lê", "Em Phạm", "Giang Đỗ", "Phúc Võ",
    ]);

    const baoRow = learnerOf(res, bao);
    expect(baoRow).toMatchObject({ status: "present", source: "zoom_webhook", attendance_minutes: 88, sua_tay: null });
    expect(new Date(baoRow.vao_luc!).getTime()).toBeLessThan(Date.now() - 135 * 60_000); // join_at sớm nhất (140 phút trước)
    expect(baoRow.chung_nhan).toEqual({ da_cap: false, khong_con_du_dieu_kien: false, mat_dieu_kien_neu: [] });
    expect(learnerOf(res, chau)).toMatchObject({ status: "late", source: "zoom_webhook" });
    expect(learnerOf(res, dung)).toMatchObject({
      status: "excused",
      source: "manual",
      attendance_minutes: 0,
      vao_luc: null,
      sua_tay: { boi: ADMIN_NAME, ly_do: "Xin nghỉ ốm" },
    });
    expect(typeof learnerOf(res, dung).sua_tay?.luc).toBe("string");
    expect(learnerOf(res, em)).toMatchObject({ status: "absent", source: "self_checkin", sua_tay: null });
    expect(learnerOf(res, giang)).toMatchObject({ status: "unknown" });
    expect(learnerOf(res, phuc)).toMatchObject({ status: null, source: null, attendance_minutes: null, vao_luc: null, sua_tay: null });

    expect(data.khoang_chua_khop).toEqual([
      { id: free1, display_name: "Galaxy A54", join_at: expect.any(String), leave_at: expect.any(String) },
    ]);
    const matched = data.khoang_da_khop;
    expect(matched.map((interval) => interval.id)).toEqual([registrant, registrant2, manual]); // join_at tăng dần
    expect(matched[0]).toMatchObject({ enrollment_id: bao, ho_ten: "Bảo Nguyễn", display_name: null, gan_tay: null });
    expect(matched[2]).toMatchObject({ enrollment_id: chau, ho_ten: "Châu Trần", display_name: "Mai Lê", gan_tay: { boi: ADMIN_NAME } });
  });

  test("sua_tay.ly_do là lý do của lần ghi đè MỚI NHẤT khi đã ghi đè hai lần", async () => {
    const cohortId = await makeCohort();
    const sessionId = await makeSession(cohortId);
    const a = await makeEnrollment(cohortId, "An Hoàng");
    expect((await override(sessionId, a, { status: "excused", ly_do: "Lý do cũ" })).status).toBe(200);
    expect(learnerOf(await board(sessionId), a).sua_tay).toMatchObject({ ly_do: "Lý do cũ" });
    expect((await override(sessionId, a, { status: "present", ly_do: "Lý do mới" })).status).toBe(200);

    const res = await board(sessionId);

    expect(learnerOf(res, a)).toMatchObject({ status: "present", source: "manual", sua_tay: { boi: ADMIN_NAME, ly_do: "Lý do mới" } });
  });

  // ---------------------------------------------------------------------------------------------------------------
  // `.ai/DC-khop-figma-diem-danh.md` T1: hoc_qua_zoom, ket_thuc_luc, checkin_luc
  // ---------------------------------------------------------------------------------------------------------------

  test("hoc_qua_zoom: meeting_provider 'zoom' ⇒ true; NULL ⇒ false (không phải null)", async () => {
    const cohortId = await makeCohort();
    const zoomSession = await makeSession(cohortId, { lessonIndex: 1, meetingProvider: "zoom" });
    const nullSession = await makeSession(cohortId, { lessonIndex: 2, meetingProvider: null });

    const zoom = (await board(zoomSession)).json.data!.buoi;
    const none = (await board(nullSession)).json.data!.buoi;

    expect(zoom.hoc_qua_zoom).toBe(true);
    expect(none.hoc_qua_zoom).toBe(false);
  });

  test("ket_thuc_luc bằng đúng session_date + duration_minutes (so theo epoch ms, cắt xuống mili-giây như `Date`), cả buổi đã và chưa kết thúc", async () => {
    const cohortId = await makeCohort();
    const ended = await makeSession(cohortId, { lessonIndex: 1 });
    const upcoming = await makeSession(cohortId, { lessonIndex: 2, ended: false, zoom: false, status: null });

    for (const sessionId of [ended, upcoming]) {
      const row = (
        await db.query<{ ms: string }>(
          "SELECT floor(extract(epoch FROM session_date + duration_minutes * interval '1 minute') * 1000)::bigint AS ms FROM lop_hoc.cohort_sessions WHERE id = $1",
          [sessionId],
        )
      ).rows[0]!;
      const res = await board(sessionId);
      expect(new Date(res.json.data!.buoi.ket_thuc_luc).getTime()).toBe(Number(row.ms));
    }
  });

  test("checkin_luc: self_checkin ⇒ updated_at của dòng; zoom_webhook và manual ⇒ null", async () => {
    const cohortId = await makeCohort();
    const sessionId = await makeSession(cohortId);
    const selfCheckin = await makeEnrollment(cohortId, "An Tự Check-in");
    const webhook = await makeEnrollment(cohortId, "Bình Theo Zoom");
    const manual = await makeEnrollment(cohortId, "Chi Sửa Tay");
    await makeAttendance(sessionId, selfCheckin, "present", "self_checkin");
    await makeAttendance(sessionId, webhook, "present", "zoom_webhook", 90);
    await makeAttendance(sessionId, manual, "absent", "zoom_webhook");
    expect((await override(sessionId, manual, { status: "excused", ly_do: "Xin nghỉ" })).status).toBe(200);
    const stamp = new Date("2026-10-30T14:05:00.000Z");
    await db.query("UPDATE lop_hoc.attendance_records SET updated_at = $3 WHERE cohort_session_id = $1 AND enrollment_id = $2", [sessionId, selfCheckin, stamp]);
    await db.query("UPDATE lop_hoc.attendance_records SET updated_at = $3 WHERE cohort_session_id = $1 AND enrollment_id = $2", [sessionId, webhook, stamp]);

    const res = await board(sessionId);

    expect(learnerOf(res, selfCheckin).checkin_luc).toBe(stamp.toISOString());
    expect(learnerOf(res, webhook).checkin_luc).toBeNull();
    expect(learnerOf(res, manual)).toMatchObject({ source: "manual", checkin_luc: null });
  });

  // ---------------------------------------------------------------------------------------------------------------
  // Chứng nhận
  // ---------------------------------------------------------------------------------------------------------------

  test("chứng nhận: người đã cấp, đặt absent qua route T1 làm họ thiếu buổi ⇒ khong_con_du_dieu_kien", async () => {
    const cohortId = await makeCohort();
    const s1 = await makeSession(cohortId, { lessonIndex: 1, dayOffset: -7 });
    const s2 = await makeSession(cohortId, { lessonIndex: 2 });
    const issued = await makeEnrollment(cohortId, "Đã Cấp");
    const notIssued = await makeEnrollment(cohortId, "Chưa Cấp");
    const revoked = await makeEnrollment(cohortId, "Bị Thu Hồi");
    for (const enrollmentId of [issued, notIssued, revoked]) {
      await makeAttendance(s1, enrollmentId, "present", "zoom_webhook", 90);
      await makeAttendance(s2, enrollmentId, "present", "zoom_webhook", 90);
    }
    await makeCertificate(issued, "Đã Cấp");
    await makeCertificate(revoked, "Bị Thu Hồi", true);

    const before = await board(s2);
    expect(learnerOf(before, issued).chung_nhan).toEqual({ da_cap: true, khong_con_du_dieu_kien: false, mat_dieu_kien_neu: ["absent", "excused"] });
    expect(learnerOf(before, notIssued).chung_nhan).toEqual({ da_cap: false, khong_con_du_dieu_kien: false, mat_dieu_kien_neu: [] });
    expect(learnerOf(before, revoked).chung_nhan).toEqual({ da_cap: false, khong_con_du_dieu_kien: false, mat_dieu_kien_neu: [] });

    expect((await override(s2, issued, { status: "absent", ly_do: "Vắng không phép" })).status).toBe(200);

    const after = await board(s2);
    expect(learnerOf(after, issued).chung_nhan).toEqual({ da_cap: true, khong_con_du_dieu_kien: true, mat_dieu_kien_neu: [] });
    // Cùng người nhìn từ buổi 1 (họ vẫn có mặt buổi 1): đã không còn đủ điều kiện, và vắng/có phép ở buổi 1 sẽ làm thiếu thêm buổi 1.
    expect(learnerOf(await board(s1), issued).chung_nhan).toEqual({ da_cap: true, khong_con_du_dieu_kien: true, mat_dieu_kien_neu: ["absent", "excused"] });
  });

  test("chứng nhận: người đã cấp đã thiếu một buổi khác ⇒ khong_con_du_dieu_kien, mat_dieu_kien_neu chỉ tính riêng buổi đang xem", async () => {
    const cohortId = await makeCohort();
    await makeSession(cohortId, { lessonIndex: 1, dayOffset: -7 });
    const s2 = await makeSession(cohortId, { lessonIndex: 2 });
    const a = await makeEnrollment(cohortId, "Thiếu Buổi Một");
    await makeAttendance(s2, a, "present", "zoom_webhook", 90);
    await makeCertificate(a, "Thiếu Buổi Một");

    const res = await board(s2);

    // Buổi 1 chưa có điểm danh ⇒ đã không còn đủ điều kiện; với buổi 2, absent/excused là hai trạng thái làm xuất hiện thêm "thiếu buổi 2".
    expect(learnerOf(res, a).chung_nhan).toEqual({ da_cap: true, khong_con_du_dieu_kien: true, mat_dieu_kien_neu: ["absent", "excused"] });
  });

  // ---------------------------------------------------------------------------------------------------------------
  // Điều kiện buổi, quyền, không ghi
  // ---------------------------------------------------------------------------------------------------------------

  test("buổi chưa kết thúc: da_ket_thuc false, co_zoom false, hai danh sách khoảng rỗng", async () => {
    const cohortId = await makeCohort();
    const sessionId = await makeSession(cohortId, { ended: false, zoom: false, status: null });
    const a = await makeEnrollment(cohortId, "Học Viên");

    const res = await board(sessionId);

    expect(res.status).toBe(200);
    expect(res.json.data!.buoi).toEqual({
      id: sessionId,
      da_ket_thuc: false,
      ket_thuc_luc: expect.any(String),
      co_zoom: false,
      hoc_qua_zoom: false,
      attendance_status: null,
    });
    expect(res.json.data!.khoang_chua_khop).toEqual([]);
    expect(res.json.data!.khoang_da_khop).toEqual([]);
    expect(learnerOf(res, a).status).toBeNull();
  });

  test("buổi đã kết thúc nhưng không có Zoom: hai danh sách khoảng rỗng dù bảng có khoảng", async () => {
    const cohortId = await makeCohort();
    const sessionId = await makeSession(cohortId, { zoom: false, status: null });
    const a = await makeEnrollment(cohortId, "Học Trực Tiếp");
    await makeInterval(sessionId);
    await makeInterval(sessionId, { enrollmentId: a });

    const res = await board(sessionId);

    expect(res.json.data!.buoi).toMatchObject({ da_ket_thuc: true, co_zoom: false });
    expect(res.json.data!.khoang_chua_khop).toEqual([]);
    expect(res.json.data!.khoang_da_khop).toEqual([]);
    expect(learnerOf(res, a).vao_luc).toBeNull();
  });

  test("trainer và mentor ⇒ 403 FORBIDDEN; buổi không tồn tại ⇒ 404 SESSION_NOT_FOUND", async () => {
    const cohortId = await makeCohort();
    const sessionId = await makeSession(cohortId);
    for (const role of ["trainer", "mentor"]) {
      actor.userId = BigInt(trainerUserId);
      actor.roles = [role];
      const res = await board(sessionId);
      expect(res.status).toBe(403);
      expect(res.json.error?.code).toBe("FORBIDDEN");
    }
    actor.userId = adminUserId;
    actor.roles = ["super_admin"];
    expect((await board(sessionId)).status).toBe(200);
    const missing = await board("999999999");
    expect(missing.status).toBe(404);
    expect(missing.json.error?.code).toBe("SESSION_NOT_FOUND");
  });

  test("route đọc không ghi gì: số dòng audit, điểm danh, khoảng và trạng thái buổi giữ nguyên", async () => {
    const cohortId = await makeCohort();
    const sessionId = await makeSession(cohortId);
    const a = await makeEnrollment(cohortId, "Chỉ Đọc");
    await makeAttendance(sessionId, a, "absent", "zoom_webhook");
    await makeInterval(sessionId);
    const snapshot = async () =>
      JSON.stringify([
        (await db.query("SELECT count(*) FROM he_thong.audit_logs WHERE resource_id = $1", [sessionId])).rows,
        (await db.query("SELECT * FROM lop_hoc.attendance_records WHERE cohort_session_id = $1 ORDER BY id", [sessionId])).rows,
        (await db.query("SELECT * FROM lop_hoc.zoom_participant_intervals WHERE cohort_session_id = $1 ORDER BY id", [sessionId])).rows,
        (await db.query("SELECT * FROM lop_hoc.cohort_sessions WHERE id = $1", [sessionId])).rows,
      ]);
    const before = await snapshot();

    expect((await board(sessionId)).status).toBe(200);

    expect(await snapshot()).toBe(before);
  });
});
