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
import {
  SESSION_VERIFIER_PORT,
  type SessionVerifierPort,
  type VerifiedSession,
} from "../auth/session-verifier.port";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { UsersModule } from "../users/users.module";
import { ZaloLinkAdminController, ZaloLinkAdminUnlinkController } from "./zalo-link-admin.controller";
import { ZaloLinkMeController } from "./zalo-link-me.controller";
import { ZaloLinkRepository } from "./zalo-link.repository";
import { ZaloLinkService } from "./zalo-link.service";
import { ZaloUnlinkTokenService } from "./zalo-unlink-token";

/**
 * DC-zalo-T1b Task 3 §Nghiệm thu "RBAC admin | Test controller qua guard thật: student ⇒ 403" +
 * "gỡ liên kết người khác ⇒ không thể (không có tham số id ở /me)" + "Staff approve trùng/đè bị
 * DB chặn". HTTP THẬT qua `AuthGuard`/`RbacGuard` thật (`Test.createTestingModule` +
 * `app.listen(0)` + `fetch()`) — cùng khuôn `enrollment-suspend-rbac.integration.spec.ts`, không
 * dựng hạ tầng bootstrap mới. `AppModule`/`ZaloLinkModule` thật KHÔNG import được ở đây (đường
 * `AuthModule` -> `better-auth`, gói ESM-only, làm ts-jest crash ngay lúc load file — lý do đầy
 * đủ ở docstring `enrollment-suspend-rbac.integration.spec.ts`), nên dựng một `@Module` tối
 * thiểu RIÊNG cho file này, khai đúng provider/controller `ZaloLinkModule` cần cộng `AuthService`
 * thật + hai token `AuthGuard` cần (`HNCA_AUTH`/`SESSION_VERIFIER_PORT`, giả lập). `AuthGuard`/
 * `RbacGuard`/bốn controller — KHÔNG mock, chạy NGUYÊN VẸN.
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
  throw new Error("zalo-link-admin-rbac.integration.spec.ts requires DATABASE_URL; do not skip this guard-wiring test.");
}
assertNotProductionDatabase(DATABASE_URL);

const FAKE_WEB_BASE_URL = "https://app.hungnghiepcungai.test";
const originalWebBaseUrl = process.env.HNCA_WEB_BASE_URL;
process.env.HNCA_WEB_BASE_URL = FAKE_WEB_BASE_URL;
afterAll(() => {
  if (originalWebBaseUrl === undefined) delete process.env.HNCA_WEB_BASE_URL;
  else process.env.HNCA_WEB_BASE_URL = originalWebBaseUrl;
});

const FAKE_SESSION_COOKIE_NAME = "hnca-test-session-token";
const sessionsByToken = new Map<string, VerifiedSession>();
const fakeAuth = { $context: Promise.resolve({ authCookies: { sessionToken: { name: FAKE_SESSION_COOKIE_NAME } } }) };
const fakeSessionVerifier: SessionVerifierPort = {
  async verifySession(rawSessionToken: string) {
    return sessionsByToken.get(rawSessionToken) ?? null;
  },
};
function cookieHeaderFor(token: string): string {
  return `${FAKE_SESSION_COOKIE_NAME}=${token}`;
}

/** Secret cố định — chỉ cần HMAC thuần, không cần `ConfigModule` đọc env thật cho biến này. */
function fakeUnlinkTokenService(): ZaloUnlinkTokenService {
  return new ZaloUnlinkTokenService({
    get: () => "integration-test-zalo-unlink-token-secret-32chars",
  } as never);
}

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), PrismaModule, UsersModule],
  controllers: [ZaloLinkAdminController, ZaloLinkAdminUnlinkController, ZaloLinkMeController],
  providers: [
    ZaloLinkRepository,
    ZaloLinkService,
    OutboxWriterService,
    { provide: ZaloUnlinkTokenService, useValue: fakeUnlinkTokenService() },
    AuthService,
    { provide: HNCA_AUTH, useValue: fakeAuth },
    { provide: SESSION_VERIFIER_PORT, useValue: fakeSessionVerifier },
  ],
})
class ZaloLinkHttpHarnessModule {}

