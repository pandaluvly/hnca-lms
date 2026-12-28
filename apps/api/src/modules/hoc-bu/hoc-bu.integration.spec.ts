import "reflect-metadata";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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
import { MeController } from "../me/me.controller";
import { ThuVienAccessService } from "../thu-vien/thu-vien-access.service";
import { NotificationsService } from "../notifications/notifications.service";
import { StorageService } from "../storage/storage.service";
import { HocBuController } from "./hoc-bu.controller";
import { hocBuCancelledEmitSchema, hocBuScheduledEmitSchema } from "../events/dto/outbox-event-emit.schemas";
import { hocBuEventId } from "./hoc-bu.event-id";
import { HocBuService } from "./hoc-bu.service";

/**
 * Học bù (`.ai/DR-hoc-bu-bat-buoc.md` §B): HTTP + PostgreSQL thật. Ứng dụng nối DB bằng role hẹp `hnca_api_user`;
 * fixture và kiểm tra đi qua kết nối chủ sở hữu.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const API_DATABASE_URL = process.env.TEST_HNCA_API_USER_URL;
const COOKIE = "hnca-hoc-bu-session";
const sessions = new Map<string, VerifiedSession>();
const fakeAuth = { $context: Promise.resolve({ authCookies: { sessionToken: { name: COOKIE } } }) };
const fakeVerifier: SessionVerifierPort = { verifySession: async (token) => sessions.get(token) ?? null };

function assertTestDatabase(url: string | undefined): asserts url is string {
  const name = /\/([^/?]+)(?:\?.*)?$/.exec(url ?? "")?.[1];
  if (!name || name === "hnca" || !name.toLowerCase().includes("test")) throw new Error("hoc-bu integration requires explicitly named test databases.");
}
if (!DATABASE_URL || !API_DATABASE_URL) throw new Error("hoc-bu integration requires DATABASE_URL and TEST_HNCA_API_USER_URL.");
assertTestDatabase(DATABASE_URL);
assertTestDatabase(API_DATABASE_URL);

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), PrismaModule, UsersModule],
  controllers: [HocBuController, MeController],
  providers: [
    AuthGuard, RbacGuard, CohortResourceGuard, AuthService,
    CohortsRepository, CohortsService, EnrollmentRepository, EnrollmentService,
    AuditWriterService, OutboxWriterService, HocBuService, ThuVienAccessService,
    { provide: HNCA_AUTH, useValue: fakeAuth },
    { provide: SESSION_VERIFIER_PORT, useValue: fakeVerifier },
    { provide: CommercialService, useValue: {} },
    { provide: EscalationsService, useValue: { countOpenTicketsForCohort: async () => 0 } },
    { provide: CurriculumService, useValue: {} },
    { provide: SubmissionsRepository, useValue: {} },
    { provide: SubmissionsService, useValue: {} },
    { provide: NotificationsService, useValue: {} },
    { provide: StorageService, useValue: {} },
  ],
})
class HocBuHarnessModule {}

type Json = { success?: boolean; data?: Record<string, unknown>; error?: { code?: string; message?: string; details?: { reason?: string } | null } };

jest.setTimeout(120_000);

const SPEC_PATH = resolve(__dirname, "../../../../..", "docs/spec/SPEC-web.md");

/** Các đường dẫn field lá của một mục JSON thật (mảng viết `tên[]`); đối tượng null được tính là lá. */
function leafPaths(value: unknown, prefix = ""): string[] {
  if (Array.isArray(value)) return value.flatMap((item) => leafPaths(item, `${prefix}[]`));
  if (value !== null && typeof value === "object") {
    return Object.entries(value).flatMap(([key, child]) => leafPaths(child, prefix === "" ? key : `${prefix}.${key}`));
  }
  return [prefix];
}

/** Bảng shape `marker` trong SPEC-web.md khai đúng tập field lá của các mục thật trả về (hai chiều). */
function expectMatchesSpecShape(marker: string, items: unknown[]): void {
  const spec = readFileSync(SPEC_PATH, "utf8");
  const start = spec.indexOf(marker);
  expect(start).toBeGreaterThanOrEqual(0);
  const declared: string[] = [];
  let inTable = false;
  for (const line of spec.slice(start).split("\n").slice(1)) {
    const match = /^\| `([^`]+)` \| `([^`]+)` \|$/.exec(line);
    if (match) {
      inTable = true;
      declared.push(match[1]!);
    } else if (inTable) break;
  }
  const leavesOf = (paths: string[]) => paths.filter((path) => !paths.some((other) => other.startsWith(`${path}.`) || other.startsWith(`${path}[]`)));
  const real = [...new Set(items.flatMap((item) => leafPaths(item)))];
  expect(leavesOf(real).sort()).toEqual(leavesOf(declared).sort());
}

const HOUR = 60 * 60_000;
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

