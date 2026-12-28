import "reflect-metadata";
import { Module } from "@nestjs/common";
import type { INestApplication } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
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
import { CommercialService } from "../commercial/commercial.service";
import { CurriculumService } from "../curriculum/curriculum.service";
import { EnrollmentsController } from "../enrollment/enrollment.controller";
import { EnrollmentRepository } from "../enrollment/enrollment.repository";
import { EnrollmentService } from "../enrollment/enrollment.service";
import { EscalationsService } from "../escalations/escalations.service";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { SubmissionsRepository } from "../submissions/submissions.repository";
import { SubmissionsService } from "../submissions/submissions.service";
import { UsersModule } from "../users/users.module";
import { CohortsController } from "./cohorts.controller";
import { CohortsRepository } from "./cohorts.repository";
import { CohortsService } from "./cohorts.service";
import { StaffController } from "./staff.controller";

/**
 * Link nhóm Zalo lớp là điều kiện ghi danh, và màn "Đã nhắn Bé Thông x/y".
 *
 * App chạy controller + guard thật qua HTTP, nối Postgres bằng role `hnca_api_user` (cùng quyền
 * production). Role `postgres` chỉ dựng/dọn fixture và đọc kết quả. Better Auth chỉ được thay ở
 * cổng `SESSION_VERIFIER_PORT`.
 */

const DATABASE_URL = process.env.DATABASE_URL;
const API_DATABASE_URL = process.env.TEST_HNCA_API_USER_URL;
const COOKIE = "hnca-zalo-gate-session";
const sessions = new Map<string, VerifiedSession>();
const fakeAuth = { $context: Promise.resolve({ authCookies: { sessionToken: { name: COOKIE } } }) };
const fakeVerifier: SessionVerifierPort = { verifySession: async (token) => sessions.get(token) ?? null };

function assertTestDatabase(url: string | undefined): asserts url is string {
  const databaseName = /\/([^/?]+)(?:\?.*)?$/.exec(url ?? "")?.[1];
  if (!databaseName || databaseName === "hnca" || !databaseName.toLowerCase().includes("test")) {
    throw new Error("cohort-zalo-group-gate integration requires an explicitly named test database.");
  }
}

if (!DATABASE_URL || !API_DATABASE_URL) {
  throw new Error("cohort-zalo-group-gate.integration.spec.ts requires DATABASE_URL and TEST_HNCA_API_USER_URL; do not skip this test.");
}
assertTestDatabase(DATABASE_URL);
assertTestDatabase(API_DATABASE_URL);

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), PrismaModule, UsersModule],
  controllers: [CohortsController, EnrollmentsController, StaffController],
  providers: [
    AuthGuard,
    RbacGuard,
    CohortResourceGuard,
    AuthService,
    CohortsRepository,
    CohortsService,
    EnrollmentRepository,
    EnrollmentService,
    AuditWriterService,
    OutboxWriterService,
    { provide: HNCA_AUTH, useValue: fakeAuth },
    { provide: SESSION_VERIFIER_PORT, useValue: fakeVerifier },
    { provide: CommercialService, useValue: {} },
    { provide: EscalationsService, useValue: { countOpenTicketsForCohort: async () => 0 } },
    { provide: CurriculumService, useValue: {} },
    { provide: SubmissionsRepository, useValue: {} },
    { provide: SubmissionsService, useValue: {} },
  ],
})
class ZaloGroupGateHarnessModule {}

const GROUP_URL = "https://zalo.me/g/lopthu01";

