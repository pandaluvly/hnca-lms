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

/**
 * `POST /v1/cohorts/:id/return-to-draft` — HTTP thật, PostgreSQL thật, nối bằng role `hnca_api_user`.
 * Role `postgres` chỉ dựng/dọn fixture và đọc kết quả. Better Auth chỉ được thay ở cổng
 * `SESSION_VERIFIER_PORT`.
 *
 * Hai ca đua chèn độ trễ GIỮA bước kiểm và bước ghi của bên đi trước (bọc phương thức của repository
 * thật) để bên đi sau chắc chắn tới trong lúc bên kia còn giữ giao dịch: thiếu khoá dòng lớp là đỏ.
 */

const DATABASE_URL = process.env.DATABASE_URL;
const API_DATABASE_URL = process.env.TEST_HNCA_API_USER_URL;
const COOKIE = "hnca-return-draft-session";
const sessions = new Map<string, VerifiedSession>();
const fakeAuth = { $context: Promise.resolve({ authCookies: { sessionToken: { name: COOKIE } } }) };
const fakeVerifier: SessionVerifierPort = { verifySession: async (token) => sessions.get(token) ?? null };

function assertTestDatabase(url: string | undefined): asserts url is string {
  const databaseName = /\/([^/?]+)(?:\?.*)?$/.exec(url ?? "")?.[1];
  if (!databaseName || databaseName === "hnca" || !databaseName.toLowerCase().includes("test")) {
    throw new Error("cohort-return-to-draft integration requires an explicitly named test database.");
  }
}

if (!DATABASE_URL || !API_DATABASE_URL) {
  throw new Error("cohort-return-to-draft.integration.spec.ts requires DATABASE_URL and TEST_HNCA_API_USER_URL; do not skip this test.");
}
assertTestDatabase(DATABASE_URL);
assertTestDatabase(API_DATABASE_URL);

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), PrismaModule, UsersModule],
  controllers: [CohortsController, EnrollmentsController],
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
class ReturnToDraftHarnessModule {}

