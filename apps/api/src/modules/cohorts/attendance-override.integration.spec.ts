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
 * Sửa tay điểm danh của quản trị (`.ai/DC-sua-tay-diem-danh.md` T1) qua route HTTP thật, ghi bằng quyền thật của
 * `hnca_api_user`. Fixture và đọc kiểm dùng `DATABASE_URL` (superuser); không mock DB.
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

const ASSIGN = "web.attendance.assign_intervals";
const UNASSIGN = "web.attendance.unassign_intervals";
const OVERRIDE = "web.attendance.override_status";
const RECOMPUTE = "web.attendance.recompute_session";

interface ApiResponse {
  status: number;
  json: { success: boolean; data?: Record<string, unknown>; error?: { code: string } };
}

interface SessionRow {
  attendance_status: string | null;
  attendance_sync_attempts: number;
  attendance_sync_next_at: Date | null;
  attendance_finalized_at: Date | null;
  attendance_sync_first_failed_at: Date | null;
  attendance_alerted_at: Date | null;
}

interface IntervalRow {
  id: string;
  enrollment_id: string | null;
  assigned_by: string | null;
}

interface AttendanceRow {
  status: string;
  source: string;
  attendance_minutes: number;
  updated_by: string | null;
}

describe("Quản trị sửa tay điểm danh — HTTP thật, Postgres thật, role hnca_api_user", () => {
  let app: INestApplication;
  let baseUrl: string;
  let db: Client;
  const marker = `sdd-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let seq = 0;
  const next = (label: string): string => `${marker}-${label}-${++seq}`;
  let courseId = "";
  let versionId = "";
  let lessonId = "";
  let adminUserId = 0n;
  let trainerUserId = "";
  const cohortIds: string[] = [];
  const sessionIds: string[] = [];
  const learnerUserIds: string[] = [];

  beforeAll(async () => {
    db = new Client({ connectionString: fixtureUrl });
    await db.connect();
    actor.userId = BigInt(
      (await db.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Admin sửa điểm danh') RETURNING id", [`${marker}@example.test`])).rows[0]!.id,
    );
    adminUserId = actor.userId;
    trainerUserId = (await db.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Giảng viên') RETURNING id", [`${marker}-gv@example.test`])).rows[0]!.id;
    learnerUserIds.push(trainerUserId);
    courseId = (await db.query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id", [`${marker}-course`, marker])).rows[0]!.id;
    versionId = (await db.query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $3) RETURNING id", [courseId, `${marker}-v1`, marker])).rows[0]!.id;
    lessonId = (await db.query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 1, 'B1') RETURNING id", [versionId])).rows[0]!.id;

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
    await db.query("DELETE FROM lop_hoc.attendance_records WHERE cohort_session_id = ANY($1::bigint[])", [sessionIds]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.zoom_participant_intervals WHERE cohort_session_id = ANY($1::bigint[])", [sessionIds]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.cohort_sessions WHERE id = ANY($1::bigint[])", [sessionIds]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.enrollments WHERE cohort_id = ANY($1::bigint[])", [cohortIds]).catch(() => undefined);
    await db.query("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [cohortIds]).catch(() => undefined);
    await db.query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])", [learnerUserIds]).catch(() => undefined);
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

  interface SessionOptions {
    /** Mặc định: đã kết thúc 1 giờ trước. `false`: bắt đầu ngày mai. */
    ended?: boolean;
    /** Mặc định có phòng Zoom (`actual_ended_at` có giá trị). */
    zoom?: boolean;
    cancelled?: boolean;
    attendanceStatus?: "final" | "provisional" | "pending" | null;
  }

  async function makeSession(options: SessionOptions = {}): Promise<{ cohortId: string; sessionId: string }> {
    const ended = options.ended ?? true;
    const zoom = options.zoom ?? true;
    const status = options.attendanceStatus === undefined ? "final" : options.attendanceStatus;
    const cohortId = (
      await db.query<{ id: string }>(
        "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, $3, DATE '2026-10-16') RETURNING id",
        [courseId, versionId, next("C")],
      )
    ).rows[0]!.id;
    cohortIds.push(cohortId);
    const sessionDate = ended ? "now() - interval '3 hours'" : "now() + interval '1 day'";
    const sessionId = (
      await db.query<{ id: string }>(
        `INSERT INTO lop_hoc.cohort_sessions
           (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid, status,
            actual_started_at, actual_ended_at, attendance_status, attendance_finalized_at,
            attendance_sync_attempts, attendance_sync_next_at, attendance_sync_first_failed_at, attendance_alerted_at)
         VALUES ($1, $2, ${sessionDate}, 120, $3, $4,
            ${zoom ? "now() - interval '2 hours 30 minutes'" : "NULL"}, ${zoom ? "now() - interval '1 hour'" : "NULL"},
            $5, ${status === "final" ? "now() - interval '30 minutes'" : "NULL"},
            3, now() + interval '2 hours', ${status === null ? "NULL" : "now() - interval '5 hours'"}, ${status === null ? "NULL" : "now() - interval '4 hours'"})
         RETURNING id`,
        [cohortId, lessonId, next("s"), options.cancelled ? "cancelled" : "scheduled", status],
      )
    ).rows[0]!.id;
    sessionIds.push(sessionId);
    return { cohortId, sessionId };
  }

  async function makeEnrollment(cohortId: string, status = "active"): Promise<string> {
    const userId = (await db.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id", [`${next("u")}@example.test`, `Học viên ${seq}`])).rows[0]!.id;
    learnerUserIds.push(userId);
    return (
      await db.query<{ id: string }>(
        "INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, $3, now()) RETURNING id",
        [userId, cohortId, status],
      )
    ).rows[0]!.id;
  }

  async function makeInterval(sessionId: string, options: { enrollmentId?: string; assignedBy?: bigint | null; name?: string } = {}): Promise<string> {
    const row = await db.query<{ id: string }>(
      `INSERT INTO lop_hoc.zoom_participant_intervals
         (cohort_session_id, meeting_uuid, enrollment_id, participant_key, display_name, join_at, leave_at, source, assigned_by)
       VALUES ($1, $2, $3, $4, $5, now() - interval '2 hours', now() - interval '90 minutes', 'report', $6)
       RETURNING id`,
      [sessionId, `${marker}-uuid`, options.enrollmentId ?? null, next("pk"), options.name ?? "Hải Đinh Nam", options.assignedBy === undefined ? null : options.assignedBy?.toString() ?? null],
    );
    return row.rows[0]!.id;
  }

  async function makeAttendance(
    sessionId: string,
    enrollmentId: string,
    status: string,
    source: string,
    minutes = 0,
  ): Promise<void> {
    await db.query(
      "INSERT INTO lop_hoc.attendance_records (enrollment_id, cohort_session_id, status, source, attendance_minutes) VALUES ($1, $2, $3, $4, $5)",
      [enrollmentId, sessionId, status, source, minutes],
    );
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Gọi và đọc lại
  // ---------------------------------------------------------------------------------------------------------------

  async function call(method: string, path: string, body?: unknown): Promise<ApiResponse> {
    const response = await fetch(`${baseUrl}/v1${path}`, {
      method,
      headers: { "Content-Type": "application/json", Cookie: "hnca-test-session=session" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, json: (await response.json()) as ApiResponse["json"] };
  }

  const assign = (sessionId: string, intervalIds: string[], enrollmentId: string): Promise<ApiResponse> =>
    call("POST", `/cohort-sessions/${sessionId}/zoom-intervals/assign`, { interval_ids: intervalIds, enrollment_id: enrollmentId });
  const unassign = (sessionId: string, intervalIds: string[]): Promise<ApiResponse> =>
    call("POST", `/cohort-sessions/${sessionId}/zoom-intervals/unassign`, { interval_ids: intervalIds });
  const override = (sessionId: string, enrollmentId: string, body: unknown): Promise<ApiResponse> =>
    call("PUT", `/cohort-sessions/${sessionId}/attendance/${enrollmentId}`, body);

  async function sessionRow(id: string): Promise<SessionRow> {
    return (
      await db.query<SessionRow>(
        `SELECT attendance_status, attendance_sync_attempts, attendance_sync_next_at, attendance_finalized_at,
                attendance_sync_first_failed_at, attendance_alerted_at
           FROM lop_hoc.cohort_sessions WHERE id = $1`,
        [id],
      )
    ).rows[0]!;
  }

  async function intervalRows(ids: string[]): Promise<IntervalRow[]> {
    return (
      await db.query<IntervalRow>(
        "SELECT id::text, enrollment_id::text, assigned_by::text FROM lop_hoc.zoom_participant_intervals WHERE id = ANY($1::bigint[]) ORDER BY id",
        [ids],
      )
    ).rows;
  }

  async function attendanceRow(sessionId: string, enrollmentId: string): Promise<AttendanceRow | undefined> {
    return (
      await db.query<AttendanceRow>(
        "SELECT status, source, attendance_minutes, updated_by::text FROM lop_hoc.attendance_records WHERE cohort_session_id = $1 AND enrollment_id = $2",
        [sessionId, enrollmentId],
      )
    ).rows[0];
  }

  async function auditRows(sessionId: string, action?: string) {
    return (
      await db.query<{ action: string; actor_id: string; resource_type: string; before_state: unknown; after_state: unknown; reason: string | null; kenh: string | null }>(
        `SELECT action, actor_id::text, resource_type, before_state, after_state, reason, kenh
           FROM he_thong.audit_logs
          WHERE resource_id = $1 AND action LIKE 'web.attendance.%' AND ($2::text IS NULL OR action = $2)
          ORDER BY id`,
        [sessionId, action ?? null],
      )
    ).rows;
  }

  function expectRequeued(row: SessionRow): void {
    expect(row.attendance_status).toBe("pending");
    expect(row.attendance_sync_attempts).toBe(0);
    expect(row.attendance_sync_next_at).not.toBeNull();
    expect(row.attendance_sync_next_at!.getTime()).toBeLessThanOrEqual(Date.now());
    expect(row.attendance_finalized_at).toBeNull();
    expect(row.attendance_sync_first_failed_at).toBeNull();
  }

  // ---------------------------------------------------------------------------------------------------------------
  // 1 (nửa API) — gán khoảng
  // ---------------------------------------------------------------------------------------------------------------

  test("1. gán khoảng chưa khớp ⇒ khoảng có chủ + assigned_by, buổi về pending và sẵn sàng cho worker", async () => {
    const { cohortId, sessionId } = await makeSession();
    const a = await makeEnrollment(cohortId);
    await makeAttendance(sessionId, a, "absent", "zoom_webhook");
    const i1 = await makeInterval(sessionId);
    const i2 = await makeInterval(sessionId);
    const before = await sessionRow(sessionId);
    expect(before.attendance_status).toBe("final");
    expect(before.attendance_alerted_at).not.toBeNull();

    const res = await assign(sessionId, [i1, i2], a);

    expect(res.status).toBe(200);
    expect(res.json.data).toEqual({ attendance_status: "pending" });
    expect(await intervalRows([i1, i2])).toEqual([
      { id: i1, enrollment_id: a, assigned_by: adminUserId.toString() },
      { id: i2, enrollment_id: a, assigned_by: adminUserId.toString() },
    ]);
    const after = await sessionRow(sessionId);
    expectRequeued(after);
    expect(after.attendance_alerted_at).toEqual(before.attendance_alerted_at);
    expect((await attendanceRow(sessionId, a))!.status).toBe("absent");
  });

  // ---------------------------------------------------------------------------------------------------------------
  // 2 — gán khoảng đã đổi
  // ---------------------------------------------------------------------------------------------------------------

  describe("2. khoảng đã đổi ⇒ 409 KHOANG_DA_DOI, không đổi gì, không audit", () => {
    async function expectUntouched(sessionId: string, ids: string[], res: ApiResponse, intervalsBefore: IntervalRow[], sessionBefore: SessionRow) {
      expect(res.status).toBe(409);
      expect(res.json.error?.code).toBe("KHOANG_DA_DOI");
      expect(await intervalRows(ids)).toEqual(intervalsBefore);
      expect(await sessionRow(sessionId)).toEqual(sessionBefore);
      expect(await auditRows(sessionId)).toHaveLength(0);
    }

    test("(a) khoảng đã có chủ", async () => {
      const { cohortId, sessionId } = await makeSession();
      const a = await makeEnrollment(cohortId);
      const b = await makeEnrollment(cohortId);
      const owned = await makeInterval(sessionId, { enrollmentId: b });
      const intervalsBefore = await intervalRows([owned]);
      const sessionBefore = await sessionRow(sessionId);
      await expectUntouched(sessionId, [owned], await assign(sessionId, [owned], a), intervalsBefore, sessionBefore);
    });

    test("(b) khoảng của buổi khác", async () => {
      const { cohortId, sessionId } = await makeSession();
      const other = await makeSession();
      const a = await makeEnrollment(cohortId);
      const foreign = await makeInterval(other.sessionId);
      const intervalsBefore = await intervalRows([foreign]);
      const sessionBefore = await sessionRow(sessionId);
      const otherBefore = await sessionRow(other.sessionId);
      await expectUntouched(sessionId, [foreign], await assign(sessionId, [foreign], a), intervalsBefore, sessionBefore);
      expect(await sessionRow(other.sessionId)).toEqual(otherBefore);
    });

    test("(c) ba id, một id đã có chủ ⇒ hai id còn lại cũng không đổi (rollback)", async () => {
      const { cohortId, sessionId } = await makeSession();
      const a = await makeEnrollment(cohortId);
      const b = await makeEnrollment(cohortId);
      const free1 = await makeInterval(sessionId);
      const owned = await makeInterval(sessionId, { enrollmentId: b });
      const free2 = await makeInterval(sessionId);
      const ids = [free1, owned, free2];
      const intervalsBefore = await intervalRows(ids);
      const sessionBefore = await sessionRow(sessionId);
      await expectUntouched(sessionId, ids, await assign(sessionId, ids, a), intervalsBefore, sessionBefore);
    });
  });

  // ---------------------------------------------------------------------------------------------------------------
  // 3 — ghi danh không thuộc lớp
  // ---------------------------------------------------------------------------------------------------------------

  test("3. ghi danh của lớp khác, hoặc suspended của đúng lớp ⇒ 409 GHI_DANH_KHONG_THUOC_LOP, không đổi gì", async () => {
    const { cohortId, sessionId } = await makeSession();
    const otherCohort = await makeSession();
    const foreignEnrollment = await makeEnrollment(otherCohort.cohortId);
    const suspended = await makeEnrollment(cohortId, "suspended");
    const interval = await makeInterval(sessionId);
    const intervalsBefore = await intervalRows([interval]);
    const sessionBefore = await sessionRow(sessionId);

    for (const enrollmentId of [foreignEnrollment, suspended]) {
      const res = await assign(sessionId, [interval], enrollmentId);
      expect(res.status).toBe(409);
      expect(res.json.error?.code).toBe("GHI_DANH_KHONG_THUOC_LOP");
    }
    const overrideRes = await override(sessionId, foreignEnrollment, { status: "present", ly_do: "Có mặt" });
    expect(overrideRes.status).toBe(409);
    expect(overrideRes.json.error?.code).toBe("GHI_DANH_KHONG_THUOC_LOP");
    const returnRes = await override(sessionId, foreignEnrollment, { tra_ve_zoom: true });
    expect(returnRes.status).toBe(409);
    expect(returnRes.json.error?.code).toBe("GHI_DANH_KHONG_THUOC_LOP");

    expect(await intervalRows([interval])).toEqual(intervalsBefore);
    expect(await sessionRow(sessionId)).toEqual(sessionBefore);
    expect(await attendanceRow(sessionId, foreignEnrollment)).toBeUndefined();
    expect(await auditRows(sessionId)).toHaveLength(0);
  });

  test("3b. ghi danh completed của đúng lớp được gán", async () => {
    const { cohortId, sessionId } = await makeSession();
    const completed = await makeEnrollment(cohortId, "completed");
    const interval = await makeInterval(sessionId);
    expect((await assign(sessionId, [interval], completed)).status).toBe(200);
    expect((await intervalRows([interval]))[0]!.enrollment_id).toBe(completed);
  });

  // ---------------------------------------------------------------------------------------------------------------
  // 4 — bỏ gán
  // ---------------------------------------------------------------------------------------------------------------

  test("4. bỏ gán khoảng khớp qua registrant (assigned_by NULL) ⇒ 409 KHOANG_KHONG_BO_GAN_DUOC, không đổi gì", async () => {
    const { cohortId, sessionId } = await makeSession();
    const a = await makeEnrollment(cohortId);
    const byRegistrant = await makeInterval(sessionId, { enrollmentId: a });
    const manual = await makeInterval(sessionId, { enrollmentId: a, assignedBy: adminUserId });
    const ids = [byRegistrant, manual];
    const intervalsBefore = await intervalRows(ids);
    const sessionBefore = await sessionRow(sessionId);

    const res = await unassign(sessionId, ids);

    expect(res.status).toBe(409);
    expect(res.json.error?.code).toBe("KHOANG_KHONG_BO_GAN_DUOC");
    expect(await intervalRows(ids)).toEqual(intervalsBefore);
    expect(await sessionRow(sessionId)).toEqual(sessionBefore);
    expect(await auditRows(sessionId)).toHaveLength(0);
  });

  test("4b. bỏ gán khoảng gán tay ⇒ enrollment_id và assigned_by về NULL, buổi pending", async () => {
    const { cohortId, sessionId } = await makeSession();
    const a = await makeEnrollment(cohortId);
    const manual = await makeInterval(sessionId, { enrollmentId: a, assignedBy: adminUserId });

    const res = await unassign(sessionId, [manual]);

    expect(res.status).toBe(200);
    expect(res.json.data).toEqual({ attendance_status: "pending" });
    expect(await intervalRows([manual])).toEqual([{ id: manual, enrollment_id: null, assigned_by: null }]);
    expectRequeued(await sessionRow(sessionId));
  });

  test("4c. bỏ gán id không thuộc buổi này ⇒ 409 KHOANG_DA_DOI, không đổi gì", async () => {
    const { sessionId } = await makeSession();
    const other = await makeSession();
    const otherEnrollment = await makeEnrollment(other.cohortId);
    const foreign = await makeInterval(other.sessionId, { enrollmentId: otherEnrollment, assignedBy: adminUserId });
    const intervalsBefore = await intervalRows([foreign]);

    const res = await unassign(sessionId, [foreign]);

    expect(res.status).toBe(409);
    expect(res.json.error?.code).toBe("KHOANG_DA_DOI");
    expect(await intervalRows([foreign])).toEqual(intervalsBefore);
  });

  // ---------------------------------------------------------------------------------------------------------------
  // 5 (nửa API) — ghi đè
  // ---------------------------------------------------------------------------------------------------------------

  test("5. ghi đè present kèm lý do ⇒ dòng manual + updated_by, giữ phút, trạng thái buổi KHÔNG đổi", async () => {
    const { cohortId, sessionId } = await makeSession();
    const a = await makeEnrollment(cohortId);
    await makeAttendance(sessionId, a, "absent", "zoom_webhook", 37);
    const sessionBefore = await sessionRow(sessionId);

    const res = await override(sessionId, a, { status: "present", ly_do: "  Học trực tiếp, Zoom không ghi nhận  " });

    expect(res.status).toBe(200);
    expect(res.json.data).toEqual({ enrollment_id: a, status: "present", source: "manual", attendance_status: "final" });
    expect(await attendanceRow(sessionId, a)).toEqual({ status: "present", source: "manual", attendance_minutes: 37, updated_by: adminUserId.toString() });
    expect(await sessionRow(sessionId)).toEqual(sessionBefore);
  });

  test("5b. học viên chưa có dòng điểm danh ⇒ tạo dòng manual", async () => {
    const { cohortId, sessionId } = await makeSession({ zoom: false, attendanceStatus: null });
    const a = await makeEnrollment(cohortId);

    const res = await override(sessionId, a, { status: "late", ly_do: "Vào trễ 20 phút" });

    expect(res.status).toBe(200);
    expect(res.json.data).toEqual({ enrollment_id: a, status: "late", source: "manual", attendance_status: null });
    expect(await attendanceRow(sessionId, a)).toEqual({ status: "late", source: "manual", attendance_minutes: 0, updated_by: adminUserId.toString() });
  });

  // ---------------------------------------------------------------------------------------------------------------
  // 6 (nửa API) — trả về theo Zoom
  // ---------------------------------------------------------------------------------------------------------------

  test("6. excused manual ⇒ trả về Zoom ⇒ dòng unknown/zoom_webhook, buổi pending, một dòng audit override_status", async () => {
    const { cohortId, sessionId } = await makeSession();
    const a = await makeEnrollment(cohortId);
    await makeAttendance(sessionId, a, "excused", "manual", 12);

    const res = await override(sessionId, a, { tra_ve_zoom: true });

    expect(res.status).toBe(200);
    expect(res.json.data).toEqual({ enrollment_id: a, status: "unknown", source: "zoom_webhook", attendance_status: "pending" });
    expect(await attendanceRow(sessionId, a)).toEqual({ status: "unknown", source: "zoom_webhook", attendance_minutes: 12, updated_by: adminUserId.toString() });
    expectRequeued(await sessionRow(sessionId));
    expect(await auditRows(sessionId, OVERRIDE)).toHaveLength(1);
    expect(await auditRows(sessionId, RECOMPUTE)).toHaveLength(0);
  });

  test("6b. dòng zoom_webhook excused vẫn là nhánh trả về: ghi unknown/zoom_webhook, audit override_status", async () => {
    const { cohortId, sessionId } = await makeSession();
    const excusedByZoom = await makeEnrollment(cohortId);
    await makeAttendance(sessionId, excusedByZoom, "excused", "zoom_webhook");

    const res = await override(sessionId, excusedByZoom, { tra_ve_zoom: true });

    expect(res.status).toBe(200);
    expect(res.json.data).toEqual({ enrollment_id: excusedByZoom, status: "unknown", source: "zoom_webhook", attendance_status: "pending" });
    expect((await attendanceRow(sessionId, excusedByZoom))!.status).toBe("unknown");
    expect(await auditRows(sessionId, OVERRIDE)).toHaveLength(1);
    expect(await auditRows(sessionId, RECOMPUTE)).toHaveLength(0);
  });

  // ---------------------------------------------------------------------------------------------------------------
  // R — "Tính lại theo Zoom": dòng đang theo Zoom hoặc chưa có dòng (`.ai/DC-sau-pr297.md` T1)
  // ---------------------------------------------------------------------------------------------------------------

  test("R1. dòng absent/zoom_webhook ⇒ 200, dòng giữ nguyên cả bốn cột, buổi về tính lại, đúng MỘT dòng audit recompute_session", async () => {
    const { cohortId, sessionId } = await makeSession();
    const a = await makeEnrollment(cohortId);
    await makeAttendance(sessionId, a, "absent", "zoom_webhook", 7);
    const rowBefore = (
      await db.query<{ status: string; source: string; updated_by: string | null; updated_at: Date }>(
        "SELECT status, source, updated_by::text, updated_at FROM lop_hoc.attendance_records WHERE cohort_session_id = $1 AND enrollment_id = $2",
        [sessionId, a],
      )
    ).rows[0]!;
    expect(rowBefore.updated_by).toBeNull();
    const sessionBefore = await sessionRow(sessionId);
    expect(sessionBefore.attendance_status).toBe("final");

    const res = await override(sessionId, a, { tra_ve_zoom: true });

    expect(res.status).toBe(200);
    expect(res.json.data).toEqual({ enrollment_id: a, status: "absent", source: "zoom_webhook", attendance_status: "pending" });
    const rowAfter = (
      await db.query<{ status: string; source: string; updated_by: string | null; updated_at: Date }>(
        "SELECT status, source, updated_by::text, updated_at FROM lop_hoc.attendance_records WHERE cohort_session_id = $1 AND enrollment_id = $2",
        [sessionId, a],
      )
    ).rows[0]!;
    expect(rowAfter).toEqual(rowBefore);
    expectRequeued(await sessionRow(sessionId));

    const rows = await auditRows(sessionId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({
      action: RECOMPUTE,
      actor_id: adminUserId.toString(),
      resource_type: "cohort_session",
      before_state: { enrollment_id: a, status: "absent", source: "zoom_webhook", attendance_status: "final" },
      after_state: { enrollment_id: a, status: "absent", source: "zoom_webhook", attendance_status: "pending" },
      reason: null,
      kenh: "web",
    });
  });

  test("R2. học viên chưa có dòng ở buổi Zoom ⇒ 200 status/source null, không thêm dòng điểm danh, buổi về tính lại, audit null", async () => {
    const { cohortId, sessionId } = await makeSession();
    const b = await makeEnrollment(cohortId);

    const res = await override(sessionId, b, { tra_ve_zoom: true });

    expect(res.status).toBe(200);
    expect(res.json.data).toEqual({ enrollment_id: b, status: null, source: null, attendance_status: "pending" });
    expect(await attendanceRow(sessionId, b)).toBeUndefined();
    expectRequeued(await sessionRow(sessionId));
    const rows = await auditRows(sessionId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: RECOMPUTE,
      before_state: { enrollment_id: b, status: null, source: null, attendance_status: "final" },
      after_state: { enrollment_id: b, status: null, source: null, attendance_status: "pending" },
      reason: null,
    });
  });

  test("R3. gọi tính lại hai lần liên tiếp ⇒ cả hai 200, hai dòng audit, dòng điểm danh vẫn nguyên", async () => {
    const { cohortId, sessionId } = await makeSession();
    const a = await makeEnrollment(cohortId);
    await makeAttendance(sessionId, a, "absent", "zoom_webhook");

    const first = await override(sessionId, a, { tra_ve_zoom: true });
    const second = await override(sessionId, a, { tra_ve_zoom: true });

    expect([first.status, second.status]).toEqual([200, 200]);
    expect(second.json.data).toEqual({ enrollment_id: a, status: "absent", source: "zoom_webhook", attendance_status: "pending" });
    const rows = await auditRows(sessionId, RECOMPUTE);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ before_state: { attendance_status: "pending" }, after_state: { attendance_status: "pending" } });
    expect(await attendanceRow(sessionId, a)).toMatchObject({ status: "absent", source: "zoom_webhook", updated_by: null });
    expectRequeued(await sessionRow(sessionId));
  });

  test("R4. buổi không có Zoom hoặc chưa kết thúc ⇒ 409 đúng mã, không đổi gì, không audit", async () => {
    const noZoom = await makeSession({ zoom: false, attendanceStatus: null });
    const notEnded = await makeSession({ ended: false, zoom: true });
    for (const { cohortId, sessionId, code } of [
      { ...noZoom, code: "BUOI_KHONG_CO_ZOOM" },
      { ...notEnded, code: "SESSION_NOT_ENDED" },
    ]) {
      const a = await makeEnrollment(cohortId);
      await makeAttendance(sessionId, a, "absent", "zoom_webhook");
      const sessionBefore = await sessionRow(sessionId);
      const attendanceBefore = await attendanceRow(sessionId, a);

      const res = await override(sessionId, a, { tra_ve_zoom: true });

      expect([res.status, res.json.error?.code]).toEqual([409, code]);
      expect(await sessionRow(sessionId)).toEqual(sessionBefore);
      expect(await attendanceRow(sessionId, a)).toEqual(attendanceBefore);
      expect(await auditRows(sessionId)).toHaveLength(0);
    }
  });

  // ---------------------------------------------------------------------------------------------------------------
  // 7 — đồng thời, bằng cơ chế
  // ---------------------------------------------------------------------------------------------------------------

  test("7. API chờ khoá buổi trước khi chạm khoảng; thay đổi của API đến sau worker, không bị mất", async () => {
    const { cohortId, sessionId } = await makeSession({ attendanceStatus: "provisional" });
    const a = await makeEnrollment(cohortId);
    const interval = await makeInterval(sessionId);

    const holder = new Client({ connectionString: fixtureUrl });
    const probe = new Client({ connectionString: fixtureUrl });
    await holder.connect();
    await probe.connect();
    let holding = false;
    let route: Promise<ApiResponse> | undefined;
    try {
      // W: khoá dòng buổi như worker `lockPendingSession`, chốt `final`, rồi giữ transaction.
      await holder.query("BEGIN");
      holding = true;
      await holder.query("SELECT attendance_status FROM lop_hoc.cohort_sessions WHERE id = $1 FOR UPDATE", [sessionId]);
      await holder.query("UPDATE lop_hoc.cohort_sessions SET attendance_status = 'final', attendance_finalized_at = now() WHERE id = $1", [sessionId]);

      route = assign(sessionId, [interval], a);

      // Chờ bằng cách hỏi Postgres: có backend của hnca_api_user đang chờ một khoá. Vòng hỏi có trần số lần.
      let waiting = false;
      for (let attempt = 0; attempt < 200 && !waiting; attempt += 1) {
        const { rows } = await probe.query<{ n: string }>(
          `SELECT count(*)::text AS n FROM pg_stat_activity
            WHERE usename = 'hnca_api_user' AND datname = current_database() AND wait_event_type = 'Lock'`,
        );
        waiting = rows[0]!.n !== "0";
        if (!waiting) await new Promise((resolve) => setImmediate(resolve));
      }
      expect(waiting).toBe(true);

      // Khi API còn chờ khoá buổi, nó CHƯA được chạm khoảng: khoá dòng khoảng bằng NOWAIT phải thành công.
      await probe.query("BEGIN");
      try {
        const locked = await probe.query("SELECT 1 FROM lop_hoc.zoom_participant_intervals WHERE id = $1 FOR UPDATE NOWAIT", [interval]);
        expect(locked.rowCount).toBe(1);
      } finally {
        await probe.query("ROLLBACK");
      }

      await holder.query("COMMIT");
      holding = false;
      const res = await route;

      expect(res.status).toBe(200);
      expect(await intervalRows([interval])).toEqual([{ id: interval, enrollment_id: a, assigned_by: adminUserId.toString() }]);
      expectRequeued(await sessionRow(sessionId));
    } finally {
      if (holding) await holder.query("ROLLBACK").catch(() => undefined);
      await route?.catch(() => undefined);
      await holder.end();
      await probe.end();
    }
  });

  // ---------------------------------------------------------------------------------------------------------------
  // 8 — audit
  // ---------------------------------------------------------------------------------------------------------------

  test("8. mỗi thao tác thành công đúng MỘT dòng audit, đủ trường; thất bại thì không có dòng nào", async () => {
    const { cohortId, sessionId } = await makeSession();
    const a = await makeEnrollment(cohortId);
    const i1 = await makeInterval(sessionId);
    const i2 = await makeInterval(sessionId);
    await makeAttendance(sessionId, a, "absent", "zoom_webhook", 5);

    // assign — gửi id đảo thứ tự: audit sắp tăng dần.
    expect((await assign(sessionId, [i2, i1], a)).status).toBe(200);
    const assignRows = await auditRows(sessionId, ASSIGN);
    expect(assignRows).toHaveLength(1);
    expect(assignRows[0]).toEqual({
      action: ASSIGN,
      actor_id: adminUserId.toString(),
      resource_type: "cohort_session",
      before_state: { interval_ids: [i1, i2], enrollment_id: null, attendance_status: "final" },
      after_state: { interval_ids: [i1, i2], enrollment_id: a, attendance_status: "pending" },
      reason: null,
      kenh: "web",
    });

    // unassign
    expect((await unassign(sessionId, [i1])).status).toBe(200);
    const unassignRows = await auditRows(sessionId, UNASSIGN);
    expect(unassignRows).toHaveLength(1);
    expect(unassignRows[0]).toMatchObject({
      action: UNASSIGN,
      actor_id: adminUserId.toString(),
      before_state: { intervals: [{ id: i1, enrollment_id: a }], attendance_status: "pending" },
      after_state: { interval_ids: [i1], enrollment_id: null, attendance_status: "pending" },
      reason: null,
    });

    // override có lý do — dòng đã có
    expect((await override(sessionId, a, { status: "present", ly_do: "Học trực tiếp" })).status).toBe(200);
    // override — dòng chưa có
    const b = await makeEnrollment(cohortId);
    expect((await override(sessionId, b, { status: "excused", ly_do: "Nghỉ có phép" })).status).toBe(200);
    // trả về Zoom
    expect((await override(sessionId, a, { tra_ve_zoom: true })).status).toBe(200);
    // tính lại: dòng của a đã theo Zoom
    expect((await override(sessionId, a, { tra_ve_zoom: true })).status).toBe(200);

    const overrideRows = await auditRows(sessionId, OVERRIDE);
    expect(overrideRows).toHaveLength(3);
    expect(overrideRows[0]).toMatchObject({
      before_state: { enrollment_id: a, status: "absent", source: "zoom_webhook" },
      after_state: { enrollment_id: a, status: "present", source: "manual" },
      reason: "Học trực tiếp",
    });
    expect(overrideRows[1]).toMatchObject({
      before_state: { enrollment_id: b, status: null, source: null },
      after_state: { enrollment_id: b, status: "excused", source: "manual" },
      reason: "Nghỉ có phép",
    });
    expect(overrideRows[2]).toMatchObject({
      before_state: { enrollment_id: a, status: "present", source: "manual" },
      after_state: { enrollment_id: a, status: "unknown", source: "zoom_webhook" },
      reason: null,
    });
    const recomputeRows = await auditRows(sessionId, RECOMPUTE);
    expect(recomputeRows).toHaveLength(1);
    expect(recomputeRows[0]).toMatchObject({
      before_state: { enrollment_id: a, status: "unknown", source: "zoom_webhook", attendance_status: "pending" },
      after_state: { enrollment_id: a, status: "unknown", source: "zoom_webhook", attendance_status: "pending" },
      reason: null,
    });
    expect(await auditRows(sessionId)).toHaveLength(6);

    // Thất bại ⇒ không thêm dòng.
    expect((await assign(sessionId, [i2], a)).status).toBe(409);
    expect((await override(sessionId, a, { status: "present" })).status).toBe(400);
    expect(await auditRows(sessionId)).toHaveLength(6);
  });

  // ---------------------------------------------------------------------------------------------------------------
  // 9 — quyền, body, điều kiện buổi
  // ---------------------------------------------------------------------------------------------------------------

  test("9. trainer gọi cả bốn thao tác ⇒ 403 FORBIDDEN, không đổi gì", async () => {
    const { cohortId, sessionId } = await makeSession();
    const a = await makeEnrollment(cohortId);
    const interval = await makeInterval(sessionId);
    const manual = await makeInterval(sessionId, { enrollmentId: a, assignedBy: adminUserId });
    const intervalsBefore = await intervalRows([interval, manual]);
    const sessionBefore = await sessionRow(sessionId);
    actor.userId = BigInt(trainerUserId);
    actor.roles = ["trainer"];

    const responses = [
      await assign(sessionId, [interval], a),
      await unassign(sessionId, [manual]),
      await override(sessionId, a, { status: "present", ly_do: "Có mặt" }),
      await override(sessionId, a, { tra_ve_zoom: true }),
    ];

    for (const res of responses) {
      expect(res.status).toBe(403);
      expect(res.json.error?.code).toBe("FORBIDDEN");
    }
    expect(await intervalRows([interval, manual])).toEqual(intervalsBefore);
    expect(await sessionRow(sessionId)).toEqual(sessionBefore);
    expect(await attendanceRow(sessionId, a)).toBeUndefined();
    expect(await auditRows(sessionId)).toHaveLength(0);
  });

  test("9b. mentor và super_admin: mentor 403, super_admin 200", async () => {
    const { cohortId, sessionId } = await makeSession();
    const a = await makeEnrollment(cohortId);
    actor.roles = ["mentor"];
    expect((await override(sessionId, a, { status: "present", ly_do: "Có mặt" })).status).toBe(403);
    actor.roles = ["super_admin"];
    expect((await override(sessionId, a, { status: "present", ly_do: "Có mặt" })).status).toBe(200);
  });

  test.each([
    ["thiếu ly_do", { status: "present" }],
    ["ly_do toàn khoảng trắng", { status: "present", ly_do: "   \n\t " }],
    ["ly_do rỗng", { status: "present", ly_do: "" }],
    ["ly_do dài hơn 500", { status: "present", ly_do: "a".repeat(501) }],
    ["gửi cả status lẫn tra_ve_zoom", { status: "present", ly_do: "x", tra_ve_zoom: true }],
    ["tra_ve_zoom kèm ly_do", { tra_ve_zoom: true, ly_do: "x" }],
    ["tra_ve_zoom false", { tra_ve_zoom: false }],
    ["status unknown", { status: "unknown", ly_do: "x" }],
    ["status lạ", { status: "vang", ly_do: "x" }],
    ["body rỗng", {}],
  ])("9c. ghi đè %s ⇒ 400 và DB không đổi", async (_name, body) => {
    const { cohortId, sessionId } = await makeSession();
    const a = await makeEnrollment(cohortId);
    await makeAttendance(sessionId, a, "absent", "zoom_webhook");
    const sessionBefore = await sessionRow(sessionId);

    const res = await override(sessionId, a, body);

    expect(res.status).toBe(400);
    expect(res.json.error?.code).toBe("VALIDATION_FAILED");
    expect(await attendanceRow(sessionId, a)).toMatchObject({ status: "absent", source: "zoom_webhook" });
    expect(await sessionRow(sessionId)).toEqual(sessionBefore);
    expect(await auditRows(sessionId)).toHaveLength(0);
  });

  test("9d. body gán / bỏ gán sai ⇒ 400", async () => {
    const { cohortId, sessionId } = await makeSession();
    const a = await makeEnrollment(cohortId);
    const i1 = await makeInterval(sessionId);
    const tooMany = Array.from({ length: 51 }, (_, index) => String(index + 1));
    for (const body of [
      { interval_ids: [], enrollment_id: a },
      { interval_ids: [i1, i1], enrollment_id: a },
      { interval_ids: tooMany, enrollment_id: a },
      { interval_ids: ["abc"], enrollment_id: a },
      { interval_ids: [i1] },
      { interval_ids: [i1], enrollment_id: a, extra: 1 },
    ]) {
      expect((await call("POST", `/cohort-sessions/${sessionId}/zoom-intervals/assign`, body)).status).toBe(400);
    }
    for (const body of [{ interval_ids: [] }, { interval_ids: [i1, i1] }, { interval_ids: tooMany }, {}]) {
      expect((await call("POST", `/cohort-sessions/${sessionId}/zoom-intervals/unassign`, body)).status).toBe(400);
    }
    expect((await intervalRows([i1]))[0]!.enrollment_id).toBeNull();
  });

  test("9e. buổi chưa kết thúc (hoặc đã huỷ) ⇒ cả bốn thao tác 409 SESSION_NOT_ENDED, không đổi gì", async () => {
    for (const options of [{ ended: false, zoom: true }, { ended: false, zoom: false }, { cancelled: true }] as SessionOptions[]) {
      const { cohortId, sessionId } = await makeSession(options);
      const a = await makeEnrollment(cohortId);
      const interval = await makeInterval(sessionId);
      const manual = await makeInterval(sessionId, { enrollmentId: a, assignedBy: adminUserId });
      const intervalsBefore = await intervalRows([interval, manual]);
      const sessionBefore = await sessionRow(sessionId);

      const responses = [
        await assign(sessionId, [interval], a),
        await unassign(sessionId, [manual]),
        await override(sessionId, a, { status: "present", ly_do: "Có mặt" }),
        await override(sessionId, a, { tra_ve_zoom: true }),
      ];

      for (const res of responses) {
        expect(res.status).toBe(409);
        expect(res.json.error?.code).toBe("SESSION_NOT_ENDED");
      }
      expect(await intervalRows([interval, manual])).toEqual(intervalsBefore);
      expect(await sessionRow(sessionId)).toEqual(sessionBefore);
      expect(await attendanceRow(sessionId, a)).toBeUndefined();
      expect(await auditRows(sessionId)).toHaveLength(0);
    }
  });

  test("9f. buổi không có actual_ended_at: gán / bỏ gán / trả về ⇒ 409 BUOI_KHONG_CO_ZOOM; ghi đè thì thành công", async () => {
    const { cohortId, sessionId } = await makeSession({ zoom: false, attendanceStatus: null });
    const a = await makeEnrollment(cohortId);
    const interval = await makeInterval(sessionId);
    const manual = await makeInterval(sessionId, { enrollmentId: a, assignedBy: adminUserId });
    const b = await makeEnrollment(cohortId);
    await makeAttendance(sessionId, a, "excused", "manual");
    await makeAttendance(sessionId, b, "absent", "zoom_webhook");
    const intervalsBefore = await intervalRows([interval, manual]);

    const responses = [
      await assign(sessionId, [interval], a),
      await unassign(sessionId, [manual]),
      await override(sessionId, a, { tra_ve_zoom: true }),
      await override(sessionId, b, { tra_ve_zoom: true }),
    ];
    for (const res of responses) {
      expect(res.status).toBe(409);
      expect(res.json.error?.code).toBe("BUOI_KHONG_CO_ZOOM");
    }
    expect(await intervalRows([interval, manual])).toEqual(intervalsBefore);

    const ok = await override(sessionId, a, { status: "present", ly_do: "Học trực tiếp tại lớp" });
    expect(ok.status).toBe(200);
    expect(ok.json.data).toEqual({ enrollment_id: a, status: "present", source: "manual", attendance_status: null });
    expect((await sessionRow(sessionId)).attendance_status).toBeNull();
    expect(await auditRows(sessionId)).toHaveLength(1);
  });

  test("9g. buổi không tồn tại ⇒ 404 SESSION_NOT_FOUND", async () => {
    const res = await override("999999999", "1", { status: "present", ly_do: "x" });
    expect(res.status).toBe(404);
    expect(res.json.error?.code).toBe("SESSION_NOT_FOUND");
    expect((await assign("999999999", ["1"], "1")).json.error?.code).toBe("SESSION_NOT_FOUND");
    expect((await unassign("999999999", ["1"])).json.error?.code).toBe("SESSION_NOT_FOUND");
  });
});
