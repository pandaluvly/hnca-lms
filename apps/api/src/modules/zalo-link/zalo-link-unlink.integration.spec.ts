import { PrismaClient } from "@prisma/client";
import type { ConfigService } from "@nestjs/config";
import type { EnvConfig } from "../../common/config/env.schema";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { ZaloLinkRepository } from "./zalo-link.repository";
import { ZaloLinkService } from "./zalo-link.service";
import { ZaloUnlinkTokenService } from "./zalo-unlink-token";

/**
 * `ZaloLinkService.unlinkByToken` (DC-zalo-T1b Task 2) — integration test THẬT trên Postgres,
 * cùng pattern `zalo-link-resolve.integration.spec.ts`. Chứng minh trực tiếp §Nghiệm thu "Hủy hai
 * lần / token cũ sau ghép lại": token gắn `link_id`, KHÔNG gắn `zalo_user_id` — ghép lại sau khi
 * gỡ tạo `id` MỚI (migration 019 `GENERATED ALWAYS AS IDENTITY`), nên token của liên kết CŨ
 * (đã `unlinked_at` khác NULL) không bao giờ gỡ được liên kết MỚI.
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
  throw new Error("zalo-link-unlink.integration.spec.ts requires DATABASE_URL; do not skip this test.");
}
assertNotProductionDatabase(DATABASE_URL);

const FAKE_WEB_BASE_URL = "https://app.hungnghiepcungai.test";

function fakeUnlinkTokenService(): ZaloUnlinkTokenService {
  const configService = {
    get: () => "integration-test-zalo-unlink-token-secret-32chars",
  } as unknown as ConfigService<EnvConfig, true>;
  return new ZaloUnlinkTokenService(configService);
}

function fakeWebBaseUrlConfigService(): ConfigService<EnvConfig, true> {
  return {
    get: () => FAKE_WEB_BASE_URL,
  } as unknown as ConfigService<EnvConfig, true>;
}

/**
 * Đuôi ngẫu nhiên (không phải số cố định) — SĐT trùng giữa các lượt chạy song song/kế tiếp trên
 * CÙNG DB test (`:55432` dùng chung) có thể va vào ràng buộc unique `sdt_chuan` của lượt trước
 * chưa dọn xong (crash giữa chừng), làm `createStudent` ném lỗi không liên quan gì tới test đang
 * chạy — cùng lý do `zalo-link-resolve.integration.spec.ts::randomPhone`.
 */
function randomPhone(): string {
  const tail = Math.floor(Math.random() * 1e8)
    .toString()
    .padStart(8, "0");
  return `09${tail}`;
}

interface ZaloLinkRow {
  id: bigint;
  unlinked_at: Date | null;
}