describe("Học bù — HTTP + PostgreSQL thật as hnca_api_user", () => {
  let app: INestApplication;
  let db: Client;
  let baseUrl: string;
  const ids = {
    users: [] as string[], cohorts: [] as string[], enrollments: [] as string[], courses: [] as string[],
    versions: [] as string[], lessons: [] as string[], sessions: [] as string[],
  };
  const tokens: Record<string, string> = {};
  let courseId = "";
  let otherCourseId = "";
  let versionId = "";
  let otherVersionId = "";
  const lessonIds: string[] = [];
  let otherLessonId = "";

  async function query<T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
    return (await db.query<T>(text, values)).rows;
  }
  async function user(label: string, role: string | null, hoTen: string): Promise<string> {
    const authUserId = role ? `auth-hb-${label}-${suffix}` : null;
    const id = (await query<{ id: string }>(
      "INSERT INTO he_thong.nguoi_dung (email, ho_ten, auth_user_id) VALUES ($1, $2, $3) RETURNING id",
      [`hb-${label}-${suffix}@example.test`, hoTen, authUserId],
    ))[0]!.id;
    ids.users.push(id);
    if (role && authUserId) {
      await query("INSERT INTO he_thong.user_roles (user_id, role) VALUES ($1, $2)", [id, role]);
      const token = `hb-${label}-${suffix}`;
      tokens[label] = token;
      sessions.set(token, { authUserId, verifiedEmail: `hb-${label}-${suffix}@example.test` });
    }
    return id;
  }
  async function cohort(label: string, offsetsHours: number[], options: { course?: string; version?: string; lessons?: string[]; status?: string } = {}) {
    const id = (await query<{ id: string }>(
      "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, status) VALUES ($1, $2, $3, $4, current_date, $5) RETURNING id",
      [options.course ?? courseId, options.version ?? versionId, `HB-${label}-${suffix}`, `Lớp ${label}`, options.status ?? "in_progress"],
    ))[0]!.id;
    ids.cohorts.push(id);
    const sessionIds: string[] = [];
    for (const [index, offset] of offsetsHours.entries()) {
      const sessionId = (await query<{ id: string }>(
        "INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid) VALUES ($1, $2, $3, 60, $4) RETURNING id",
        [id, (options.lessons ?? lessonIds)[index], new Date(Date.now() + offset * HOUR), `hb-${label}-${index}-${suffix}`],
      ))[0]!.id;
      sessionIds.push(sessionId);
      ids.sessions.push(sessionId);
    }
    return { id, sessions: sessionIds };
  }
  async function enroll(userId: string, cohortId: string, status = "active"): Promise<string> {
    const id = (await query<{ id: string }>(
      "INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, $3, now()) RETURNING id",
      [userId, cohortId, status],
    ))[0]!.id;
    ids.enrollments.push(id);
    return id;
  }
  async function attend(enrollmentId: string, sessionId: string, status: string): Promise<void> {
    await query("INSERT INTO lop_hoc.attendance_records (enrollment_id, cohort_session_id, status) VALUES ($1, $2, $3)", [enrollmentId, sessionId, status]);
  }
  async function request(label: string | null, method: string, path: string, body?: unknown): Promise<{ status: number; json: Json }> {
    const response = await fetch(`${baseUrl}/v1${path}`, {
      method,
      headers: { ...(label ? { Cookie: `${COOKIE}=${tokens[label]}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, json: (await response.json()) as Json };
  }
  const assign = (cohortId: string, enrollmentId: string, goc: string, bu: string, label = "admin") =>
    request(label, "POST", `/cohorts/${cohortId}/hoc-bu`, { enrollment_id: enrollmentId, buoi_goc_id: goc, buoi_bu_id: bu });
  async function hocBuRows(enrollmentId: string) {
    return query<{ id: string; trang_thai: string; buoi_goc_id: string; buoi_bu_id: string }>(
      "SELECT id::text, trang_thai, buoi_goc_id::text, buoi_bu_id::text FROM lop_hoc.hoc_bu WHERE enrollment_id = $1 ORDER BY id",
      [enrollmentId],
    );
  }
  async function eventCount(type: string, hocBuId: string): Promise<number> {
    return (await query<{ n: number }>(
      "SELECT count(*)::int AS n FROM he_thong.outbox_events WHERE event_type = $1 AND aggregate_id = $2",
      [type, hocBuId],
    ))[0]!.n;
  }
  async function auditCount(action: string, resourceId: string): Promise<number> {
    return (await query<{ n: number }>("SELECT count(*)::int AS n FROM he_thong.audit_logs WHERE action = $1 AND resource_id = $2", [action, resourceId]))[0]!.n;
  }

  let gocCohort: { id: string; sessions: string[] };
  let sauCohort: { id: string; sessions: string[] };
  let khacKhoa: { id: string; sessions: string[] };
  let luuTru: { id: string; sessions: string[] };
  let sauHuy = "";

  beforeAll(async () => {
    db = new Client({ connectionString: DATABASE_URL });
    await db.connect();
    courseId = (await query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Khoá học bù') RETURNING id", [`hb-course-${suffix}`]))[0]!.id;
    otherCourseId = (await query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Khoá khác') RETURNING id", [`hb-other-${suffix}`]))[0]!.id;
    ids.courses.push(courseId, otherCourseId);
    versionId = (await query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'HB v1') RETURNING id", [courseId, `hb-${suffix}`]))[0]!.id;
    otherVersionId = (await query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'HB khác') RETURNING id", [otherCourseId, `hbk-${suffix}`]))[0]!.id;
    ids.versions.push(versionId, otherVersionId);
    for (let order = 1; order <= 6; order += 1) {
      const lessonId = (await query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, $3) RETURNING id", [versionId, order, `Bài ${order}`]))[0]!.id;
      lessonIds.push(lessonId);
      ids.lessons.push(lessonId);
    }
    otherLessonId = (await query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 1, 'Bài 1') RETURNING id", [otherVersionId]))[0]!.id;
    ids.lessons.push(otherLessonId);

    await user("admin", "academic_admin", "Quản trị");
    await user("super", "super_admin", "Siêu quản trị");
    const trainerId = await user("trainer", "trainer", "Giảng viên");
    await user("student", "student", "Học viên đăng nhập");

    // Lớp gốc: ba buổi đã kết thúc. Lớp sau: hai buổi tương lai (bài 1, 2), một buổi đã qua (bài 3), một buổi tương lai đã huỷ.
    gocCohort = await cohort("goc", [-72, -48, -24]);
    sauCohort = await cohort("sau", [24, 48, -12]);
    sauHuy = (await query<{ id: string }>(
      "INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid, status) VALUES ($1, $2, $3, 60, $4, 'cancelled') RETURNING id",
      [sauCohort.id, lessonIds[3], new Date(Date.now() + 72 * HOUR), `hb-sau-huy-${suffix}`],
    ))[0]!.id;
    ids.sessions.push(sauHuy);
    // Giảng viên được gán cả hai lớp: nếu chỉ vai (không phải quyền theo lớp) chặn họ thì mới ra 403.
    for (const c of [gocCohort, sauCohort]) {
      await query("INSERT INTO lop_hoc.trainer_assignments (trainer_id, cohort_id, role) VALUES ($1, $2, 'lead_trainer')", [trainerId, c.id]);
    }
    khacKhoa = await cohort("khac-khoa", [24], { course: otherCourseId, version: otherVersionId, lessons: [otherLessonId] });
    luuTru = await cohort("luu-tru", [24], { status: "archived" });

    const saved = process.env.DATABASE_URL;
    process.env.DATABASE_URL = API_DATABASE_URL;
    try {
      const moduleRef = await Test.createTestingModule({ imports: [HocBuHarnessModule] }).compile();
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
      await query("DELETE FROM he_thong.outbox_events WHERE event_type LIKE 'hoc_bu.%' AND aggregate_id IN (SELECT id FROM lop_hoc.hoc_bu WHERE enrollment_id = ANY($1::bigint[]))", [ids.enrollments]);
      await query("DELETE FROM lop_hoc.hoc_bu WHERE enrollment_id = ANY($1::bigint[])", [ids.enrollments]).catch(() => undefined);
      await query("DELETE FROM lop_hoc.attendance_records WHERE enrollment_id = ANY($1::bigint[])", [ids.enrollments]);
      await query("DELETE FROM lop_hoc.trainer_assignments WHERE cohort_id = ANY($1::bigint[])", [ids.cohorts]);
      await query("DELETE FROM lop_hoc.enrollments WHERE id = ANY($1::bigint[])", [ids.enrollments]);
      await query("DELETE FROM lop_hoc.cohort_sessions WHERE cohort_id = ANY($1::bigint[])", [ids.cohorts]);
      await query("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [ids.cohorts]);
      await query("DELETE FROM lop_hoc.lessons WHERE id = ANY($1::bigint[])", [ids.lessons]);
      await query("DELETE FROM lop_hoc.curriculum_versions WHERE id = ANY($1::bigint[])", [ids.versions]);
      await query("DELETE FROM lop_hoc.courses WHERE id = ANY($1::bigint[])", [ids.courses]);
      await query("DELETE FROM he_thong.user_roles WHERE user_id = ANY($1::bigint[])", [ids.users]);
      await query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])", [ids.users]).catch(() => undefined);
      await db.end();
    }
  });

  test("ứng dụng nối DB bằng hnca_api_user", async () => {
    expect((await app.get(PrismaService).$queryRaw<Array<{ current_user: string }>>`SELECT current_user`)[0]?.current_user).toBe("hnca_api_user");
  });

  test("xếp học bù: 201, một dòng da_xep, một event, một audit; buổi vắng là excused cũng xếp được", async () => {
    const enrollment = await enroll(await user("hv-xep", null, "HV Xep"), gocCohort.id);
    await attend(enrollment, gocCohort.sessions[0]!, "present");
    await attend(enrollment, gocCohort.sessions[1]!, "excused");
    await attend(enrollment, gocCohort.sessions[2]!, "present");
    const response = await assign(gocCohort.id, enrollment, gocCohort.sessions[1]!, sauCohort.sessions[1]!);
    expect(response.status).toBe(201);
    const rows = await hocBuRows(enrollment);
    expect(rows).toEqual([{ id: response.json.data!.id, trang_thai: "da_xep", buoi_goc_id: gocCohort.sessions[1], buoi_bu_id: sauCohort.sessions[1] }]);
    expect(await eventCount("hoc_bu.scheduled", rows[0]!.id)).toBe(1);
    expect(await auditCount("web.hoc_bu.assign", rows[0]!.id)).toBe(1);
    const event = (await query<{ payload_json: Record<string, string> }>("SELECT payload_json FROM he_thong.outbox_events WHERE event_type = 'hoc_bu.scheduled' AND aggregate_id = $1", [rows[0]!.id]))[0]!;
    expect(Object.keys(event.payload_json).sort()).toEqual(["cohort_id", "hoc_bu_id", "user_id"]);
    expect(event.payload_json.cohort_id).toBe(gocCohort.id);
  });

  test("các chốt kiểm: khác khoá, cùng lớp, buổi đã huỷ, buổi đã qua, lớp lưu trữ ⇒ 400 và không có dòng nào", async () => {
    const enrollment = await enroll(await user("hv-chot", null, "HV Chot"), gocCohort.id);
    await attend(enrollment, gocCohort.sessions[0]!, "absent");
    const goc = gocCohort.sessions[0]!;
    const cases: Array<[string, string, string]> = [
      ["khac_khoa", khacKhoa.sessions[0]!, "khác khoá"],
      ["cung_lop", gocCohort.sessions[1]!, "cùng lớp"],
      ["buoi_da_huy", sauHuy, "buổi đã huỷ"],
      ["buoi_da_qua", sauCohort.sessions[2]!, "buổi đã qua"],
      ["lop_da_luu_tru", luuTru.sessions[0]!, "lớp lưu trữ"],
    ];
    for (const [reason, bu] of cases) {
      const response = await assign(gocCohort.id, enrollment, goc, bu);
      expect([reason, response.status, response.json.error?.code, response.json.error?.details?.reason]).toEqual([reason, 400, "VALIDATION_FAILED", reason]);
    }
    expect(await hocBuRows(enrollment)).toEqual([]);
    const missing = await assign(gocCohort.id, enrollment, goc, "999999999");
    expect([missing.status, missing.json.error?.code]).toEqual([404, "SESSION_NOT_FOUND"]);
  });

  test("học viên đã có ghi danh chưa rút ở lớp chứa buổi bù ⇒ 409 da_ghi_danh_lop_bu; đã rút, chuyển lớp, hoàn tiền thì xếp được", async () => {
    const blocking = ["pending", "active", "suspended", "deferred", "completed"];
    const released = ["withdrawn", "transferred", "refunded"];
    for (const status of [...blocking, ...released]) {
      const person = await user(`hv-trung-${status}`, null, `HV Trung ${status}`);
      const enrollment = await enroll(person, gocCohort.id);
      await attend(enrollment, gocCohort.sessions[0]!, "absent");
      await enroll(person, sauCohort.id, status);
      const response = await assign(gocCohort.id, enrollment, gocCohort.sessions[0]!, sauCohort.sessions[0]!);
      if (blocking.includes(status)) {
        expect([status, response.status, response.json.error?.code, response.json.error?.details?.reason, response.json.error?.message])
          .toEqual([status, 409, "INVALID_STATE_TRANSITION", "da_ghi_danh_lop_bu", "Học viên đã ghi danh lớp này, chọn buổi ở lớp khác"]);
        expect(await hocBuRows(enrollment)).toEqual([]);
      } else {
        expect([status, response.status]).toEqual([status, 201]);
      }
    }
  });

  test("buổi vắng phải là nợ thật của đúng ghi danh trong đúng lớp", async () => {
    const present = await enroll(await user("hv-co-mat", null, "HV Co Mat"), gocCohort.id);
    await attend(present, gocCohort.sessions[0]!, "present");
    const late = await enroll(await user("hv-tre", null, "HV Tre"), gocCohort.id);
    await attend(late, gocCohort.sessions[0]!, "late");
    const stranger = await enroll(await user("hv-la", null, "HV La"), sauCohort.id);
    const withdrawn = await enroll(await user("hv-rut", null, "HV Rut"), gocCohort.id, "withdrawn");
    const bu = sauCohort.sessions[0]!;

    for (const enrollment of [present, late]) {
      const response = await assign(gocCohort.id, enrollment, gocCohort.sessions[0]!, bu);
      expect([response.status, response.json.error?.code, response.json.error?.details?.reason]).toEqual([409, "INVALID_STATE_TRANSITION", "khong_no_buoi"]);
    }
    const future = await enroll(await user("hv-tuong-lai", null, "HV Tuong Lai"), sauCohort.id);
    const futureResponse = await assign(sauCohort.id, future, sauCohort.sessions[0]!, gocCohort.sessions[0]!);
    expect(futureResponse.status).toBe(409);
    expect((await assign(gocCohort.id, stranger, gocCohort.sessions[0]!, bu)).status).toBe(404);
    expect((await assign(gocCohort.id, present, sauCohort.sessions[0]!, bu)).json.error?.code).toBe("SESSION_NOT_FOUND");
    const withdrawnResponse = await assign(gocCohort.id, withdrawn, gocCohort.sessions[0]!, bu);
    expect([withdrawnResponse.status, withdrawnResponse.json.error?.details?.reason]).toEqual([409, "ghi_danh_khong_hop_le"]);
    expect((await assign("999999999", present, gocCohort.sessions[0]!, bu)).json.error?.code).toBe("COHORT_NOT_FOUND");
    for (const enrollment of [present, late, stranger, withdrawn, future]) expect(await hocBuRows(enrollment)).toEqual([]);
  });

  test("hai yêu cầu xếp đồng thời cho cùng buổi vắng: đúng một dòng da_xep, một event", async () => {
    const enrollment = await enroll(await user("hv-dong-thoi", null, "HV Dong Thoi"), gocCohort.id);
    const [a, b] = await Promise.all([
      assign(gocCohort.id, enrollment, gocCohort.sessions[2]!, sauCohort.sessions[0]!),
      assign(gocCohort.id, enrollment, gocCohort.sessions[2]!, sauCohort.sessions[1]!),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const rows = await hocBuRows(enrollment);
    expect(rows).toHaveLength(1);
    expect(await eventCount("hoc_bu.scheduled", rows[0]!.id)).toBe(1);
  });

  test("ghi danh đang bị giao dịch khác đổi sang withdrawn (chưa commit): lệnh xếp chờ khoá hàng, commit xong bị từ chối ghi_danh_khong_hop_le và không có dòng học bù", async () => {
    const enrollment = await enroll(await user("hv-khoa-hang", null, "HV Khoa Hang"), gocCohort.id);
    await attend(enrollment, gocCohort.sessions[1]!, "absent");
    const holder = new Client({ connectionString: DATABASE_URL });
    await holder.connect();
    let finished = false;
    try {
      // Giao dịch khác (vd lệnh rút ghi danh) đã đổi active ⇒ withdrawn và giữ khoá hàng, chưa commit.
      await holder.query("BEGIN");
      await holder.query("UPDATE lop_hoc.enrollments SET status = 'withdrawn' WHERE id = $1", [enrollment]);

      let settled = false;
      const pending = assign(gocCohort.id, enrollment, gocCohort.sessions[1]!, sauCohort.sessions[0]!).then((response) => {
        settled = true;
        return response;
      });
      // Chờ tới khi một backend khác thật sự đứng chờ khoá hàng của câu SELECT ... FOR UPDATE trên ghi danh, không đoán bằng giờ.
      const deadline = Date.now() + 15_000;
      let waiting = 0;
      while (Date.now() < deadline) {
        waiting = (await query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stat_activity
           WHERE datname = current_database() AND pid <> pg_backend_pid() AND pid <> $1
             AND wait_event_type = 'Lock' AND query LIKE '%FOR UPDATE%' AND query LIKE '%lop_hoc.enrollments%'`,
          [(await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid],
        ))[0]!.n;
        if (waiting > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const settledWhileLocked = settled;

      await holder.query("COMMIT");
      finished = true;
      const response = await pending;

      expect(waiting).toBeGreaterThan(0);
      expect(settledWhileLocked).toBe(false);
      expect([response.status, response.json.error?.code, response.json.error?.details?.reason]).toEqual([409, "INVALID_STATE_TRANSITION", "ghi_danh_khong_hop_le"]);
      expect(await hocBuRows(enrollment)).toEqual([]);
    } finally {
      if (!finished) await holder.query("ROLLBACK").catch(() => undefined);
      await holder.end();
    }
  });

  test("xếp lần hai khi đã có lịch ⇒ 409 da_xep; huỷ ⇒ da_huy + event + audit; huỷ lại ⇒ 409; xếp lại được và lịch sử giữ nguyên", async () => {
    const enrollment = await enroll(await user("hv-huy", null, "HV Huy"), gocCohort.id);
    const goc = gocCohort.sessions[0]!;
    const first = await assign(gocCohort.id, enrollment, goc, sauCohort.sessions[0]!);
    expect(first.status).toBe(201);
    const duplicate = await assign(gocCohort.id, enrollment, goc, sauCohort.sessions[1]!);
    expect([duplicate.status, duplicate.json.error?.details?.reason]).toEqual([409, "da_xep"]);

    const id = first.json.data!.id as string;
    const cancelled = await request("admin", "POST", `/hoc-bu/${id}/huy`);
    expect([cancelled.status, cancelled.json.data]).toEqual([200, { id, trang_thai: "da_huy" }]);
    expect(await eventCount("hoc_bu.cancelled", id)).toBe(1);
    expect(await auditCount("web.hoc_bu.cancel", id)).toBe(1);
    const again = await request("admin", "POST", `/hoc-bu/${id}/huy`);
    expect([again.status, again.json.error?.details?.reason]).toEqual([409, "da_huy"]);
    expect(await eventCount("hoc_bu.cancelled", id)).toBe(1);
    expect((await request("admin", "POST", "/hoc-bu/999999999/huy")).status).toBe(404);

    const second = await assign(gocCohort.id, enrollment, goc, sauCohort.sessions[1]!);
    expect(second.status).toBe(201);
    expect((await hocBuRows(enrollment)).map((row) => row.trang_thai)).toEqual(["da_huy", "da_xep"]);
  });

  test("hai yêu cầu huỷ đồng thời: đúng một event huỷ", async () => {
    const enrollment = await enroll(await user("hv-huy-song-song", null, "HV Huy Song Song"), gocCohort.id);
    const created = await assign(gocCohort.id, enrollment, gocCohort.sessions[1]!, sauCohort.sessions[1]!);
    const id = created.json.data!.id as string;
    const [a, b] = await Promise.all([request("admin", "POST", `/hoc-bu/${id}/huy`), request("admin", "POST", `/hoc-bu/${id}/huy`)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(await eventCount("hoc_bu.cancelled", id)).toBe(1);
  });

  test("danh sách nợ buổi: present/late không có; absent/excused/unknown/thiếu dòng có; ghi danh rút lui, buổi huỷ và buổi chưa kết thúc không có; kèm trạng thái học bù", async () => {
    const c = await cohort("no", [-96, -72, -48, -24, 24]);
    const cancelled = (await query<{ id: string }>(
      "INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid, status) VALUES ($1, $2, $3, 60, $4, 'cancelled') RETURNING id",
      [c.id, lessonIds[5], new Date(Date.now() - 120 * HOUR), `hb-no-huy-${suffix}`],
    ))[0]!.id;
    ids.sessions.push(cancelled);
    const sessions4 = c.sessions;
    expect(sessions4).toHaveLength(5);
    const dd = await enroll(await user("no-dd", null, "A Dat Du"), c.id);
    const va = await enroll(await user("no-va", null, "B Vang"), c.id);
    const xep = await enroll(await user("no-xep", null, "C Da Xep"), c.id);
    const hoc = await enroll(await user("no-hoc", null, "D Da Hoc"), c.id);
    const vangBu = await enroll(await user("no-vang-bu", null, "E Vang Buoi Bu"), c.id);
    const rut = await enroll(await user("no-rut", null, "F Rut"), c.id, "withdrawn");
    const hoanTat = await enroll(await user("no-hoan-tat", null, "G Hoan Tat"), c.id, "completed");
    for (const s of sessions4.slice(0, 4)) {
      await attend(dd, s, "present");
      await attend(rut, s, "absent");
      await attend(hoanTat, s, "late");
    }
    for (const person of [xep, hoc, vangBu]) {
      for (const s of sessions4.slice(1, 4)) await attend(person, s, "present");
    }
    await attend(va, sessions4[0]!, "present");
    await attend(va, sessions4[1]!, "absent");
    await attend(va, sessions4[2]!, "excused");
    await attend(va, sessions4[3]!, "unknown");
    await attend(va, cancelled, "absent");
    // C: vắng buổi 1, đã xếp học bù ở tương lai.
    const xepResponse = await assign(c.id, xep, sessions4[0]!, sauCohort.sessions[0]!);
    expect(xepResponse.status).toBe(201);
    // D: vắng buổi 1, xếp rồi đã có mặt ở buổi học bù (dựng trực tiếp buổi bù đã diễn ra).
    const quaKhu = await cohort("bu-qua-khu", [-10], { lessons: [lessonIds[0]!] });
    const hocBu = (await query<{ id: string }>(
      "INSERT INTO lop_hoc.hoc_bu (enrollment_id, buoi_goc_id, buoi_bu_id, xep_by) VALUES ($1, $2, $3, $4) RETURNING id",
      [hoc, sessions4[0], quaKhu.sessions[0], (await query<{ id: string }>("SELECT id FROM he_thong.nguoi_dung WHERE email = $1", [`hb-admin-${suffix}@example.test`]))[0]!.id],
    ))[0]!.id;
    await attend(hoc, quaKhu.sessions[0]!, "present");
    const vangBuId = (await query<{ id: string }>(
      "INSERT INTO lop_hoc.hoc_bu (enrollment_id, buoi_goc_id, buoi_bu_id, xep_by) VALUES ($1, $2, $3, (SELECT id FROM he_thong.nguoi_dung WHERE email = $4)) RETURNING id",
      [vangBu, sessions4[0], quaKhu.sessions[0], `hb-admin-${suffix}@example.test`],
    ))[0]!.id;
    expect(hocBu).not.toBe(vangBuId);

    const response = await request("admin", "GET", `/cohorts/${c.id}/hoc-bu`);
    expect(response.status).toBe(200);
    const items = response.json.data!.no_buoi as Array<{ ho_ten: string; trang_thai: string; buoi_goc: { so_thu_tu: number } }>;
    const view = items.map((item) => `${item.ho_ten}|${item.buoi_goc.so_thu_tu}|${item.trang_thai}`);
    expectMatchesSpecShape("**R-48 `GET /v1/cohorts/:id/hoc-bu`", items);
    expect(view).toEqual([
      "B Vang|2|chua_xep",
      "B Vang|3|chua_xep",
      "B Vang|4|chua_xep",
      "C Da Xep|1|da_xep",
      "D Da Hoc|1|da_hoc",
      "E Vang Buoi Bu|1|vang_buoi_bu",
    ]);
    const xepItem = items.find((item) => item.ho_ten === "C Da Xep") as unknown as { hoc_bu: { buoi_bu_id: string; lop_id: string; ten_lop: string } };
    expect(xepItem.hoc_bu).toMatchObject({ buoi_bu_id: sauCohort.sessions[0], lop_id: sauCohort.id, ten_lop: "Lớp sau" });
    expect(hoanTat).toBeDefined();
  });

  test("buổi bù bị huỷ sau khi xếp ⇒ trạng thái buoi_bu_bi_huy", async () => {
    const c = await cohort("no-huy-bu", [-24]);
    const enrollment = await enroll(await user("hv-bu-huy", null, "HV Bu Bi Huy"), c.id);
    const bu = await cohort("bu-se-huy", [24], { lessons: [lessonIds[0]!] });
    expect((await assign(c.id, enrollment, c.sessions[0]!, bu.sessions[0]!)).status).toBe(201);
    await query("UPDATE lop_hoc.cohort_sessions SET status = 'cancelled' WHERE id = $1", [bu.sessions[0]]);
    const items = (await request("admin", "GET", `/cohorts/${c.id}/hoc-bu`)).json.data!.no_buoi as Array<{ trang_thai: string }>;
    expect(items.map((item) => item.trang_thai)).toEqual(["buoi_bu_bi_huy"]);
  });

  test("buổi ứng viên: chỉ buổi tương lai, chưa huỷ, của lớp khác cùng khoá, chưa lưu trữ; buổi cùng thứ tự và tên bài được gợi ý trước", async () => {
    const c = await cohort("ung-vien", [-24, -12], { lessons: [lessonIds[1]!, lessonIds[2]!] });
    const response = await request("admin", "GET", `/cohorts/${c.id}/hoc-bu/buoi-bu?buoi_goc_id=${c.sessions[0]}`);
    expect(response.status).toBe(200);
    const buoi = response.json.data!.buoi as Array<{ id: string; goi_y: boolean; ten_lop: string; so_thu_tu: number }>;
    expectMatchesSpecShape("**R-49 `GET /v1/cohorts/:id/hoc-bu/buoi-bu", buoi);
    const mine = buoi.filter((item) => [...sauCohort.sessions, sauHuy, ...khacKhoa.sessions, ...luuTru.sessions].includes(item.id));
    expect(mine.map((item) => item.id)).toEqual([sauCohort.sessions[1], sauCohort.sessions[0]]);
    expect(mine.map((item) => item.goi_y)).toEqual([true, false]);
    expect(buoi.some((item) => c.sessions.includes(item.id))).toBe(false);
    expect(buoi.some((item) => item.id === sauCohort.sessions[2])).toBe(false);
    const miss = await request("admin", "GET", `/cohorts/${c.id}/hoc-bu/buoi-bu?buoi_goc_id=${gocCohort.sessions[0]}`);
    expect(miss.json.error?.code).toBe("SESSION_NOT_FOUND");
    expect((await request("admin", "GET", `/cohorts/${c.id}/hoc-bu/buoi-bu`)).status).toBe(400);
  });

  test("gợi ý trên lớp sau: đếm học viên lớp trước còn nợ buổi cùng thứ tự bài, bỏ người đã có lịch; bấm xếp thì số giảm", async () => {
    const isolated = (await query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Khoá gợi ý') RETURNING id", [`hb-gy-${suffix}`]))[0]!.id;
    ids.courses.push(isolated);
    const isolatedVersion = (await query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'HB gợi ý') RETURNING id", [isolated, `hbgy-${suffix}`]))[0]!.id;
    ids.versions.push(isolatedVersion);
    const isolatedLessons: string[] = [];
    for (const order of [1, 2]) {
      const lessonId = (await query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, $3) RETURNING id", [isolatedVersion, order, `Bài ${order}`]))[0]!.id;
      isolatedLessons.push(lessonId);
      ids.lessons.push(lessonId);
    }
    const options = { course: isolated, version: isolatedVersion, lessons: isolatedLessons };
    const goc = await cohort("goi-y-goc", [-72, -48], options);
    const sau = await cohort("goi-y-sau", [24, 48], options);
    const a = await enroll(await user("gy-a", null, "A Co Hoc Bu"), goc.id);
    const b = await enroll(await user("gy-b", null, "B Co Hoc Bu"), goc.id);
    const d = await enroll(await user("gy-d", null, "D Du Buoi"), goc.id);
    for (const s of goc.sessions) await attend(d, s, "present");
    await attend(a, goc.sessions[0]!, "absent");
    await attend(a, goc.sessions[1]!, "present");
    await attend(b, goc.sessions[0]!, "absent");
    await attend(b, goc.sessions[1]!, "present");
    const hints = async () => {
      const response = await request("admin", "GET", `/cohorts/${sau.id}/hoc-bu/goi-y`);
      expect(response.status).toBe(200);
      return response.json.data!.buoi as Array<{ buoi_id: string; so_thu_tu: number; so_hoc_vien: number; hoc_vien: Array<{ enrollment_id: string; ho_ten: string; buoi_goc_id: string; lop_id: string }> }>;
    };
    const before = await hints();
    expectMatchesSpecShape("**R-50 `GET /v1/cohorts/:id/hoc-bu/goi-y`", before);
    expect(before.map((item) => [item.buoi_id, item.so_thu_tu, item.so_hoc_vien])).toEqual([[sau.sessions[0], 1, 2]]);
    expect(before[0]!.hoc_vien.map((item) => item.ho_ten)).toEqual(["A Co Hoc Bu", "B Co Hoc Bu"]);
    expect(before[0]!.hoc_vien[0]).toMatchObject({ buoi_goc_id: goc.sessions[0], lop_id: goc.id });
    expect((await assign(goc.id, a, goc.sessions[0]!, sau.sessions[0]!)).status).toBe(201);
    const after = await hints();
    expect(after.map((item) => [item.buoi_id, item.so_hoc_vien])).toEqual([[sau.sessions[0], 1]]);
    expect(after[0]!.hoc_vien[0]!.ho_ten).toBe("B Co Hoc Bu");
  });

  test("lớp gốc đã lưu trữ vẫn có học viên nợ trong gợi ý của lớp sau; lớp sau đã lưu trữ thì không có buổi bù", async () => {
    const isolated = (await query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Khoá lưu trữ') RETURNING id", [`hb-lt-${suffix}`]))[0]!.id;
    ids.courses.push(isolated);
    const isolatedVersion = (await query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'HB lưu trữ') RETURNING id", [isolated, `hblt-${suffix}`]))[0]!.id;
    ids.versions.push(isolatedVersion);
    const lessonId = (await query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 1, 'Bài 1') RETURNING id", [isolatedVersion]))[0]!.id;
    ids.lessons.push(lessonId);
    const base = { course: isolated, version: isolatedVersion, lessons: [lessonId] };
    const goc = await cohort("lt-goc", [-48], { ...base, status: "archived" });
    const sau = await cohort("lt-sau", [24], base);
    const sauLuuTru = await cohort("lt-sau-archived", [24], { ...base, status: "archived" });
    const a = await enroll(await user("lt-a", null, "A Lop Luu Tru"), goc.id);
    await attend(a, goc.sessions[0]!, "absent");
    const hints = await request("admin", "GET", `/cohorts/${sau.id}/hoc-bu/goi-y`);
    expect(hints.status).toBe(200);
    const buoi = hints.json.data!.buoi as Array<{ buoi_id: string; hoc_vien: Array<{ ho_ten: string; lop_id: string }> }>;
    expect(buoi.map((item) => item.buoi_id)).toEqual([sau.sessions[0]]);
    expect(buoi[0]!.hoc_vien.map((item) => [item.ho_ten, item.lop_id])).toEqual([["A Lop Luu Tru", goc.id]]);
    const candidates = await request("admin", "GET", `/cohorts/${goc.id}/hoc-bu/buoi-bu?buoi_goc_id=${goc.sessions[0]}`);
    expect(candidates.status).toBe(200);
    const ungVien = (candidates.json.data!.buoi as Array<{ id: string }>).map((item) => item.id);
    expect(ungVien).toContain(sau.sessions[0]);
    expect(ungVien).not.toContain(sauLuuTru.sessions[0]);
  });

  test("gợi ý chọn sẵn chỉ khi khớp CẢ thứ tự bài lẫn tên bài: cùng thứ tự khác tên và cùng tên khác thứ tự đều không được chọn", async () => {
    const otherVersion = (await query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'HB phiên bản khác') RETURNING id", [courseId, `hbv2-${suffix}`]))[0]!.id;
    ids.versions.push(otherVersion);
    const lessonOf = async (order: number, title: string) => {
      const id = (await query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, $3) RETURNING id", [otherVersion, order, title]))[0]!.id;
      ids.lessons.push(id);
      return id;
    };
    const sameOrderOtherTitle = await lessonOf(1, "Bài 1 đổi tên");
    const sameTitleOtherOrder = await lessonOf(5, "Bài 1");
    const source = await cohort("goi-y-nguon", [-24], { lessons: [lessonIds[0]!] });
    const variants = await cohort("goi-y-bien-the", [30, 36], { version: otherVersion, lessons: [sameOrderOtherTitle, sameTitleOtherOrder] });
    const response = await request("admin", "GET", `/cohorts/${source.id}/hoc-bu/buoi-bu?buoi_goc_id=${source.sessions[0]}`);
    expect(response.status).toBe(200);
    const buoi = response.json.data!.buoi as Array<{ id: string; goi_y: boolean; ten_buoi: string }>;
    const flag = (id: string) => buoi.find((item) => item.id === id)?.goi_y;
    expect([flag(sauCohort.sessions[0]!), flag(variants.sessions[0]!), flag(variants.sessions[1]!)]).toEqual([true, false, false]);
    expect(buoi.filter((item) => item.goi_y).map((item) => item.id)).toEqual([sauCohort.sessions[0]]);
  });

  test("giờ buổi bù đi kèm timezone của lớp CHỨA buổi bù (không phải lớp gốc): ứng viên, danh sách nợ và lịch của học viên", async () => {
    const tokyo = await cohort("tokyo", [48], { lessons: [lessonIds[0]!] });
    await query("UPDATE lop_hoc.cohorts SET timezone = 'Asia/Tokyo' WHERE id = $1", [tokyo.id]);
    const origin = await cohort("goc-mui-gio", [-24], { lessons: [lessonIds[0]!] });
    const owner = await user("hv-mui-gio", "student", "HV Mui Gio");
    const enrollment = await enroll(owner, origin.id);
    await attend(enrollment, origin.sessions[0]!, "absent");

    const candidates = await request("admin", "GET", `/cohorts/${origin.id}/hoc-bu/buoi-bu?buoi_goc_id=${origin.sessions[0]}`);
    const zones = new Map((candidates.json.data!.buoi as Array<{ id: string; timezone: string }>).map((item) => [item.id, item.timezone]));
    expect([zones.get(tokyo.sessions[0]!), zones.get(sauCohort.sessions[0]!)]).toEqual(["Asia/Tokyo", "Asia/Ho_Chi_Minh"]);

    expect((await assign(origin.id, enrollment, origin.sessions[0]!, tokyo.sessions[0]!)).status).toBe(201);
    const owed = (await request("admin", "GET", `/cohorts/${origin.id}/hoc-bu`)).json.data!.no_buoi as Array<{ hoc_bu: { timezone: string } | null }>;
    expect(owed.map((row) => row.hoc_bu?.timezone)).toEqual(["Asia/Tokyo"]);

    const mine = (await request("hv-mui-gio", "GET", `/me/cohorts/${origin.id}/hoc-bu`)).json.data as unknown as Array<{ buoi_bu: { timezone: string } }>;
    expect(mine.map((item) => item.buoi_bu.timezone)).toEqual(["Asia/Tokyo"]);
  });

  test("payload outbox THẬT của hoc_bu.scheduled và hoc_bu.cancelled khớp schema phát event và mang đúng học viên, lớp, mã học bù", async () => {
    const person = await user("hv-event", null, "HV Event");
    const enrollment = await enroll(person, gocCohort.id);
    await attend(enrollment, gocCohort.sessions[0]!, "absent");
    const created = await assign(gocCohort.id, enrollment, gocCohort.sessions[0]!, sauCohort.sessions[1]!);
    expect(created.status).toBe(201);
    const id = created.json.data!.id as string;
    expect((await request("admin", "POST", `/hoc-bu/${id}/huy`)).status).toBe(200);
    const stored = async (type: string) =>
      (await query<{ event_id: string; aggregate_id: string; payload_json: unknown }>(
        "SELECT event_id, aggregate_id::text, payload_json FROM he_thong.outbox_events WHERE event_type = $1 AND aggregate_id = $2",
        [type, id],
      ))[0]!;
    for (const [type, schema, kind] of [
      ["hoc_bu.scheduled", hocBuScheduledEmitSchema, "scheduled"],
      ["hoc_bu.cancelled", hocBuCancelledEmitSchema, "cancelled"],
    ] as const) {
      const row = await stored(type);
      const parsed = schema.parse({ eventType: type, aggregateId: BigInt(row.aggregate_id), payload: row.payload_json });
      expect(parsed.payload).toEqual({ hoc_bu_id: id, cohort_id: gocCohort.id, user_id: person });
      expect(row.event_id).toBe(hocBuEventId(BigInt(id), kind));
    }
  });

  test("GET /v1/me/cohorts/:id/hoc-bu qua AuthGuard + RbacGuard + CohortResourceGuard: học viên của lớp gốc thấy lịch của mình; staff, người ngoài lớp và chưa đăng nhập bị chặn", async () => {
    const owner = await user("hv-me-route", "student", "HV Me Route");
    const enrollment = await enroll(owner, gocCohort.id);
    await attend(enrollment, gocCohort.sessions[1]!, "absent");
    const created = await assign(gocCohort.id, enrollment, gocCohort.sessions[1]!, sauCohort.sessions[0]!);
    expect(created.status).toBe(201);
    const path = `/me/cohorts/${gocCohort.id}/hoc-bu`;

    const mine = await request("hv-me-route", "GET", path);
    expect(mine.status).toBe(200);
    expect(mine.json.success).toBe(true);
    const items = mine.json.data as unknown as Array<{ id: string; buoi_goc: { so_thu_tu: number; ten_buoi: string }; buoi_bu: { id: number } }>;
    expectMatchesSpecShape("**R-47 `GET /v1/me/cohorts/:id/hoc-bu`", items);
    expect(items.map((item) => [item.id, item.buoi_goc.so_thu_tu, item.buoi_goc.ten_buoi, item.buoi_bu.id])).toEqual([
      [created.json.data!.id, 2, "Bài 2", Number(sauCohort.sessions[0])],
    ]);

    await user("hv-me-la", "student", "HV Me La");
    expect((await request("hv-me-la", "GET", path)).status).toBe(403);
    expect((await request("hv-me-route", "GET", `/me/cohorts/${sauCohort.id}/hoc-bu`)).status).toBe(403);
    expect((await request("trainer", "GET", path)).status).toBe(403);
    // Người có ghi danh ở lớp gốc nhưng không mang vai học viên: chỉ RbacGuard chặn được.
    const staffEnrollment = await enroll(await user("gv-co-ghi-danh", "trainer", "GV Co Ghi Danh"), gocCohort.id);
    expect(staffEnrollment).toBeDefined();
    expect((await request("gv-co-ghi-danh", "GET", path)).status).toBe(403);
    expect((await request(null, "GET", path)).status).toBe(401);
  });

  test("chỉ academic_admin/super_admin: giảng viên, học viên và người chưa đăng nhập bị chặn trên mọi route", async () => {
    const enrollment = await enroll(await user("hv-quyen", null, "HV Quyen"), gocCohort.id);
    const created = await assign(gocCohort.id, enrollment, gocCohort.sessions[0]!, sauCohort.sessions[0]!, "super");
    expect(created.status).toBe(201);
    const id = created.json.data!.id as string;
    const routes: Array<[string, string, unknown?]> = [
      ["GET", `/cohorts/${gocCohort.id}/hoc-bu`],
      ["GET", `/cohorts/${gocCohort.id}/hoc-bu/buoi-bu?buoi_goc_id=${gocCohort.sessions[0]}`],
      ["GET", `/cohorts/${sauCohort.id}/hoc-bu/goi-y`],
      ["POST", `/cohorts/${gocCohort.id}/hoc-bu`, { enrollment_id: enrollment, buoi_goc_id: gocCohort.sessions[1], buoi_bu_id: sauCohort.sessions[1] }],
      ["POST", `/hoc-bu/${id}/huy`],
    ];
    for (const [method, path, body] of routes) {
      for (const label of ["trainer", "student"]) expect([path, (await request(label, method, path, body)).status]).toEqual([path, 403]);
      expect([path, (await request(null, method, path, body)).status]).toEqual([path, 401]);
    }
    expect((await hocBuRows(enrollment)).map((row) => row.trang_thai)).toEqual(["da_xep"]);
    expect((await request("super", "POST", `/hoc-bu/${id}/huy`)).status).toBe(200);
  });

  test("body strict: thiếu trường, trường lạ, id không hợp lệ ⇒ 400", async () => {
    const bad = [{}, { enrollment_id: "1", buoi_goc_id: "2" }, { enrollment_id: "1", buoi_goc_id: "2", buoi_bu_id: "3", x: 1 }, { enrollment_id: "abc", buoi_goc_id: "2", buoi_bu_id: "3" }];
    for (const body of bad) expect((await request("admin", "POST", `/cohorts/${gocCohort.id}/hoc-bu`, body)).status).toBe(400);
  });
});