const GROUP_URL = "https://zalo.me/g/lopnhap01";
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe("POST /v1/cohorts/:id/return-to-draft — HTTP, PostgreSQL thật, role hnca_api_user", () => {
  let app: INestApplication;
  let db: Client;
  let baseUrl: string;
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const userIds: string[] = [];
  const cohortIds: string[] = [];
  let cohortSeq = 0;
  let courseId = "";
  let versionId = "";
  let adminId = "";
  const tokens = { admin: `admin-${suffix}`, trainer: `trainer-${suffix}`, student: `student-${suffix}` };

  async function createUser(label: string, role: string | null, opts: { session?: string } = {}): Promise<string> {
    const authUserId = opts.session ? `auth-${label}-${suffix}` : null;
    const email = `return-draft-${label}-${suffix}@example.test`;
    const id = (await db.query<{ id: string }>(
      "INSERT INTO he_thong.nguoi_dung (email, ho_ten, auth_user_id) VALUES ($1, $2, $3) RETURNING id",
      [email, label, authUserId],
    )).rows[0]!.id;
    userIds.push(id);
    if (role) await db.query("INSERT INTO he_thong.user_roles (user_id, role) VALUES ($1, $2)", [id, role]);
    if (opts.session && authUserId) sessions.set(opts.session, { authUserId, verifiedEmail: email });
    return id;
  }

  async function createCohort(label: string, status: string): Promise<string> {
    const id = (await db.query<{ id: string }>(
      `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, status, zalo_group_invite_url)
       VALUES ($1, $2, $3, $4, current_date, $5, $6) RETURNING id`,
      [courseId, versionId, `RD-${(cohortSeq += 1)}-${label}-${suffix}`, `Lớp ${label}`, status, GROUP_URL],
    )).rows[0]!.id;
    cohortIds.push(id);
    return id;
  }

  async function enroll(label: string, cohortId: string, status: string): Promise<string> {
    const userId = await createUser(label, null);
    return (await db.query<{ id: string }>(
      "INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, $3, now()) RETURNING id",
      [userId, cohortId, status],
    )).rows[0]!.id;
  }

  const cohortStatus = async (id: string) =>
    (await db.query<{ status: string }>("SELECT status FROM lop_hoc.cohorts WHERE id = $1", [id])).rows[0]!.status;
  const enrollmentCount = async (id: string) =>
    (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM lop_hoc.enrollments WHERE cohort_id = $1", [id])).rows[0]!.n;
  const auditRows = async (id: string) =>
    (await db.query<{ actor_id: string; kenh: string; reason: string; before_state: Record<string, unknown>; after_state: Record<string, unknown> }>(
      "SELECT actor_id, kenh, reason, before_state, after_state FROM he_thong.audit_logs WHERE action = 'web.cohort.return_to_draft' AND resource_id = $1",
      [id],
    )).rows;

  const call = (token: string | null, method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}/v1${path}`, {
      method,
      headers: {
        ...(token ? { Cookie: `${COOKIE}=${token}` } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const returnToDraft = (cohortId: string, body: unknown = { reason: "Dời khai giảng" }, token: string | null = tokens.admin) =>
    call(token, "POST", `/cohorts/${cohortId}/return-to-draft`, body);
  const errorCode = async (response: Response) => ((await response.json()) as { error?: { code?: string } }).error?.code;

  beforeAll(async () => {
    db = new Client({ connectionString: DATABASE_URL });
    await db.connect();
    courseId = (await db.query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $1) RETURNING id", [`return-draft-${suffix}`])).rows[0]!.id;
    versionId = (await db.query<{ id: string }>(
      "INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title, status) VALUES ($1, $2, $2, 'published') RETURNING id",
      [courseId, `return-draft-${suffix}`],
    )).rows[0]!.id;
    adminId = await createUser("admin", "academic_admin", { session: tokens.admin });
    await createUser("trainer", "trainer", { session: tokens.trainer });
    await createUser("student", "student", { session: tokens.student });

    // PrismaService đọc DATABASE_URL lúc khởi tạo: trỏ nó vào role hnca_api_user chỉ trong lúc dựng app.
    const ownerUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = API_DATABASE_URL;
    try {
      const moduleRef = await Test.createTestingModule({ imports: [ReturnToDraftHarnessModule] }).compile();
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

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    sessions.clear();
    if (db) {
      const enrollmentIds = (await db.query<{ id: string }>("SELECT id FROM lop_hoc.enrollments WHERE cohort_id = ANY($1::bigint[])", [cohortIds])).rows.map((r) => r.id);
      await db.query("DELETE FROM he_thong.outbox_events WHERE aggregate_type = 'enrollment' AND aggregate_id = ANY($1::bigint[])", [enrollmentIds]).catch(() => undefined);
      await db.query("DELETE FROM lop_hoc.enrollments WHERE cohort_id = ANY($1::bigint[])", [cohortIds]);
      await db.query("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [cohortIds]);
      await db.query("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [versionId]).catch(() => undefined);
      await db.query("DELETE FROM lop_hoc.courses WHERE id = $1", [courseId]).catch(() => undefined);
      const newUsers = (await db.query<{ id: string }>("SELECT id FROM he_thong.nguoi_dung WHERE email LIKE $1", [`%-${suffix}@example.test`])).rows.map((r) => r.id);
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

  describe("thành công", () => {
    test.each(["enrollment_open", "upcoming"])("lớp %s không ghi danh ⇒ 200, về draft, đúng một dòng audit, không outbox", async (status) => {
      const cohortId = await createCohort(`ok-${status}`, status);
      const before = (await db.query<{ updated_at: Date }>("SELECT updated_at FROM lop_hoc.cohorts WHERE id = $1", [cohortId])).rows[0]!.updated_at;

      const response = await returnToDraft(cohortId, { reason: "  Dời khai giảng sang 4/12  " });

      expect(response.status).toBe(200);
      const body = (await response.json()) as { success: boolean; data: { id: string; status: string; updatedAt: string } };
      expect(body).toMatchObject({ success: true, data: { id: cohortId, status: "draft" } });
      expect(await cohortStatus(cohortId)).toBe("draft");
      const after = (await db.query<{ updated_at: Date }>("SELECT updated_at FROM lop_hoc.cohorts WHERE id = $1", [cohortId])).rows[0]!.updated_at;
      expect(after.getTime()).toBeGreaterThan(before.getTime());
      expect(body.data.updatedAt).toBe(after.toISOString());

      const audit = await auditRows(cohortId);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        actor_id: adminId,
        kenh: "web",
        reason: "Dời khai giảng sang 4/12",
        before_state: { status, updated_at: before.toISOString() },
        after_state: { status: "draft", updated_at: after.toISOString() },
      });
      expect((await db.query("SELECT 1 FROM he_thong.outbox_events WHERE aggregate_type = 'cohort' AND aggregate_id = $1", [cohortId])).rowCount).toBe(0);
    });

    test.each(["pending", "withdrawn", "deferred", "transferred", "completed", "refunded"])(
      "ghi danh ở trạng thái %s không chặn",
      async (enrollmentStatus) => {
        const cohortId = await createCohort(`other-${enrollmentStatus}`, "enrollment_open");
        await enroll(`other-${enrollmentStatus}`, cohortId, enrollmentStatus);
        expect((await returnToDraft(cohortId)).status).toBe(200);
        expect(await cohortStatus(cohortId)).toBe("draft");
      },
    );

    test("về nháp rồi thì ghi danh tay bị từ chối COHORT_NOT_ACCEPTING, không tạo ghi danh", async () => {
      const cohortId = await createCohort("then-enroll", "enrollment_open");
      expect((await returnToDraft(cohortId)).status).toBe(200);

      const response = await call(tokens.admin, "POST", "/enrollments", {
        cohortId,
        email: `return-draft-late-${suffix}@example.test`,
        hoTen: "Học viên đến muộn",
        dongYNhanTin: false,
      });

      expect(response.status).toBe(409);
      expect(await errorCode(response)).toBe("COHORT_NOT_ACCEPTING");
      expect(await enrollmentCount(cohortId)).toBe(0);
    });
  });

  describe("từ chối", () => {
    test.each(["active", "suspended"])("còn ghi danh %s ⇒ 409 COHORT_HAS_ENROLLMENTS, lớp và audit không đổi", async (enrollmentStatus) => {
      const cohortId = await createCohort(`live-${enrollmentStatus}`, "enrollment_open");
      await enroll(`live-${enrollmentStatus}`, cohortId, enrollmentStatus);

      const response = await returnToDraft(cohortId);

      expect(response.status).toBe(409);
      expect(await errorCode(response)).toBe("COHORT_HAS_ENROLLMENTS");
      expect(await cohortStatus(cohortId)).toBe("enrollment_open");
      expect(await auditRows(cohortId)).toHaveLength(0);
    });

    test.each(["draft", "in_progress", "completed", "archived"])("lớp %s ⇒ 409 INVALID_STATE_TRANSITION", async (status) => {
      const cohortId = await createCohort(`bad-${status}`, status);
      const response = await returnToDraft(cohortId);
      expect(response.status).toBe(409);
      expect(await errorCode(response)).toBe("INVALID_STATE_TRANSITION");
      expect(await cohortStatus(cohortId)).toBe(status);
      expect(await auditRows(cohortId)).toHaveLength(0);
    });

    test("lớp không tồn tại ⇒ 404 COHORT_NOT_FOUND", async () => {
      const response = await returnToDraft("999999999999");
      expect(response.status).toBe(404);
      expect(await errorCode(response)).toBe("COHORT_NOT_FOUND");
    });

    test.each([
      ["thiếu reason", {}],
      ["reason rỗng sau trim", { reason: "   " }],
      ["reason dài 501 ký tự", { reason: "a".repeat(501) }],
      ["thừa khoá", { reason: "x", status: "draft" }],
    ])("body sai (%s) ⇒ 400, lớp không đổi", async (_label, body) => {
      const cohortId = await createCohort("bad-body", "enrollment_open");
      const response = await returnToDraft(cohortId, body);
      expect(response.status).toBe(400);
      expect(await cohortStatus(cohortId)).toBe("enrollment_open");
    });

    test.each([
      ["trainer", tokens.trainer, 403],
      ["học viên", tokens.student, 403],
      ["chưa đăng nhập", null, 401],
    ] as const)("%s ⇒ HTTP lỗi quyền, lớp không đổi", async (_label, token, status) => {
      const cohortId = await createCohort("rbac", "enrollment_open");
      expect((await returnToDraft(cohortId, { reason: "x" }, token)).status).toBe(status);
      expect(await cohortStatus(cohortId)).toBe("enrollment_open");
    });
  });

  describe("CAS ở repository — điều kiện status nằm trong WHERE của chính câu UPDATE", () => {
    test.each(["draft", "in_progress", "completed", "archived"])("lớp %s ⇒ returnToDraftCas ghi 0 dòng, status giữ nguyên", async (status) => {
      const cohortId = await createCohort(`cas-${status}`, status);
      const result = await app.get(CohortsRepository).returnToDraftCas(BigInt(cohortId));
      expect(result.count).toBe(0);
      expect(await cohortStatus(cohortId)).toBe(status);
    });

    test.each(["enrollment_open", "upcoming"])("lớp %s ⇒ returnToDraftCas ghi 1 dòng", async (status) => {
      const cohortId = await createCohort(`cas-${status}`, status);
      const result = await app.get(CohortsRepository).returnToDraftCas(BigInt(cohortId));
      expect(result.count).toBe(1);
      expect(await cohortStatus(cohortId)).toBe("draft");
    });
  });

  describe("ca đua với ghi danh tạo đồng thời — đúng một bên thắng", () => {
    function enrollRequest(cohortId: string, label: string) {
      return call(tokens.admin, "POST", "/enrollments", {
        cohortId,
        email: `return-draft-${label}-${suffix}@example.test`,
        hoTen: `Học viên ${label}`,
        dongYNhanTin: false,
      });
    }

    test("ghi danh vào trước, về nháp tới sau ⇒ ghi danh 201, về nháp 409 COHORT_HAS_ENROLLMENTS, lớp giữ enrollment_open", async () => {
      const cohortId = await createCohort("race-enroll-first", "enrollment_open");
      const repo = app.get(EnrollmentRepository);
      const original = repo.createEnrollment.bind(repo);
      let enteredCreate: () => void = () => undefined;
      const entered = new Promise<void>((resolve) => { enteredCreate = resolve; });
      jest.spyOn(repo, "createEnrollment").mockImplementation(async (...args) => {
        enteredCreate();
        await sleep(600);
        return original(...args);
      });

      const enrolling = enrollRequest(cohortId, "race-a");
      await entered;
      const drafting = returnToDraft(cohortId);
      const [enrolled, drafted] = await Promise.all([enrolling, drafting]);

      expect(enrolled.status).toBe(201);
      expect(drafted.status).toBe(409);
      expect(await errorCode(drafted)).toBe("COHORT_HAS_ENROLLMENTS");
      expect(await cohortStatus(cohortId)).toBe("enrollment_open");
      expect(await enrollmentCount(cohortId)).toBe(1);
      expect(await auditRows(cohortId)).toHaveLength(0);
    });

    test("về nháp vào trước, ghi danh tới sau ⇒ về nháp 200, ghi danh 409 COHORT_NOT_ACCEPTING, không có ghi danh", async () => {
      const cohortId = await createCohort("race-draft-first", "enrollment_open");
      const repo = app.get(CohortsRepository);
      const original = repo.returnToDraftCas.bind(repo);
      let enteredCas: () => void = () => undefined;
      const entered = new Promise<void>((resolve) => { enteredCas = resolve; });
      jest.spyOn(repo, "returnToDraftCas").mockImplementation(async (...args) => {
        enteredCas();
        await sleep(600);
        return original(...args);
      });

      const drafting = returnToDraft(cohortId);
      await entered;
      const enrolling = enrollRequest(cohortId, "race-b");
      const [drafted, enrolled] = await Promise.all([drafting, enrolling]);

      expect(drafted.status).toBe(200);
      expect(enrolled.status).toBe(409);
      expect(await errorCode(enrolled)).toBe("COHORT_NOT_ACCEPTING");
      expect(await cohortStatus(cohortId)).toBe("draft");
      expect(await enrollmentCount(cohortId)).toBe(0);
      expect(await auditRows(cohortId)).toHaveLength(1);
    });
  });
});
