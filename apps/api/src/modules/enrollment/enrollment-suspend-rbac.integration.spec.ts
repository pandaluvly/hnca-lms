import "reflect-metadata";
import { Module } from "@nestjs/common";
import type { INestApplication } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { PrismaModule } from "../../common/database/prisma.module";
import type { PrismaService } from "../../common/database/prisma.service";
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
import { UsersModule } from "../users/users.module";
import { EnrollmentsController } from "./enrollment.controller";
import { EnrollmentRepository } from "./enrollment.repository";
import { EnrollmentService } from "./enrollment.service";

/**
 * Remediation `.dely-dispatch/prompt-C-T4-rem.md` (review độc lập codex gpt-5.6-sol,
 * CHANGES_REQUESTED trên `b9e7b71..1918be8`) — finding: `enrollment.routes.metadata.spec.ts`
 * chỉ đọc metadata, `enrollment-suspend.integration.spec.ts` gọi thẳng `EnrollmentService`
 * (bỏ qua HTTP/guard) — KHÔNG có bằng chứng nào rằng một request `trainer` THẬT SỰ đi qua
 * `AuthGuard` + `RbacGuard` thật của `EnrollmentsController` thì bị 403. Nếu guard wiring
 * (thứ tự `@UseGuards`, route đăng ký nhầm module, decorator đọc sai metadata lúc runtime...)
 * bị hỏng, mọi test T4 trước đó vẫn xanh trong khi trainer/mentor gọi thẳng được route.
 *
 * File này lấp đúng khoảng trống đó bằng HTTP THẬT (`Test.createTestingModule` +
 * `app.listen(0)` + `fetch()` — cùng bộ khung `bot-client-envelope.integration.spec.ts`/
 * `load-test/bootstrap.ts` đã dùng, KHÔNG viết hạ tầng bootstrap mới) — NHƯNG không import
 * `AppModule`/`EnrollmentModule` thật: cả hai tĩnh `import` `AuthModule`
 * (`enrollment.module.ts` imports `AuthModule`; `AppModule` cũng vậy), mà `AuthModule` ->
 * `auth.config.ts` `import { betterAuth } from "better-auth"` — gói ESM-only, và ts-jest
 * (transform CommonJS mặc định của `apps/api`, `apps/api/package.json` `jest.transform`)
 * KHÔNG transform `node_modules`, nên BẤT KỲ file nào tĩnh import tới `auth.module.ts` đều làm
 * Jest crash `SyntaxError: Cannot use import statement outside a module` NGAY LÚC LOAD FILE —
 * đo được thật khi thử ghép `AppModule` (mọi test trong file đều fail cùng lỗi này). Đây là lý
 * do `bot-client-envelope.integration.spec.ts` (dùng đúng pattern `AppModule` thật) CHƯA TỪNG
 * chạy được trong Jest của repo này (tự ghi "CHƯA CHẠY TRONG PHIÊN COWORK NÀY").
 *
 * Thay vào đó, dựng một `@Module` RIÊNG (`EnrollmentHttpHarnessModule`, chỉ tồn tại trong file
 * test này) khai đúng những gì `EnrollmentsController` cần — `EnrollmentService`,
 * `EnrollmentRepository`, `AuditWriterService`, `PrismaService` (qua `PrismaModule` thật) —
 * và Auth THẬT ở đúng ranh giới đã có sẵn cho việc này: `AuthService` (class thật, KHÔNG import
 * `better-auth` — xem `auth.service.ts`) + `HNCA_AUTH`/`SESSION_VERIFIER_PORT` (2 DI token mà
 * `AuthGuard` cần, cùng seam `session-verifier.port.ts` đã ghi "để khi Panda chốt provider thật
 * thì chỉ cần thay MỘT adapter — không sửa AuthGuard/AuthService"). KHÔNG override provider của
 * `AuthModule` thật (`.overrideProvider`) vì `AuthModule` không hề nằm trong module graph này —
 * không phải mock hoá phần được kiểm, mà là tránh đúng MỘT file nguồn (`auth.config.ts`) không
 * tương thích ts-jest, không chạm gì tới `AuthGuard`/`RbacGuard`/`EnrollmentsController` thật.
 * `@UseGuards(AuthGuard, RbacGuard)` trên controller — KHÔNG đổi, KHÔNG mock — chạy NGUYÊN VẸN;
 * `CommercialService`/`OutboxWriterService` bị stub vì `suspendEnrollment`/`reactivateEnrollment`
 * không hề gọi tới chúng (đã xác nhận bằng đọc `enrollment.service.ts`), khác `AuthService`/
 * `UsersService` — hai cái ĐÓ chạy thật, resolve actor/role từ chính `he_thong.nguoi_dung`/
 * `user_roles` trên Postgres thật.
 */

