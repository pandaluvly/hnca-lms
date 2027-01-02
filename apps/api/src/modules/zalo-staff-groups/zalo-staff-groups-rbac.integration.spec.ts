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
import { AuditWriterService } from "../audit/audit-writer.service";
import { ZaloStaffGroupsController } from "./zalo-staff-groups.controller";
import { ZaloStaffGroupsService } from "./zalo-staff-groups.service";

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL || !/\/[^/?]*test[^/?]*(?:\?.*)?$/i.test(DATABASE_URL) || /\/hnca(?:\?.*)?$/i.test(DATABASE_URL)) {
  throw new Error("zalo-staff-groups-rbac.integration.spec.ts requires an explicitly named test DATABASE_URL.");
}

const SESSION_COOKIE = "hnca-zalo-staff-group-test-session";
const sessions = new Map<string, VerifiedSession>();
const fakeAuth = { $context: Promise.resolve({ authCookies: { sessionToken: { name: SESSION_COOKIE } } }) };
const sessionVerifier: SessionVerifierPort = { async verifySession(token) { return sessions.get(token) ?? null; } };

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), PrismaModule, UsersModule],
  controllers: [ZaloStaffGroupsController],
  providers: [
    ZaloStaffGroupsService,
    AuditWriterService,
    AuthService,
    { provide: HNCA_AUTH, useValue: fakeAuth },
    { provide: SESSION_VERIFIER_PORT, useValue: sessionVerifier },
  ],
})
class ZaloStaffGroupsHttpHarnessModule {}

describe("Zalo staff groups — HTTP thật qua AuthGuard+RbacGuard", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let baseUrl: string;
  const tag = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const createdUserIds: bigint[] = [];
  const createdChatIds: string[] = [];

  function cookie(token: string): string { return `${SESSION_COOKIE}=${token}`; }
  function path(chatId: string): string { return `${baseUrl}/v1/admin/zalo-staff-groups/${encodeURIComponent(chatId)}`; }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [ZaloStaffGroupsHttpHarnessModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new HncaExceptionFilter());
    app.setGlobalPrefix("v1", { exclude: ["health", "health/{*path}"] });
    await app.init();
    await app.listen(0);
    const address = app.getHttpServer().address();
    const port = typeof address === "object" && address ? address.port : address;
    baseUrl = `http://127.0.0.1:${port}`;
    const { PrismaService: RealPrismaService } = await import("../../common/database/prisma.service.js");
    prisma = app.get(RealPrismaService);

    for (const [role, token] of [["student", "student"], ["mentor", "mentor"], ["academic_admin", "admin"]] as const) {
      const user = await prisma.nguoiDung.create({
        data: {
          email: `zalo-staff-group-${role}-${tag}@example.test`,
          hoTen: `Zalo staff group ${role}`,
          authUserId: `zalo-staff-group-auth-${role}-${tag}`,
          roles: { create: { role } },
        },
      });
      createdUserIds.push(user.id);
      sessions.set(token, { authUserId: user.authUserId as string, verifiedEmail: user.email });
    }
  }, 60_000);

  afterAll(async () => {
    if (createdChatIds.length) await prisma.$executeRaw`DELETE FROM he_thong.zalo_staff_groups WHERE zalo_chat_id = ANY(${createdChatIds})`;
    await app.close();
  });

  test.each(["student", "mentor"])("%s receives 403 on GET, POST, and DELETE", async (token) => {
    const chatId = `zalo-staff-group-forbidden-${token}-${tag}`;
    const requests: Array<[string, string]> = [
      ["GET", `${baseUrl}/v1/admin/zalo-staff-groups`],
      ["POST", path(chatId)],
      ["DELETE", path(chatId)],
    ];
    for (const [method, url] of requests) {
      const res = await fetch(url, { method, headers: { Cookie: cookie(token) } });
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error?: { code?: string } }).error?.code).toBe("FORBIDDEN");
    }
    const rows = await prisma.$queryRaw<Array<{ id: bigint }>>`SELECT id FROM he_thong.zalo_staff_groups WHERE zalo_chat_id = ${chatId}`;
    expect(rows).toHaveLength(0);
  });

  test("admin receives private no-store headers on GET, POST, and DELETE", async () => {
    const chatId = `zalo-staff-group-cache-${tag}`;
    createdChatIds.push(chatId);
    const requests: Array<[string, string]> = [
      ["GET", `${baseUrl}/v1/admin/zalo-staff-groups`],
      ["POST", path(chatId)],
      ["DELETE", path(chatId)],
    ];
    for (const [method, url] of requests) {
      const res = await fetch(url, { method, headers: { Cookie: cookie("admin") } });
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
    }
  });
});
