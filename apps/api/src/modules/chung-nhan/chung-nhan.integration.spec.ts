import "reflect-metadata";
import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { Client } from "pg";
import { PrismaModule } from "../../common/database/prisma.module";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaExceptionFilter } from "../../common/filters/hnca-exception.filter";
import { AuthGuard } from "../../common/guards/auth.guard";
import { CohortResourceGuard } from "../../common/guards/cohort-resource.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { AuditWriterService } from "../audit/audit-writer.service";
import { AuthService } from "../auth/auth.service";
import { HNCA_AUTH } from "../auth/auth.tokens";
import { SESSION_VERIFIER_PORT, type SessionVerifierPort, type VerifiedSession } from "../auth/session-verifier.port";
import { CohortsRepository } from "../cohorts/cohorts.repository";
import { CohortsService } from "../cohorts/cohorts.service";
import { CommercialService } from "../commercial/commercial.service";
import { CurriculumService } from "../curriculum/curriculum.service";
import { EnrollmentRepository } from "../enrollment/enrollment.repository";
import { EnrollmentService } from "../enrollment/enrollment.service";
import { EscalationsService } from "../escalations/escalations.service";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { SubmissionsRepository } from "../submissions/submissions.repository";
import { SubmissionsService } from "../submissions/submissions.service";
import { UsersModule } from "../users/users.module";
import { ChungNhanAdminController, ChungNhanPublicController } from "./chung-nhan.controller";
import { chungNhanEventId } from "./chung-nhan.event-id";
import { ChungNhanService } from "./chung-nhan.service";
import { ChungNhanTaiSanService } from "./chung-nhan-tai-san";
import { R2Client } from "../storage/r2.client";

/**
 * HTTP + PostgreSQL thật. Ứng dụng nối DB bằng role hẹp `hnca_api_user`; fixture và kiểm tra đi
 * qua kết nối chủ sở hữu.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const API_DATABASE_URL = process.env.TEST_HNCA_API_USER_URL;
const COOKIE = "hnca-chung-nhan-session";
const sessions = new Map<string, VerifiedSession>();
const fakeAuth = { $context: Promise.resolve({ authCookies: { sessionToken: { name: COOKIE } } }) };
const fakeVerifier: SessionVerifierPort = { verifySession: async (token) => sessions.get(token) ?? null };
const WEB_BASE_URL = "https://app.chungnhan-test.example";

function assertTestDatabase(url: string | undefined): asserts url is string {
  const name = /\/([^/?]+)(?:\?.*)?$/.exec(url ?? "")?.[1];
  if (!name || name === "hnca" || !name.toLowerCase().includes("test")) throw new Error("chung-nhan integration requires explicitly named test databases.");
}
if (!DATABASE_URL || !API_DATABASE_URL) throw new Error("chung-nhan integration requires DATABASE_URL and TEST_HNCA_API_USER_URL.");
assertTestDatabase(DATABASE_URL);
assertTestDatabase(API_DATABASE_URL);

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), PrismaModule, UsersModule],
  controllers: [ChungNhanAdminController, ChungNhanPublicController],
  providers: [
    AuthGuard, RbacGuard, CohortResourceGuard, AuthService,
    CohortsRepository, CohortsService, EnrollmentRepository, EnrollmentService,
    AuditWriterService, OutboxWriterService, ChungNhanService, ChungNhanTaiSanService,
    { provide: R2Client, useValue: { getObjectOrNull: async () => null } },
    { provide: HNCA_AUTH, useValue: fakeAuth },
    { provide: SESSION_VERIFIER_PORT, useValue: fakeVerifier },
    { provide: CommercialService, useValue: {} },
    { provide: EscalationsService, useValue: { countOpenTicketsForCohort: async () => 0 } },
    { provide: CurriculumService, useValue: {} },
    { provide: SubmissionsRepository, useValue: {} },
    { provide: SubmissionsService, useValue: {} },
  ],
})
class ChungNhanHarnessModule {}

type Json = { success?: boolean; data?: Record<string, unknown>; error?: { code?: string; message?: string } };
type LearnerView = {
  enrollment_id: string; ho_ten: string; du_dieu_kien: boolean;
  ly_do: Array<{ code: string; buoi?: number; trang_thai?: string }>;
  chung_nhan: { id: string; ma: string; trang_thai: string } | null;
};

/** pdf.js cache font theo tên; nạp `pdf-parse` mới cho mỗi PDF để bản giải mã không lẫn nhau. */
function pdfText(data: Buffer): Promise<string> {
  let parse: ((buffer: Buffer) => Promise<{ text: string }>) | undefined;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    parse = require("pdf-parse/lib/pdf-parse.js") as typeof parse;
  });
  return parse!(data).then((result) => result.text.normalize("NFC"));
}

jest.setTimeout(120_000);

/** Phần thân lỗi so được giữa hai request: `correlation_id` là mã riêng của từng request. */
function errorBody(json: Json): unknown {
  const { correlation_id: _omit, ...error } = (json.error ?? {}) as Record<string, unknown>;
  return { success: json.success, error };
}

