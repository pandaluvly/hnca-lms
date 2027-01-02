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
import { CohortsRepository } from "../cohorts/cohorts.repository";
import { CohortsService } from "../cohorts/cohorts.service";
import type { CurriculumService } from "../curriculum/curriculum.service";
import { CommercialService } from "../commercial/commercial.service";
import { enrollmentWithdrawnEmitSchema } from "../events/dto/outbox-event-emit.schemas";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { UsersModule } from "../users/users.module";
import { CohortEnrollmentsController, EnrollmentsController } from "./enrollment.controller";
import { EnrollmentRepository } from "./enrollment.repository";
import { EnrollmentService } from "./enrollment.service";

/**
 * `POST /v1/enrollments/:id/withdraw` — HTTP thật qua `AuthGuard` + `RbacGuard` thật,
 * `EnrollmentService`/`EnrollmentRepository`/`AuditWriterService`/`OutboxWriterService` thật,
 * PostgreSQL thật (DB test). Harness cùng kiểu `enrollment-suspend-rbac.integration.spec.ts`
 * (không import `AuthModule` vì `better-auth` là ESM-only): chỉ bước xác thực chữ ký session là giả,
 * bước resolve actor/role đọc `he_thong.user_roles` thật. `CommercialService` bị stub vì
 * `withdrawEnrollment`/`assignExistingUser` không gọi nó.
 *
 * Số chỗ INV-006 đọc bằng `countConsumedSeatsByCohort` thật; các đường đọc của học viên đi qua
 * `CohortsService` + `CohortsRepository` thật.
 */

const DATABASE_URL = process.env.DATABASE_URL;
if (
  !DATABASE_URL ||
  !/\/[^/?]*test[^/?]*(?:\?.*)?$/i.test(DATABASE_URL) ||
  /\/hnca(?:\?.*)?$/i.test(DATABASE_URL)
) {
  throw new Error("enrollment-withdraw.integration.spec.ts requires an explicitly named test DATABASE_URL.");
}

const COOKIE = "hnca-withdraw-session";
const sessions = new Map<string, VerifiedSession>();
const fakeAuth = { $context: Promise.resolve({ authCookies: { sessionToken: { name: COOKIE } } }) };
const sessionVerifier: SessionVerifierPort = {
  async verifySession(token) {
    return sessions.get(token) ?? null;
  },
};

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), PrismaModule, UsersModule],
  controllers: [EnrollmentsController, CohortEnrollmentsController],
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
class WithdrawHarnessModule {}

type Role = "academic_admin" | "super_admin" | "trainer" | "finance_admin" | "student";
type ApiBody = {
  success: boolean;
  data?: { id: string; status: string };
  error?: { code?: string; message?: string };
};

const fakeCurriculum = { signSessionResources: async () => [] } as unknown as CurriculumService;

