import { PrismaClient } from "@prisma/client";
import type { ConfigService } from "@nestjs/config";
import type { EnvConfig } from "../../common/config/env.schema";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { zaloLinkCreatedEmitSchema } from "../events/dto/outbox-event-emit.schemas";
import { ZaloLinkRepository } from "./zalo-link.repository";
import { ZaloLinkService } from "./zalo-link.service";
import { ZaloUnlinkTokenService } from "./zalo-unlink-token";

/**
 * `ZaloLinkService.resolveByPhone` (DC-zalo-T1b Task 1/2) — integration test THẬT trên Postgres,
 * cùng pattern `cohort-session-location.integration.spec.ts`: dựng Repository/Service bằng tay
 * với `PrismaClient` thật, `OutboxWriterService` thật (chỉ `tx.outboxEvent.create`, không có gì
 * để giả). `he_thong.zalo_links`/`zalo_link_requests` không có model trong `schema.prisma` (T1a
 * quyết định giữ vậy) nên đọc lại bằng `$queryRaw`. `ZaloUnlinkTokenService` thật (chỉ HMAC thuần,
 * không chạm DB) với secret giả cố định + `ConfigService` giả trả `HNCA_WEB_BASE_URL` cố định
 * (`fakeWebBaseUrlConfigService`), cùng pattern `fakeUnlinkTokenService`.
 */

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
  throw new Error("zalo-link-resolve.integration.spec.ts requires DATABASE_URL; do not skip this test.");
}
assertNotProductionDatabase(DATABASE_URL);

interface ZaloLinkRow {
  id: bigint;
  user_id: bigint;
  zalo_user_id: string;
  linked_via: string;
  unlinked_at: Date | null;
}

interface ZaloLinkRequestRow {
  id: bigint;
  zalo_user_id: string;
  sdt_khai: string;
  status: string;
}

/**
 * Sinh một số 10 số dạng di động VN NGẪU NHIÊN mỗi lần gọi (đuôi 8 chữ số dưới tiền tố `09`) —
 * KHÔNG dùng literal cố định (`"0912345678"`…). `sdt_chuan` là UNIQUE TOÀN CỤC trên DB test
 * (migration 020), và DB `:55432` này là DB DÙNG CHUNG giữa nhiều tiến trình đồng thời (worktree
 * khác, phiên khác cùng thợ) — mọi tiến trình chạm CÙNG một DB. Literal cố định + `suffix` chỉ
 * làm `zalo_user_id`/email không đụng nhau GIỮA CÁC LƯỢT CHẠY của CHÍNH file này — nó KHÔNG bảo
 * vệ được cột `sdt`, vì mọi lượt chạy (và mọi file/worktree khác dùng cùng literal) vẫn cùng gọi
 * `createStudent("0912345678")` với ĐÚNG MỘT chuỗi. Một lượt chạy chết giữa chừng (bỏ qua
 * `afterAll`) để lại đúng hàng đó thì MỌI lượt sau — kể cả một tiến trình khác đọc/ghi cùng DB
 * này ở worktree khác — vỡ `Unique constraint failed on the fields: (sdt_chuan)` ngay ở fixture,
 * trước khi chạm gì tới code thật. Số ngẫu nhiên (10^8 khả năng) làm xác suất đụng giữa hai lượt
 * chạy song song không đáng kể, không cần khoá gì thêm.
 */
function randomPhone(): string {
  const tail = Math.floor(Math.random() * 1e8)
    .toString()
    .padStart(8, "0");
  return `09${tail}`;
}

/**
 * So `result.status`/`result.userId` KHÔNG đưa `bigint` thô vào `toEqual`/`toBe`. Jest phải tuần
 * tự hoá giá trị "received" để in diff KHI assertion trượt, và việc đó băng qua jest-worker IPC
 * (tiến trình test → tiến trình điều phối) — IPC đó KHÔNG biết tuần tự hoá `bigint`
 * ("Do not know how to serialize a BigInt"), nên một assertion mang `bigint` thô (vd
 * `toEqual({..., linkId: expect.any(BigInt), ...})`) mà TRƯỢT sẽ làm CẢ WORKER CHẾT thay vì chỉ
 * in một dòng đỏ — nặng hơn nhiều so với test đỏ bình thường, vì nó còn bỏ qua `afterAll` (làm
 * hỏng CẢ LƯỢT SAU, cùng lý do `randomPhone()` ở trên). Ép sang `string`/`typeof` TRƯỚC khi đưa
 * vào matcher để không bao giờ có `bigint` thô lọt vào bất kỳ đối số nào của `expect(...)`.
 */
