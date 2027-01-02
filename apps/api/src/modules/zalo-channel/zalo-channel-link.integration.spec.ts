import "reflect-metadata";
import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { loadChaosDb01Env } from "../../common/config/chaos-db-01-env";
import { PrismaService } from "../../common/database/prisma.service";
import { ZaloLinkService } from "../zalo-link/zalo-link.service";

const DATABASE_URL = process.env.DATABASE_URL;
const KEY = "zalo-link-by-phone-key-for-e2e-test-at-least-32";

function assertTestDatabase(databaseUrl: string): void {
  const database = /\/([^/?]+)(?:\?.*)?$/.exec(databaseUrl)?.[1];
  if (!database || database === "hnca" || !database.toLowerCase().includes("test")) {
    throw new Error("zalo-channel-link.integration.spec.ts requires DATABASE_URL for an explicitly named test database.");
  }
}

if (!DATABASE_URL) throw new Error("zalo-channel-link.integration.spec.ts requires DATABASE_URL for an explicitly named test database.");
assertTestDatabase(DATABASE_URL);

jest.mock("better-auth", () => ({
  betterAuth: jest.fn(() => ({
    api: {},
    handler: jest.fn(),
    $context: Promise.resolve({ authCookies: { sessionToken: { name: "hnca-link-test-session-token" } } }),
  })),
}));

jest.mock("@hnca/assistant", () => ({
  ...jest.requireActual("@hnca/assistant"),
  buildSystemPrompt: jest.fn().mockReturnValue("SYSTEM PROMPT (mocked for Jest)"),
  buildAssistantErrorCopy: jest.fn().mockReturnValue("mock: assistant error"),
  WEB_TOOL_DESCRIPTIONS: {},
  WEB_TOOL_NAMES: {},
}));

function randomPhone(): string {
  return `09${Math.floor(Math.random() * 1e8).toString().padStart(8, "0")}`;
}