describe("Chứng nhận hoàn thành — HTTP + PostgreSQL thật as hnca_api_user", () => {
  let app: INestApplication;
  let service: ChungNhanService;
  let db: Client;
  let baseUrl: string;
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const ids = { users: [] as string[], cohorts: [] as string[], enrollments: [] as string[], courses: [] as string[], versions: [] as string[], lessons: [] as string[] };
  const tokens: Record<string, string> = {};
  let courseId = "";
  let versionId = "";
  const lessonIds: string[] = [];
  const HOUR = 60 * 60_000;

  async function query<T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
    return (await db.query<T>(text, values)).rows;
  }
  async function user(label: string, role: string | null, hoTen: string, danhXung: string | null = null): Promise<string> {
    const authUserId = role ? `auth-cn-${label}-${suffix}` : null;
    const email = `cn-${label}-${suffix}@example.test`;
    const id = (await query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten, danh_xung, auth_user_id) VALUES ($1, $2, $3, $4) RETURNING id", [email, hoTen, danhXung, authUserId]))[0]!.id;
    ids.users.push(id);
    if (role && authUserId) {
      await query("INSERT INTO he_thong.user_roles (user_id, role) VALUES ($1, $2)", [id, role]);
      const token = `cn-${label}-${suffix}`;
      tokens[label] = token;
      sessions.set(token, { authUserId, verifiedEmail: email });
    }
    return id;
  }
  async function cohort(label: string, options: { sessionOffsetsHours: number[]; status?: string; leads?: string[]; cancelledOffsetHours?: number } ): Promise<{ id: string; sessions: string[]; cancelled: string | null }> {
    const id = (await query<{ id: string }>(
      "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, status) VALUES ($1, $2, $3, $4, current_date, $5) RETURNING id",
      [courseId, versionId, `CN-${label}-${suffix}`, `Lớp ${label}`, options.status ?? "completed"],
    ))[0]!.id;
    ids.cohorts.push(id);
    const sessionIds: string[] = [];
    for (const [index, offset] of options.sessionOffsetsHours.entries()) {
      sessionIds.push((await query<{ id: string }>(
        "INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid, status) VALUES ($1, $2, $3, 60, $4, 'completed') RETURNING id",
        [id, lessonIds[index], new Date(Date.now() + offset * HOUR), `cn-${label}-${index}-${suffix}`],
      ))[0]!.id);
    }
    let cancelled: string | null = null;
    if (options.cancelledOffsetHours !== undefined) {
      cancelled = (await query<{ id: string }>(
        "INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid, status) VALUES ($1, $2, $3, 60, $4, 'cancelled') RETURNING id",
        [id, lessonIds[3], new Date(Date.now() + options.cancelledOffsetHours * HOUR), `cn-${label}-cancelled-${suffix}`],
      ))[0]!.id;
    }
    for (const lead of options.leads ?? []) {
      await query("INSERT INTO lop_hoc.trainer_assignments (trainer_id, cohort_id, role) VALUES ($1, $2, 'lead_trainer')", [lead, id]);
    }
    return { id, sessions: sessionIds, cancelled };
  }
  async function enroll(userId: string, cohortId: string, status = "active"): Promise<string> {
    const id = (await query<{ id: string }>("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, $3, now()) RETURNING id", [userId, cohortId, status]))[0]!.id;
    ids.enrollments.push(id);
    return id;
  }
  async function attend(enrollmentId: string, sessionId: string, status: string): Promise<void> {
    await query("INSERT INTO lop_hoc.attendance_records (enrollment_id, cohort_session_id, status) VALUES ($1, $2, $3)", [enrollmentId, sessionId, status]);
  }
  async function submit(enrollmentId: string, status = "submitted", lessonIndex = 0): Promise<void> {
    await query(
      "INSERT INTO lop_hoc.assignment_submissions (enrollment_id, assignment_id, attempt_no, submission_text, status, superseded_at) VALUES ($1, (SELECT id FROM lop_hoc.assignments WHERE lesson_id = $2), 1, 'bai nop', $3, $4)",
      [enrollmentId, lessonIds[lessonIndex], status, status === "superseded" ? new Date() : null],
    );
  }
  async function fullAttendance(enrollmentId: string, sessionIds: string[]): Promise<void> {
    for (const sessionId of sessionIds) await attend(enrollmentId, sessionId, "present");
  }
  async function request(label: string | null, method: string, path: string, body?: unknown): Promise<{ status: number; json: Json; text: string; headers: Headers; raw: Buffer }> {
    const response = await fetch(`${baseUrl}/v1${path}`, {
      method,
      headers: { ...(label ? { Cookie: `${COOKIE}=${tokens[label]}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const raw = Buffer.from(await response.arrayBuffer());
    const text = raw.toString("utf8");
    let json: Json = {};
    try { json = JSON.parse(text) as Json; } catch { /* pdf */ }
    return { status: response.status, json, text, headers: response.headers, raw };
  }
  async function learners(label: string, cohortId: string): Promise<Record<string, LearnerView>> {
    const response = await request(label, "GET", `/cohorts/${cohortId}/chung-nhan`);
    expect(response.status).toBe(200);
    const rows = response.json.data!.learners as LearnerView[];
    return Object.fromEntries(rows.map((row) => [row.ho_ten, row]));
  }
  async function certificateCount(cohortId: string): Promise<number> {
    return (await query<{ n: number }>("SELECT count(*)::int AS n FROM lop_hoc.chung_nhan cn JOIN lop_hoc.enrollments e ON e.id = cn.enrollment_id WHERE e.cohort_id = $1", [cohortId]))[0]!.n;
  }
  async function eventCount(cohortId: string): Promise<number> {
    return (await query<{ n: number }>("SELECT count(*)::int AS n FROM he_thong.outbox_events WHERE event_type = 'chung_nhan.issued' AND payload_json->>'cohort_id' = $1", [cohortId]))[0]!.n;
  }

  let leadA = "";
  let leadB = "";

  beforeAll(async () => {
    process.env.HNCA_WEB_BASE_URL = WEB_BASE_URL;
    db = new Client({ connectionString: DATABASE_URL });
    await db.connect();
    courseId = (await query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Khoá cơ bản — Ứng dụng AI') RETURNING id", [`cn-course-${suffix}`]))[0]!.id;
    ids.courses.push(courseId);
    versionId = (await query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title, status) VALUES ($1, $2, 'CN version', 'draft') RETURNING id", [courseId, `cn-${suffix}`]))[0]!.id;
    ids.versions.push(versionId);
    for (let order = 1; order <= 4; order += 1) {
      const lessonId = (await query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title, completion_policy) VALUES ($1, $2, $3, 'manual') RETURNING id", [versionId, order, `Bài ${order}`]))[0]!.id;
      lessonIds.push(lessonId);
      ids.lessons.push(lessonId);
    }
    await query("INSERT INTO lop_hoc.assignments (lesson_id, title, prompt_markdown) VALUES ($1, 'Bài tập', 'Làm bài')", [lessonIds[0]]);
    await query("INSERT INTO lop_hoc.assignments (lesson_id, title, prompt_markdown) VALUES ($1, 'Bài tập buổi sau', 'Làm bài sau')", [lessonIds[3]]);
    await query("UPDATE lop_hoc.curriculum_versions SET status = 'published' WHERE id = $1", [versionId]);

    leadA = await user("lead-a", "trainer", "Trần Văn Minh");
    leadB = await user("lead-b", "trainer", "Lê Thị Ánh Tuyết");
    await user("admin", "academic_admin", "Quản trị");
    await user("student", "student", "Học viên đăng nhập");

    const saved = process.env.DATABASE_URL;
    process.env.DATABASE_URL = API_DATABASE_URL;
    try {
      const moduleRef = await Test.createTestingModule({ imports: [ChungNhanHarnessModule] }).compile();
      service = moduleRef.get(ChungNhanService);
      app = moduleRef.createNestApplication();
    } finally { process.env.DATABASE_URL = saved; }
    app.useGlobalFilters(new HncaExceptionFilter());
    app.setGlobalPrefix("v1");
    await app.listen(0);
    const address = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : address}`;
  });

  afterAll(async () => {
    sessions.clear();
    if (app) await app.close();
    if (db && ids.cohorts.length) {
      await query("DELETE FROM he_thong.outbox_events WHERE event_type = 'chung_nhan.issued' AND payload_json->>'cohort_id' = ANY($1::text[])", [ids.cohorts]);
      await query("DELETE FROM lop_hoc.chung_nhan WHERE enrollment_id = ANY($1::bigint[])", [ids.enrollments]);
      await query("DELETE FROM lop_hoc.assignment_submissions WHERE enrollment_id = ANY($1::bigint[])", [ids.enrollments]);
      await query("DELETE FROM lop_hoc.attendance_records WHERE enrollment_id = ANY($1::bigint[])", [ids.enrollments]);
      await query("DELETE FROM lop_hoc.trainer_assignments WHERE cohort_id = ANY($1::bigint[])", [ids.cohorts]);
      await query("DELETE FROM lop_hoc.enrollments WHERE id = ANY($1::bigint[])", [ids.enrollments]);
      await query("DELETE FROM lop_hoc.cohort_sessions WHERE cohort_id = ANY($1::bigint[])", [ids.cohorts]);
      await query("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [ids.cohorts]);
      await query("DELETE FROM lop_hoc.assignments WHERE lesson_id = ANY($1::bigint[])", [ids.lessons]);
      await query("DELETE FROM lop_hoc.lessons WHERE id = ANY($1::bigint[])", [ids.lessons]);
      await query("DELETE FROM lop_hoc.curriculum_versions WHERE id = ANY($1::bigint[])", [ids.versions]);
      await query("DELETE FROM lop_hoc.courses WHERE id = ANY($1::bigint[])", [ids.courses]);
      await query("DELETE FROM he_thong.user_roles WHERE user_id = ANY($1::bigint[])", [ids.users]);
      // Audit logs are append-only and can retain an actor FK in the shared test DB.
      await query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])", [ids.users]).catch(() => undefined);
      await db.end();
    }
  });

  test("ứng dụng nối DB bằng hnca_api_user, không phải chủ sở hữu fixture", async () => {
    expect((await app.get(PrismaService).$queryRaw<Array<{ current_user: string }>>`SELECT current_user`)[0]?.current_user).toBe("hnca_api_user");
  });

  test("bảng điều kiện: present/late đủ; excused, absent, unknown, thiếu dòng, bài bị thay thế, ghi danh rút hiện kèm lý do ghi danh không hợp lệ; buổi huỷ bị bỏ qua", async () => {
    const c = await cohort("dk", { sessionOffsetsHours: [-72, -48, -24], cancelledOffsetHours: -12, leads: [leadA] });
    const ok = await enroll(await user("hv-ok", null, "HV Dat"), c.id);
    const late = await enroll(await user("hv-late", null, "HV Tre"), c.id);
    const excused = await enroll(await user("hv-excused", null, "HV Co Phep"), c.id);
    const absent = await enroll(await user("hv-absent", null, "HV Vang"), c.id);
    const unknown = await enroll(await user("hv-unknown", null, "HV Chua Biet"), c.id);
    const missing = await enroll(await user("hv-missing", null, "HV Thieu Dong"), c.id);
    const noSubmission = await enroll(await user("hv-no-sub", null, "HV Chua Nop"), c.id);
    const superseded = await enroll(await user("hv-superseded", null, "HV Bai Cu"), c.id);
    const withdrawn = await enroll(await user("hv-withdrawn", null, "HV Rut Lui"), c.id, "withdrawn");
    const completed = await enroll(await user("hv-completed", null, "HV Hoan Tat"), c.id, "completed");

    for (const enrollment of [ok, excused, absent, unknown, missing, noSubmission, superseded, withdrawn, completed]) await submit(enrollment);
    await submit(late, "needs_revision");
    await submit(superseded, "superseded");
    await query("DELETE FROM lop_hoc.assignment_submissions WHERE enrollment_id = $1 AND status <> 'superseded'", [superseded]);

    await fullAttendance(ok, c.sessions);
    await attend(late, c.sessions[0]!, "present");
    await attend(late, c.sessions[1]!, "late");
    await attend(late, c.sessions[2]!, "present");
    await attend(late, c.cancelled!, "absent");
    await attend(excused, c.sessions[0]!, "present");
    await attend(excused, c.sessions[1]!, "excused");
    await attend(excused, c.sessions[2]!, "present");
    await attend(absent, c.sessions[0]!, "absent");
    await attend(absent, c.sessions[1]!, "present");
    await attend(absent, c.sessions[2]!, "present");
    await attend(unknown, c.sessions[0]!, "present");
    await attend(unknown, c.sessions[1]!, "present");
    await attend(unknown, c.sessions[2]!, "unknown");
    await attend(missing, c.sessions[0]!, "present");
    await attend(missing, c.sessions[1]!, "present");
    await fullAttendance(noSubmission, c.sessions);
    await fullAttendance(superseded, c.sessions);
    await fullAttendance(withdrawn, c.sessions);
    await fullAttendance(completed, c.sessions);

    const response = await request("admin", "GET", `/cohorts/${c.id}/chung-nhan`);
    expect(response.json.data!.gate).toEqual({ open: true, ly_do: [] });
    const byName = await learners("admin", c.id);
    const verdict = (name: string) => [byName[name]?.du_dieu_kien, byName[name]?.ly_do];
    expect(verdict("HV Dat")).toEqual([true, []]);
    expect(verdict("HV Tre")).toEqual([true, []]);
    expect(verdict("HV Hoan Tat")).toEqual([true, []]);
    expect(verdict("HV Co Phep")).toEqual([false, [{ code: "thieu_diem_danh", buoi: 2, ten_buoi: expect.any(String), trang_thai: "excused", hoc_bu: "chua_xep", hoc_bu_buoi: null }]]);
    expect(verdict("HV Vang")).toEqual([false, [{ code: "thieu_diem_danh", buoi: 1, ten_buoi: expect.any(String), trang_thai: "absent", hoc_bu: "chua_xep", hoc_bu_buoi: null }]]);
    expect(verdict("HV Chua Biet")).toEqual([false, [{ code: "thieu_diem_danh", buoi: 3, ten_buoi: expect.any(String), trang_thai: "unknown", hoc_bu: "chua_xep", hoc_bu_buoi: null }]]);
    expect(verdict("HV Thieu Dong")).toEqual([false, [{ code: "thieu_diem_danh", buoi: 3, ten_buoi: expect.any(String), trang_thai: "chua_ghi", hoc_bu: "chua_xep", hoc_bu_buoi: null }]]);
    expect(verdict("HV Chua Nop")).toEqual([true, []]);
    expect(verdict("HV Bai Cu")).toEqual([false, [{ code: "chua_nop_bai", buoi: 1 }]]);
    expect(verdict("HV Rut Lui")).toEqual([false, [{ code: "ghi_danh_khong_hop_le", trang_thai: "withdrawn" }]]);
    expect(response.json.data!.learners).toHaveLength(10);
    expect(response.json.data!.so_du_dieu_kien).toBe(4);
  });

  test("bài tập bắt buộc theo buổi: chỉ buổi chưa huỷ, cờ bật, bài học có bài tập mới đòi bài nộp chưa bị thay thế của chính ghi danh", async () => {
    {
      const c = await cohort("btbb", { sessionOffsetsHours: [-72, -48, -24], leads: [leadA] });
      await query("UPDATE lop_hoc.cohort_sessions SET lesson_id = $2 WHERE id = $1", [c.sessions[1], lessonIds[3]]);
      const other = await cohort("btbb-khac", { sessionOffsetsHours: [-72, -48, -24], leads: [leadA] });
      const optional = await enroll(await user("btbb-optional", null, "HV Dat Buoi 1"), c.id);
      const onlySecond = await enroll(await user("btbb-second", null, "HV Chi Nop Buoi 2"), c.id);
      const supersededFirst = await enroll(await user("btbb-superseded", null, "HV Buoi 1 Bi Thay"), c.id);
      const nothing = await enroll(await user("btbb-nothing", null, "HV Khong Nop"), c.id);
      const mate = await enroll(await user("btbb-mate", null, "HV Lop Khac"), other.id);
      for (const enrollment of [optional, onlySecond, supersededFirst, nothing]) await fullAttendance(enrollment, c.sessions);
      await fullAttendance(mate, other.sessions);

      await submit(optional, "submitted", 0);
      await submit(onlySecond, "submitted", 3);
      await submit(supersededFirst, "superseded", 0);
      await submit(supersededFirst, "passed", 3);
      await submit(mate, "submitted", 0);
      await query("UPDATE lop_hoc.cohort_sessions SET bai_tap_bat_buoc = false WHERE id = $1", [c.sessions[1]]);

      let byName = await learners("admin", c.id);
      const verdict = (name: string) => [byName[name]?.du_dieu_kien, byName[name]?.ly_do];
      expect(verdict("HV Dat Buoi 1")).toEqual([true, []]);
      expect(verdict("HV Chi Nop Buoi 2")).toEqual([false, [{ code: "chua_nop_bai", buoi: 1 }]]);
      expect(verdict("HV Buoi 1 Bi Thay")).toEqual([false, [{ code: "chua_nop_bai", buoi: 1 }]]);
      expect(verdict("HV Khong Nop")).toEqual([false, [{ code: "chua_nop_bai", buoi: 1 }]]);

      await query("UPDATE lop_hoc.cohort_sessions SET bai_tap_bat_buoc = true WHERE id = $1", [c.sessions[1]]);
      byName = await learners("admin", c.id);
      expect(verdict("HV Dat Buoi 1")).toEqual([false, [{ code: "chua_nop_bai", buoi: 2 }]]);
      expect(verdict("HV Chi Nop Buoi 2")).toEqual([false, [{ code: "chua_nop_bai", buoi: 1 }]]);
      expect(verdict("HV Khong Nop")).toEqual([false, [{ code: "chua_nop_bai", buoi: 1 }, { code: "chua_nop_bai", buoi: 2 }]]);

      await query("UPDATE lop_hoc.cohort_sessions SET status = 'cancelled' WHERE id = $1", [c.sessions[1]]);
      byName = await learners("admin", c.id);
      expect(verdict("HV Dat Buoi 1")).toEqual([true, []]);
      expect(verdict("HV Khong Nop")).toEqual([false, [{ code: "chua_nop_bai", buoi: 1 }]]);
    }
  });

  test("cổng lớp: còn buổi chưa kết thúc, thiếu giảng viên chính, lớp lưu trữ đều chặn mọi người và POST không cấp gì", async () => {
    const upcoming = await cohort("sap-hoc", { sessionOffsetsHours: [-48, 24], leads: [leadA] });
    const noLead = await cohort("khong-gv", { sessionOffsetsHours: [-48, -24] });
    const archived = await cohort("luu-tru", { sessionOffsetsHours: [-48, -24], status: "archived", leads: [leadA] });
    const noSessions = await cohort("khong-buoi", { sessionOffsetsHours: [], leads: [leadA] });
    const expected: Array<[{ id: string; sessions: string[] }, string]> = [
      [upcoming, "con_buoi_chua_ket_thuc"], [noLead, "chua_co_giang_vien"], [archived, "lop_da_luu_tru"], [noSessions, "khong_co_buoi_hoc"],
    ];
    for (const [c, reason] of expected) {
      const enrollment = await enroll(await user(`gate-${reason}`, null, `HV Cong ${reason}`), c.id);
      await fullAttendance(enrollment, c.sessions);
      await submit(enrollment);
      const response = await request("admin", "GET", `/cohorts/${c.id}/chung-nhan`);
      expect(response.json.data!.gate).toEqual({ open: false, ly_do: [reason] });
      expect(response.json.data!.so_du_dieu_kien).toBe(0);
      const issued = await request("admin", "POST", `/cohorts/${c.id}/chung-nhan`, {});
      expect(issued.status).toBe(201);
      expect((issued.json.data!.issued as unknown[]).length).toBe(0);
      expect(await certificateCount(c.id)).toBe(0);
      expect(await eventCount(c.id)).toBe(0);
    }
  });

  test("cấp hai lần liên tiếp: lần hai không cấp thêm; mỗi học viên một chứng nhận, một event, PDF đọc ngược đúng", async () => {
    const c = await cohort("cap-2-lan", { sessionOffsetsHours: [-72, -48, -24], leads: [leadA, leadB] });
    const hv1 = await enroll(await user("cap-1", null, "Nguyễn Thị Hằng", "chi"), c.id);
    const hv2 = await enroll(await user("cap-2", null, "Đặng Vũ Quỳnh"), c.id);
    const hv3 = await enroll(await user("cap-3", null, "Chưa Đủ"), c.id);
    for (const enrollment of [hv1, hv2, hv3]) await submit(enrollment);
    await fullAttendance(hv1, c.sessions);
    await fullAttendance(hv2, c.sessions);
    await attend(hv3, c.sessions[0]!, "present");

    const first = await request("admin", "POST", `/cohorts/${c.id}/chung-nhan`, {});
    expect(first.status).toBe(201);
    const issued = first.json.data!.issued as Array<{ enrollment_id: string; ma: string }>;
    expect(issued.map((row) => row.enrollment_id).sort()).toEqual([hv1, hv2].sort());
    expect(issued.every((row) => /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){2}$/.test(row.ma))).toBe(true);
    expect(first.json.data!.skipped_already_issued).toBe(0);

    const second = await request("admin", "POST", `/cohorts/${c.id}/chung-nhan`, {});
    expect((second.json.data!.issued as unknown[]).length).toBe(0);
    expect(second.json.data!.skipped_already_issued).toBe(2);
    expect(await certificateCount(c.id)).toBe(2);
    expect(await eventCount(c.id)).toBe(2);

    const event = (await query<{ payload_json: Record<string, string>; aggregate_type: string }>("SELECT payload_json, aggregate_type FROM he_thong.outbox_events WHERE event_type = 'chung_nhan.issued' AND payload_json->>'cohort_id' = $1 ORDER BY id LIMIT 1", [c.id]))[0]!;
    expect(Object.keys(event.payload_json).sort()).toEqual(["chung_nhan_id", "cohort_id", "user_id"]);
    expect(event.aggregate_type).toBe("chung_nhan");
    const events = await query<{ event_id: string; aggregate_id: string }>("SELECT event_id::text, aggregate_id::text FROM he_thong.outbox_events WHERE event_type = 'chung_nhan.issued' AND payload_json->>'cohort_id' = $1", [c.id]);
    expect(events).toHaveLength(2);
    for (const row of events) expect(row.event_id).toBe(chungNhanEventId(BigInt(row.aggregate_id)));
    await expect(query(
      "INSERT INTO he_thong.outbox_events (event_id, event_type, aggregate_type, aggregate_id, payload_json) VALUES ($1, 'chung_nhan.issued', 'chung_nhan', $2, '{}'::jsonb)",
      [events[0]!.event_id, events[0]!.aggregate_id],
    )).rejects.toMatchObject({ code: "23505" });
    expect((await query<{ n: number }>("SELECT count(*)::int AS n FROM he_thong.audit_logs WHERE action = 'web.chung_nhan.issue' AND resource_id = $1", [c.id]))[0]!.n).toBe(1);

    const ma = issued.find((row) => row.enrollment_id === hv1)!.ma;
    const pdf = await request(null, "GET", `/chung-nhan/${ma}/pdf`);
    expect(pdf.status).toBe(200);
    const text = await pdfText(pdf.raw);
    for (const expected of [
      "Nguyễn Thị Hằng", "Khoá cơ bản — Ứng dụng AI", `Lớp Lớp cap-2-lan · 3 buổi`, `Mã ${ma} · Cấp ngày`,
      "app.chungnhan-test.example/chung-nhan/", "Trần Văn Minh", "Lê Thị Ánh Tuyết",
    ]) expect(text).toContain(expected);
    expect(text.toLowerCase()).not.toContain("otanic");
  });

  test("hai yêu cầu cấp đồng thời trên hai kết nối: đúng một chứng nhận và một event cho mỗi học viên", async () => {
    const c = await cohort("dong-thoi", { sessionOffsetsHours: [-72, -48, -24], leads: [leadA] });
    const enrollments: string[] = [];
    for (let index = 0; index < 4; index += 1) {
      const enrollment = await enroll(await user(`race-${index}`, null, `HV Dua ${index}`), c.id);
      await fullAttendance(enrollment, c.sessions);
      await submit(enrollment);
      enrollments.push(enrollment);
    }
    const results = await Promise.all([
      request("admin", "POST", `/cohorts/${c.id}/chung-nhan`, {}),
      request("admin", "POST", `/cohorts/${c.id}/chung-nhan`, {}),
    ]);
    expect(results.map((result) => result.status)).toEqual([201, 201]);
    const totalIssued = results.reduce((sum, result) => sum + (result.json.data!.issued as unknown[]).length, 0);
    expect(totalIssued).toBe(4);
    expect(await certificateCount(c.id)).toBe(4);
    expect(await eventCount(c.id)).toBe(4);
    const perLearner = await query<{ n: number }>("SELECT count(*)::int AS n FROM he_thong.outbox_events WHERE event_type = 'chung_nhan.issued' AND payload_json->>'cohort_id' = $1 GROUP BY payload_json->>'user_id'", [c.id]);
    expect(perLearner.map((row) => row.n)).toEqual([1, 1, 1, 1]);
  });

  test("va chạm mã: mã sinh lần đầu đã tồn tại ⇒ lượt cấp thử lại và cấp được mã mới, không lỗi, không cấp trùng", async () => {
    const taken = await cohort("va-cham-co", { sessionOffsetsHours: [-72, -48, -24], leads: [leadA] });
    const holder = await enroll(await user("collide-holder", null, "HV Giu Ma"), taken.id);
    await fullAttendance(holder, taken.sessions);
    await submit(holder);
    const first = await request("admin", "POST", `/cohorts/${taken.id}/chung-nhan`, {});
    const takenMa = (first.json.data!.issued as Array<{ ma: string }>)[0]!.ma;

    const c = await cohort("va-cham", { sessionOffsetsHours: [-72, -48, -24], leads: [leadA] });
    const hv = await enroll(await user("collide-new", null, "HV Gap Va Cham"), c.id);
    await fullAttendance(hv, c.sessions);
    await submit(hv);

    const spy = jest.spyOn(service as unknown as { newMa: () => string }, "newMa").mockReturnValueOnce(takenMa);
    try {
      const response = await request("admin", "POST", `/cohorts/${c.id}/chung-nhan`, {});
      expect(response.status).toBe(201);
      const issued = response.json.data!.issued as Array<{ enrollment_id: string; ma: string }>;
      expect(issued).toHaveLength(1);
      expect(issued[0]!.ma).not.toBe(takenMa);
      expect(spy.mock.calls.length).toBeGreaterThanOrEqual(2);
    } finally {
      spy.mockRestore();
    }
    expect(await certificateCount(c.id)).toBe(1);
    expect(await eventCount(c.id)).toBe(1);
  });

  test("bản chụp đóng băng: đổi tên học viên sau khi cấp không đổi trang tra cứu", async () => {
    const c = await cohort("snapshot", { sessionOffsetsHours: [-72, -48, -24], leads: [leadA] });
    const userId = await user("snap", null, "Tên Cũ Học Viên");
    const enrollment = await enroll(userId, c.id);
    await fullAttendance(enrollment, c.sessions);
    await submit(enrollment);
    const ma = ((await request("admin", "POST", `/cohorts/${c.id}/chung-nhan`, {})).json.data!.issued as Array<{ ma: string }>)[0]!.ma;
    await query("UPDATE he_thong.nguoi_dung SET ho_ten = 'Tên Mới Hoàn Toàn' WHERE id = $1", [userId]);
    await query("UPDATE lop_hoc.cohorts SET title = 'Tên lớp mới' WHERE id = $1", [c.id]);
    const lookup = await request(null, "GET", `/chung-nhan/${ma}`);
    expect(lookup.json.data!.ho_ten).toBe("Tên Cũ Học Viên");
    expect(lookup.json.data!.ten_lop).toBe("Lớp snapshot");
  });

  test("tra cứu công khai: đúng bộ khoá, không lộ email/số điện thoại/id; mã thường, O/I vẫn tìm ra", async () => {
    const c = await cohort("cong-khai", { sessionOffsetsHours: [-72, -48, -24], leads: [leadA, leadB] });
    const enrollment = await enroll(await user("pub", null, "Học Viên Công Khai"), c.id);
    await fullAttendance(enrollment, c.sessions);
    await submit(enrollment);
    await request("admin", "POST", `/cohorts/${c.id}/chung-nhan`, {});
    await query("UPDATE lop_hoc.chung_nhan SET ma = '0123-4567-89AB' WHERE enrollment_id = $1", [enrollment]);

    const lookup = await request(null, "GET", "/chung-nhan/0123-4567-89AB");
    expect(lookup.status).toBe(200);
    expect(lookup.headers.get("cache-control")).toBe("no-store");
    expect(Object.keys(lookup.json.data!).sort()).toEqual(["ho_ten", "ma", "ngay_bat_dau", "ngay_cap", "ngay_ket_thuc", "nguoi_ky", "so_buoi", "ten_khoa", "ten_lop", "trang_thai"]);
    expect(lookup.json.data).toMatchObject({ ma: "0123-4567-89AB", trang_thai: "hieu_luc", ho_ten: "Học Viên Công Khai", so_buoi: 3, nguoi_ky: [{ ho_ten: "Trần Văn Minh", chuc_danh: "Giảng viên" }, { ho_ten: "Lê Thị Ánh Tuyết", chuc_danh: "Giảng viên" }] });
    expect(lookup.text).not.toContain("@example.test");
    for (const variant of ["oi23-4567-89ab", "0123456789ab", " OL23-4567-89AB ", "0I23-4567-89aB"]) {
      const response = await request(null, "GET", `/chung-nhan/${encodeURIComponent(variant)}`);
      expect(response.status).toBe(200);
      expect(response.json.data!.ma).toBe("0123-4567-89AB");
    }
  });

  test("mã không có và mã sai dạng trả cùng một 404, không phải 400", async () => {
    const unknown = await request(null, "GET", "/chung-nhan/ZZZZ-ZZZZ-ZZZZ");
    const malformed = await request(null, "GET", "/chung-nhan/khong-phai-ma");
    const tooLong = await request(null, "GET", `/chung-nhan/${"A".repeat(500)}`);
    expect([unknown.status, malformed.status, tooLong.status]).toEqual([404, 404, 404]);
    expect(errorBody(malformed.json)).toEqual(errorBody(unknown.json));
    expect(errorBody(tooLong.json)).toEqual(errorBody(unknown.json));
    expect(unknown.json.error?.code).toBe("NOT_FOUND");
    const pdfUnknown = await request(null, "GET", "/chung-nhan/ZZZZ-ZZZZ-ZZZZ/pdf");
    const pdfMalformed = await request(null, "GET", "/chung-nhan/khong-phai-ma/pdf");
    expect([pdfUnknown.status, pdfMalformed.status]).toEqual([404, 404]);
    expect(errorBody(pdfUnknown.json)).toEqual(errorBody(unknown.json));
    expect(errorBody(pdfMalformed.json)).toEqual(errorBody(unknown.json));
  });

  test("thu hồi: cần lý do, chỉ từ hiệu lực, có audit; trang công khai ẩn tên, PDF trả 404 giống mã không có", async () => {
    const c = await cohort("thu-hoi", { sessionOffsetsHours: [-72, -48, -24], leads: [leadA] });
    const enrollment = await enroll(await user("revoke", null, "Học Viên Bị Thu Hồi"), c.id);
    await fullAttendance(enrollment, c.sessions);
    await submit(enrollment);
    const ma = ((await request("admin", "POST", `/cohorts/${c.id}/chung-nhan`, {})).json.data!.issued as Array<{ ma: string }>)[0]!.ma;
    const certificateId = (await query<{ id: string }>("SELECT id::text FROM lop_hoc.chung_nhan WHERE ma = $1", [ma]))[0]!.id;

    expect((await request("admin", "POST", `/chung-nhan/${certificateId}/thu-hoi`, {})).status).toBe(400);
    expect((await request("admin", "POST", `/chung-nhan/${certificateId}/thu-hoi`, { lyDo: "   " })).status).toBe(400);
    expect((await request("admin", "POST", "/chung-nhan/999999999999/thu-hoi", { lyDo: "Nhập nhầm" })).status).toBe(404);
    expect((await request("admin", "POST", `/chung-nhan/${certificateId}/thu-hoi`, { lyDo: "Nhập nhầm" })).status).toBe(200);
    const again = await request("admin", "POST", `/chung-nhan/${certificateId}/thu-hoi`, { lyDo: "Lần hai" });
    expect(again.status).toBe(409);
    expect(again.json.error?.code).toBe("INVALID_STATE_TRANSITION");

    const audit = await query<{ reason: string }>("SELECT reason FROM he_thong.audit_logs WHERE action = 'web.chung_nhan.revoke' AND resource_id = $1", [certificateId]);
    expect(audit).toEqual([{ reason: "Nhập nhầm" }]);

    const lookup = await request(null, "GET", `/chung-nhan/${ma}`);
    expect(lookup.status).toBe(200);
    expect(Object.keys(lookup.json.data!).sort()).toEqual(["ma", "thu_hoi_ngay", "trang_thai"]);
    expect(lookup.json.data!.trang_thai).toBe("da_thu_hoi");
    expect(lookup.text).not.toContain("Học Viên Bị Thu Hồi");
    expect(lookup.text).not.toContain("Nhập nhầm");
    const pdf = await request(null, "GET", `/chung-nhan/${ma}/pdf`);
    expect(pdf.status).toBe(404);
    expect(errorBody(pdf.json)).toEqual(errorBody((await request(null, "GET", "/chung-nhan/ZZZZ-ZZZZ-ZZZZ/pdf")).json));

    const row = (await query<{ trang_thai: string; thu_hoi_by: string | null }>("SELECT trang_thai, thu_hoi_by::text FROM lop_hoc.chung_nhan WHERE id = $1", [certificateId]))[0]!;
    expect(row.trang_thai).toBe("da_thu_hoi");
    expect(row.thu_hoi_by).not.toBeNull();
  });

  test("chỉ academic_admin/super_admin cấp, xem và thu hồi: giảng viên của lớp, học viên và người chưa đăng nhập bị chặn", async () => {
    const c = await cohort("quyen", { sessionOffsetsHours: [-72, -48, -24], leads: [leadA] });
    const enrollment = await enroll(await user("perm", null, "HV Quyen"), c.id);
    await fullAttendance(enrollment, c.sessions);
    await submit(enrollment);
    for (const label of ["lead-a", "student"]) {
      expect((await request(label, "GET", `/cohorts/${c.id}/chung-nhan`)).status).toBe(403);
      expect((await request(label, "POST", `/cohorts/${c.id}/chung-nhan`, {})).status).toBe(403);
      expect((await request(label, "POST", "/chung-nhan/1/thu-hoi", { lyDo: "x" })).status).toBe(403);
    }
    expect((await request(null, "GET", `/cohorts/${c.id}/chung-nhan`)).status).toBe(401);
    expect((await request(null, "POST", `/cohorts/${c.id}/chung-nhan`, {})).status).toBe(401);
    expect(await certificateCount(c.id)).toBe(0);
  });
});
