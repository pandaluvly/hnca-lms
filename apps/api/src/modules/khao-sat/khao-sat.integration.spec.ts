import "reflect-metadata";
import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { Client } from "pg";
import { PrismaService } from "../../common/database/prisma.service";
import { PrismaModule } from "../../common/database/prisma.module";
import { HncaExceptionFilter } from "../../common/filters/hnca-exception.filter";
import { AuthGuard } from "../../common/guards/auth.guard";
import { CohortResourceGuard } from "../../common/guards/cohort-resource.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { AuthService } from "../auth/auth.service";
import { HNCA_AUTH } from "../auth/auth.tokens";
import { SESSION_VERIFIER_PORT, type SessionVerifierPort, type VerifiedSession } from "../auth/session-verifier.port";
import { AuditWriterService } from "../audit/audit-writer.service";
import { CommercialService } from "../commercial/commercial.service";
import { CohortsRepository } from "../cohorts/cohorts.repository";
import { CohortsService } from "../cohorts/cohorts.service";
import { CurriculumService } from "../curriculum/curriculum.service";
import { EnrollmentRepository } from "../enrollment/enrollment.repository";
import { EnrollmentService } from "../enrollment/enrollment.service";
import { EscalationsService } from "../escalations/escalations.service";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { FormsController } from "../forms/forms.controller";
import { FormsRepository } from "../forms/forms.repository";
import { FormsService } from "../forms/forms.service";
import { SubmissionsRepository } from "../submissions/submissions.repository";
import { SubmissionsService } from "../submissions/submissions.service";
import { UsersModule } from "../users/users.module";
import { KhaoSatController } from "./khao-sat.controller";
import { KhaoSatService } from "./khao-sat.service";