const DATABASE_URL = process.env.DATABASE_URL;

function assertNotProductionDatabase(databaseUrl: string | undefined): void {
  const match = /\/([^/?]+)(\?.*)?$/.exec(databaseUrl ?? "");
  const dbName = match?.[1];
  if (!dbName || dbName === "hnca" || !dbName.toLowerCase().includes("test")) {
    throw new Error(
      `DATABASE_URL ("${dbName ?? "?"}") is not unambiguously a test database; refusing integration test.`,
    );
  }
}

if (!DATABASE_URL) {
  throw new Error(
    "enrollment-suspend-rbac.integration.spec.ts requires DATABASE_URL; do not skip this guard-wiring test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);

const FAKE_SESSION_COOKIE_NAME = "hnca-test-session-token";

// token cookie thô -> "identity đã verify" giả lập biên Better Auth (VerifiedSession) — CHỈ
// bước xác thực chữ ký/hết hạn của Better Auth là giả; bước resolve actor sau đó
// (`AuthService.resolveSessionActor` -> `UsersService.resolveWebUserByAuthUserId`, cả hai THẬT)
// vẫn chạy trên DB thật, đọc đúng role vừa seed.
const sessionsByToken = new Map<string, VerifiedSession>();

const fakeAuth = {
  $context: Promise.resolve({
    authCookies: { sessionToken: { name: FAKE_SESSION_COOKIE_NAME } },
  }),
};

const fakeSessionVerifier: SessionVerifierPort = {
  async verifySession(rawSessionToken: string) {
    return sessionsByToken.get(rawSessionToken) ?? null;
  },
};

function cookieHeaderFor(token: string): string {
  return `${FAKE_SESSION_COOKIE_NAME}=${token}`;
}

/**
 * Module tối thiểu, CHỈ tồn tại trong test này — xem docstring đầu file cho lý do không dùng
 * `EnrollmentModule`/`AppModule` thật. `ignoreEnvFile: true` — KHÔNG bao giờ đọc `.env`
 * (Hard boundary của dispatch này); `ConfigService` chỉ đọc thẳng `process.env.DATABASE_URL`
 * đã được truyền tường minh trên command line.
 */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
    PrismaModule,
    UsersModule,
  ],
  controllers: [EnrollmentsController],
  providers: [
    EnrollmentRepository,
    EnrollmentService,
    AuditWriterService,
    AuthService,
    { provide: HNCA_AUTH, useValue: fakeAuth },
    { provide: SESSION_VERIFIER_PORT, useValue: fakeSessionVerifier },
    // Stub — `suspendEnrollment`/`reactivateEnrollment` không gọi hai provider này (chỉ
    // `refund`/`defer`/`createEnrollment` dùng); giữ ĐÚNG token qua `provide: <class>` để
    // `EnrollmentService`'s constructor DI vẫn resolve được.
    { provide: CommercialService, useValue: {} },
    { provide: OutboxWriterService, useValue: { emit: async () => undefined } },
  ],
})
class EnrollmentHttpHarnessModule {}