function assertLinked(
  result: Awaited<ReturnType<ZaloLinkService["resolveByPhone"]>>,
  expectedUserId: bigint,
): bigint {
  expect(result.status).toBe("linked");
  if (result.status !== "linked") throw new Error("unreachable — vừa assert ở trên");
  expect(typeof result.linkId).toBe("bigint");
  expect(result.userId.toString()).toBe(expectedUserId.toString());
  return result.linkId;
}

describe("ZaloLinkService.resolveByPhone — integration thật trên PostgreSQL", () => {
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
    // Dọn fixture — `suffix` giữ `zalo_user_id`/email không đụng GIỮA CÁC LƯỢT CHẠY của CHÍNH
    // file này (không bảo vệ cột `sdt`, xem docstring `randomPhone()`). Một lượt chạy LỖI GIỮA
    // CHỪNG (Ctrl-C, crash) vẫn để lại rác cho lượt sau nếu không dọn ở đây.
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
    const id = `zalo-${nextTag()}`;
    createdZaloUserIds.push(id);
    return id;
  }

  async function createStudent(sdt: string | null): Promise<bigint> {
    const tag = nextTag();
    const user = await prisma.nguoiDung.create({
      data: { email: `zalo-resolve-${tag}@example.invalid`, hoTen: "Zalo Resolve Test", sdt },
    });
    await prisma.userRole.create({ data: { userId: user.id, role: "student" } });
    createdUserIds.push(user.id);
    return user.id;
  }

  async function createNonStudent(sdt: string | null): Promise<bigint> {
    const tag = nextTag();
    const user = await prisma.nguoiDung.create({
      data: { email: `zalo-resolve-nonstudent-${tag}@example.invalid`, hoTen: "Not A Student", sdt },
    });
    await prisma.userRole.create({ data: { userId: user.id, role: "trainer" } });
    createdUserIds.push(user.id);
    return user.id;
  }

  async function findLinks(zaloUserId: string): Promise<ZaloLinkRow[]> {
    return prisma.$queryRaw<ZaloLinkRow[]>`
      SELECT id, user_id, zalo_user_id, linked_via, unlinked_at
      FROM he_thong.zalo_links WHERE zalo_user_id = ${zaloUserId}
    `;
  }

  async function findRequests(zaloUserId: string): Promise<ZaloLinkRequestRow[]> {
    return prisma.$queryRaw<ZaloLinkRequestRow[]>`
      SELECT id, zalo_user_id, sdt_khai, status
      FROM he_thong.zalo_link_requests WHERE zalo_user_id = ${zaloUserId}
    `;
  }

  async function findOutboxEventsFor(linkId: bigint): Promise<Array<{ payload_json: unknown; correlation_id: string | null }>> {
    return prisma.$queryRaw<Array<{ payload_json: unknown; correlation_id: string | null }>>`
      SELECT payload_json, correlation_id
      FROM he_thong.outbox_events
      WHERE event_type = 'zalo.link.created' AND aggregate_id = ${linkId}
      ORDER BY id ASC
    `;
  }

  it("khớp đúng một, chưa liên kết ⇒ ghép + đúng một outbox event khớp contract", async () => {
    const phone = randomPhone();
    const userId = await createStudent(phone);
    const zaloUserId = newZaloUserId();

    const result = await service.resolveByPhone(zaloUserId, phone, "Nguyễn Văn A", "cid-1");

    assertLinked(result, userId);
    const links = await findLinks(zaloUserId);
    expect(links).toHaveLength(1);
    expect(links[0]!.user_id.toString()).toBe(userId.toString());
    expect(links[0]!.linked_via).toBe("auto_phone");
    expect(links[0]!.unlinked_at).toBeNull();

    const events = await findOutboxEventsFor(links[0]!.id);
    expect(events).toHaveLength(1);
    expect(() =>
      zaloLinkCreatedEmitSchema.parse({
        eventType: "zalo.link.created",
        aggregateId: links[0]!.id,
        payload: events[0]!.payload_json,
        correlationId: events[0]!.correlation_id ?? undefined,
      }),
    ).not.toThrow();

    // Vòng đủ Task 2: link hủy trong payload trỏ ĐÚNG origin cấu hình và token ký được
    // `ZaloUnlinkTokenService` (cùng secret) xác minh lại đúng `link_id` vừa tạo.
    const payload = events[0]!.payload_json as { unlink_url: string };
    expect(payload.unlink_url.startsWith(`${FAKE_WEB_BASE_URL}/huy-lien-ket-zalo?t=`)).toBe(true);
    const token = decodeURIComponent(payload.unlink_url.split("?t=")[1]!);
    const verified = fakeUnlinkTokenService().verify(token);
    expect(verified?.linkId.toString()).toBe(links[0]!.id.toString());
  });

  /**
   * Counterexample §Nghiệm thu dòng 1, vế "khai dạng biến thể": ghép theo `sdt` thô (chỉ bỏ ký
   * tự không số, không quy `84…` về `0…`) sẽ khớp dạng thô nhưng TRƯỢT các biến thể `+84`/`84`
   * (mutation "bỏ nhánh quy `84…` về `0…`") — quét đủ dải mà cận Zod cho phép (memory
   * `do-mot-mau-thuan-loi-te-hon-khong-do`), không chỉ một dạng thuận lợi. SĐT LƯU trong DB ở
   * MỌI case này ĐỀU CHUẨN (canonical) — xem `it.each` kế tiếp cho vế NGƯỢC LẠI (SĐT lưu KHÔNG
   * chuẩn), vế đó mới phân biệt được mutation "repository so `nd.sdt` thô thay vì `nd.sdt_chuan`".
   */
  it.each([
    (n: string) => n,
    (n: string) => `+84${n.slice(1)}`,
    (n: string) => `84${n.slice(1)}`,
    (n: string) => `${n.slice(0, 4)} ${n.slice(4, 7)} ${n.slice(7)}`,
    (n: string) => `${n.slice(0, 4)}.${n.slice(4, 7)}.${n.slice(7)}`,
    (n: string) => `+84 ${n.slice(1, 4)}-${n.slice(4, 7)}-${n.slice(7)}`,
  ])("SĐT LƯU dạng chuẩn, khai dạng biến thể (case %#) vẫn khớp đúng một học viên", async (toVariant) => {
    const phone = randomPhone();
    const userId = await createStudent(phone);
    const zaloUserId = newZaloUserId();

    const result = await service.resolveByPhone(zaloUserId, toVariant(phone), "A");

    assertLinked(result, userId);
  });

  /**
   * Counterexample §Nghiệm thu dòng 1, vế "SĐT lưu": SĐT khai LUÔN dạng chuẩn ở `it.each` trên
   * nên KHÔNG phân biệt được mutation "repository so `nd.sdt` THÔ (cột gốc) với input đã chuẩn
   * hoá, thay vì so `nd.sdt_chuan` (cột sinh)" — trong `it.each` trên, `nd.sdt` TÌNH CỜ đã chuẩn
   * (lưu đúng dạng `createStudent` nhận vào), nên so thô vẫn trùng khớp input chuẩn một cách tình
   * cờ. Ở ĐÂY, `sdt` LƯU TRONG DB không chuẩn (`+84 xxx xxx xxx`/`xxxx.xxx.xxx`/`84xxxxxxxxx`)
   * còn SĐT KHAI lại là dạng chuẩn — mutation đó sẽ so `"+84 912 345 678"` (thô) với
   * `"0912345678"` (input đã chuẩn hoá) và KHÔNG BAO GIỜ khớp, rơi về `pending/no_match` thay vì
   * `linked`.
   */
  it.each([
    (n: string) => `+84 ${n.slice(1, 4)} ${n.slice(4, 7)} ${n.slice(7)}`,
    (n: string) => `${n.slice(0, 4)}.${n.slice(4, 7)}.${n.slice(7)}`,
    (n: string) => `84${n.slice(1)}`,
  ])("SĐT LƯU dạng biến thể (case %#), khai dạng CHUẨN vẫn khớp", async (toStoredVariant) => {
    const phone = randomPhone();
    const userId = await createStudent(toStoredVariant(phone));
    const zaloUserId = newZaloUserId();

    const result = await service.resolveByPhone(zaloUserId, phone, "A");

    assertLinked(result, userId);
  });

  it("SĐT không khớp ai ⇒ pending/no_match, KHÔNG ghi zalo_links", async () => {
    await createStudent(randomPhone());
    const zaloUserId = newZaloUserId();

    const result = await service.resolveByPhone(zaloUserId, randomPhone(), "A");

    expect(result).toMatchObject({ status: "pending", reason: "no_match" });
    expect(await findLinks(zaloUserId)).toHaveLength(0);
    const requests = await findRequests(zaloUserId);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.status).toBe("pending");
  });

  /**
   * Counterexample §Nghiệm thu dòng 2: một triển khai sai có thể ghép vào user đầu tiên tìm
   * được dù `sdt_chuan` là NULL (JOIN lỏng lẻo) — ở đây SĐT khai KHÔNG match bất kỳ ai có
   * `sdt_chuan` NULL, và không có gì được ghép.
   */
  it("SĐT khớp một user KHÔNG có vai student ⇒ pending/no_match (không tự ghép qua vai khác)", async () => {
    const phone = randomPhone();
    await createNonStudent(phone);
    const zaloUserId = newZaloUserId();

    const result = await service.resolveByPhone(zaloUserId, phone, "A");

    expect(result).toMatchObject({ status: "pending", reason: "no_match" });
    expect(await findLinks(zaloUserId)).toHaveLength(0);
  });

  it("học viên đã có Zalo khác đang hoạt động ⇒ pending/already_linked_other, tuần tự", async () => {
    const phone = randomPhone();
    const userId = await createStudent(phone);
    const firstZalo = newZaloUserId();
    const secondZalo = newZaloUserId();

    const first = await service.resolveByPhone(firstZalo, phone, "A");
    assertLinked(first, userId);

    const second = await service.resolveByPhone(secondZalo, phone, "B");
    expect(second).toMatchObject({ status: "pending", reason: "already_linked_other" });
    expect(await findLinks(secondZalo)).toHaveLength(0);
    // Đúng một liên kết hoạt động cho user này.
    const active = await prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT count(*)::bigint AS count FROM he_thong.zalo_links WHERE user_id = ${userId} AND unlinked_at IS NULL
    `;
    expect(Number(active[0]!.count)).toBe(1);
  });

  /**
   * Counterexample §Nghiệm thu dòng 4: SELECT-rồi-INSERT không có index `021` sẽ xanh tuần tự
   * nhưng ra HAI liên kết khi chạy đồng thời — test này phải luôn thấy đúng 1 dù song song.
   */
  it("hai resolveByPhone đồng thời từ hai Zalo cùng SĐT ⇒ đúng 1 liên kết hoạt động", async () => {
    const phone = randomPhone();
    const userId = await createStudent(phone);
    const zaloA = newZaloUserId();
    const zaloB = newZaloUserId();

    const [resultA, resultB] = await Promise.all([
      service.resolveByPhone(zaloA, phone, "A"),
      service.resolveByPhone(zaloB, phone, "B"),
    ]);

    const statuses = [resultA.status, resultB.status].sort();
    expect(statuses).toEqual(["linked", "pending"]);

    const active = await prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT count(*)::bigint AS count FROM he_thong.zalo_links WHERE user_id = ${userId} AND unlinked_at IS NULL
    `;
    expect(Number(active[0]!.count)).toBe(1);
  });

  it("zaloUserId đã có liên kết hoạt động ⇒ already_linked, gọi lại idempotent", async () => {
    const phone = randomPhone();
    const userId = await createStudent(phone);
    const zaloUserId = newZaloUserId();

    const first = await service.resolveByPhone(zaloUserId, phone, "A");
    assertLinked(first, userId);

    const second = await service.resolveByPhone(zaloUserId, phone, "A lại hỏi");

    expect(second).toEqual({ status: "already_linked" });
    expect(await findLinks(zaloUserId)).toHaveLength(1);
  });

  /**
   * §Nghiệm thu "Ghép luôn có email" nhánh "emit ném ⇒ không còn liên kết" — outbox thật, không
   * mock, nhưng `OutboxWriterService.emit` ném khi `aggregate_id` không đổi được sang BIGINT hợp
   * lệ là không khả thi; thay vào đó dựng một `OutboxWriterService` giả CHỈ để ném, xác nhận
   * transaction rollback xoá luôn `zalo_links` vừa insert.
   */
  it("emit outbox lỗi ⇒ rollback cả liên kết, không có ghép nào thiếu email", async () => {
    const phone = randomPhone();
    const userId = await createStudent(phone);
    const zaloUserId = newZaloUserId();
    const throwingOutbox = { emit: async () => { throw new Error("outbox lỗi giả lập"); } };
    const throwingService = new ZaloLinkService(
      prisma as never,
      repo,
      throwingOutbox as never,
      fakeUnlinkTokenService(),
      fakeWebBaseUrlConfigService(),
    );

    await expect(throwingService.resolveByPhone(zaloUserId, phone, "A")).rejects.toThrow(
      "outbox lỗi giả lập",
    );

    expect(await findLinks(zaloUserId)).toHaveLength(0);
    const active = await prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT count(*)::bigint AS count FROM he_thong.zalo_links WHERE user_id = ${userId} AND unlinked_at IS NULL
    `;
    expect(Number(active[0]!.count)).toBe(0);
  });

});
