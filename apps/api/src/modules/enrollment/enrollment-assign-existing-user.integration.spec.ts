import "reflect-metadata";
import { Module } from "@nestjs/common";
import type { INestApplication } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import { PrismaModule } from "../../common/database/prisma.module";
import { HncaExceptionFilter } from "../../common/filters/hnca-exception.filter";
import { AuditWriterService } from "../audit/audit-writer.service";
import { AuthService } from "../auth/auth.service";
import { HNCA_AUTH } from "../auth/auth.tokens";
import {
  SESSION_VERIFIER_PORT,
  type SessionVerifierPort,
  type VerifiedSession,
} from "../auth/session-verifier.port";
import { CommercialService } from "../commercial/commercial.service";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { enrollmentCreatedEmitSchema } from "../events/dto/outbox-event-emit.schemas";
import { UsersModule } from "../users/users.module";
import { CohortEnrollmentsController } from "./enrollment.controller";
import { EnrollmentRepository } from "./enrollment.repository";
import { EnrollmentService } from "./enrollment.service";

/**
 * `POST /v1/cohorts/:cohortId/enrollments/existing-user` — HTTP thật qua `AuthGuard` + `RbacGuard`
 * thật, `EnrollmentService`/`EnrollmentRepository`/`AuditWriterService`/`OutboxWriterService` thật,
 * PostgreSQL thật (DB test). Harness cùng kiểu `enrollment-suspend-rbac.integration.spec.ts` (không
 * import `AuthModule` vì `better-auth` là ESM-only): chỉ bước xác thực chữ ký session là giả,
 * bước resolve actor/role đọc `he_thong.user_roles` thật. `CommercialService` bị stub vì
 * `assignExistingUser` không gọi nó.
 *
 * Mỗi ca lỗi so ảnh chụp DB TRƯỚC/SAU: ghi danh của lớp, outbox `enrollment.created` của lớp, audit
 * `web.enrollment.assign_existing_user` của lớp, và hồ sơ `nguoi_dung` của người được gán.
 */

const DATABASE_URL = process.env.DATABASE_URL;
if (
  !DATABASE_URL ||
  !/\/[^/?]*test[^/?]*(?:\?.*)?$/i.test(DATABASE_URL) ||
  /\/hnca(?:\?.*)?$/i.test(DATABASE_URL)
) {
  throw new Error("enrollment-assign-existing-user.integration.spec.ts requires an explicitly named test DATABASE_URL.");
}

const COOKIE = "hnca-assign-existing-session";
const sessions = new Map<string, VerifiedSession>();
const fakeAuth = { $context: Promise.resolve({ authCookies: { sessionToken: { name: COOKIE } } }) };
const sessionVerifier: SessionVerifierPort = {
  async verifySession(token) {
    return sessions.get(token) ?? null;
  },
};

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), PrismaModule, UsersModule],
  controllers: [CohortEnrollmentsController],
  providers: [
    EnrollmentRepository,
    EnrollmentService,
    AuditWriterService,
    OutboxWriterService,
    AuthService,
    { provide: HNCA_AUTH, useValue: fakeAuth },
    { provide: SESSION_VERIFIER_PORT, useValue: sessionVerifier },
    { provide: CommercialService, useValue: {} },
  ],
})
class AssignExistingUserHarnessModule {}

type Role = "academic_admin" | "super_admin" | "trainer" | "mentor" | "student";
type ApiBody = {
  success: boolean;
  data?: {
    id: string;
    user_id: string;
    cohort_id: string;
    status: string;
    activated_at: string;
    reopened: boolean;
    previous_status: string | null;
  };
  error?: { code?: string; message?: string };
};