describe("POST /v1/enrollments/:id/withdraw — HTTP + PostgreSQL thật", () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let baseUrl: string;
  let enrollmentRepo: EnrollmentRepository;
  let cohortsService: CohortsService;
  const tag = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let seq = 0;
  const created = {
    users: [] as bigint[],
    cohorts: [] as bigint[],
    courses: [] as bigint[],
    versions: [] as bigint[],
    lessons: [] as bigint[],
    sessions: [] as bigint[],
  };
  const tokens = {
    admin: "withdraw-admin",
    super: "withdraw-super",
    trainer: "withdraw-trainer",
    finance: "withdraw-finance",
    student: "withdraw-student",
  };
  let adminId: bigint;
  let superId: bigint;

  async function createUser(label: string, role: Role | null = "student") {
    seq += 1;
    const user = await prisma.nguoiDung.create({
      data: {
        email: `withdraw-${label}-${seq}-${tag}@example.test`,
        hoTen: `Withdraw ${label} ${seq}`,
        authUserId: `withdraw-auth-${label}-${seq}-${tag}`,
        sdt: `0${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`,
        ...(role === null ? {} : { roles: { create: { role } } }),
      },
    });
    created.users.push(user.id);
    return user;
  }

  async function createCohort(options: { withSession?: boolean } = {}) {
    seq += 1;
    const course = await prisma.course.create({ data: { slug: `withdraw-course-${seq}-${tag}`, title: `Withdraw course ${seq}` } });
    const version = await prisma.curriculumVersion.create({
      data: { courseId: course.id, versionCode: `withdraw-v-${seq}-${tag}`, title: `Withdraw version ${seq}` },
    });
    const cohort = await prisma.cohort.create({
      data: {
        courseId: course.id,
        curriculumVersionId: version.id,
        code: `WDR-${seq}-${tag}`,
        title: `Withdraw cohort ${seq}`,
        startDate: new Date(),
        status: "enrollment_open",
        capacity: 10,
        zaloGroupInviteUrl: "https://zalo.me/g/invite",
      },
    });
    created.courses.push(course.id);
    created.versions.push(version.id);
    created.cohorts.push(cohort.id);
    if (options.withSession) {
      const lesson = await prisma.lesson.create({ data: { curriculumVersionId: version.id, orderIndex: 1, title: `Withdraw buổi ${seq}` } });
      const session = await prisma.cohortSession.create({
        data: {
          cohortId: cohort.id,
          lessonId: lesson.id,
          sessionDate: new Date(Date.now() + 7 * 24 * 3600 * 1000),
          calendarEventUid: `withdraw-${seq}-${tag}@hnca.test`,
        },
      });
      created.lessons.push(lesson.id);
      created.sessions.push(session.id);
    }
    return cohort.id;
  }

  async function seedEnrollment(userId: bigint, cohortId: bigint, status: string) {
    return prisma.enrollment.create({
      data: {
        userId,
        cohortId,
        status,
        activatedAt: status === "pending" ? null : new Date("2026-01-03T00:00:00.000Z"),
      },
    });
  }

  async function withdraw(token: string | null, id: bigint | string, body: unknown) {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (token) headers.Cookie = `${COOKIE}=${token}`;
    const response = await fetch(`${baseUrl}/v1/enrollments/${id}/withdraw`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    return { status: response.status, json: (await response.json()) as ApiBody };
  }

  async function countAudit(enrollmentId: bigint) {
    return prisma.auditLog.count({ where: { action: "web.enrollment.withdraw", resourceId: enrollmentId } });
  }

  async function withdrawnEvents(enrollmentId: bigint) {
    return prisma.outboxEvent.findMany({ where: { eventType: "enrollment.withdrawn", aggregateId: enrollmentId } });
  }

  async function seats(cohortId: bigint) {
    return (await enrollmentRepo.countConsumedSeatsByCohort([cohortId])).get(cohortId) ?? 0;
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [WithdrawHarnessModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new HncaExceptionFilter());
    app.setGlobalPrefix("v1", { exclude: ["health", "health/{*path}"] });
    await app.init();
    await app.listen(0);
    const address = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : address}`;
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    enrollmentRepo = new EnrollmentRepository(prisma as never);
    cohortsService = new CohortsService(
      prisma as never,
      new CohortsRepository(prisma as never),
      { emit: async () => undefined } as unknown as OutboxWriterService,
      new AuditWriterService(),
      undefined,
      undefined,
      fakeCurriculum,
    );

    const actors: Array<[string, Role]> = [
      [tokens.admin, "academic_admin"],
      [tokens.super, "super_admin"],
      [tokens.trainer, "trainer"],
      [tokens.finance, "finance_admin"],
      [tokens.student, "student"],
    ];
    for (const [token, role] of actors) {
      const user = await createUser(role, role);
      sessions.set(token, { authUserId: user.authUserId!, verifiedEmail: user.email });
      if (token === tokens.admin) adminId = user.id;
      if (token === tokens.super) superId = user.id;
    }
  }, 60_000);

  afterAll(async () => {
    // Bảng audit append-only và outbox có thể còn tham chiếu: dọn theo khả năng, không làm hỏng suite.
    await prisma.enrollment.deleteMany({ where: { cohortId: { in: created.cohorts } } }).catch(() => undefined);
    await prisma.cohortSession.deleteMany({ where: { id: { in: created.sessions } } }).catch(() => undefined);
    await prisma.lesson.deleteMany({ where: { id: { in: created.lessons } } }).catch(() => undefined);
    await prisma.cohort.deleteMany({ where: { id: { in: created.cohorts } } }).catch(() => undefined);
    await prisma.curriculumVersion.deleteMany({ where: { id: { in: created.versions } } }).catch(() => undefined);
    await prisma.course.deleteMany({ where: { id: { in: created.courses } } }).catch(() => undefined);
    await prisma.userRole.deleteMany({ where: { userId: { in: created.users } } }).catch(() => undefined);
    await prisma.nguoiDung.deleteMany({ where: { id: { in: created.users } } }).catch(() => undefined);
    await prisma.$disconnect();
    await app.close();
  });

  test("active ⇒ withdrawn: audit before/after/reason đúng, một outbox không có reason, số chỗ giảm 1", async () => {
    const cohortId = await createCohort();
    const student = await createUser("active");
    const other = await createUser("other");
    const target = await seedEnrollment(student.id, cohortId, "active");
    await seedEnrollment(other.id, cohortId, "active");
    expect(await seats(cohortId)).toBe(2);

    const result = await withdraw(tokens.admin, target.id, { reason: "  Học viên xin thôi học  " });

    expect(result.status).toBe(200);
    expect(result.json).toEqual({ success: true, data: { id: target.id.toString(), status: "withdrawn" } });
    expect((await prisma.enrollment.findUniqueOrThrow({ where: { id: target.id } })).status).toBe("withdrawn");
    expect(await seats(cohortId)).toBe(1);

    const audits = await prisma.auditLog.findMany({ where: { action: "web.enrollment.withdraw", resourceId: target.id } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actorId: adminId,
      kenh: "web",
      resourceType: "enrollment",
      beforeState: { status: "active" },
      afterState: { status: "withdrawn" },
      reason: "Học viên xin thôi học",
    });

    const events = await withdrawnEvents(target.id);
    expect(events).toHaveLength(1);
    expect(events[0]!.payloadJson).toEqual({
      enrollment_id: target.id.toString(),
      cohort_id: cohortId.toString(),
      user_id: student.id.toString(),
    });
    expect(events[0]!.aggregateType).toBe("enrollment");
    expect(() =>
      enrollmentWithdrawnEmitSchema.parse({
        eventType: "enrollment.withdrawn",
        aggregateId: target.id,
        payload: events[0]!.payloadJson,
      }),
    ).not.toThrow();
  });

  test("suspended ⇒ withdrawn (super_admin): audit before=suspended, số chỗ giảm 1", async () => {
    const cohortId = await createCohort();
    const student = await createUser("suspended");
    const target = await seedEnrollment(student.id, cohortId, "suspended");
    expect(await seats(cohortId)).toBe(1);

    const result = await withdraw(tokens.super, target.id, { reason: "Tài khoản thử" });

    expect(result.status).toBe(200);
    expect(result.json.data).toEqual({ id: target.id.toString(), status: "withdrawn" });
    expect(await seats(cohortId)).toBe(0);
    const [audit] = await prisma.auditLog.findMany({ where: { action: "web.enrollment.withdraw", resourceId: target.id } });
    expect(audit).toMatchObject({ actorId: superId, beforeState: { status: "suspended" }, afterState: { status: "withdrawn" } });
    expect(await withdrawnEvents(target.id)).toHaveLength(1);
  });

  test.each(["pending", "completed", "deferred", "refunded", "transferred", "withdrawn"])(
    "%s ⇒ 409 INVALID_STATE_TRANSITION, status không đổi, không audit, không outbox",
    async (status) => {
      const cohortId = await createCohort();
      const student = await createUser(`from-${status}`);
      const target = await seedEnrollment(student.id, cohortId, status);

      const result = await withdraw(tokens.admin, target.id, { reason: "thử" });

      expect(result.status).toBe(409);
      expect(result.json.success).toBe(false);
      expect(result.json.error?.code).toBe("INVALID_STATE_TRANSITION");
      expect(result.json.error?.message).toContain(status);
      expect((await prisma.enrollment.findUniqueOrThrow({ where: { id: target.id } })).status).toBe(status);
      expect(await countAudit(target.id)).toBe(0);
      expect(await withdrawnEvents(target.id)).toHaveLength(0);
    },
  );

  test.each(["pending", "completed", "deferred", "refunded", "transferred", "withdrawn"])(
    "CAS ở repository: ghi danh %s không bị đổi (chốt cuối nếu service không kiểm trước)",
    async (status) => {
      const cohortId = await createCohort();
      const student = await createUser(`cas-${status}`);
      const target = await seedEnrollment(student.id, cohortId, status);

      await expect(enrollmentRepo.withdrawEnrollmentCas(target.id)).resolves.toBeNull();

      expect((await prisma.enrollment.findUniqueOrThrow({ where: { id: target.id } })).status).toBe(status);
    },
  );

  test("id không tồn tại ⇒ 404 NOT_FOUND", async () => {
    const result = await withdraw(tokens.admin, "999999999", { reason: "thử" });
    expect(result.status).toBe(404);
    expect(result.json.error?.code).toBe("NOT_FOUND");
  });

  test("sau khi rút: lịch sắp tới ⇒ NOT_ENROLLED, danh sách buổi học viên ⇒ COHORT_NOT_FOUND (404)", async () => {
    const cohortId = await createCohort({ withSession: true });
    const student = await createUser("reads");
    const target = await seedEnrollment(student.id, cohortId, "active");

    await expect(cohortsService.getUpcomingSessionsForStudent(student.id, cohortId, 10)).resolves.toHaveLength(1);
    await expect(cohortsService.listStudentSessions(student.id, cohortId, 10, null)).resolves.toMatchObject({ rows: [expect.anything()] });

    expect((await withdraw(tokens.admin, target.id, { reason: "thôi học" })).status).toBe(200);

    await expect(cohortsService.getUpcomingSessionsForStudent(student.id, cohortId, 10)).rejects.toMatchObject({ code: "NOT_ENROLLED" });
    await expect(cohortsService.listStudentSessions(student.id, cohortId, 10, null)).rejects.toMatchObject({ code: "COHORT_NOT_FOUND" });
  });

  test("rút rồi gán lại qua existing-user ⇒ cùng ghi danh về active, chiếm lại một chỗ", async () => {
    const cohortId = await createCohort();
    const student = await createUser("reopen");
    const target = await seedEnrollment(student.id, cohortId, "active");
    expect((await withdraw(tokens.admin, target.id, { reason: "thôi học" })).status).toBe(200);
    expect(await seats(cohortId)).toBe(0);

    const response = await fetch(`${baseUrl}/v1/cohorts/${cohortId}/enrollments/existing-user`, {
      method: "POST",
      headers: { "content-type": "application/json", Cookie: `${COOKIE}=${tokens.admin}` },
      body: JSON.stringify({ user_id: student.id.toString() }),
    });

    expect(response.status).toBe(200);
    expect(((await response.json()) as { data: { id: string; status: string; previous_status: string } }).data).toMatchObject({
      id: target.id.toString(),
      status: "active",
      previous_status: "withdrawn",
    });
    expect((await prisma.enrollment.findUniqueOrThrow({ where: { id: target.id } })).status).toBe("active");
    expect(await seats(cohortId)).toBe(1);
  });

  test.each([
    ["trainer", tokens.trainer],
    ["student", tokens.student],
    ["finance_admin", tokens.finance],
  ])("%s ⇒ 403, ghi danh không đổi", async (_role, token) => {
    const cohortId = await createCohort();
    const student = await createUser("rbac");
    const target = await seedEnrollment(student.id, cohortId, "active");

    const result = await withdraw(token, target.id, { reason: "thử" });

    expect(result.status).toBe(403);
    expect(result.json.error?.code).toBe("FORBIDDEN");
    expect((await prisma.enrollment.findUniqueOrThrow({ where: { id: target.id } })).status).toBe("active");
    expect(await countAudit(target.id)).toBe(0);
    expect(await withdrawnEvents(target.id)).toHaveLength(0);
  });

  test("không có cookie ⇒ 401, ghi danh không đổi", async () => {
    const cohortId = await createCohort();
    const student = await createUser("anon");
    const target = await seedEnrollment(student.id, cohortId, "active");
    const result = await withdraw(null, target.id, { reason: "thử" });
    expect(result.status).toBe(401);
    expect((await prisma.enrollment.findUniqueOrThrow({ where: { id: target.id } })).status).toBe("active");
  });

  test.each([
    ["thiếu reason", {}],
    ["reason rỗng", { reason: "" }],
    ["reason toàn khoảng trắng", { reason: "   " }],
    ["reason 501 ký tự", { reason: "a".repeat(501) }],
    ["field thừa", { reason: "ok", extra: 1 }],
  ])("body %s ⇒ 400, ghi danh không đổi", async (_label, body) => {
    const cohortId = await createCohort();
    const student = await createUser("badbody");
    const target = await seedEnrollment(student.id, cohortId, "active");

    const result = await withdraw(tokens.admin, target.id, body);

    expect(result.status).toBe(400);
    expect((await prisma.enrollment.findUniqueOrThrow({ where: { id: target.id } })).status).toBe("active");
    expect(await countAudit(target.id)).toBe(0);
    expect(await withdrawnEvents(target.id)).toHaveLength(0);
  });

  test("reason đúng 500 ký tự được nhận", async () => {
    const cohortId = await createCohort();
    const student = await createUser("max");
    const target = await seedEnrollment(student.id, cohortId, "active");
    const result = await withdraw(tokens.admin, target.id, { reason: "a".repeat(500) });
    expect(result.status).toBe(200);
  });

  test("đọc ghi danh dưới khoá hàng: đổi trạng thái chưa commit chặn lệnh rút, commit xong audit before_state ghi trạng thái MỚI (suspended)", async () => {
    const cohortId = await createCohort();
    const student = await createUser("row-lock");
    const target = await seedEnrollment(student.id, cohortId, "active");
    let signalLocked!: () => void;
    const locked = new Promise<void>((resolve) => { signalLocked = resolve; });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    // Giao dịch khác (vd lệnh tạm dừng) đã đổi active ⇒ suspended và giữ khoá hàng, chưa commit.
    const holder = prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`UPDATE lop_hoc.enrollments SET status = 'suspended' WHERE id = ${target.id}`;
        signalLocked();
        await gate;
      },
      { timeout: 30_000 },
    );
    await locked;

    let settled = false;
    const request = withdraw(tokens.admin, target.id, { reason: "rút khi đang bị khoá hàng" }).then((r) => {
      settled = true;
      return r;
    });
    // Chờ tới khi một backend khác thật sự đang đứng chờ khoá hàng trên bảng ghi danh, không đoán bằng giờ.
    const deadline = Date.now() + 15_000;
    let waiting = 0;
    while (Date.now() < deadline) {
      const rows = await prisma.$queryRaw<Array<{ n: number }>>`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid()
          AND wait_event_type = 'Lock' AND query LIKE '%lop_hoc.enrollments%'`;
      waiting = rows[0]?.n ?? 0;
      if (waiting > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(waiting).toBeGreaterThan(0);
    expect(settled).toBe(false);

    release();
    await holder;
    const result = await request;

    expect(result.status).toBe(200);
    expect(result.json.data).toEqual({ id: target.id.toString(), status: "withdrawn" });
    const audits = await prisma.auditLog.findMany({ where: { action: "web.enrollment.withdraw", resourceId: target.id } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      beforeState: { status: "suspended" },
      afterState: { status: "withdrawn" },
    });
    expect(await withdrawnEvents(target.id)).toHaveLength(1);
  });

  test("hai lệnh rút song song cùng id ⇒ đúng một 200 và một 409, một audit, một outbox", async () => {
    const cohortId = await createCohort();
    const student = await createUser("race");
    const target = await seedEnrollment(student.id, cohortId, "active");

    const results = await Promise.all([
      withdraw(tokens.admin, target.id, { reason: "lệnh một" }),
      withdraw(tokens.super, target.id, { reason: "lệnh hai" }),
    ]);

    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.status === 409)!.json.error?.code).toBe("INVALID_STATE_TRANSITION");
    expect(await countAudit(target.id)).toBe(1);
    expect(await withdrawnEvents(target.id)).toHaveLength(1);
    expect((await prisma.enrollment.findUniqueOrThrow({ where: { id: target.id } })).status).toBe("withdrawn");
  });
});