describe("Link nhóm Zalo lớp + màn Đã nhắn Bé Thông — HTTP, PostgreSQL thật, role hnca_api_user", () => {
  let app: INestApplication;
  let db: Client;
  let baseUrl: string;
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const userIds: string[] = [];
  const cohortIds: string[] = [];
  let courseId = "";
  let versionId = "";
  const tokens = { admin: `admin-${suffix}`, trainerA: `trainer-a-${suffix}`, trainerB: `trainer-b-${suffix}`, mentorA: `mentor-a-${suffix}`, student: `student-${suffix}` };

  async function createUser(label: string, role: string | null, opts: { session?: string } = {}): Promise<string> {
    const authUserId = opts.session ? `auth-${label}-${suffix}` : null;
    const email = `zalo-gate-${label}-${suffix}@example.test`;
    const id = (await db.query<{ id: string }>(
      "INSERT INTO he_thong.nguoi_dung (email, ho_ten, auth_user_id) VALUES ($1, $2, $3) RETURNING id",
      [email, label, authUserId],
    )).rows[0]!.id;
    userIds.push(id);
    if (role) await db.query("INSERT INTO he_thong.user_roles (user_id, role) VALUES ($1, $2)", [id, role]);
    if (opts.session && authUserId) sessions.set(opts.session, { authUserId, verifiedEmail: email });
    return id;
  }

  async function createCohort(label: string, status: string, link: string | null): Promise<string> {
    const id = (await db.query<{ id: string }>(
      `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, status, zalo_group_invite_url)
       VALUES ($1, $2, $3, $4, current_date, $5, $6) RETURNING id`,
      [courseId, versionId, `ZG-${label}-${suffix}`, `Lớp ${label}`, status, link],
    )).rows[0]!.id;
    cohortIds.push(id);
    return id;
  }

  async function enroll(userId: string, cohortId: string, status: string): Promise<string> {
    return (await db.query<{ id: string }>(
      "INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, $3, now()) RETURNING id",
      [userId, cohortId, status],
    )).rows[0]!.id;
  }

  const call = (token: string | null, method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}/v1${path}`, {
      method,
      headers: {
        ...(token ? { Cookie: `${COOKIE}=${token}` } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    db = new Client({ connectionString: DATABASE_URL });
    await db.connect();
    courseId = (await db.query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $1) RETURNING id", [`zalo-gate-${suffix}`])).rows[0]!.id;
    versionId = (await db.query<{ id: string }>(
      "INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title, status) VALUES ($1, $2, $2, 'published') RETURNING id",
      [courseId, `zalo-gate-${suffix}`],
    )).rows[0]!.id;
    await createUser("admin", "academic_admin", { session: tokens.admin });

    // PrismaService đọc DATABASE_URL lúc khởi tạo: trỏ nó vào role hnca_api_user chỉ trong lúc dựng app.
    const ownerUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = API_DATABASE_URL;
    try {
      const moduleRef = await Test.createTestingModule({ imports: [ZaloGroupGateHarnessModule] }).compile();
      app = moduleRef.createNestApplication();
    } finally {
      process.env.DATABASE_URL = ownerUrl;
    }
    app.useGlobalFilters(new HncaExceptionFilter());
    app.setGlobalPrefix("v1");
    await app.listen(0);
    const address = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : address}`;
  });

  afterAll(async () => {
    sessions.clear();
    if (db) {
      const enrollmentIds = (await db.query<{ id: string }>("SELECT id FROM lop_hoc.enrollments WHERE cohort_id = ANY($1::bigint[])", [cohortIds])).rows.map((r) => r.id);
      await db.query("DELETE FROM he_thong.outbox_events WHERE aggregate_type = 'enrollment' AND aggregate_id = ANY($1::bigint[])", [enrollmentIds]).catch(() => undefined);
      await db.query("DELETE FROM lop_hoc.enrollments WHERE cohort_id = ANY($1::bigint[])", [cohortIds]);
      await db.query("DELETE FROM lop_hoc.trainer_assignments WHERE cohort_id = ANY($1::bigint[])", [cohortIds]);
      await db.query("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [cohortIds]);
      await db.query("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [versionId]).catch(() => undefined);
      await db.query("DELETE FROM lop_hoc.courses WHERE id = $1", [courseId]).catch(() => undefined);
      const newUsers = (await db.query<{ id: string }>("SELECT id FROM he_thong.nguoi_dung WHERE email LIKE $1", [`%-${suffix}@example.test`])).rows.map((r) => r.id);
      await db.query("DELETE FROM he_thong.zalo_links WHERE user_id = ANY($1::bigint[])", [newUsers]);
      await db.query("DELETE FROM he_thong.notifications WHERE user_id = ANY($1::bigint[])", [newUsers]);
      await db.query("DELETE FROM he_thong.user_roles WHERE user_id = ANY($1::bigint[])", [newUsers]);
      await db.query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])", [newUsers]).catch(() => undefined);
      await db.end();
    }
    if (app) await app.close();
  });

  test("app nối DB bằng role hnca_api_user, không phải superuser", async () => {
    const rows = await app.get(PrismaService).$queryRaw<Array<{ current_user: string }>>`SELECT current_user`;
    expect(rows[0]?.current_user).toBe("hnca_api_user");
  });

  describe("chặn COHORT_MISSING_ZALO_GROUP", () => {
    test("mở ghi danh lớp thiếu link ⇒ 409, lớp vẫn draft; có link rồi mở ⇒ 200", async () => {
      const cohortId = await createCohort("open", "draft", null);
      const blocked = await call(tokens.admin, "POST", `/cohorts/${cohortId}/open-enrollment`);
      expect(blocked.status).toBe(409);
      await expect(blocked.json()).resolves.toMatchObject({ success: false, error: { code: "COHORT_MISSING_ZALO_GROUP" } });
      expect((await db.query("SELECT status FROM lop_hoc.cohorts WHERE id = $1", [cohortId])).rows[0]).toEqual({ status: "draft" });

      const setLink = await call(tokens.admin, "PATCH", `/cohorts/${cohortId}/zalo-group-invite-url`, { zalo_group_invite_url: GROUP_URL });
      expect(setLink.status).toBe(200);
      const opened = await call(tokens.admin, "POST", `/cohorts/${cohortId}/open-enrollment`);
      expect(opened.status).toBe(200);
      expect((await db.query("SELECT status FROM lop_hoc.cohorts WHERE id = $1", [cohortId])).rows[0]).toEqual({ status: "enrollment_open" });
    });

    test.each(["enrollment_open", "upcoming", "in_progress"])("xoá link khi lớp %s ⇒ 409, link giữ nguyên; đổi sang link khác ⇒ 200", async (status) => {
      const cohortId = await createCohort(`patch-${status}`, status, GROUP_URL);
      const removed = await call(tokens.admin, "PATCH", `/cohorts/${cohortId}/zalo-group-invite-url`, { zalo_group_invite_url: null });
      expect(removed.status).toBe(409);
      await expect(removed.json()).resolves.toMatchObject({ error: { code: "COHORT_MISSING_ZALO_GROUP" } });
      expect((await db.query("SELECT zalo_group_invite_url FROM lop_hoc.cohorts WHERE id = $1", [cohortId])).rows[0]).toEqual({ zalo_group_invite_url: GROUP_URL });

      const replaced = await call(tokens.admin, "PATCH", `/cohorts/${cohortId}/zalo-group-invite-url`, { zalo_group_invite_url: "https://zalo.me/g/lopmoi02" });
      expect(replaced.status).toBe(200);
    });

    test("xoá link khi lớp draft ⇒ 200; lớp không tồn tại ⇒ 404", async () => {
      const cohortId = await createCohort("patch-draft", "draft", GROUP_URL);
      const removed = await call(tokens.admin, "PATCH", `/cohorts/${cohortId}/zalo-group-invite-url`, { zalo_group_invite_url: null });
      expect(removed.status).toBe(200);
      expect((await db.query("SELECT zalo_group_invite_url FROM lop_hoc.cohorts WHERE id = $1", [cohortId])).rows[0]).toEqual({ zalo_group_invite_url: null });
      const missing = await call(tokens.admin, "PATCH", `/cohorts/999999999999/zalo-group-invite-url`, { zalo_group_invite_url: null });
      expect(missing.status).toBe(404);
    });

    test("admin ghi danh tay lớp đang mở mà thiếu link ⇒ 409, không tạo người dùng/ghi danh/outbox", async () => {
      const cohortId = await createCohort("enroll-nolink", "enrollment_open", null);
      const email = `zalo-gate-new-nolink-${suffix}@example.test`;
      const response = await call(tokens.admin, "POST", "/enrollments", { cohortId, email, hoTen: "Học viên mới", dongYNhanTin: false });
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({ error: { code: "COHORT_MISSING_ZALO_GROUP" } });
      expect((await db.query("SELECT count(*)::int AS n FROM lop_hoc.enrollments WHERE cohort_id = $1", [cohortId])).rows[0]).toEqual({ n: 0 });
      expect((await db.query("SELECT count(*)::int AS n FROM he_thong.nguoi_dung WHERE email = $1", [email])).rows[0]).toEqual({ n: 0 });
      expect((await db.query(
        "SELECT count(*)::int AS n FROM he_thong.outbox_events WHERE event_type = 'enrollment.created' AND payload_json->>'cohort_id' = $1",
        [cohortId],
      )).rows[0]).toEqual({ n: 0 });
    });

    test("admin ghi danh tay lớp có link ⇒ 201, một ghi danh và một enrollment.created", async () => {
      const cohortId = await createCohort("enroll-link", "enrollment_open", GROUP_URL);
      const email = `zalo-gate-new-link-${suffix}@example.test`;
      const response = await call(tokens.admin, "POST", "/enrollments", { cohortId, email, hoTen: "Học viên có lớp", dongYNhanTin: false });
      expect(response.status).toBe(201);
      const enrollments = (await db.query<{ id: string }>("SELECT id FROM lop_hoc.enrollments WHERE cohort_id = $1", [cohortId])).rows;
      expect(enrollments).toHaveLength(1);
      expect((await db.query(
        "SELECT count(*)::int AS n FROM he_thong.outbox_events WHERE event_type = 'enrollment.created' AND aggregate_id = $1",
        [enrollments[0]!.id],
      )).rows[0]).toEqual({ n: 1 });
    });
  });

  describe("GET /v1/staff/cohorts/:id/zalo-link-status", () => {
    let cohortA = "";
    let linkedEnrollment = "";
    let unlinkedEnrollment = "";
    let neverEnrollment = "";

    beforeAll(async () => {
      cohortA = await createCohort("status-a", "enrollment_open", GROUP_URL);
      const cohortB = await createCohort("status-b", "enrollment_open", GROUP_URL);
      const trainerA = await createUser("trainer-a", "trainer", { session: tokens.trainerA });
      const trainerB = await createUser("trainer-b", "trainer", { session: tokens.trainerB });
      const mentorA = await createUser("mentor-a", "mentor", { session: tokens.mentorA });
      const studentActor = await createUser("student-actor", "student", { session: tokens.student });
      await db.query(
        "INSERT INTO lop_hoc.trainer_assignments (trainer_id, cohort_id, role) VALUES ($1, $2, 'lead_trainer'), ($3, $4, 'lead_trainer'), ($5, $2, 'mentor')",
        [trainerA, cohortA, trainerB, cohortB, mentorA],
      );

      const linked = await createUser("Bảo đã liên kết", null);
      const unlinkedLater = await createUser("An đã gỡ", null);
      const never = await createUser("Cường chưa nhắn", null);
      const withdrawnLinked = await createUser("Dũng đã rút", null);
      const otherCohortLinked = await createUser("Em lớp khác", null);
      linkedEnrollment = await enroll(linked, cohortA, "active");
      unlinkedEnrollment = await enroll(unlinkedLater, cohortA, "active");
      neverEnrollment = await enroll(never, cohortA, "active");
      await enroll(withdrawnLinked, cohortA, "withdrawn");
      await enroll(studentActor, cohortA, "active");
      await enroll(otherCohortLinked, cohortB, "active");

      // Một liên kết đang hiệu lực mỗi user (uq_zalo_links_active_user_id); `An` có liên kết cũ đã gỡ.
      await db.query(
        `INSERT INTO he_thong.zalo_links (user_id, zalo_user_id, linked_at, linked_via, unlinked_at) VALUES
           ($1, $5, now() - interval '2 days', 'phone', NULL),
           ($2, $6, now() - interval '5 days', 'phone', now() - interval '1 day'),
           ($3, $7, now() - interval '3 days', 'phone', NULL),
           ($4, $8, now() - interval '3 days', 'phone', NULL)`,
        [linked, unlinkedLater, withdrawnLinked, otherCohortLinked, `z1-${suffix}`, `z2-${suffix}`, `z3-${suffix}`, `z4-${suffix}`],
      );
    });

    test("trainer đúng lớp ⇒ 200, đếm 1/4 active, chưa liên kết lên trước, không lộ lớp khác hay dữ liệu Zalo", async () => {
      const response = await call(tokens.trainerA, "GET", `/staff/cohorts/${cohortA}/zalo-link-status`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as { data: { linked_count: number; total: number; students: Array<Record<string, unknown>> } };
      expect(body.data.linked_count).toBe(1);
      expect(body.data.total).toBe(4);
      const names = body.data.students.map((s) => s.ho_ten);
      expect(names).toEqual(["An đã gỡ", "Cường chưa nhắn", "student-actor", "Bảo đã liên kết"]);
      expect(body.data.students.find((s) => s.enrollment_id === linkedEnrollment)).toMatchObject({ linked: true, linked_at: expect.any(String), last_reminder_sent_at: null });
      expect(body.data.students.find((s) => s.enrollment_id === unlinkedEnrollment)).toMatchObject({ linked: false, linked_at: null });
      expect(body.data.students.find((s) => s.enrollment_id === neverEnrollment)).toMatchObject({ linked: false, linked_at: null });
      expect(JSON.stringify(body)).not.toMatch(/zalo_user_id|z1-|email|sdt/);
    });

    test("academic_admin không được phân lớp vẫn xem được", async () => {
      const response = await call(tokens.admin, "GET", `/staff/cohorts/${cohortA}/zalo-link-status`);
      expect(response.status).toBe(200);
    });

    test.each([
      ["trainer lớp khác", "trainerB", 403],
      ["mentor đúng lớp", "mentorA", 403],
      ["học viên", "student", 403],
    ] as const)("%s (%s) ⇒ %i", async (_label, who, status) => {
      const response = await call(tokens[who], "GET", `/staff/cohorts/${cohortA}/zalo-link-status`);
      expect(response.status).toBe(status);
    });

    test("chưa đăng nhập ⇒ 401", async () => {
      const response = await call(null, "GET", `/staff/cohorts/${cohortA}/zalo-link-status`);
      expect(response.status).toBe(401);
    });
  });

  describe("POST /v1/staff/cohorts/:id/zalo-link-reminders", () => {
    let vnToday = "";

    async function seedReminderCohort(label: string, link: string | null) {
      const cohortId = await createCohort(label, "enrollment_open", link);
      const ids: Record<string, { userId: string; enrollmentId: string }> = {};
      for (const name of ["chua-1", "chua-2", "da-nhac-hom-nay", "da-lien-ket"]) {
        const userId = await createUser(`${label}-${name}`, null);
        ids[name] = { userId, enrollmentId: await enroll(userId, cohortId, "active") };
      }
      await db.query("INSERT INTO he_thong.zalo_links (user_id, zalo_user_id, linked_via) VALUES ($1, $2, 'phone')", [ids["da-lien-ket"]!.userId, `zr-${label}-${suffix}`]);
      const notification = await db.query<{ id: string }>(
        "INSERT INTO he_thong.notifications (user_id, target_type, type, title, body) VALUES ($1, 'user', 'enrollment_link_reminder', 't', 'b') RETURNING id",
        [ids["da-nhac-hom-nay"]!.userId],
      );
      await db.query(
        "INSERT INTO he_thong.notification_deliveries (notification_id, channel, dedupe_key, status, sent_at) VALUES ($1, 'email', $2, 'sent', now())",
        [notification.rows[0]!.id, `enrollment:${ids["da-nhac-hom-nay"]!.enrollmentId}:link-reminder:${vnToday}`],
      );
      return { cohortId, ids };
    }

    const outboxFor = async (cohortId: string) => (await db.query<{ payload_json: Record<string, string> }>(
      "SELECT payload_json FROM he_thong.outbox_events WHERE event_type = 'enrollment.link_reminder_requested' AND payload_json->>'cohort_id' = $1 ORDER BY id",
      [cohortId],
    )).rows.map((row) => row.payload_json);
    const auditFor = async (cohortId: string) => (await db.query<{ after_state: unknown }>(
      "SELECT after_state FROM he_thong.audit_logs WHERE action = 'web.cohort.send_zalo_link_reminders' AND resource_id = $1",
      [cohortId],
    )).rows;

    beforeAll(async () => {
      vnToday = (await db.query<{ d: string }>("SELECT to_char((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, 'YYYY-MM-DD') AS d")).rows[0]!.d;
    });

    test("admin gửi ⇒ chỉ học viên chưa liên kết và chưa được nhắc hôm nay, một event/người, audit cùng lượt; lượt hai trong giờ ⇒ 429", async () => {
      const { cohortId, ids } = await seedReminderCohort("remind", GROUP_URL);
      const response = await call(tokens.admin, "POST", `/staff/cohorts/${cohortId}/zalo-link-reminders`);
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ success: true, data: { queued: 2, skipped_recent: 1 } });
      expect(await outboxFor(cohortId)).toEqual([
        { enrollment_id: ids["chua-1"]!.enrollmentId, user_id: ids["chua-1"]!.userId, cohort_id: cohortId, reminder_date: vnToday },
        { enrollment_id: ids["chua-2"]!.enrollmentId, user_id: ids["chua-2"]!.userId, cohort_id: cohortId, reminder_date: vnToday },
      ]);
      expect(await auditFor(cohortId)).toEqual([{ after_state: { queued: 2, skipped_recent: 1, reminder_date: vnToday } }]);

      const status = await (await call(tokens.admin, "GET", `/staff/cohorts/${cohortId}/zalo-link-status`)).json() as { data: { students: Array<{ enrollment_id: string; last_reminder_sent_at: string | null }> } };
      expect(status.data.students.find((s) => s.enrollment_id === ids["da-nhac-hom-nay"]!.enrollmentId)?.last_reminder_sent_at).toEqual(expect.any(String));

      const again = await call(tokens.admin, "POST", `/staff/cohorts/${cohortId}/zalo-link-reminders`);
      expect(again.status).toBe(429);
      await expect(again.json()).resolves.toMatchObject({ error: { code: "TOO_MANY_REQUESTS" } });
      expect(await outboxFor(cohortId)).toHaveLength(2);
    });

    test("hai request song song ⇒ một 200, một 429, mỗi học viên đúng một event", async () => {
      const { cohortId } = await seedReminderCohort("remind-race", GROUP_URL);
      const statuses = (await Promise.all([1, 2].map(() => call(tokens.admin, "POST", `/staff/cohorts/${cohortId}/zalo-link-reminders`)))).map((r) => r.status).sort();
      expect(statuses).toEqual([200, 429]);
      const events = await outboxFor(cohortId);
      expect(events).toHaveLength(2);
      expect(new Set(events.map((e) => e.enrollment_id)).size).toBe(2);
      expect(await auditFor(cohortId)).toHaveLength(1);
    });

    test("lớp thiếu link nhóm ⇒ 409, không event, không audit", async () => {
      const { cohortId } = await seedReminderCohort("remind-nolink", null);
      const response = await call(tokens.admin, "POST", `/staff/cohorts/${cohortId}/zalo-link-reminders`);
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({ error: { code: "COHORT_MISSING_ZALO_GROUP" } });
      expect(await outboxFor(cohortId)).toEqual([]);
      expect(await auditFor(cohortId)).toEqual([]);
    });

    test.each([
      ["trainer đúng lớp", "trainerA", 403],
      ["học viên", "student", 403],
    ] as const)("%s (%s) ⇒ %i, không event", async (_label, who, status) => {
      const { cohortId } = await seedReminderCohort(`remind-${who}`, GROUP_URL);
      await db.query("INSERT INTO lop_hoc.trainer_assignments (trainer_id, cohort_id, role) SELECT id, $1, 'lead_trainer' FROM he_thong.nguoi_dung WHERE email = $2", [cohortId, `zalo-gate-trainer-a-${suffix}@example.test`]);
      const response = await call(tokens[who], "POST", `/staff/cohorts/${cohortId}/zalo-link-reminders`);
      expect(response.status).toBe(status);
      expect(await outboxFor(cohortId)).toEqual([]);
    });

    test("body có trường thừa ⇒ 400 VALIDATION_FAILED, không event; body {} ⇒ chấp nhận", async () => {
      const { cohortId } = await seedReminderCohort("remind-body", GROUP_URL);
      const bad = await call(tokens.admin, "POST", `/staff/cohorts/${cohortId}/zalo-link-reminders`, { cohortIds: [1, 2] });
      expect(bad.status).toBe(400);
      await expect(bad.json()).resolves.toMatchObject({ error: { code: "VALIDATION_FAILED" } });
      expect(await outboxFor(cohortId)).toEqual([]);
      const good = await call(tokens.admin, "POST", `/staff/cohorts/${cohortId}/zalo-link-reminders`, {});
      expect(good.status).toBe(200);
    });

    test("chưa đăng nhập ⇒ 401", async () => {
      expect((await call(null, "POST", "/staff/cohorts/1/zalo-link-reminders")).status).toBe(401);
    });
  });
});