describe("POST /v1/cohorts/:cohortId/enrollments/existing-user — HTTP + PostgreSQL thật", () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let baseUrl: string;
  const tag = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let seq = 0;
  const created = { users: [] as bigint[], cohorts: [] as bigint[], courses: [] as bigint[], versions: [] as bigint[] };
  const tokens = { admin: "assign-admin", super: "assign-super", trainer: "assign-trainer", mentor: "assign-mentor", student: "assign-student" };
  let adminId: bigint;

  async function createUser(label: string, role: Role | null = "student") {
    seq += 1;
    const user = await prisma.nguoiDung.create({
      data: {
        email: `assign-${label}-${seq}-${tag}@example.test`,
        hoTen: `Assign ${label} ${seq}`,
        authUserId: `assign-auth-${label}-${seq}-${tag}`,
        sdt: `0${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`,
        ...(role === null ? {} : { roles: { create: { role } } }),
      },
    });
    created.users.push(user.id);
    return user;
  }

  async function createCohort(options: { status?: string; capacity?: number; zalo?: boolean } = {}) {
    seq += 1;
    const course = await prisma.course.create({ data: { slug: `assign-course-${seq}-${tag}`, title: `Assign course ${seq}` } });
    const version = await prisma.curriculumVersion.create({
      data: { courseId: course.id, versionCode: `assign-v-${seq}-${tag}`, title: `Assign version ${seq}` },
    });
    const cohort = await prisma.cohort.create({
      data: {
        courseId: course.id,
        curriculumVersionId: version.id,
        code: `ASG-${seq}-${tag}`,
        title: `Assign cohort ${seq}`,
        startDate: new Date(),
        status: options.status ?? "enrollment_open",
        capacity: options.capacity ?? 10,
        zaloGroupInviteUrl: options.zalo === false ? null : "https://zalo.me/g/invite",
      },
    });
    created.courses.push(course.id);
    created.versions.push(version.id);
    created.cohorts.push(cohort.id);
    return cohort.id;
  }

  async function seedEnrollment(userId: bigint, cohortId: bigint, status: string, dongYNhanTin = false) {
    return prisma.enrollment.create({
      data: {
        userId,
        cohortId,
        status,
        dongYNhanTin,
        enrolledAt: new Date("2026-01-02T03:04:05.000Z"),
        activatedAt: status === "pending" ? null : new Date("2026-01-03T00:00:00.000Z"),
      },
    });
  }

  async function post(token: string | null, cohortId: bigint | string, body: unknown) {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (token) headers.Cookie = `${COOKIE}=${token}`;
    const response = await fetch(`${baseUrl}/v1/cohorts/${cohortId}/enrollments/existing-user`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    return { status: response.status, json: (await response.json()) as ApiBody };
  }

  /** Ảnh chụp mọi thứ lệnh này được phép đổi, theo lớp + người. */
  async function snapshot(cohortId: bigint, userId: bigint) {
    const enrollments = await prisma.$queryRaw<unknown[]>`
      SELECT id::text, user_id::text, status, enrolled_at, activated_at, dong_y_nhan_tin
        FROM lop_hoc.enrollments WHERE cohort_id = ${cohortId} ORDER BY id`;
    const [outbox] = await prisma.$queryRaw<Array<{ count: number }>>`
      SELECT COUNT(*)::int AS count FROM he_thong.outbox_events
       WHERE event_type = 'enrollment.created' AND payload_json->>'cohort_id' = ${cohortId.toString()}`;
    const [audit] = await prisma.$queryRaw<Array<{ count: number }>>`
      SELECT COUNT(*)::int AS count FROM he_thong.audit_logs
       WHERE action = 'web.enrollment.assign_existing_user' AND after_state->>'cohort_id' = ${cohortId.toString()}`;
    const profile = await prisma.$queryRaw<unknown[]>`
      SELECT email, ho_ten, sdt, auth_user_id, is_active, updated_at FROM he_thong.nguoi_dung WHERE id = ${userId}`;
    const roles = await prisma.$queryRaw<unknown[]>`
      SELECT role FROM he_thong.user_roles WHERE user_id = ${userId} ORDER BY role`;
    return { enrollments, outbox: outbox!.count, audit: audit!.count, profile, roles };
  }

  async function expectRejected(
    cohortId: bigint,
    userId: bigint,
    status: number,
    code: string,
    token: string | null = tokens.admin,
  ) {
    const before = await snapshot(cohortId, userId);
    const result = await post(token, cohortId, { user_id: userId.toString() });
    expect(result.status).toBe(status);
    expect(result.json.success).toBe(false);
    expect(result.json.error?.code).toBe(code);
    expect(await snapshot(cohortId, userId)).toEqual(before);
    return result;
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AssignExistingUserHarnessModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new HncaExceptionFilter());
    app.setGlobalPrefix("v1", { exclude: ["health", "health/{*path}"] });
    await app.init();
    await app.listen(0);
    const address = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : address}`;
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });

    const actors: Array<[string, Role]> = [
      [tokens.admin, "academic_admin"],
      [tokens.super, "super_admin"],
      [tokens.trainer, "trainer"],
      [tokens.mentor, "mentor"],
      [tokens.student, "student"],
    ];
    for (const [token, role] of actors) {
      const user = await createUser(role, role);
      sessions.set(token, { authUserId: user.authUserId!, verifiedEmail: user.email });
      if (token === tokens.admin) adminId = user.id;
    }
  }, 60_000);

  afterAll(async () => {
    // Bảng audit append-only và outbox có thể còn tham chiếu: dọn theo khả năng, không làm hỏng suite.
    await prisma.enrollment.deleteMany({ where: { cohortId: { in: created.cohorts } } }).catch(() => undefined);
    await prisma.cohort.deleteMany({ where: { id: { in: created.cohorts } } }).catch(() => undefined);
    await prisma.curriculumVersion.deleteMany({ where: { id: { in: created.versions } } }).catch(() => undefined);
    await prisma.course.deleteMany({ where: { id: { in: created.courses } } }).catch(() => undefined);
    await prisma.userRole.deleteMany({ where: { userId: { in: created.users } } }).catch(() => undefined);
    await prisma.nguoiDung.deleteMany({ where: { id: { in: created.users } } }).catch(() => undefined);
    await prisma.$disconnect();
    await app.close();
  });

  test("người chưa có ghi danh ⇒ 201, một enrollment active, một outbox reopened:false, một audit, hồ sơ không đổi", async () => {
    const cohortId = await createCohort();
    const student = await createUser("new");
    const before = await snapshot(cohortId, student.id);

    const result = await post(tokens.admin, cohortId, { user_id: student.id.toString() });

    expect(result.status).toBe(201);
    expect(result.json.success).toBe(true);
    const data = result.json.data!;
    expect(data).toMatchObject({
      user_id: student.id.toString(),
      cohort_id: cohortId.toString(),
      status: "active",
      reopened: false,
      previous_status: null,
    });
    expect(Number.isNaN(Date.parse(data.activated_at))).toBe(false);

    const rows = await prisma.enrollment.findMany({ where: { cohortId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: BigInt(data.id), userId: student.id, status: "active", dongYNhanTin: false });
    expect(rows[0]!.activatedAt?.toISOString()).toBe(data.activated_at);

    const after = await snapshot(cohortId, student.id);
    expect(after.outbox).toBe(1);
    expect(after.audit).toBe(1);
    expect(after.profile).toEqual(before.profile);
    expect(after.roles).toEqual(before.roles);

    const events = await prisma.outboxEvent.findMany({
      where: { eventType: "enrollment.created", aggregateId: BigInt(data.id) },
    });
    expect(events).toHaveLength(1);
    expect(events[0]!.payloadJson).toEqual({
      enrollment_id: data.id,
      user_id: student.id.toString(),
      cohort_id: cohortId.toString(),
      status: "active",
      email: student.email,
      sdt: student.sdt,
      reopened: false,
      activated_at: data.activated_at,
    });
    expect(() =>
      enrollmentCreatedEmitSchema.parse({
        eventType: "enrollment.created",
        aggregateId: BigInt(data.id),
        payload: events[0]!.payloadJson,
      }),
    ).not.toThrow();

    const audits = await prisma.auditLog.findMany({
      where: { action: "web.enrollment.assign_existing_user", resourceId: BigInt(data.id) },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actorId: adminId,
      kenh: "web",
      resourceType: "enrollment",
      beforeState: { status: null },
      afterState: { status: "active", cohort_id: cohortId.toString() },
    });
  });

  test("withdrawn ở chính lớp ⇒ 200 mở lại cùng id, giữ enrolled_at và dong_y_nhan_tin, outbox reopened:true, audit before=withdrawn", async () => {
    const cohortId = await createCohort();
    const student = await createUser("withdrawn");
    const old = await seedEnrollment(student.id, cohortId, "withdrawn", true);
    const before = await snapshot(cohortId, student.id);

    const result = await post(tokens.admin, cohortId, { user_id: student.id.toString() });

    expect(result.status).toBe(200);
    expect(result.json.data).toMatchObject({ id: old.id.toString(), status: "active", reopened: true, previous_status: "withdrawn" });
    const row = await prisma.enrollment.findUniqueOrThrow({ where: { id: old.id } });
    expect(row.status).toBe("active");
    expect(row.enrolledAt.toISOString()).toBe("2026-01-02T03:04:05.000Z");
    expect(row.dongYNhanTin).toBe(true);
    expect(row.activatedAt!.getTime()).toBeGreaterThan(new Date("2026-01-03T00:00:00.000Z").getTime());
    expect(row.activatedAt!.toISOString()).toBe(result.json.data!.activated_at);
    expect(await prisma.enrollment.count({ where: { cohortId } })).toBe(1);

    const after = await snapshot(cohortId, student.id);
    expect(after.outbox).toBe(1);
    expect(after.audit).toBe(1);
    expect(after.profile).toEqual(before.profile);
    const [event] = await prisma.outboxEvent.findMany({ where: { eventType: "enrollment.created", aggregateId: old.id } });
    expect(event!.payloadJson).toMatchObject({ enrollment_id: old.id.toString(), reopened: true, activated_at: result.json.data!.activated_at });
    const [audit] = await prisma.auditLog.findMany({ where: { action: "web.enrollment.assign_existing_user", resourceId: old.id } });
    expect(audit).toMatchObject({ beforeState: { status: "withdrawn" }, afterState: { status: "active", cohort_id: cohortId.toString() } });
  });

  test("deferred ở chính lớp ⇒ 409 ENROLLMENT_NOT_REOPENABLE (bảo lưu đã cấp tín dụng), DB không đổi", async () => {
    const cohortId = await createCohort();
    const student = await createUser("deferred");
    await seedEnrollment(student.id, cohortId, "deferred");
    const result = await expectRejected(cohortId, student.id, 409, "ENROLLMENT_NOT_REOPENABLE");
    expect(result.json.error?.message).toContain("deferred");
  });

  test("suspended ở lớp đầy (capacity = số chỗ đã dùng) ⇒ mở lại được vì suất đó đã được tính", async () => {
    const cohortId = await createCohort({ capacity: 1 });
    const student = await createUser("suspended-full");
    const old = await seedEnrollment(student.id, cohortId, "suspended");
    const result = await post(tokens.admin, cohortId, { user_id: student.id.toString() });
    expect(result.status).toBe(200);
    expect(result.json.data).toMatchObject({ id: old.id.toString(), reopened: true, previous_status: "suspended" });
    expect((await prisma.enrollment.findUniqueOrThrow({ where: { id: old.id } })).status).toBe("active");
  });

  test("withdrawn ở lớp đầy ⇒ 409 COHORT_FULL, DB không đổi", async () => {
    const cohortId = await createCohort({ capacity: 1 });
    await seedEnrollment((await createUser("holder")).id, cohortId, "active");
    const student = await createUser("withdrawn-full");
    await seedEnrollment(student.id, cohortId, "withdrawn");
    await expectRejected(cohortId, student.id, 409, "COHORT_FULL");
  });

  test("người chưa có ghi danh ở lớp đầy ⇒ 409 COHORT_FULL, DB không đổi", async () => {
    const cohortId = await createCohort({ capacity: 1 });
    await seedEnrollment((await createUser("holder")).id, cohortId, "active");
    await expectRejected(cohortId, (await createUser("newcomer")).id, 409, "COHORT_FULL");
  });

  test.each(["completed", "refunded", "transferred"])("%s ⇒ 409 ENROLLMENT_NOT_REOPENABLE nêu trạng thái, DB không đổi", async (status) => {
    const cohortId = await createCohort();
    const student = await createUser(`terminal-${status}`);
    await seedEnrollment(student.id, cohortId, status);
    const result = await expectRejected(cohortId, student.id, 409, "ENROLLMENT_NOT_REOPENABLE");
    expect(result.json.error?.message).toContain(status);
  });

  test.each(["active", "pending"])("%s ⇒ 409 ALREADY_ENROLLED, DB không đổi", async (status) => {
    const cohortId = await createCohort();
    const student = await createUser(`already-${status}`);
    await seedEnrollment(student.id, cohortId, status);
    await expectRejected(cohortId, student.id, 409, "ALREADY_ENROLLED");
  });

  test("lớp draft ⇒ 409 COHORT_NOT_ACCEPTING, kể cả khi user không tồn tại (kiểm lớp trước)", async () => {
    const cohortId = await createCohort({ status: "draft" });
    const student = await createUser("draft");
    await expectRejected(cohortId, student.id, 409, "COHORT_NOT_ACCEPTING");
    const before = await snapshot(cohortId, student.id);
    const result = await post(tokens.admin, cohortId, { user_id: "9223372036854775000" });
    expect(result.json.error?.code).toBe("COHORT_NOT_ACCEPTING");
    expect(await snapshot(cohortId, student.id)).toEqual(before);
  });

  test("lớp thiếu link nhóm Zalo ⇒ 409 COHORT_MISSING_ZALO_GROUP, DB không đổi", async () => {
    const cohortId = await createCohort({ zalo: false });
    await expectRejected(cohortId, (await createUser("no-zalo")).id, 409, "COHORT_MISSING_ZALO_GROUP");
  });

  test("lớp không tồn tại ⇒ 404 COHORT_NOT_FOUND", async () => {
    const student = await createUser("no-cohort");
    const result = await post(tokens.admin, "9223372036854775000", { user_id: student.id.toString() });
    expect(result.status).toBe(404);
    expect(result.json.error?.code).toBe("COHORT_NOT_FOUND");
  });

  test("user không có role student (trainer) hoặc không tồn tại ⇒ 404 USER_NOT_FOUND cùng một mã, DB không đổi", async () => {
    const cohortId = await createCohort();
    const trainer = await createUser("not-student", "trainer");
    const noRole = await createUser("no-role", null);
    await expectRejected(cohortId, trainer.id, 404, "USER_NOT_FOUND");
    await expectRejected(cohortId, noRole.id, 404, "USER_NOT_FOUND");
    const missing = await post(tokens.admin, cohortId, { user_id: "9223372036854775000" });
    expect(missing.status).toBe(404);
    expect(missing.json.error?.code).toBe("USER_NOT_FOUND");
  });

  test("body có field thừa (email) hoặc thiếu user_id ⇒ 400 VALIDATION_FAILED, DB không đổi", async () => {
    const cohortId = await createCohort();
    const student = await createUser("strict");
    const before = await snapshot(cohortId, student.id);
    const extra = await post(tokens.admin, cohortId, { user_id: student.id.toString(), email: "x@example.test" });
    expect(extra.status).toBe(400);
    expect(extra.json.error?.code).toBe("VALIDATION_FAILED");
    const missing = await post(tokens.admin, cohortId, {});
    expect(missing.status).toBe(400);
    expect(await snapshot(cohortId, student.id)).toEqual(before);
  });

  test("vai: super_admin ⇒ 201; trainer/mentor/student ⇒ 403; không cookie ⇒ 401 — DB không đổi khi bị chặn", async () => {
    const cohortId = await createCohort();
    const student = await createUser("rbac");
    await expectRejected(cohortId, student.id, 403, "FORBIDDEN", tokens.trainer);
    await expectRejected(cohortId, student.id, 403, "FORBIDDEN", tokens.mentor);
    await expectRejected(cohortId, student.id, 403, "FORBIDDEN", tokens.student);
    const anonymous = await post(null, cohortId, { user_id: student.id.toString() });
    expect(anonymous.status).toBe(401);
    expect(await prisma.enrollment.count({ where: { cohortId } })).toBe(0);

    const ok = await post(tokens.super, cohortId, { user_id: student.id.toString() });
    expect(ok.status).toBe(201);
    expect(ok.json.data).toMatchObject({ user_id: student.id.toString(), reopened: false });
  });

  test("đọc ghi danh dưới khoá hàng: đổi trạng thái chưa commit chặn lệnh gán, commit xong lệnh thấy trạng thái MỚI (ALREADY_ENROLLED, không phải INVALID_STATE_TRANSITION)", async () => {
    const cohortId = await createCohort();
    const student = await createUser("row-lock");
    const old = await seedEnrollment(student.id, cohortId, "suspended");
    let signalLocked!: () => void;
    const locked = new Promise<void>((resolve) => { signalLocked = resolve; });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    // Giao dịch khác (vd `reactivate`) đang giữ khoá hàng với thay đổi chưa commit.
    const holder = prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`UPDATE lop_hoc.enrollments SET status = 'active' WHERE id = ${old.id}`;
        signalLocked();
        await gate;
      },
      { timeout: 30_000 },
    );
    await locked;

    const request = post(tokens.admin, cohortId, { user_id: student.id.toString() });
    await new Promise((resolve) => setTimeout(resolve, 500));
    release();
    await holder;
    const result = await request;

    expect(result.status).toBe(409);
    expect(result.json.error?.code).toBe("ALREADY_ENROLLED");
    expect((await snapshot(cohortId, student.id)).outbox).toBe(0);
  });

  test("khoá lớp: giao dịch khác đang giữ khoá cohort và chiếm suất cuối (chưa commit) ⇒ lệnh gán chờ rồi thấy lớp đầy ⇒ COHORT_FULL", async () => {
    const cohortId = await createCohort({ capacity: 1 });
    const holderStudent = await createUser("lock-holder");
    const student = await createUser("lock-waiter");
    let signalLocked!: () => void;
    const locked = new Promise<void>((resolve) => { signalLocked = resolve; });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    // Mô phỏng một lệnh ghi danh khác đã khoá cohort, ghi suất cuối, chưa commit.
    const holder = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM lop_hoc.cohorts WHERE id = ${cohortId} FOR UPDATE`;
        await tx.$executeRaw`
          INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at)
          VALUES (${holderStudent.id}, ${cohortId}, 'active', now())`;
        signalLocked();
        await gate;
      },
      { timeout: 30_000 },
    );
    await locked;

    const request = post(tokens.admin, cohortId, { user_id: student.id.toString() });
    await new Promise((resolve) => setTimeout(resolve, 500));
    release();
    await holder;
    const result = await request;

    expect(result.status).toBe(409);
    expect(result.json.error?.code).toBe("COHORT_FULL");
    expect(await prisma.enrollment.count({ where: { cohortId, status: "active" } })).toBe(1);
  });

  test("song song: hai người khác nhau vào lớp còn đúng 1 chỗ ⇒ đúng một 2xx, một COHORT_FULL, một enrollment", async () => {
    const cohortId = await createCohort({ capacity: 1 });
    const first = await createUser("race-a");
    const second = await createUser("race-b");

    const [a, b] = await Promise.all([
      post(tokens.admin, cohortId, { user_id: first.id.toString() }),
      post(tokens.super, cohortId, { user_id: second.id.toString() }),
    ]);

    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([201, 409]);
    const loser = a.status === 409 ? a : b;
    expect(loser.json.error?.code).toBe("COHORT_FULL");
    expect(await prisma.enrollment.count({ where: { cohortId, status: "active" } })).toBe(1);
    expect((await snapshot(cohortId, first.id)).outbox).toBe(1);
  });

  test("song song: hai người withdrawn cùng lớp còn 1 chỗ ⇒ đúng một mở lại được", async () => {
    const cohortId = await createCohort({ capacity: 1 });
    const first = await createUser("race-w-a");
    const second = await createUser("race-w-b");
    await seedEnrollment(first.id, cohortId, "withdrawn");
    await seedEnrollment(second.id, cohortId, "withdrawn");

    const [a, b] = await Promise.all([
      post(tokens.admin, cohortId, { user_id: first.id.toString() }),
      post(tokens.admin, cohortId, { user_id: second.id.toString() }),
    ]);

    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect((a.status === 409 ? a : b).json.error?.code).toBe("COHORT_FULL");
    expect(await prisma.enrollment.count({ where: { cohortId, status: "active" } })).toBe(1);
  });

  test("song song: cùng một người gán hai lần ⇒ đúng một thành công, lần kia ALREADY_ENROLLED, một outbox", async () => {
    const cohortId = await createCohort();
    const student = await createUser("race-same");

    const [a, b] = await Promise.all([
      post(tokens.admin, cohortId, { user_id: student.id.toString() }),
      post(tokens.admin, cohortId, { user_id: student.id.toString() }),
    ]);

    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect((a.status === 409 ? a : b).json.error?.code).toBe("ALREADY_ENROLLED");
    const after = await snapshot(cohortId, student.id);
    expect(after.outbox).toBe(1);
    expect(after.audit).toBe(1);
  });
});