describe("POST /v1/enrollments/:id/suspend|reactivate (T4 remediation) — HTTP thật qua AuthGuard+RbacGuard thật", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let baseUrl: string;

  let courseId: bigint;
  let versionId: bigint;
  let cohortId: bigint;
  let trainerId: bigint;
  let mentorId: bigint;
  let adminId: bigint;
  let studentId: bigint;
  let enrollmentId: bigint;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [EnrollmentHttpHarnessModule],
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new HncaExceptionFilter());
    // Khớp `main.ts` thật — `/v1` prefix.
    app.setGlobalPrefix("v1", { exclude: ["health", "health/{*path}"] });
    await app.init();
    await app.listen(0);
    const address = app.getHttpServer().address();
    const port = typeof address === "object" && address ? address.port : address;
    baseUrl = `http://127.0.0.1:${port}`;

    const { PrismaService: RealPrismaService } = await import(
      "../../common/database/prisma.service.js"
    );
    prisma = app.get(RealPrismaService);

    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const course = await prisma.course.create({
      data: { slug: `t4-rem-course-${suffix}`, title: "T4 remediation course" },
    });
    courseId = course.id;
    const version = await prisma.curriculumVersion.create({
      data: { courseId, versionCode: `t4-rem-${suffix}`, title: "T4 remediation version" },
    });
    versionId = version.id;
    const cohort = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `T4REM-${suffix}`,
        title: "T4 remediation cohort",
        startDate: new Date(),
      },
    });
    cohortId = cohort.id;

    const trainer = await prisma.nguoiDung.create({
      data: {
        email: `t4-rem-trainer-${suffix}@example.test`,
        hoTen: "T4 Rem Trainer",
        authUserId: `t4-rem-auth-trainer-${suffix}`,
        roles: { create: { role: "trainer" } },
      },
    });
    trainerId = trainer.id;
    const mentor = await prisma.nguoiDung.create({
      data: {
        email: `t4-rem-mentor-${suffix}@example.test`,
        hoTen: "T4 Rem Mentor",
        authUserId: `t4-rem-auth-mentor-${suffix}`,
        roles: { create: { role: "mentor" } },
      },
    });
    mentorId = mentor.id;
    const admin = await prisma.nguoiDung.create({
      data: {
        email: `t4-rem-admin-${suffix}@example.test`,
        hoTen: "T4 Rem Admin",
        authUserId: `t4-rem-auth-admin-${suffix}`,
        roles: { create: { role: "academic_admin" } },
      },
    });
    adminId = admin.id;
    const student = await prisma.nguoiDung.create({
      data: {
        email: `t4-rem-student-${suffix}@example.test`,
        hoTen: "T4 Rem Student",
        roles: { create: { role: "student" } },
      },
    });
    studentId = student.id;

    sessionsByToken.set("token-trainer", {
      authUserId: trainer.authUserId as string,
      verifiedEmail: trainer.email,
    });
    sessionsByToken.set("token-mentor", {
      authUserId: mentor.authUserId as string,
      verifiedEmail: mentor.email,
    });
    sessionsByToken.set("token-admin", {
      authUserId: admin.authUserId as string,
      verifiedEmail: admin.email,
    });

    const enrollment = await prisma.enrollment.create({
      data: {
        userId: studentId,
        cohortId,
        status: "active",
        activatedAt: new Date(),
      },
    });
    enrollmentId = enrollment.id;
  }, 60_000);

  afterAll(async () => {
    // `he_thong.audit_logs` append-only (migration 010) — actor/enrollment có thể đã bị nó
    // tham chiếu, cùng lý do `.catch(() => undefined)` ở mọi integration spec khác trong module.
    await prisma.enrollment.deleteMany({ where: { id: enrollmentId } }).catch(() => undefined);
    await prisma.cohort.deleteMany({ where: { id: cohortId } }).catch(() => undefined);
    await prisma.curriculumVersion.deleteMany({ where: { id: versionId } }).catch(() => undefined);
    await prisma.course.deleteMany({ where: { id: courseId } }).catch(() => undefined);
    await prisma.userRole
      .deleteMany({ where: { userId: { in: [trainerId, mentorId, adminId, studentId] } } })
      .catch(() => undefined);
    await prisma.nguoiDung
      .deleteMany({ where: { id: { in: [trainerId, mentorId, adminId, studentId] } } })
      .catch(() => undefined);
    await app.close();
  });

  test("trainer -> 403 qua HTTP thật (RbacGuard thật), DB row KHÔNG đổi", async () => {
    const res = await fetch(`${baseUrl}/v1/enrollments/${enrollmentId}/suspend`, {
      method: "POST",
      headers: { Cookie: cookieHeaderFor("token-trainer") },
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { success: boolean; error?: { code?: string } };
    expect(body.success).toBe(false);
    expect(body.error?.code).toBe("FORBIDDEN");

    const row = await prisma.enrollment.findUniqueOrThrow({ where: { id: enrollmentId } });
    expect(row.status).toBe("active");
  });

  test("mentor -> 403 qua HTTP thật, DB row KHÔNG đổi", async () => {
    const res = await fetch(`${baseUrl}/v1/enrollments/${enrollmentId}/suspend`, {
      method: "POST",
      headers: { Cookie: cookieHeaderFor("token-mentor") },
    });
    expect(res.status).toBe(403);

    const row = await prisma.enrollment.findUniqueOrThrow({ where: { id: enrollmentId } });
    expect(row.status).toBe("active");
  });

  test("academic_admin -> 200 qua HTTP thật, DB row THẬT SỰ đổi thành suspended", async () => {
    const res = await fetch(`${baseUrl}/v1/enrollments/${enrollmentId}/suspend`, {
      method: "POST",
      headers: { Cookie: cookieHeaderFor("token-admin") },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { success: boolean; data: { status: string } };
    expect(body.success).toBe(true);
    expect(body.data.status).toBe("suspended");

    const row = await prisma.enrollment.findUniqueOrThrow({ where: { id: enrollmentId } });
    expect(row.status).toBe("suspended");
  });

  test("reactivate: trainer -> 403, mentor -> 403 (row vẫn suspended), academic_admin -> 200 (row về active)", async () => {
    const trainerRes = await fetch(`${baseUrl}/v1/enrollments/${enrollmentId}/reactivate`, {
      method: "POST",
      headers: { Cookie: cookieHeaderFor("token-trainer") },
    });
    expect(trainerRes.status).toBe(403);

    const mentorRes = await fetch(`${baseUrl}/v1/enrollments/${enrollmentId}/reactivate`, {
      method: "POST",
      headers: { Cookie: cookieHeaderFor("token-mentor") },
    });
    expect(mentorRes.status).toBe(403);

    const rowStillSuspended = await prisma.enrollment.findUniqueOrThrow({
      where: { id: enrollmentId },
    });
    expect(rowStillSuspended.status).toBe("suspended");

    const adminRes = await fetch(`${baseUrl}/v1/enrollments/${enrollmentId}/reactivate`, {
      method: "POST",
      headers: { Cookie: cookieHeaderFor("token-admin") },
    });
    expect(adminRes.status).toBe(200);
    const adminBody = (await adminRes.json()) as { success: boolean; data: { status: string } };
    expect(adminBody.data.status).toBe("active");

    const rowReactivated = await prisma.enrollment.findUniqueOrThrow({
      where: { id: enrollmentId },
    });
    expect(rowReactivated.status).toBe("active");
  });

  test("không có cookie session -> 401, KHÔNG chạm route handler", async () => {
    const res = await fetch(`${baseUrl}/v1/enrollments/${enrollmentId}/suspend`, {
      method: "POST",
    });
    expect(res.status).toBe(401);

    const row = await prisma.enrollment.findUniqueOrThrow({ where: { id: enrollmentId } });
    expect(row.status).toBe("active");
  });
});