describe("ZaloLinkService.unlinkByToken — integration thật trên PostgreSQL", () => {
  let prisma: PrismaClient;
  let repo: ZaloLinkRepository;
  let service: ZaloLinkService;
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let seq = 0;
  const createdUserIds: bigint[] = [];
  const createdZaloUserIds: string[] = [];

  beforeAll(() => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    repo = new ZaloLinkRepository(prisma as never);
    service = new ZaloLinkService(
      prisma as never,
      repo,
      new OutboxWriterService(),
      fakeUnlinkTokenService(),
      fakeWebBaseUrlConfigService(),
    );
  });

  afterAll(async () => {
    if (createdZaloUserIds.length > 0) {
      await prisma.$executeRaw`DELETE FROM he_thong.outbox_events WHERE event_type = 'zalo.link.created'
        AND aggregate_id IN (SELECT id FROM he_thong.zalo_links WHERE zalo_user_id = ANY(${createdZaloUserIds}))`;
      await prisma.$executeRaw`DELETE FROM he_thong.zalo_link_requests WHERE zalo_user_id = ANY(${createdZaloUserIds})`;
      await prisma.$executeRaw`DELETE FROM he_thong.zalo_links WHERE zalo_user_id = ANY(${createdZaloUserIds})`;
    }
    if (createdUserIds.length > 0) {
      await prisma.userRole.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.nguoiDung.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await prisma.$disconnect();
  });

  function nextTag(): string {
    seq += 1;
    return `${suffix}-${seq}`;
  }

  function newZaloUserId(): string {
    const id = `zalo-unlink-${nextTag()}`;
    createdZaloUserIds.push(id);
    return id;
  }

  async function createStudent(sdt: string): Promise<bigint> {
    const tag = nextTag();
    const user = await prisma.nguoiDung.create({
      data: { email: `zalo-unlink-${tag}@example.invalid`, hoTen: "Zalo Unlink Test", sdt },
    });
    await prisma.userRole.create({ data: { userId: user.id, role: "student" } });
    createdUserIds.push(user.id);
    return user.id;
  }

  function extractToken(unlinkUrl: string): string {
    return decodeURIComponent(unlinkUrl.split("?t=")[1]!);
  }

  async function linkAndGetToken(zaloUserId: string, sdt: string): Promise<{ linkId: bigint; token: string }> {
    const result = await service.resolveByPhone(zaloUserId, sdt, "Test User");
    if (result.status !== "linked") throw new Error(`setup thất bại: ${JSON.stringify(result)}`);
    const rows = await prisma.$queryRaw<Array<{ payload_json: { unlink_url: string } }>>`
      SELECT payload_json FROM he_thong.outbox_events
      WHERE event_type = 'zalo.link.created' AND aggregate_id = ${result.linkId}
    `;
    return { linkId: result.linkId, token: extractToken(rows[0]!.payload_json.unlink_url) };
  }

  async function readLink(linkId: bigint): Promise<ZaloLinkRow> {
    const rows = await prisma.$queryRaw<ZaloLinkRow[]>`
      SELECT id, unlinked_at FROM he_thong.zalo_links WHERE id = ${linkId}
    `;
    return rows[0]!;
  }

  it("token hợp lệ ⇒ gỡ ngay, unlinked_at chuyển từ NULL sang có giá trị", async () => {
    const phone = randomPhone();
    await createStudent(phone);
    const zaloUserId = newZaloUserId();
    const { linkId, token } = await linkAndGetToken(zaloUserId, phone);

    expect((await readLink(linkId)).unlinked_at).toBeNull();

    await service.unlinkByToken(token);

    expect((await readLink(linkId)).unlinked_at).not.toBeNull();
  });

  it("hủy hai lần bằng CÙNG token ⇒ lần 2 ném INVALID_OR_EXPIRED_TOKEN", async () => {
    const phone = randomPhone();
    await createStudent(phone);
    const zaloUserId = newZaloUserId();
    const { token } = await linkAndGetToken(zaloUserId, phone);

    await service.unlinkByToken(token);
    await expect(service.unlinkByToken(token)).rejects.toMatchObject({ code: "INVALID_OR_EXPIRED_TOKEN" });
  });

  /**
   * §Nghiệm thu "Hủy hai lần / token cũ sau ghép lại — mutation: token gắn zalo_user_id thay vì
   * link id" — ở đây token CŨ (id đã unlinked) không được chấp nhận dù CÙNG zalo_user_id vừa
   * ghép lại thành công dưới một `id` MỚI.
   */
  it("ghép lại sau khi gỡ tạo id MỚI ⇒ token cũ KHÔNG gỡ được liên kết mới", async () => {
    const phone = randomPhone();
    const userId = await createStudent(phone);
    const zaloUserId = newZaloUserId();
    const { linkId: firstLinkId, token: firstToken } = await linkAndGetToken(zaloUserId, phone);
    await service.unlinkByToken(firstToken);

    const relinkResult = await service.resolveByPhone(zaloUserId, phone, "Test User lại");
    expect(relinkResult.status).toBe("linked");
    if (relinkResult.status !== "linked") throw new Error("unreachable — vừa assert ở trên");
    expect(relinkResult.userId.toString()).toBe(userId.toString());
    expect(relinkResult.linkId.toString()).not.toBe(firstLinkId.toString());

    await expect(service.unlinkByToken(firstToken)).rejects.toMatchObject({ code: "INVALID_OR_EXPIRED_TOKEN" });
    // Liên kết MỚI vẫn còn hoạt động — token cũ không âm thầm gỡ nhầm nó.
    expect((await readLink(relinkResult.linkId)).unlinked_at).toBeNull();
  });

  it("token của một link_id không tồn tại ⇒ INVALID_OR_EXPIRED_TOKEN (cùng phản hồi như đã gỡ)", async () => {
    const fakeToken = fakeUnlinkTokenService().sign(999_999_999_999n);
    await expect(service.unlinkByToken(fakeToken)).rejects.toMatchObject({ code: "INVALID_OR_EXPIRED_TOKEN" });
  });

  it("token hết hạn (ký ở quá khứ 8 ngày) ⇒ INVALID_OR_EXPIRED_TOKEN, KHÔNG gỡ liên kết còn hạn", async () => {
    const phone = randomPhone();
    await createStudent(phone);
    const zaloUserId = newZaloUserId();
    const { linkId } = await linkAndGetToken(zaloUserId, phone);
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    const expiredToken = fakeUnlinkTokenService().sign(linkId, eightDaysAgo);

    await expect(service.unlinkByToken(expiredToken)).rejects.toMatchObject({ code: "INVALID_OR_EXPIRED_TOKEN" });
    expect((await readLink(linkId)).unlinked_at).toBeNull();
  });
});