describe("POST /v1/channels/zalo/link/by-phone through AppModule", () => {
  let app: INestApplication;
  let baseUrl: string;
  let prisma: PrismaService;
  let linkService: ZaloLinkService;
  let originalValues: Map<string, string | undefined>;
  const prefix = `zalo-link-phone-${randomUUID()}`;
  const userIds: bigint[] = [];
  const zaloUserIds: string[] = [];
  let seq = 0;

  beforeAll(async () => {
    const env = loadChaosDb01Env();
    originalValues = new Map([...Object.keys(env), "ZALO_BOT_SERVICE_SECRET"].map((key) => [key, process.env[key]]));
    Object.assign(process.env, { ...env, DATABASE_URL, ZALO_BOT_SERVICE_SECRET: KEY });

    const { AppModule } = await import("../../app.module.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix("v1", { exclude: ["health", "health/{*path}"] });
    await app.init();
    await app.listen(0);
    const address = app.getHttpServer().address();
    const port = typeof address === "object" && address ? address.port : address;
    baseUrl = `http://127.0.0.1:${port}`;
    prisma = app.get(PrismaService);
    linkService = app.get(ZaloLinkService);
  }, 60_000);

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    if (zaloUserIds.length > 0) {
      await prisma.$executeRaw`DELETE FROM he_thong.outbox_events WHERE event_type = 'zalo.link.created'
        AND aggregate_id IN (SELECT id FROM he_thong.zalo_links WHERE zalo_user_id = ANY(${zaloUserIds}))`;
      await prisma.$executeRaw`DELETE FROM he_thong.zalo_link_requests WHERE zalo_user_id = ANY(${zaloUserIds})`;
      await prisma.$executeRaw`DELETE FROM he_thong.zalo_links WHERE zalo_user_id = ANY(${zaloUserIds})`;
      await prisma.$executeRaw`DELETE FROM he_thong.zalo_link_phone_attempts WHERE zalo_user_id = ANY(${zaloUserIds})`;
    }
    if (userIds.length > 0) {
      await prisma.userRole.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.nguoiDung.deleteMany({ where: { id: { in: userIds } } });
    }
    await app.close();
    for (const [key, value] of originalValues) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  function newZaloUserId(): string {
    seq += 1;
    const id = `${prefix}-z${seq}`;
    zaloUserIds.push(id);
    return id;
  }

  async function createStudent(sdt: string, hoTen = "Link Phone Test", danhXung: "anh" | "chi" | null = null): Promise<bigint> {
    seq += 1;
    const user = await prisma.nguoiDung.create({
      data: { email: `${prefix}-u${seq}@example.invalid`, hoTen, danhXung, sdt, roles: { create: [{ role: "student" }] } },
    });
    userIds.push(user.id);
    return user.id;
  }

  function post(body: unknown, key: string | null = KEY): Promise<Response> {
    return fetch(`${baseUrl}/v1/channels/zalo/link/by-phone`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(key ? { "X-Service-Key": key } : {}) },
      body: JSON.stringify(body),
    });
  }

  async function attemptCount(zaloUserId: string): Promise<number> {
    const rows = await prisma.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM he_thong.zalo_link_phone_attempts WHERE zalo_user_id = ${zaloUserId}`;
    return rows[0]!.n;
  }

  async function outboxCountFor(zaloUserId: string): Promise<number> {
    const rows = await prisma.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM he_thong.outbox_events
      WHERE event_type = 'zalo.link.created'
        AND aggregate_id IN (SELECT id FROM he_thong.zalo_links WHERE zalo_user_id = ${zaloUserId})`;
    return rows[0]!.n;
  }

  async function allLinkCount(zaloUserId: string): Promise<number> {
    const rows = await prisma.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM he_thong.zalo_links WHERE zalo_user_id = ${zaloUserId}`;
    return rows[0]!.n;
  }

  async function linkRows(zaloUserId: string): Promise<Array<{ id: bigint; user_id: bigint }>> {
    return prisma.$queryRaw<Array<{ id: bigint; user_id: bigint }>>`
      SELECT id, user_id FROM he_thong.zalo_links WHERE zalo_user_id = ${zaloUserId} AND unlinked_at IS NULL`;
  }

  it("rejects a missing or wrong service key and any extra body field", async () => {
    const body = { zalo_user_id: newZaloUserId(), sdt: randomPhone(), zalo_display_name: "A" };
    expect((await post(body, null)).status).toBe(401);
    expect((await post(body, "wrong-key")).status).toBe(401);
    expect((await post({ ...body, user_id: "1" })).status).toBe(400);
    expect((await post({ zalo_user_id: body.zalo_user_id, sdt: body.sdt })).status).toBe(400);
  });

  it("links exactly one matching student, writing the link row and the outbox event", async () => {
    const sdt = randomPhone();
    const userId = await createStudent(sdt, "Trần Thị Lan", "chi");
    const zaloUserId = newZaloUserId();

    const response = await post({ zalo_user_id: zaloUserId, sdt: `${sdt.slice(0, 4)} ${sdt.slice(4)}`, zalo_display_name: "Khang" });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({ success: true, data: { result: "linked", cach_goi: "chị Lan" } });

    const links = await linkRows(zaloUserId);
    expect(links).toHaveLength(1);
    expect(links[0]!.user_id.toString()).toBe(userId.toString());
    const events = await prisma.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM he_thong.outbox_events
      WHERE event_type = 'zalo.link.created' AND aggregate_id = ${links[0]!.id}`;
    expect(events[0]!.n).toBe(1);
  });

  it("does not answer linked for a Zalo account that already has a link: a repeat call is ineligible and writes nothing", async () => {
    const sdt = randomPhone();
    await createStudent(sdt);
    const zaloUserId = newZaloUserId();
    await post({ zalo_user_id: zaloUserId, sdt, zalo_display_name: "Khang" });
    const again = await post({ zalo_user_id: zaloUserId, sdt, zalo_display_name: "Khang" });
    await expect(again.json()).resolves.toEqual({ success: true, data: { result: "ineligible" } });
    expect(await linkRows(zaloUserId)).toHaveLength(1);
    expect(await outboxCountFor(zaloUserId)).toBe(1);
  });

  describe("a Zalo account linked to a user the ask route rejects", () => {
    async function linkZaloTo(userId: bigint): Promise<string> {
      const zaloUserId = newZaloUserId();
      await prisma.$executeRaw`INSERT INTO he_thong.zalo_links (user_id, zalo_user_id, linked_via) VALUES (${userId}, ${zaloUserId}, 'staff')`;
      return zaloUserId;
    }

    async function expectIneligible(zaloUserId: string): Promise<void> {
      const askResponse = await fetch(`${baseUrl}/v1/channels/zalo/assistant/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Service-Key": KEY },
        body: JSON.stringify({ zalo_user_id: zaloUserId, message: "xin chao" }),
      });
      expect(askResponse.status).toBe(403);
      await expect(askResponse.json()).resolves.toMatchObject({ error: { code: "ZALO_NOT_LINKED" } });

      const outboxBefore = await outboxCountFor(zaloUserId);
      const linksBefore = await allLinkCount(zaloUserId);
      const bodies: string[] = [];
      for (const sdt of [randomPhone(), randomPhone()]) {
        const response = await post({ zalo_user_id: zaloUserId, sdt, zalo_display_name: "Khang" });
        expect(response.status).toBe(200);
        bodies.push(await response.text());
      }
      expect(bodies[0]).toBe(JSON.stringify({ success: true, data: { result: "ineligible" } }));
      expect(bodies[1]).toBe(bodies[0]);
      expect(await outboxCountFor(zaloUserId)).toBe(outboxBefore);
      expect(await allLinkCount(zaloUserId)).toBe(linksBefore);
    }

    it("inactive user ⇒ ask says ZALO_NOT_LINKED, by-phone says ineligible for any number, no outbox event, no new link row", async () => {
      const userId = await createStudent(randomPhone());
      await prisma.nguoiDung.update({ where: { id: userId }, data: { isActive: false } });
      await expectIneligible(await linkZaloTo(userId));
    });

    it("user without an eligible role ⇒ same ineligible result", async () => {
      const userId = await createStudent(randomPhone());
      await prisma.userRole.deleteMany({ where: { userId } });
      await expectIneligible(await linkZaloTo(userId));
    });

    it("the matching student's own number changes nothing: still ineligible, still no new link", async () => {
      const sdt = randomPhone();
      const otherStudent = await createStudent(sdt);
      const userId = await createStudent(randomPhone());
      await prisma.nguoiDung.update({ where: { id: userId }, data: { isActive: false } });
      const zaloUserId = await linkZaloTo(userId);
      const response = await post({ zalo_user_id: zaloUserId, sdt, zalo_display_name: "Khang" });
      await expect(response.json()).resolves.toEqual({ success: true, data: { result: "ineligible" } });
      expect(await linkRows(zaloUserId)).toHaveLength(1);
      const otherLinks = await prisma.$queryRaw<Array<{ n: number }>>`
        SELECT count(*)::int AS n FROM he_thong.zalo_links WHERE user_id = ${otherStudent}`;
      expect(otherLinks[0]!.n).toBe(0);
    });
  });

  it("returns byte-identical bodies for no match, several matches and a student already linked elsewhere", async () => {
    const takenPhone = randomPhone();
    const takenUser = await createStudent(takenPhone);
    await prisma.$executeRaw`INSERT INTO he_thong.zalo_links (user_id, zalo_user_id, linked_via) VALUES (${takenUser}, ${newZaloUserId()}, 'staff')`;

    const noMatch = await post({ zalo_user_id: newZaloUserId(), sdt: randomPhone(), zalo_display_name: "A" });
    const alreadyOther = await post({ zalo_user_id: newZaloUserId(), sdt: takenPhone, zalo_display_name: "A" });
    jest.spyOn(linkService, "resolveByPhone").mockResolvedValueOnce({ status: "pending", reason: "multiple_match", requestId: 1n });
    const multiple = await post({ zalo_user_id: newZaloUserId(), sdt: randomPhone(), zalo_display_name: "A" });

    const bodies = await Promise.all([noMatch, alreadyOther, multiple].map((r) => r.text()));
    expect(bodies[0]).toBe(JSON.stringify({ success: true, data: { result: "pending" } }));
    expect(bodies[1]).toBe(bodies[0]);
    expect(bodies[2]).toBe(bodies[0]);
    expect([noMatch.status, alreadyOther.status, multiple.status]).toEqual([200, 200, 200]);
  });

  it("makes no resolveByPhone call and no link on the 6th valid attempt in 24h, even for a matching SĐT", async () => {
    const sdt = randomPhone();
    await createStudent(sdt);
    const zaloUserId = newZaloUserId();
    for (let i = 0; i < 5; i += 1) {
      const response = await post({ zalo_user_id: zaloUserId, sdt: randomPhone(), zalo_display_name: "A" });
      await expect(response.json()).resolves.toEqual({ success: true, data: { result: "pending" } });
    }
    expect(await attemptCount(zaloUserId)).toBe(5);

    const resolve = jest.spyOn(linkService, "resolveByPhone");
    const sixth = await post({ zalo_user_id: zaloUserId, sdt, zalo_display_name: "A" });
    await expect(sixth.json()).resolves.toEqual({ success: true, data: { result: "pending" } });
    expect(resolve).not.toHaveBeenCalled();
    expect(await linkRows(zaloUserId)).toHaveLength(0);
    expect(await attemptCount(zaloUserId)).toBe(5);
  });

  it("does not count attempts older than 24 hours: a valid matching SĐT still links", async () => {
    const sdt = randomPhone();
    const userId = await createStudent(sdt);
    const zaloUserId = newZaloUserId();
    await prisma.$executeRaw`
      INSERT INTO he_thong.zalo_link_phone_attempts (zalo_user_id, attempted_at)
      SELECT ${zaloUserId}, now() - interval '25 hours' FROM generate_series(1, 5)`;
    expect(await attemptCount(zaloUserId)).toBe(5);

    const response = await post({ zalo_user_id: zaloUserId, sdt, zalo_display_name: "Khang" });
    await expect(response.json()).resolves.toEqual({ success: true, data: { result: "linked", cach_goi: "anh/chị Test" } });

    const links = await linkRows(zaloUserId);
    expect(links).toHaveLength(1);
    expect(links[0]!.user_id.toString()).toBe(userId.toString());
    expect(await attemptCount(zaloUserId)).toBe(6);
  });

  it("never exceeds 5 attempts under concurrent requests", async () => {
    const zaloUserId = newZaloUserId();
    const resolve = jest.spyOn(linkService, "resolveByPhone");
    const responses = await Promise.all(
      Array.from({ length: 8 }, () => post({ zalo_user_id: zaloUserId, sdt: randomPhone(), zalo_display_name: "A" })),
    );
    for (const response of responses) {
      await expect(response.json()).resolves.toEqual({ success: true, data: { result: "pending" } });
    }
    expect(await attemptCount(zaloUserId)).toBe(5);
    expect(resolve).toHaveBeenCalledTimes(5);
  });

  it("counts attempts per zalo_user_id, not globally", async () => {
    const other = newZaloUserId();
    const response = await post({ zalo_user_id: other, sdt: randomPhone(), zalo_display_name: "A" });
    expect(response.status).toBe(200);
    expect(await attemptCount(other)).toBe(1);
  });

  it("answers invalid_phone without recording an attempt or calling resolveByPhone", async () => {
    const zaloUserId = newZaloUserId();
    const resolve = jest.spyOn(linkService, "resolveByPhone");
    for (const sdt of ["abc", "123", "0901", "+84 12", "090123456789012"]) {
      const response = await post({ zalo_user_id: zaloUserId, sdt, zalo_display_name: "A" });
      await expect(response.json()).resolves.toEqual({ success: true, data: { result: "invalid_phone" } });
    }
    expect(resolve).not.toHaveBeenCalled();
    expect(await attemptCount(zaloUserId)).toBe(0);
  });

  it("normalises +84 numbers before matching", async () => {
    const sdt = randomPhone();
    await createStudent(sdt);
    const zaloUserId = newZaloUserId();
    const response = await post({ zalo_user_id: zaloUserId, sdt: `+84 ${sdt.slice(1, 4)}.${sdt.slice(4)}`, zalo_display_name: "A" });
    await expect(response.json()).resolves.toEqual({ success: true, data: { result: "linked", cach_goi: "anh/chị Test" } });
  });
});