describe("Zalo Link admin/me — HTTP thật qua AuthGuard+RbacGuard thật", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let baseUrl: string;
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let seq = 0;
  const createdUserIds: bigint[] = [];
  const createdZaloUserIds: string[] = [];

  function nextTag(): string {
    seq += 1;
    return `${suffix}-${seq}`;
  }
  function randomPhone(): string {
    const tail = Math.floor(Math.random() * 1e8).toString().padStart(8, "0");
    return `09${tail}`;
  }
  function newZaloUserId(): string {
    const id = `zalo-admin-${nextTag()}`;
    createdZaloUserIds.push(id);
    return id;
  }

  let studentId: bigint;
  let adminId: bigint;
  let targetStudentId: bigint;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [ZaloLinkHttpHarnessModule] }).compile();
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

    const tag = nextTag();
    const student = await prisma.nguoiDung.create({
      data: {
        email: `zalo-admin-student-${tag}@example.test`,
        hoTen: "Zalo Admin Test Student",
        authUserId: `zalo-admin-auth-student-${tag}`,
        roles: { create: { role: "student" } },
      },
    });
    studentId = student.id;
    createdUserIds.push(studentId);

    const admin = await prisma.nguoiDung.create({
      data: {
        email: `zalo-admin-staff-${tag}@example.test`,
        hoTen: "Zalo Admin Test Staff",
        authUserId: `zalo-admin-auth-staff-${tag}`,
        roles: { create: { role: "academic_admin" } },
      },
    });
    adminId = admin.id;
    createdUserIds.push(adminId);

    const target = await prisma.nguoiDung.create({
      data: {
        email: `zalo-admin-target-${tag}@example.test`,
        hoTen: "Zalo Admin Test Target",
        roles: { create: { role: "student" } },
      },
    });
    targetStudentId = target.id;
    createdUserIds.push(targetStudentId);

    sessionsByToken.set("token-student", { authUserId: student.authUserId as string, verifiedEmail: student.email });
    sessionsByToken.set("token-admin", { authUserId: admin.authUserId as string, verifiedEmail: admin.email });
  }, 60_000);

  afterAll(async () => {
    if (createdZaloUserIds.length > 0) {
      await prisma.$executeRaw`DELETE FROM he_thong.zalo_inbox_events WHERE from_id = ANY(${createdZaloUserIds})`;
      await prisma.$executeRaw`DELETE FROM he_thong.outbox_events WHERE event_type = 'zalo.link.created'
        AND aggregate_id IN (SELECT id FROM he_thong.zalo_links WHERE zalo_user_id = ANY(${createdZaloUserIds}))`;
      await prisma.$executeRaw`DELETE FROM he_thong.zalo_link_requests WHERE zalo_user_id = ANY(${createdZaloUserIds})`;
      await prisma.$executeRaw`DELETE FROM he_thong.zalo_links WHERE zalo_user_id = ANY(${createdZaloUserIds})`;
    }
    await prisma.userRole.deleteMany({ where: { userId: { in: createdUserIds } } }).catch(() => undefined);
    await prisma.nguoiDung.deleteMany({ where: { id: { in: createdUserIds } } }).catch(() => undefined);
    await app.close();
  });

  async function createPendingRequest(): Promise<{ id: bigint; zaloUserId: string }> {
    const zaloUserId = newZaloUserId();
    const rows = await prisma.$queryRaw<Array<{ id: bigint }>>`
      INSERT INTO he_thong.zalo_link_requests (zalo_user_id, sdt_khai, status)
      VALUES (${zaloUserId}, ${randomPhone()}, 'pending')
      RETURNING id
    `;
    return { id: rows[0]!.id, zaloUserId };
  }

  /** Học viên MỚI, chưa có Zalo nào — mỗi test cần một approve THÀNH CÔNG tự tạo target riêng,
   * không dùng chung `targetStudentId` giữa các test (một approve thành công làm target đó có
   * Zalo hoạt động, khiến approve THÀNH CÔNG ở test sau đó tự va unique `user_id`). */
  async function createFreshTarget(): Promise<bigint> {
    const tag = nextTag();
    const user = await prisma.nguoiDung.create({
      data: { email: `zalo-admin-fresh-target-${tag}@example.test`, hoTen: "Fresh Target", roles: { create: { role: "student" } } },
    });
    createdUserIds.push(user.id);
    return user.id;
  }

  test("student gọi GET /v1/admin/zalo-link-requests ⇒ 403 qua RbacGuard thật", async () => {
    const res = await fetch(`${baseUrl}/v1/admin/zalo-link-requests`, {
      headers: { Cookie: cookieHeaderFor("token-student") },
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe("FORBIDDEN");
  });

  test("academic_admin thấy gợi ý tên Zalo hoặc null từ một join của danh sách request", async () => {
    const withName = await createPendingRequest();
    const withoutName = await createPendingRequest();
    await prisma.$executeRaw`
      INSERT INTO he_thong.zalo_inbox_events
        (chat_id, message_id, chat_type, from_id, from_display_name, is_bot, raw_payload)
      VALUES
        (${`zalo-admin-private-${nextTag()}`}, ${`zalo-admin-message-${nextTag()}`}, 'PRIVATE',
         ${withName.zaloUserId}, 'Tên gợi ý từ Zalo', false, '{}'::jsonb)
    `;

    const res = await fetch(`${baseUrl}/v1/admin/zalo-link-requests`, {
      headers: { Cookie: cookieHeaderFor("token-admin") },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: Array<{ zalo_user_id: string; zalo_display_name_suggestion: string | null }>;
    };
    expect(body.data.find((row) => row.zalo_user_id === withName.zaloUserId)?.zalo_display_name_suggestion).toBe("Tên gợi ý từ Zalo");
    expect(body.data.find((row) => row.zalo_user_id === withoutName.zaloUserId)?.zalo_display_name_suggestion).toBeNull();
  });

  test("student gọi POST .../:id/approve ⇒ 403, KHÔNG chạm request/zalo_links", async () => {
    const { id, zaloUserId } = await createPendingRequest();
    const res = await fetch(`${baseUrl}/v1/admin/zalo-link-requests/${id}/approve`, {
      method: "POST",
      headers: { Cookie: cookieHeaderFor("token-student"), "Content-Type": "application/json" },
      body: JSON.stringify({ userId: Number(targetStudentId), zaloDisplayName: "A" }),
    });
    expect(res.status).toBe(403);

    const requestRows = await prisma.$queryRaw<Array<{ status: string }>>`
      SELECT status FROM he_thong.zalo_link_requests WHERE id = ${id}
    `;
    expect(requestRows[0]!.status).toBe("pending");
    const linkRows = await prisma.$queryRaw<Array<{ id: bigint }>>`
      SELECT id FROM he_thong.zalo_links WHERE zalo_user_id = ${zaloUserId}
    `;
    expect(linkRows).toHaveLength(0);
  });

  /**
   * §Nghiệm thu "RBAC admin | Test controller qua guard thật: student ⇒ 403" — đo qua
   * `AuthGuard`/`RbacGuard` THẬT (không mock), khẳng định request KHÔNG bị đụng khi bị chặn.
   */
  test("student gọi POST .../:id/reject ⇒ 403, KHÔNG chạm request", async () => {
    const { id } = await createPendingRequest();
    const res = await fetch(`${baseUrl}/v1/admin/zalo-link-requests/${id}/reject`, {
      method: "POST",
      headers: { Cookie: cookieHeaderFor("token-student") },
    });
    expect(res.status).toBe(403);

    const requestRows = await prisma.$queryRaw<Array<{ status: string }>>`
      SELECT status FROM he_thong.zalo_link_requests WHERE id = ${id}
    `;
    expect(requestRows[0]!.status).toBe("pending");
  });

  /**
   * `POST /v1/admin/zalo-links/:id/unlink` đo qua guard thật, cùng chuẩn bài test trên. Không có
   * `@Roles` ở đây thì bất kỳ học viên đã đăng nhập nào cũng gỡ được liên kết Zalo của người khác
   * theo `id` tuần tự — một lỗ auth phá hoại trong một việc 🔴.
   */
  test("student gọi POST /v1/admin/zalo-links/:id/unlink ⇒ 403, liên kết VẪN hoạt động", async () => {
    const target = await createFreshTarget();
    const zaloUserId = newZaloUserId();
    const rows = await prisma.$queryRaw<Array<{ id: bigint }>>`
      INSERT INTO he_thong.zalo_links (user_id, zalo_user_id, linked_via) VALUES (${target}, ${zaloUserId}, 'staff')
      RETURNING id
    `;
    const linkId = rows[0]!.id;

    const res = await fetch(`${baseUrl}/v1/admin/zalo-links/${linkId}/unlink`, {
      method: "POST",
      headers: { Cookie: cookieHeaderFor("token-student") },
    });
    expect(res.status).toBe(403);

    const linkRows = await prisma.$queryRaw<Array<{ unlinked_at: Date | null }>>`
      SELECT unlinked_at FROM he_thong.zalo_links WHERE id = ${linkId}
    `;
    expect(linkRows[0]!.unlinked_at).toBeNull();
  });

  test("academic_admin duyệt request pending ⇒ 200, zalo_links + outbox event thật được tạo, request chuyển approved", async () => {
    const { id, zaloUserId } = await createPendingRequest();
    const target = await createFreshTarget();
    const res = await fetch(`${baseUrl}/v1/admin/zalo-link-requests/${id}/approve`, {
      method: "POST",
      headers: { Cookie: cookieHeaderFor("token-admin"), "Content-Type": "application/json" },
      body: JSON.stringify({ userId: Number(target), zaloDisplayName: "Nguyễn Văn Duyệt" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { success: boolean; data: { link_id: number } };
    expect(body.success).toBe(true);

    const requestRows = await prisma.$queryRaw<Array<{ status: string; resolved_by: string | null }>>`
      SELECT status, resolved_by::text AS resolved_by FROM he_thong.zalo_link_requests WHERE id = ${id}
    `;
    expect(requestRows[0]!.status).toBe("approved");
    expect(requestRows[0]!.resolved_by).toBe(adminId.toString());

    const linkRows = await prisma.$queryRaw<Array<{ user_id: string; linked_via: string }>>`
      SELECT user_id::text AS user_id, linked_via FROM he_thong.zalo_links WHERE zalo_user_id = ${zaloUserId} AND unlinked_at IS NULL
    `;
    expect(linkRows).toHaveLength(1);
    expect(linkRows[0]!.user_id).toBe(target.toString());
    expect(linkRows[0]!.linked_via).toBe("staff");

    const eventRows = await prisma.$queryRaw<Array<{ payload_json: { zalo_display_name: string } }>>`
      SELECT payload_json FROM he_thong.outbox_events
      WHERE event_type = 'zalo.link.created' AND aggregate_id = (SELECT id FROM he_thong.zalo_links WHERE zalo_user_id = ${zaloUserId})
    `;
    expect(eventRows).toHaveLength(1);
    expect(eventRows[0]!.payload_json.zalo_display_name).toBe("Nguyễn Văn Duyệt");
  });

  test("duyệt LẠI request đã approved ⇒ 409 ZALO_LINK_REQUEST_NOT_PENDING, không tạo thêm liên kết", async () => {
    const { id, zaloUserId } = await createPendingRequest();
    const target = await createFreshTarget();
    const first = await fetch(`${baseUrl}/v1/admin/zalo-link-requests/${id}/approve`, {
      method: "POST",
      headers: { Cookie: cookieHeaderFor("token-admin"), "Content-Type": "application/json" },
      body: JSON.stringify({ userId: Number(target), zaloDisplayName: "A" }),
    });
    expect(first.status).toBe(200);
    // Gỡ ngay để lần thử lại dưới đây CHỈ còn chạm ràng buộc "request không còn pending" (không
    // lẫn với ràng buộc "target đã có Zalo").
    await prisma.$executeRaw`UPDATE he_thong.zalo_links SET unlinked_at = now() WHERE zalo_user_id = ${zaloUserId}`;

    const second = await fetch(`${baseUrl}/v1/admin/zalo-link-requests/${id}/approve`, {
      method: "POST",
      headers: { Cookie: cookieHeaderFor("token-admin"), "Content-Type": "application/json" },
      body: JSON.stringify({ userId: Number(target), zaloDisplayName: "A" }),
    });
    expect(second.status).toBe(409);
    const body = (await second.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe("ZALO_LINK_REQUEST_NOT_PENDING");
  });

  /**
   * §Nghiệm thu "Staff approve trùng/đè bị DB chặn | Test hai approve đồng thời khác user cùng
   * Zalo ⇒ đúng 1". Hai request HTTP THẬT, song song, CÙNG `requestId` (CÙNG `zalo_user_id`),
   * nhắm hai target user KHÁC nhau — CAS trên trạng thái request (`resolveRequestIfPending`)
   * chỉ cho đúng một cái đi tiếp.
   */
  test("hai approve đồng thời trên CÙNG request, hai target khác nhau ⇒ đúng 1 thành công", async () => {
    const { id, zaloUserId } = await createPendingRequest();
    const targetA = await createFreshTarget();
    const targetB = await createFreshTarget();

    const [resA, resB] = await Promise.all([
      fetch(`${baseUrl}/v1/admin/zalo-link-requests/${id}/approve`, {
        method: "POST",
        headers: { Cookie: cookieHeaderFor("token-admin"), "Content-Type": "application/json" },
        body: JSON.stringify({ userId: Number(targetA), zaloDisplayName: "A" }),
      }),
      fetch(`${baseUrl}/v1/admin/zalo-link-requests/${id}/approve`, {
        method: "POST",
        headers: { Cookie: cookieHeaderFor("token-admin"), "Content-Type": "application/json" },
        body: JSON.stringify({ userId: Number(targetB), zaloDisplayName: "B" }),
      }),
    ]);

    const statuses = [resA.status, resB.status].sort();
    expect(statuses).toEqual([200, 409]);

    const linkRows = await prisma.$queryRaw<Array<{ id: bigint }>>`
      SELECT id FROM he_thong.zalo_links WHERE zalo_user_id = ${zaloUserId} AND unlinked_at IS NULL
    `;
    expect(linkRows).toHaveLength(1);
  });

  /**
   * §"Quyết định thiết kế" mục 2/6 — chủ liên kết luôn là học viên, approve đi CÙNG đường ghi với
   * tự ghép nên phải chịu CÙNG ràng buộc đó. `adminId` (vai `academic_admin`, KHÔNG có vai
   * `student`) đứng cho ca "mã hợp lệ nhưng sai vai".
   */
  test("staff gõ userId của một tài khoản KHÔNG phải student ⇒ 422 ZALO_TARGET_NOT_STUDENT, request vẫn pending, không tạo zalo_links", async () => {
    const { id, zaloUserId } = await createPendingRequest();
    const res = await fetch(`${baseUrl}/v1/admin/zalo-link-requests/${id}/approve`, {
      method: "POST",
      headers: { Cookie: cookieHeaderFor("token-admin"), "Content-Type": "application/json" },
      body: JSON.stringify({ userId: Number(adminId), zaloDisplayName: "A" }),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe("ZALO_TARGET_NOT_STUDENT");

    const requestRows = await prisma.$queryRaw<Array<{ status: string }>>`
      SELECT status FROM he_thong.zalo_link_requests WHERE id = ${id}
    `;
    expect(requestRows[0]!.status).toBe("pending");
    const linkRows = await prisma.$queryRaw<Array<{ id: bigint }>>`
      SELECT id FROM he_thong.zalo_links WHERE zalo_user_id = ${zaloUserId}
    `;
    expect(linkRows).toHaveLength(0);
  });

  /** Cùng ràng buộc trên, ca "id không tồn tại" — `isTargetStudent` trả `false` cho id không tồn tại y hệt id sai vai, nên vẫn 422, không phải 500. */
  test("staff gõ userId KHÔNG tồn tại ⇒ 422 ZALO_TARGET_NOT_STUDENT (không phải 500), request vẫn pending", async () => {
    const { id, zaloUserId } = await createPendingRequest();
    const nonExistentUserId = 999_999_999_999;
    const res = await fetch(`${baseUrl}/v1/admin/zalo-link-requests/${id}/approve`, {
      method: "POST",
      headers: { Cookie: cookieHeaderFor("token-admin"), "Content-Type": "application/json" },
      body: JSON.stringify({ userId: nonExistentUserId, zaloDisplayName: "A" }),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe("ZALO_TARGET_NOT_STUDENT");

    const requestRows = await prisma.$queryRaw<Array<{ status: string }>>`
      SELECT status FROM he_thong.zalo_link_requests WHERE id = ${id}
    `;
    expect(requestRows[0]!.status).toBe("pending");
    const linkRows = await prisma.$queryRaw<Array<{ id: bigint }>>`
      SELECT id FROM he_thong.zalo_links WHERE zalo_user_id = ${zaloUserId}
    `;
    expect(linkRows).toHaveLength(0);
  });

  /**
   * DR §6 nửa "đè" (khác nửa "trùng" đã đo ở test trên) — unique `uq_zalo_links_active_user_id`
   * (021) là backstop THẬT trên target đã có Zalo khác đang hoạt động, qua DB thật (không mock).
   */
  test("approve nhắm target ĐÃ có Zalo hoạt động ⇒ 409 ZALO_ALREADY_LINKED, request về lại pending, liên kết cũ của target giữ nguyên", async () => {
    const target = await createFreshTarget();
    const existingZaloUserId = newZaloUserId();
    await prisma.$executeRaw`
      INSERT INTO he_thong.zalo_links (user_id, zalo_user_id, linked_via) VALUES (${target}, ${existingZaloUserId}, 'staff')
    `;

    const { id, zaloUserId } = await createPendingRequest();
    const res = await fetch(`${baseUrl}/v1/admin/zalo-link-requests/${id}/approve`, {
      method: "POST",
      headers: { Cookie: cookieHeaderFor("token-admin"), "Content-Type": "application/json" },
      body: JSON.stringify({ userId: Number(target), zaloDisplayName: "A" }),
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe("ZALO_ALREADY_LINKED");

    const requestRows = await prisma.$queryRaw<Array<{ status: string }>>`
      SELECT status FROM he_thong.zalo_link_requests WHERE id = ${id}
    `;
    expect(requestRows[0]!.status).toBe("pending");
    const newLinkRows = await prisma.$queryRaw<Array<{ id: bigint }>>`
      SELECT id FROM he_thong.zalo_links WHERE zalo_user_id = ${zaloUserId}
    `;
    expect(newLinkRows).toHaveLength(0);
    const oldLinkRows = await prisma.$queryRaw<Array<{ unlinked_at: Date | null }>>`
      SELECT unlinked_at FROM he_thong.zalo_links WHERE zalo_user_id = ${existingZaloUserId}
    `;
    expect(oldLinkRows[0]!.unlinked_at).toBeNull();
  });

  test("GET /v1/me/zalo-link không tham số id ⇒ CHỈ thấy/gỡ được liên kết của CHÍNH actor, liên kết của NGƯỜI KHÁC không bị đụng", async () => {
    // Ghép actor `token-student` (chính studentId) với một zalo_user_id, rồi xác nhận GET/DELETE
    // của actor đó KHÔNG hề có cách nào nhận một `id` trỏ sang liên kết của người khác — route
    // này không có param `id` trên đường dẫn HAY body, nên không có gì để thử "IDOR" ở tầng HTTP.
    const zaloUserId = newZaloUserId();
    await prisma.$executeRaw`
      INSERT INTO he_thong.zalo_links (user_id, zalo_user_id, linked_via) VALUES (${studentId}, ${zaloUserId}, 'staff')
    `;

    // Một học viên KHÁC, có liên kết Zalo hoạt động RIÊNG — câu UPDATE của DELETE /me lọc bằng
    // đúng cột `user_id` (không phải điều kiện luôn đúng kiểu `id > 0`), nên liên kết của người
    // này phải sống sót qua DELETE của actor. Không đo điều này thì một câu UPDATE bị nới lỏng
    // (gỡ MỌI liên kết đang hoạt động, không chỉ của actor) vẫn xanh — đây chính là bug lớp bảo
    // vệ "gỡ liên kết người khác ⇒ không thể" phải chặn.
    const otherUserId = await createFreshTarget();
    const otherZaloUserId = newZaloUserId();
    await prisma.$executeRaw`
      INSERT INTO he_thong.zalo_links (user_id, zalo_user_id, linked_via) VALUES (${otherUserId}, ${otherZaloUserId}, 'staff')
    `;

    const getRes = await fetch(`${baseUrl}/v1/me/zalo-link`, { headers: { Cookie: cookieHeaderFor("token-student") } });
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as { data: { zalo_user_id: string } | null };
    expect(getBody.data?.zalo_user_id).toBe(zaloUserId);
    // GET /me không hề trả liên kết của người khác dù đứng ngay bên cạnh trong bảng.
    expect(getBody.data?.zalo_user_id).not.toBe(otherZaloUserId);

    const deleteRes = await fetch(`${baseUrl}/v1/me/zalo-link`, {
      method: "DELETE",
      headers: { Cookie: cookieHeaderFor("token-student") },
    });
    expect(deleteRes.status).toBe(200);

    const linkRows = await prisma.$queryRaw<Array<{ unlinked_at: Date | null }>>`
      SELECT unlinked_at FROM he_thong.zalo_links WHERE zalo_user_id = ${zaloUserId}
    `;
    expect(linkRows[0]!.unlinked_at).not.toBeNull();

    // Liên kết của NGƯỜI KHÁC vẫn hoạt động — DELETE của actor không được lan sang hàng này.
    const otherLinkRows = await prisma.$queryRaw<Array<{ unlinked_at: Date | null }>>`
      SELECT unlinked_at FROM he_thong.zalo_links WHERE zalo_user_id = ${otherZaloUserId}
    `;
    expect(otherLinkRows[0]!.unlinked_at).toBeNull();

    // gỡ lần 2 cho CHÍNH actor phải ra "không còn gì".
    const secondDelete = await fetch(`${baseUrl}/v1/me/zalo-link`, {
      method: "DELETE",
      headers: { Cookie: cookieHeaderFor("token-student") },
    });
    expect(secondDelete.status).toBe(404);
    const secondBody = (await secondDelete.json()) as { error?: { code?: string } };
    expect(secondBody.error?.code).toBe("ZALO_LINK_NOT_FOUND");

    // Liên kết của NGƯỜI KHÁC vẫn hoạt động sau cả lần DELETE thứ hai (404) của actor.
    const otherLinkRowsAfter = await prisma.$queryRaw<Array<{ unlinked_at: Date | null }>>`
      SELECT unlinked_at FROM he_thong.zalo_links WHERE zalo_user_id = ${otherZaloUserId}
    `;
    expect(otherLinkRowsAfter[0]!.unlinked_at).toBeNull();
  });

  test("không có cookie session ⇒ 401 trên cả hai route admin và me", async () => {
    const adminRes = await fetch(`${baseUrl}/v1/admin/zalo-link-requests`);
    expect(adminRes.status).toBe(401);
    const meRes = await fetch(`${baseUrl}/v1/me/zalo-link`);
    expect(meRes.status).toBe(401);
  });
});