/**
 * Task 2 acceptance proof. The HTTP boundary, guards and `KhaoSatService` use a
 * real Nest application; the application connection is the least-privilege API
 * role while fixtures are created and inspected through the owner connection.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const API_DATABASE_URL = process.env.TEST_HNCA_API_USER_URL;
const COOKIE = "hnca-khao-sat-session";
const sessions = new Map<string, VerifiedSession>();
const fakeAuth = { $context: Promise.resolve({ authCookies: { sessionToken: { name: COOKIE } } }) };
const fakeVerifier: SessionVerifierPort = { verifySession: async (token) => sessions.get(token) ?? null };

function assertTestDatabase(url: string | undefined): asserts url is string {
  const name = /\/([^/?]+)(?:\?.*)?$/.exec(url ?? "")?.[1];
  if (!name || name === "hnca" || !name.toLowerCase().includes("test")) throw new Error("khao-sat integration requires explicitly named test databases.");
}
if (!DATABASE_URL || !API_DATABASE_URL) throw new Error("khao-sat integration requires DATABASE_URL and TEST_HNCA_API_USER_URL.");
assertTestDatabase(DATABASE_URL);
assertTestDatabase(API_DATABASE_URL);

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), PrismaModule, UsersModule],
  controllers: [KhaoSatController, FormsController],
  providers: [
    AuthGuard, RbacGuard, CohortResourceGuard, AuthService,
    CohortsRepository, CohortsService, EnrollmentRepository, EnrollmentService,
    AuditWriterService, OutboxWriterService, FormsRepository, FormsService, KhaoSatService,
    { provide: HNCA_AUTH, useValue: fakeAuth },
    { provide: SESSION_VERIFIER_PORT, useValue: fakeVerifier },
    { provide: CommercialService, useValue: {} },
    { provide: EscalationsService, useValue: { countOpenTicketsForCohort: async () => 0 } },
    { provide: CurriculumService, useValue: {} },
    { provide: SubmissionsRepository, useValue: {} },
    { provide: SubmissionsService, useValue: {} },
  ],
})
class KhaoSatHarnessModule {}

type Json = { success?: boolean; data?: Record<string, unknown>; error?: { code?: string } };

describe("Khao sat cuoi khoa — HTTP + PostgreSQL that as hnca_api_user", () => {
  let app: INestApplication;
  let db: Client;
  let baseUrl: string;
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const ids: { users: string[]; cohorts: string[]; sessions: string[]; enrollments: string[]; formAssignments: string[] } = { users: [], cohorts: [], sessions: [], enrollments: [], formAssignments: [] };
  let courseId = "";
  let courseOwned = false;
  let versionId = "";
  let lessonId = "";
  let advancedCourseId = "";
  let advancedVersionId = "";
  let advancedLessonId = "";
  let advancedCohort = "";
  let openCohort = "";
  let closedCohort = "";
  let inProgressCohort = "";
  let staffFirstCohort = "";
  let raceCohort = "";
  let crossCohort = "";
  let student = "";
  let anonymousStudent = "";
  let otherStudent = "";
  let withdrawnStudent = "";
  let suspendedStudent = "";
  let trainer = "";
  let otherTrainer = "";
  const tokens: Record<string, string> = {};

  async function query<T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []): Promise<T[]> {
    return (await db.query<T>(text, values)).rows;
  }
  async function user(label: string, role: string | null, danhXung: string | null, session = true): Promise<string> {
    const authUserId = session ? `auth-khao-sat-${label}-${suffix}` : null;
    const email = `khao-sat-${label}-${suffix}@example.test`;
    const id = (await query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten, danh_xung, auth_user_id) VALUES ($1, $2, $3, $4) RETURNING id", [email, `Nguoi ${label}`, danhXung, authUserId]))[0]!.id;
    ids.users.push(id);
    if (role) await query("INSERT INTO he_thong.user_roles (user_id, role) VALUES ($1, $2)", [id, role]);
    if (session && authUserId) {
      const token = `survey-${label}-${suffix}`;
      tokens[label] = token;
      sessions.set(token, { authUserId, verifiedEmail: email });
    }
    return id;
  }
  async function cohort(label: string, lastSessionAt: Date, course = { id: courseId, versionId, lessonId }): Promise<string> {
    const id = (await query<{ id: string }>(
      "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, status) VALUES ($1, $2, $3, $4, current_date, 'completed') RETURNING id",
      [course.id, course.versionId, `KS-${label}-${suffix}`, `Khao sat ${label}`],
    ))[0]!.id;
    ids.cohorts.push(id);
    const sid = (await query<{ id: string }>(
      "INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid, status) VALUES ($1, $2, $3, 60, $4, 'completed') RETURNING id",
      [id, course.lessonId, lastSessionAt, `ks-${label}-${suffix}`],
    ))[0]!.id;
    ids.sessions.push(sid);
    return id;
  }
  async function enroll(userId: string, cohortId: string, status = "active"): Promise<void> {
    const id = (await query<{ id: string }>("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, $3, now()) RETURNING id", [userId, cohortId, status]))[0]!.id;
    ids.enrollments.push(id);
  }
  async function request(label: string | null, method: string, path: string, body?: unknown): Promise<{ status: number; json: Json; text: string; headers: Headers }> {
    const response = await fetch(`${baseUrl}/v1${path}`, {
      method,
      headers: { ...(label ? { Cookie: `${COOKIE}=${tokens[label]}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let json: Json = {};
    try { json = JSON.parse(text) as Json; } catch { /* csv */ }
    return { status: response.status, json, text, headers: response.headers };
  }
  async function questions(): Promise<Array<{ id: string; order_index: number; options: string[] | null }>> {
    return (await query<{ id: string; order_index: number; options: string[] | null }>(
      "SELECT q.id::text, q.order_index, q.options_json AS options FROM lop_hoc.form_questions q JOIN lop_hoc.form_versions v ON v.id = q.form_version_id JOIN lop_hoc.forms f ON f.id = v.form_id WHERE f.code = 'khao-sat-cuoi-khoa-co-ban' AND v.version_code = 'v1' ORDER BY q.order_index",
    ));
  }
  async function body(overrides: { nameChoice?: "Kèm họ tên" | "Không kèm tên"; values?: Record<number, unknown>; otherText?: Record<number, string>; tuVan?: string | null; trichDan?: string | null } = {}) {
    const byOrder = new Map((await questions()).map((q) => [q.order_index, q]));
    const values: Record<number, unknown> = {
      1: 10, 20: 5, 30: ["Câu lệnh giao việc cho AI theo khung TCREI"], 50: "Bai hoc ro nhat", 80: "Trợ lý AI và AI Agent cho công việc", 110: "Khong co de xuat", ...overrides.values,
    };
    return {
      nameChoice: overrides.nameChoice ?? "Kèm họ tên",
      answers: Object.entries(values).map(([order, value]) => ({ questionId: byOrder.get(Number(order))!.id, value, ...(overrides.otherText?.[Number(order)] ? { otherText: overrides.otherText[Number(order)] } : {}) })),
      ...(overrides.tuVan === undefined ? {} : { tuVan: overrides.tuVan }),
      ...(overrides.trichDan === undefined ? {} : { trichDan: overrides.trichDan }),
    };
  }

  beforeAll(async () => {
    db = new Client({ connectionString: DATABASE_URL });
    await db.connect();
    const insertedBaseCourse = await query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ('co-ban', $1) ON CONFLICT (slug) DO NOTHING RETURNING id", ["Khao sat course"]);
    courseOwned = insertedBaseCourse.length === 1;
    courseId = insertedBaseCourse[0]?.id ?? (await query<{ id: string }>("SELECT id FROM lop_hoc.courses WHERE slug = 'co-ban'"))[0]!.id;
    versionId = (await query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title, status) VALUES ($1, $2, $3, 'draft') RETURNING id", [courseId, `ks-${suffix}`, "Khao sat version"]))[0]!.id;
    lessonId = (await query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title, completion_policy) VALUES ($1, 1, 'Lesson', 'manual') RETURNING id", [versionId]))[0]!.id;
    await query("UPDATE lop_hoc.curriculum_versions SET status = 'published' WHERE id = $1", [versionId]);
    advancedCourseId = (await query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Khao sat nang cao') RETURNING id", [`nang-cao-${suffix}`]))[0]!.id;
    advancedVersionId = (await query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title, status) VALUES ($1, $2, $3, 'draft') RETURNING id", [advancedCourseId, `nang-cao-${suffix}`, "Khao sat nang cao version"]))[0]!.id;
    advancedLessonId = (await query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title, completion_policy) VALUES ($1, 1, 'Lesson nang cao', 'manual') RETURNING id", [advancedVersionId]))[0]!.id;
    await query("UPDATE lop_hoc.curriculum_versions SET status = 'published' WHERE id = $1", [advancedVersionId]);
    openCohort = await cohort("open", new Date(Date.now() - 2 * 60 * 60_000));
    closedCohort = await cohort("closed", new Date(Date.now() + 2 * 60 * 60_000));
    inProgressCohort = await cohort("in-progress", new Date(Date.now() - 30 * 60_000));
    staffFirstCohort = await cohort("staff-first", new Date(Date.now() - 2 * 60 * 60_000));
    raceCohort = await cohort("race", new Date(Date.now() - 2 * 60 * 60_000));
    crossCohort = await cohort("cross", new Date(Date.now() - 2 * 60 * 60_000));
    advancedCohort = await cohort("nang-cao", new Date(Date.now() - 2 * 60 * 60_000), { id: advancedCourseId, versionId: advancedVersionId, lessonId: advancedLessonId });
    student = await user("student", "student", "anh");
    anonymousStudent = await user("anonymous", "student", null);
    otherStudent = await user("other", "student", "chi");
    withdrawnStudent = await user("withdrawn", "student", "anh");
    suspendedStudent = await user("suspended", "student", "chi");
    await user("admin", "academic_admin", "chi");
    trainer = await user("trainer", "trainer", "anh");
    otherTrainer = await user("other-trainer", "trainer", "anh");
    await Promise.all([enroll(student, openCohort), enroll(anonymousStudent, openCohort), enroll(otherStudent, openCohort), enroll(withdrawnStudent, openCohort, "withdrawn"), enroll(suspendedStudent, openCohort, "suspended"), enroll(student, closedCohort), enroll(student, inProgressCohort), enroll(student, raceCohort), enroll(student, crossCohort), enroll(student, advancedCohort)]);
    await query("INSERT INTO lop_hoc.trainer_assignments (trainer_id, cohort_id, role) VALUES ($1, $2, 'lead_trainer'), ($3, $4, 'lead_trainer'), ($5, $6, 'lead_trainer'), ($7, $8, 'lead_trainer')", [trainer, openCohort, otherTrainer, closedCohort, trainer, staffFirstCohort, otherTrainer, crossCohort]);

    const saved = process.env.DATABASE_URL;
    process.env.DATABASE_URL = API_DATABASE_URL;
    try {
      const moduleRef = await Test.createTestingModule({ imports: [KhaoSatHarnessModule] }).compile();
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
      if (ids.formAssignments.length) {
        await query("DELETE FROM lop_hoc.form_answers WHERE response_id IN (SELECT id FROM lop_hoc.form_responses WHERE form_assignment_id = ANY($1::bigint[]))", [ids.formAssignments]);
        await query("DELETE FROM lop_hoc.form_responses WHERE form_assignment_id = ANY($1::bigint[])", [ids.formAssignments]);
        await query("DELETE FROM lop_hoc.form_participations WHERE form_assignment_id = ANY($1::bigint[])", [ids.formAssignments]);
        await query("DELETE FROM lop_hoc.form_assignments WHERE id = ANY($1::bigint[])", [ids.formAssignments]);
      }
      await query("DELETE FROM lop_hoc.khao_sat_lien_he WHERE form_assignment_id IN (SELECT id FROM lop_hoc.form_assignments WHERE target_id = ANY($1::bigint[]))", [ids.cohorts]);
      await query("DELETE FROM lop_hoc.form_answers WHERE response_id IN (SELECT id FROM lop_hoc.form_responses WHERE form_assignment_id IN (SELECT id FROM lop_hoc.form_assignments WHERE target_id = ANY($1::bigint[])))", [ids.cohorts]);
      await query("DELETE FROM lop_hoc.form_responses WHERE form_assignment_id IN (SELECT id FROM lop_hoc.form_assignments WHERE target_id = ANY($1::bigint[]))", [ids.cohorts]);
      await query("DELETE FROM lop_hoc.form_participations WHERE form_assignment_id IN (SELECT id FROM lop_hoc.form_assignments WHERE target_id = ANY($1::bigint[]))", [ids.cohorts]);
      await query("DELETE FROM lop_hoc.form_assignments WHERE target_id = ANY($1::bigint[])", [ids.cohorts]);
      await query("DELETE FROM lop_hoc.trainer_assignments WHERE cohort_id = ANY($1::bigint[])", [ids.cohorts]);
      await query("DELETE FROM lop_hoc.enrollments WHERE id = ANY($1::bigint[])", [ids.enrollments]);
      await query("DELETE FROM lop_hoc.cohort_sessions WHERE id = ANY($1::bigint[])", [ids.sessions]);
      await query("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [ids.cohorts]);
      await query("DELETE FROM lop_hoc.lessons WHERE id = $1", [lessonId]);
      await query("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [versionId]);
      if (courseOwned) {
        await query(
          "DELETE FROM lop_hoc.courses c WHERE c.id = $1 AND NOT EXISTS (SELECT 1 FROM lop_hoc.cohorts cohort WHERE cohort.course_id = c.id) AND NOT EXISTS (SELECT 1 FROM lop_hoc.curriculum_versions version WHERE version.course_id = c.id)",
          [courseId],
        );
      }
      await query("DELETE FROM lop_hoc.lessons WHERE id = $1", [advancedLessonId]);
      await query("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [advancedVersionId]);
      await query("DELETE FROM lop_hoc.courses WHERE id = $1", [advancedCourseId]);
      await query("DELETE FROM he_thong.user_roles WHERE user_id = ANY($1::bigint[])", [ids.users]);
      // Audit logs are append-only and can retain an actor FK in the shared test DB.
      await query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])", [ids.users]).catch(() => undefined);
      await db.end();
    }
  });

  test("API application uses hnca_api_user rather than fixture owner", async () => {
    expect((await app.get(PrismaService).$queryRaw<Array<{ current_user: string }>>`SELECT current_user`)[0]?.current_user).toBe("hnca_api_user");
  });

  test("khóa Nâng Cao không có khảo sát: GET/POST 404 và không tạo assignment", async () => {
    const get = await request("student", "GET", `/cohorts/${advancedCohort}/khao-sat`);
    expect(get.status).toBe(404);
    expect(get.json.error?.code).toBe("NOT_FOUND");
    const post = await request("student", "POST", `/cohorts/${advancedCohort}/khao-sat`, await body());
    expect(post.status).toBe(404);
    expect(post.json.error?.code).toBe("NOT_FOUND");
    expect((await query<{ count: string }>("SELECT count(*)::text AS count FROM lop_hoc.form_assignments WHERE target_type = 'cohort' AND target_id = $1", [advancedCohort]))[0]!.count).toBe("0");
  });

  test("membership and the final-session gate deny non-member, withdrawn and an in-progress final session", async () => {
    const nonMember = await request("admin", "GET", `/cohorts/${openCohort}/khao-sat`);
    expect(nonMember.status).toBe(403);
    expect((await request("withdrawn", "GET", `/cohorts/${openCohort}/khao-sat`)).status).toBe(403);
    const premature = await request("student", "POST", `/cohorts/${closedCohort}/khao-sat`, await body());
    expect(premature.status).toBe(403);
    expect(premature.json.error?.code).toBe("SURVEY_NOT_OPEN");
    const inProgressGet = await request("student", "GET", `/cohorts/${inProgressCohort}/khao-sat`);
    expect(inProgressGet.status).toBe(403);
    expect(inProgressGet.json.error?.code).toBe("SURVEY_NOT_OPEN");
    const inProgressPost = await request("student", "POST", `/cohorts/${inProgressCohort}/khao-sat`, await body());
    expect(inProgressPost.status).toBe(403);
    expect(inProgressPost.json.error?.code).toBe("SURVEY_NOT_OPEN");
  });

  test("học viên bị tạm khoá không xem, không nộp được khảo sát của lớp", async () => {
    const get = await request("suspended", "GET", `/cohorts/${openCohort}/khao-sat`);
    expect(get.status).toBe(403);
    expect(get.json.error?.code).toBe("FORBIDDEN");
    const post = await request("suspended", "POST", `/cohorts/${openCohort}/khao-sat`, await body());
    expect(post.status).toBe(403);
    expect(post.json.error?.code).toBe("FORBIDDEN");
    expect((await query<{ count: string }>("SELECT count(*)::text AS count FROM lop_hoc.form_participations WHERE user_id = $1", [suspendedStudent]))[0]!.count).toBe("0");
  });

  test("staff-first results and CSV create the assignment once and return an empty export", async () => {
    const results = await request("trainer", "GET", `/cohorts/${staffFirstCohort}/khao-sat/ket-qua`);
    expect(results.status).toBe(200);
    expect(results.json.data).toMatchObject({ count: 0, responses: [], contacts: [], quote_consents: [] });
    expect(results.json.data).toMatchObject({ enrolled_count: 0, option_counts: {} });
    const csv = await request("trainer", "GET", `/cohorts/${staffFirstCohort}/khao-sat/ket-qua.csv`);
    expect(csv.status).toBe(200);
    expect(csv.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(csv.headers.get("content-disposition")).toMatch(/^attachment; filename="khao-sat-[A-Za-z0-9._-]+\.csv"$/);
    expect(csv.headers.get("cache-control")).toBe("no-store");
    // fetch().text() bỏ BOM khi giải mã, nên đo BOM trên byte thô ở test riêng; ở đây chỉ có đúng dòng tiêu đề.
    const lines = csv.text.split("\r\n").filter((line) => line !== "");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^"Thời điểm","Họ tên","Câu 1\. .*","Tư vấn","Trích dẫn"$/);
    expect((await query<{ n: number }>("SELECT count(*)::int AS n FROM lop_hoc.form_assignments WHERE target_id = $1 AND response_mode = 'student_choice'", [staffFirstCohort]))[0]!.n).toBe(1);
  });

  test("concurrent first learner access creates exactly one assignment", async () => {
    const [first, second] = await Promise.all([request("student", "GET", `/cohorts/${raceCohort}/khao-sat`), request("student", "GET", `/cohorts/${raceCohort}/khao-sat`)]);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect((await query<{ n: number }>("SELECT count(*)::int AS n FROM lop_hoc.form_assignments WHERE target_id = $1 AND response_mode = 'student_choice'", [raceCohort]))[0]!.n).toBe(1);
  });

  test("open GET creates one assignment and resolves intro, questions, sessions and anh/chị salutation", async () => {
    const response = await request("student", "GET", `/cohorts/${openCohort}/khao-sat`);
    expect(response.status).toBe(200);
    expect(response.json.data).toMatchObject({ open: true, submitted: false });
    expect(String(response.json.data?.intro)).toContain("anh");
    expect(String(response.json.data?.intro)).not.toMatch(/[{}]/);
    expect(String(response.json.data?.intro)).toMatch(/^Đội ngũ Hưng Nghiệp Cùng AI mong nhận góp ý/);
    expect(JSON.stringify(response.json.data)).not.toContain("bạn");
    expect((response.json.data?.questions as unknown[]).length).toBeGreaterThan(10);
    expect((response.json.data?.sessions as unknown[]).length).toBe(1);
    expect((await query<{ n: number }>("SELECT count(*)::int AS n FROM lop_hoc.form_assignments WHERE target_id = $1 AND response_mode = 'student_choice'", [openCohort]))[0]!.n).toBe(1);
    const anonymousGet = await request("anonymous", "GET", `/cohorts/${openCohort}/khao-sat`);
    expect(String(anonymousGet.json.data?.intro)).toContain("anh/chị");
  });

  test("concurrent named submission commits once, contact fields are separate and generic forms route refuses the assignment", async () => {
    const submit = await body({ values: { 40: "Cam nhan =HYPERLINK()" }, tuVan: "Có, vui lòng liên hệ để trao đổi về tư vấn 1:1", trichDan: "Được, không ghi tên" });
    const [first, second] = await Promise.all([request("student", "POST", `/cohorts/${openCohort}/khao-sat`, submit), request("student", "POST", `/cohorts/${openCohort}/khao-sat`, submit)]);
    expect([first.status, second.status].sort()).toEqual([201, 409]);
    const assignment = (await query<{ id: string }>("SELECT id::text FROM lop_hoc.form_assignments WHERE target_id = $1 AND response_mode = 'student_choice'", [openCohort]))[0]!.id;
    const q1 = (await questions()).find((q) => q.order_index === 1)!;
    const generic = await request("other", "POST", `/forms/${assignment}/responses`, { answers: [{ questionId: q1.id, value: 10 }] });
    expect(generic.status).toBe(400);
    expect(generic.json.error?.code).toBe("FORM_CLOSED");
    const contact = (await query<{ user_id: string; snapshot: Record<string, string | null> }>("SELECT user_id::text, trich_dan_snapshot AS snapshot FROM lop_hoc.khao_sat_lien_he WHERE form_assignment_id = $1", [assignment]))[0]!;
    expect(contact.user_id).toBe(student);
    expect(contact.snapshot).toMatchObject({ "4": "Cam nhan =HYPERLINK()", "5": "Bai hoc ro nhat" });
    expect((await query<{ n: number }>("SELECT count(*)::int AS n FROM lop_hoc.form_answers a JOIN lop_hoc.form_questions q ON q.id = a.question_id WHERE a.response_id IN (SELECT id FROM lop_hoc.form_responses WHERE form_assignment_id = $1) AND q.order_index IN (100, 120)", [assignment]))[0]!.n).toBe(0);
  });

  test('persists and returns the free text selected with "khác"', async () => {
    const submitted = await request("student", "POST", `/cohorts/${crossCohort}/khao-sat`, await body({ values: { 30: ["Kết quả khác (ô nhập bắt buộc khi chọn)"], 50: "free-text round trip" }, otherText: { 30: "Kết quả riêng của học viên" }, tuVan: "Có, vui lòng gửi trước thông tin về chương trình phù hợp" }));
    expect(submitted.status).toBe(201);
    const stored = (await query<{ text_value: string }>("SELECT a.text_value FROM lop_hoc.form_answers a JOIN lop_hoc.form_questions q ON q.id = a.question_id JOIN lop_hoc.form_responses r ON r.id = a.response_id WHERE r.form_assignment_id = (SELECT id FROM lop_hoc.form_assignments WHERE target_id = $1) AND q.order_index = 30", [crossCohort]))[0]!;
    expect(stored.text_value).toBe("Kết quả riêng của học viên");
    const results = await request("other-trainer", "GET", `/cohorts/${crossCohort}/khao-sat/ket-qua`);
    expect(JSON.stringify(results.json.data)).toContain("Kết quả riêng của học viên");
    const csv = await request("other-trainer", "GET", `/cohorts/${crossCohort}/khao-sat/ket-qua.csv`);
    expect(csv.text).toContain("Kết quả riêng của học viên");
  });

  test("anonymous submissions have acknowledgement-only API responses and results order by token, not insertion", async () => {
    expect((await request("other", "POST", `/cohorts/${openCohort}/khao-sat`, await body())).status).toBe(201);
    const response = await request("anonymous", "POST", `/cohorts/${openCohort}/khao-sat`, await body({ nameChoice: "Không kèm tên", values: { 50: "anonymous-first" } }));
    expect(response.status).toBe(201); expect(response.json.data).toEqual({ acknowledged: true });
    const anonymousTwo = await user("anonymous-two", "student", null);
    const anonymousThree = await user("anonymous-three", "student", null);
    await Promise.all([enroll(anonymousTwo, openCohort), enroll(anonymousThree, openCohort)]);
    expect((await request("anonymous-two", "POST", `/cohorts/${openCohort}/khao-sat`, await body({ nameChoice: "Không kèm tên", values: { 50: "anonymous-second" } }))).status).toBe(201);
    expect((await request("anonymous-three", "POST", `/cohorts/${openCohort}/khao-sat`, await body({ nameChoice: "Không kèm tên", values: { 50: "anonymous-third" } }))).status).toBe(201);
    const anonymousRows = await query<{ id: string; text_value: string }>("SELECT r.id::text, a.text_value FROM lop_hoc.form_responses r JOIN lop_hoc.form_answers a ON a.response_id = r.id JOIN lop_hoc.form_questions q ON q.id = a.question_id WHERE r.form_assignment_id = (SELECT id FROM lop_hoc.form_assignments WHERE target_id = $1 AND response_mode = 'student_choice') AND r.user_id IS NULL AND q.order_index = 50 ORDER BY r.id", [openCohort]);
    await Promise.all(anonymousRows.map((row, index) => query("UPDATE lop_hoc.form_responses SET anonymous_token = $1 WHERE id = $2", [["token-z", "token-y", "token-a"][index]!, row.id])));
    const stored = (await query<{ user_id: string | null; anonymous_token: string | null; day: string; submitted_at: string }>("SELECT user_id::text, anonymous_token, submitted_at::date::text AS day, submitted_at::text FROM lop_hoc.form_responses WHERE form_assignment_id = (SELECT id FROM lop_hoc.form_assignments WHERE target_id = $1 AND response_mode = 'student_choice') AND user_id IS NULL", [openCohort]))[0]!;
    expect(stored.user_id).toBeNull(); expect(stored.anonymous_token).toBeTruthy(); expect(stored.submitted_at).toContain("00:00:00");
    const results = await request("trainer", "GET", `/cohorts/${openCohort}/khao-sat/ket-qua`);
    expect(results.status).toBe(200);
    const anonymous = (results.json.data?.responses as Array<Record<string, unknown>>).find((r) => r.anonymous === true)!;
    expect(anonymous).toEqual(expect.objectContaining({ anonymous: true }));
    expect(anonymous).not.toHaveProperty("id"); expect(anonymous).not.toHaveProperty("submitted_at"); expect(anonymous).not.toHaveProperty("name");
    const anonymousOrder = (results.json.data?.responses as Array<{ anonymous: boolean; answers: Array<{ order_index: number; text: string | null }> }>).filter((row) => row.anonymous).map((row) => row.answers.find((answer) => answer.order_index === 50)?.text);
    expect(anonymousOrder).toEqual(["anonymous-third", "anonymous-second", "anonymous-first"]);
    await query("UPDATE he_thong.nguoi_dung SET ho_ten = '=HYPERLINK()' WHERE id = $1", [otherStudent]);
    const csv = await request("trainer", "GET", `/cohorts/${openCohort}/khao-sat/ket-qua.csv`);
    expect(csv.status).toBe(200);
    const rows = csv.text.split("\r\n").filter((line) => line !== "");
    // Tiêu đề + 2 bài có tên + 3 bài ẩn danh.
    expect(rows).toHaveLength(6);
    const named = rows.find((row) => row.includes("Có, vui lòng liên hệ để trao đổi về tư vấn 1:1"))!;
    expect(named).toMatch(/^"\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}","Nguoi student",/);
    expect(named).toContain('"Cam nhan =HYPERLINK()"');
    expect(named.endsWith('"Có, vui lòng liên hệ để trao đổi về tư vấn 1:1","Được, không ghi tên"')).toBe(true);
    // Họ tên mở đầu bằng "=" bị thêm "'" để Excel không chạy như công thức.
    expect(csv.text).toContain(`"'=HYPERLINK()"`);
    const anonymousCsvRows = rows.filter((row) => row.startsWith('"","Ẩn danh",'));
    expect(anonymousCsvRows).toHaveLength(3);
    for (const row of anonymousCsvRows) expect(row.endsWith(',"",""')).toBe(true);
  });

  test("validation rejects other/exclusive/out-of-range, arbitrary contact choices and quote without text", async () => {
    const q = new Map((await questions()).map((x) => [x.order_index, x]));
    const validationUser = await user("validation", "student", "anh");
    await enroll(validationUser, openCohort);
    const cases = [
      await body({ values: { 30: ["Kết quả khác (ô nhập bắt buộc khi chọn)"] } }),
      await body({ values: { 30: ["Chưa hoàn thành kết quả nào (loại trừ các mục khác)", "Câu lệnh giao việc cho AI theo khung TCREI"] } }),
      await body({ values: { 20: 0 } }),
      await body({ values: { 20: 6 } }),
      await body({ values: { 50: "   " }, trichDan: "Được, không ghi tên" }),
      await body({ tuVan: "Gọi tôi ngay" }),
      await body({ trichDan: "Trích dẫn tuỳ ý" }),
    ];
    for (const invalid of cases) {
      invalid.answers = invalid.answers.map((answer) => answer.questionId === q.get(0)!.id ? answer : answer);
      const result = await request("validation", "POST", `/cohorts/${openCohort}/khao-sat`, invalid);
      expect(result.status).toBe(400);
      expect(result.json.error?.code).toBe("VALIDATION_FAILED");
    }
  });

  test("advanced-course signup on question 100 is listed as a contact", async () => {
    const signup = await user("nang-cao", "student", "anh");
    await enroll(signup, openCohort);
    const choice = "Có, tôi quan tâm khoá Nâng cao và muốn giữ mã ưu đãi giảm 20% học phí";
    const q100 = (await questions()).find((q) => q.order_index === 100)!;
    expect(q100.options?.[0]).toBe(choice);
    const label = (await query<{ label: string }>("SELECT label FROM lop_hoc.form_questions WHERE id = $1", [q100.id]))[0]!.label;
    expect(label).toContain("19/11/2026");
    expect(label).toContain("23:59 ngày 03/11/2026");
    const response = await request("nang-cao", "POST", `/cohorts/${openCohort}/khao-sat`, await body({ nameChoice: "Không kèm tên", tuVan: choice }));
    expect(response.status).toBe(201);
    const results = await request("trainer", "GET", `/cohorts/${openCohort}/khao-sat/ket-qua`);
    expect(JSON.stringify(results.json.data?.contacts)).toContain(choice);
  });

  test("contact and quote opt-outs stay stored but are excluded from affirmative lists", async () => {
    const optOut = await user("opt-out", "student", "anh");
    await enroll(optOut, openCohort);
    const response = await request("opt-out", "POST", `/cohorts/${openCohort}/khao-sat`, await body({ tuVan: "Chưa cần liên hệ lúc này", trichDan: "Không" }));
    expect(response.status).toBe(201);
    const stored = (await query<{ tu_van: string; trich_dan: string }>("SELECT tu_van, trich_dan FROM lop_hoc.khao_sat_lien_he WHERE user_id = $1", [optOut]))[0]!;
    expect(stored).toEqual({ tu_van: "Chưa cần liên hệ lúc này", trich_dan: "Không" });
    const results = await request("trainer", "GET", `/cohorts/${openCohort}/khao-sat/ket-qua`);
    expect(JSON.stringify(results.json.data?.contacts)).not.toContain("Chưa cần liên hệ lúc này");
    expect(JSON.stringify(results.json.data?.quote_consents)).not.toContain('"Không"');
  });

  test("cohort trainer may read results; other trainer/student cannot; only admin may withdraw and it is audited", async () => {
    expect((await request("other-trainer", "GET", `/cohorts/${openCohort}/khao-sat/ket-qua`)).status).toBe(403);
    expect((await request("student", "GET", `/cohorts/${openCohort}/khao-sat/ket-qua`)).status).toBe(403);
    expect((await request("other-trainer", "GET", `/cohorts/${openCohort}/khao-sat/ket-qua.csv`)).status).toBe(403);
    expect((await request("student", "GET", `/cohorts/${openCohort}/khao-sat/ket-qua.csv`)).status).toBe(403);
    const contactId = (await query<{ id: string }>("SELECT id::text FROM lop_hoc.khao_sat_lien_he WHERE form_assignment_id = (SELECT id FROM lop_hoc.form_assignments WHERE target_id = $1) LIMIT 1", [openCohort]))[0]!.id;
    const otherCohortContactId = (await query<{ id: string }>("SELECT id::text FROM lop_hoc.khao_sat_lien_he WHERE form_assignment_id = (SELECT id FROM lop_hoc.form_assignments WHERE target_id = $1) LIMIT 1", [crossCohort]))[0]!.id;
    expect((await request("trainer", "POST", `/cohorts/${openCohort}/khao-sat/trich-dan/${contactId}/rut`, {})).status).toBe(403);
    expect((await request("admin", "POST", `/cohorts/${openCohort}/khao-sat/trich-dan/${otherCohortContactId}/rut`, {})).status).toBe(404);
    expect((await request("admin", "POST", `/cohorts/${openCohort}/khao-sat/trich-dan/${contactId}/rut`, {})).status).toBe(201);
    expect((await query<{ n: number }>("SELECT count(*)::int AS n FROM he_thong.audit_logs WHERE action = 'web.khao_sat_lien_he.withdraw_quote' AND resource_id = $1", [contactId]))[0]!.n).toBe(1);
  });

  test("bài có tên mang lựa chọn liên hệ, bài ẩn danh không bao giờ; trích dẫn đã rút ẩn đi nhưng giữ tư vấn; CSV có BOM và ghi audit", async () => {
    const contactId = (await query<{ id: string }>("SELECT id::text FROM lop_hoc.khao_sat_lien_he WHERE user_id = $1 AND form_assignment_id = (SELECT id FROM lop_hoc.form_assignments WHERE target_id = $2)", [student, openCohort]))[0]!.id;
    expect((await request("admin", "POST", `/cohorts/${openCohort}/khao-sat/trich-dan/${contactId}/rut`, {})).status).toBe(201);

    const results = await request("trainer", "GET", `/cohorts/${openCohort}/khao-sat/ket-qua`);
    expect(results.status).toBe(200);
    const data = results.json.data as {
      enrolled_count: number;
      questions: Array<{ order_index: number; question_type: string; label: string; options: string[] }>;
      option_counts: Record<string, Record<string, number>>;
      responses: Array<{ anonymous: boolean; name?: string | null; lien_he?: { tu_van: string | null; trich_dan: string | null; trich_dan_rut: boolean } }>;
    };
    const enrolled = (await query<{ n: number }>("SELECT count(*)::int AS n FROM lop_hoc.enrollments WHERE cohort_id = $1 AND status IN ('active', 'completed')", [openCohort]))[0]!.n;
    expect(data.enrolled_count).toBe(enrolled);
    expect(data.questions.map((q) => q.order_index)).not.toContain(0);
    expect(data.questions.find((q) => q.order_index === 100)?.options).toContain("Chưa cần liên hệ lúc này");

    for (const response of data.responses.filter((r) => r.anonymous)) expect(response).not.toHaveProperty("lien_he");
    const mine = data.responses.find((r) => r.name === "Nguoi student")!;
    expect(mine.lien_he).toEqual({ tu_van: "Có, vui lòng liên hệ để trao đổi về tư vấn 1:1", trich_dan: null, trich_dan_rut: true });
    const optOut = data.responses.find((r) => r.name === "Nguoi opt-out")!;
    expect(optOut.lien_he).toEqual({ tu_van: "Chưa cần liên hệ lúc này", trich_dan: "Không", trich_dan_rut: false });

    // Câu 10 đếm mọi lựa chọn tư vấn (kể cả của người nộp ẩn danh, chỉ đếm không gắn tên); câu 12 bỏ trích dẫn đã rút.
    expect(data.option_counts["100"]).toMatchObject({ "Có, vui lòng liên hệ để trao đổi về tư vấn 1:1": 1, "Chưa cần liên hệ lúc này": 1, "Có, tôi quan tâm khoá Nâng cao và muốn giữ mã ưu đãi giảm 20% học phí": 1 });
    expect(data.option_counts["120"]).toEqual({ "Không": 1 });
    expect(data.option_counts["80"]?.["Trợ lý AI và AI Agent cho công việc"]).toBeGreaterThanOrEqual(5);
    expect(data.option_counts["30"]?.["Câu lệnh giao việc cho AI theo khung TCREI"]).toBeGreaterThanOrEqual(5);

    const before = (await query<{ n: number }>("SELECT count(*)::int AS n FROM he_thong.audit_logs WHERE action = 'web.khao_sat.export_csv' AND resource_type = 'cohort' AND resource_id = $1", [openCohort]))[0]!.n;
    const raw = await fetch(`${baseUrl}/v1/cohorts/${openCohort}/khao-sat/ket-qua.csv`, { headers: { Cookie: `${COOKIE}=${tokens.trainer}` } });
    const bytes = new Uint8Array(await raw.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
    const row = text.split("\r\n").find((line) => line.includes('"Nguoi student"'))!;
    expect(row.endsWith('"Có, vui lòng liên hệ để trao đổi về tư vấn 1:1","Đã rút"')).toBe(true);
    const audits = await query<{ actor_id: string; after_state: unknown }>("SELECT actor_id::text, after_state FROM he_thong.audit_logs WHERE action = 'web.khao_sat.export_csv' AND resource_type = 'cohort' AND resource_id = $1 ORDER BY id", [openCohort]);
    expect(audits.length).toBe(before + 1);
    expect(audits.at(-1)).toEqual({ actor_id: trainer, after_state: { rows: data.responses.length } });

    // Người bị chặn không ghi được dòng audit nào.
    expect((await request("other-trainer", "GET", `/cohorts/${openCohort}/khao-sat/ket-qua.csv`)).status).toBe(403);
    expect((await query<{ n: number }>("SELECT count(*)::int AS n FROM he_thong.audit_logs WHERE action = 'web.khao_sat.export_csv' AND resource_id = $1", [openCohort]))[0]!.n).toBe(before + 1);
  });

  // Chạy cuối file: các assignment `cohort`/`cohort_session`/`course` tạo ở đây trùng `target_id` với
  // những câu tra `form_assignments WHERE target_id = <lớp>` của các test trước, nên test tự dọn khi xong.
  test("route form chung chỉ nhận người có ghi danh active/completed ở đối tượng được gán", async () => {
    const versionId = (await query<{ id: string }>(
      "SELECT v.id::text FROM lop_hoc.form_versions v JOIN lop_hoc.forms f ON f.id = v.form_id WHERE f.code = 'khao-sat-cuoi-khoa-co-ban' AND v.version_code = 'v1'",
    ))[0]!.id;
    const crossSession = (await query<{ id: string }>("SELECT id::text FROM lop_hoc.cohort_sessions WHERE cohort_id = $1", [crossCohort]))[0]!.id;
    const assign = async (targetType: string, targetId: string) => {
      const id = (await query<{ id: string }>(
        "INSERT INTO lop_hoc.form_assignments (form_version_id, target_type, target_id, response_mode, is_active) VALUES ($1, $2, $3, 'identified', true) RETURNING id::text",
        [versionId, targetType, targetId],
      ))[0]!.id;
      ids.formAssignments.push(id);
      return id;
    };
    const byCohort = await assign("cohort", crossCohort);
    const bySession = await assign("cohort_session", crossSession);
    const byCourse = await assign("course", courseId);
    const q1 = (await questions()).find((q) => q.order_index === 1)!;
    const answers = { answers: [{ questionId: q1.id, value: 10 }] };

    // `other` chỉ ghi danh lớp `open`: không nộp được form của lớp `cross`, kể cả qua buổi học.
    for (const id of [byCohort, bySession]) {
      const denied = await request("other", "POST", `/forms/${id}/responses`, answers);
      expect(denied.status).toBe(400);
      expect(denied.json.error?.code).toBe("FORM_CLOSED");
    }
    // `suspended` có ghi danh ở lớp `open` thuộc khoá này nhưng đang bị khoá: không nộp được form theo khoá.
    const suspendedDenied = await request("suspended", "POST", `/forms/${byCourse}/responses`, answers);
    expect(suspendedDenied.status).toBe(400);
    expect(suspendedDenied.json.error?.code).toBe("FORM_CLOSED");
    expect((await query<{ count: string }>(
      "SELECT count(*)::text AS count FROM lop_hoc.form_participations WHERE form_assignment_id = ANY($1::bigint[])",
      [[byCohort, bySession, byCourse]],
    ))[0]!.count).toBe("0");

    // `student` ghi danh `active` ở lớp `cross`: qua được cổng ghi danh, dừng ở bước kiểm câu trả lời bắt buộc.
    for (const id of [byCohort, bySession, byCourse]) {
      const passedGate = await request("student", "POST", `/forms/${id}/responses`, answers);
      expect(passedGate.status).toBe(400);
      expect(passedGate.json.error?.code).toBe("VALIDATION_FAILED");
    }
    await query("DELETE FROM lop_hoc.form_assignments WHERE id = ANY($1::bigint[])", [[byCohort, bySession, byCourse]]);
    ids.formAssignments = [];
  });
});
