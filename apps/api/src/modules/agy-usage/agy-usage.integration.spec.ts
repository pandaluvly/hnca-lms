import "reflect-metadata";
import { Module } from "@nestjs/common";
import type { INestApplication } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { PrismaModule } from "../../common/database/prisma.module";
import type { PrismaService } from "../../common/database/prisma.service";
import { HncaExceptionFilter } from "../../common/filters/hnca-exception.filter";
import { AuthService } from "../auth/auth.service";
import { HNCA_AUTH } from "../auth/auth.tokens";
import { SESSION_VERIFIER_PORT, type SessionVerifierPort, type VerifiedSession } from "../auth/session-verifier.port";
import { UsersModule } from "../users/users.module";
import { AgyUsageController } from "./agy-usage.controller";
import { AgyUsageService } from "./agy-usage.service";

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL || !/\/[^/?]*test[^/?]*(?:\?.*)?$/i.test(DATABASE_URL) || /\/hnca(?:\?.*)?$/i.test(DATABASE_URL)) {
  throw new Error("agy-usage.integration.spec.ts requires an explicitly named test DATABASE_URL.");
}

const SESSION_COOKIE = "hnca-agy-usage-test-session";
const sessions = new Map<string, VerifiedSession>();
const fakeAuth = { $context: Promise.resolve({ authCookies: { sessionToken: { name: SESSION_COOKIE } } }) };
const sessionVerifier: SessionVerifierPort = { async verifySession(token) { return sessions.get(token) ?? null; } };

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [() => ({ ASSISTANT_GEMINI_DAILY_CAP: 77 })] }),
    PrismaModule,
    UsersModule,
  ],
  controllers: [AgyUsageController],
  providers: [
    AgyUsageService,
    AuthService,
    { provide: HNCA_AUTH, useValue: fakeAuth },
    { provide: SESSION_VERIFIER_PORT, useValue: sessionVerifier },
  ],
})
class AgyUsageHttpHarnessModule {}

// Ngày ở tương lai xa để luôn đứng đầu `ORDER BY ngay DESC` và không đụng bộ đếm thật của test khác.
const SEEDED = [
  { ngay: "2999-12-31", so_cau: 12 },
  { ngay: "2999-12-30", so_cau: 0 },
  { ngay: "2999-12-29", so_cau: 345 },
];

describe("Admin agy usage — HTTP thật qua AuthGuard+RbacGuard, đọc DB thật", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let url: string;
  const tag = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AgyUsageHttpHarnessModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new HncaExceptionFilter());
    app.setGlobalPrefix("v1", { exclude: ["health", "health/{*path}"] });
    await app.init();
    await app.listen(0);
    const address = app.getHttpServer().address();
    const port = typeof address === "object" && address ? address.port : address;
    url = `http://127.0.0.1:${port}/v1/admin/agy-usage`;
    const { PrismaService: RealPrismaService } = await import("../../common/database/prisma.service.js");
    prisma = app.get(RealPrismaService);

    const roles: Array<[string, string | null]> = [
      ["student", "student"], ["trainer", "trainer"], ["mentor", "mentor"], ["no-role", null],
      ["academic_admin", "academic_admin"], ["super_admin", "super_admin"],
    ];
    for (const [token, role] of roles) {
      const user = await prisma.nguoiDung.create({
        data: {
          email: `agy-usage-${token}-${tag}@example.test`,
          hoTen: `Agy usage ${token}`,
          authUserId: `agy-usage-auth-${token}-${tag}`,
          ...(role ? { roles: { create: { role } } } : {}),
        },
      });
      sessions.set(token, { authUserId: user.authUserId as string, verifiedEmail: user.email });
    }

    for (const row of SEEDED) {
      await prisma.$executeRaw`
        INSERT INTO he_thong.assistant_agy_daily (ngay, so_cau) VALUES (${row.ngay}::date, ${row.so_cau})
        ON CONFLICT (ngay) DO UPDATE SET so_cau = EXCLUDED.so_cau`;
    }
  }, 60_000);

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM he_thong.assistant_agy_daily WHERE ngay >= '2999-01-01'::date`;
    await app.close();
  });

  test("khách chưa đăng nhập nhận 401", async () => {
    const res = await fetch(url);
    expect(res.status).toBe(401);
  });

  test.each(["student", "trainer", "mentor", "no-role"])("%s nhận 403 FORBIDDEN, không thấy số liệu", async (token) => {
    const res = await fetch(url, { headers: { Cookie: `${SESSION_COOKIE}=${token}` } });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error?: { code?: string }; data?: unknown };
    expect(body.error?.code).toBe("FORBIDDEN");
    expect(body.data).toBeUndefined();
  });

  test.each(["academic_admin", "super_admin"])("%s nhận 200 với bộ đếm đọc từ DB, mới nhất trước", async (token) => {
    const res = await fetch(url, { headers: { Cookie: `${SESSION_COOKIE}=${token}` } });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const body = (await res.json()) as { success: boolean; data: { daily_cap: number; days: Array<{ ngay: string; so_cau: number }> } };
    expect(body.success).toBe(true);
    expect(body.data.daily_cap).toBe(77);
    expect(body.data.days.slice(0, 3)).toEqual(SEEDED);
    expect(body.data.days.length).toBeLessThanOrEqual(30);
  });
});
