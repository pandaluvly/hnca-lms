import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { PrismaClient } from "@prisma/client";
import { AssistantTurnsRepository } from "./assistant-turns.repository";
import { AssistantUsageRepository } from "./assistant-usage.repository";
import { AssistantService } from "./assistant.service";
import type { R2Client } from "../storage/r2.client";

const DATABASE_URL = process.env.DATABASE_URL;
const API_DATABASE_URL = process.env.TEST_HNCA_API_USER_URL;
if (!DATABASE_URL || !/\/[^/?]*test[^/?]*(?:\?|$)/i.test(DATABASE_URL)) {
  throw new Error("assistant-attachments.integration.spec.ts requires a DATABASE_URL for a test database.");
}
if (!API_DATABASE_URL || !/\/[^/?]*test[^/?]*(?:\?|$)/i.test(API_DATABASE_URL)) {
  throw new Error("assistant-attachments.integration.spec.ts requires TEST_HNCA_API_USER_URL for production-equivalent API writes.");
}

jest.setTimeout(30_000);

describe("Tệp đính kèm Bé Thông trên Postgres thật", () => {
  let client: Client;
  let prisma: PrismaClient;
  const userIds: string[] = [];
  const attachmentKeys: string[] = [];
  /** Kho R2 giả dùng chung cho mọi AssistantService trong file, như một bucket thật. */
  const r2Objects = new Map<string, Uint8Array>();

  /**
   * R2 giả có đủ ba hàm AssistantService dùng cho tệp đính kèm, đúng chữ ký của `R2Client`.
   * Tin nhắn sau trong cùng phiên đọc lại tệp của tin trước qua `getObject`, nên bản giả giữ byte đã `putObject`.
   */
  function storageService(spies: { putObject: jest.Mock; deleteAssistantAttachmentObjects: jest.Mock }): { service: AssistantService; apiPrisma: PrismaClient } {
    const r2: Pick<R2Client, "putObject" | "getObject" | "deleteAssistantAttachmentObjects"> = {
      putObject: async (key, bytes, contentType) => {
        await spies.putObject(key, bytes, contentType);
        r2Objects.set(key, bytes);
      },
      getObject: async (key) => {
        const bytes = r2Objects.get(key);
        if (!bytes) throw new Error(`R2 giả không có ${key}`);
        return bytes;
      },
      deleteAssistantAttachmentObjects: (keys) => spies.deleteAssistantAttachmentObjects(keys),
    };
    const apiPrisma = new PrismaClient({ datasources: { db: { url: API_DATABASE_URL } } });
    return {
      apiPrisma,
      service: new AssistantService(
        apiPrisma as never,
        new AssistantUsageRepository(apiPrisma as never),
        new AssistantTurnsRepository(apiPrisma as never),
        { isAvailable: () => true, generate: async () => ({ text: "đã đọc", steps: 1, inputTokens: 1, outputTokens: 1, outcome: "ok" as const }) },
        () => ({}),
        undefined,
        undefined,
        r2 as R2Client,
      ),
    };
  }

  async function createUser(): Promise<string> {
    const { rows } = await client.query<{ id: string }>(
      "INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Attachment Test') RETURNING id",
      [`assistant-attachment-${randomUUID()}@test.local`],
    );
    const id = rows[0]!.id;
    userIds.push(id);
    return id;
  }

  beforeEach(async () => {
    client = new Client({ connectionString: DATABASE_URL });
    await client.connect();
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
  });

  afterEach(async () => {
    await prisma.$disconnect();
    const ids = userIds.splice(0);
    await client.query("DELETE FROM he_thong.assistant_turns WHERE user_id = ANY($1::bigint[])", [ids]);
    await client.query("DELETE FROM he_thong.assistant_usage WHERE user_id = ANY($1::bigint[])", [ids]);
    if (attachmentKeys.length > 0) await client.query("DELETE FROM he_thong.tep_tro_ly_cho_xoa WHERE tep_key = ANY($1::text[])", [attachmentKeys.splice(0)]);
    await client.query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])", [ids]);
    await client.end();
  });

  it("từ chối metadata partial, nội dung rỗng không tệp, MIME lạ, và tệp trên lượt Bé Thông", async () => {
    const userId = await createUser();
    await expect(client.query(
      "INSERT INTO he_thong.assistant_turns (user_id, pham_vi, phien_id, vai, kenh, noi_dung, tep_key) VALUES ($1, 'rieng', $2, 'hoc_vien', 'web', 'x', 'tro-ly/a')",
      [userId, randomUUID()],
    )).rejects.toThrow();
    await expect(client.query(
      "INSERT INTO he_thong.assistant_turns (user_id, pham_vi, phien_id, vai, kenh, noi_dung) VALUES ($1, 'rieng', $2, 'hoc_vien', 'web', '')",
      [userId, randomUUID()],
    )).rejects.toThrow();
    await expect(client.query(
      "INSERT INTO he_thong.assistant_turns (user_id, pham_vi, phien_id, vai, kenh, noi_dung, tep_key, tep_mime, tep_ten) VALUES ($1, 'rieng', $2, 'hoc_vien', 'web', 'x', 'tro-ly/a', 'application/zip', 'a.zip')",
      [userId, randomUUID()],
    )).rejects.toThrow();
    await expect(client.query(
      "INSERT INTO he_thong.assistant_turns (user_id, pham_vi, phien_id, vai, kenh, noi_dung, tep_key, tep_mime, tep_ten) VALUES ($1, 'rieng', $2, 'be_thong', 'web', 'x', 'tro-ly/a', 'image/png', 'a.png')",
      [userId, randomUUID()],
    )).rejects.toThrow();
  });

  it("appendPair chỉ ghi tep_* vào lượt học viên và read trả lại metadata", async () => {
    const userId = BigInt(await createUser());
    const repo = new AssistantTurnsRepository(prisma as never);
    const now = new Date();
    await repo.appendPair(
      { phamVi: "rieng", userId },
      {
        askerUserId: userId,
        kenh: "web",
        question: "",
        reply: "đã đọc",
        attachment: { tepKey: `tro-ly/${userId}/x/a.png`, tepMime: "image/png", tepTen: "a.png" },
        now,
      },
    );

    const rows = await repo.findCurrentSessionTurns({ phamVi: "rieng", userId }, new Date(now.getTime() + 1));
    expect(rows).toEqual([
      { vai: "hoc_vien", noiDung: "", tepKey: `tro-ly/${userId}/x/a.png`, tepMime: "image/png", tepTen: "a.png" },
      { vai: "be_thong", noiDung: "đã đọc", tepKey: null, tepMime: null, tepTen: null },
    ]);
  });

  it.each([
    ["R2 delete succeeds", jest.fn(async (keys: readonly string[]) => [...keys]), 0],
    ["R2 delete fails and enqueues the key", jest.fn(async () => { throw new Error("R2 delete unavailable"); }), 1],
  ])("removes or queues an object when real Postgres append rejects after a successful put: %s", async (_name, deleteAssistantAttachmentObjects, queued) => {
    const userId = BigInt(await createUser());
    const r2 = {
      putObject: jest.fn(async (key: string) => { attachmentKeys.push(key); }),
      deleteAssistantAttachmentObjects,
    };
    const { service, apiPrisma } = storageService(r2);
    try {
      await expect(service.sendMessage(userId, "x".repeat(8001), "web", new Date(), undefined, undefined, undefined, {
        fileName: "anh.png",
        bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      })).rejects.toThrow();
      const key = attachmentKeys[0];
      expect(key).toMatch(new RegExp(`^tro-ly/${userId}/[0-9a-f-]+/[0-9a-f-]+\\.png$`));
      expect(deleteAssistantAttachmentObjects).toHaveBeenCalledWith([key]);
      const [turns, outbox] = await Promise.all([
        client.query("SELECT count(*)::int AS n FROM he_thong.assistant_turns WHERE user_id = $1", [userId.toString()]),
        client.query("SELECT tep_key FROM he_thong.tep_tro_ly_cho_xoa WHERE tep_key = $1", [key]),
      ]);
      expect(turns.rows[0]?.n).toBe(0);
      expect(outbox.rows).toHaveLength(queued);
    } finally {
      await apiPrisma.$disconnect();
    }
  });

  it("ghi outbox trước R2 và không giữ transaction trong lúc upload", async () => {
    const userId = BigInt(await createUser());
    let transactionDepth = 0;
    const r2 = {
      putObject: jest.fn(async (key: string) => {
        attachmentKeys.push(key);
        expect(transactionDepth).toBe(0);
        const { rows } = await client.query<{ tep_key: string }>(
          "SELECT tep_key FROM he_thong.tep_tro_ly_cho_xoa WHERE tep_key = $1",
          [key],
        );
        expect(rows).toEqual([{ tep_key: key }]);
      }),
      deleteAssistantAttachmentObjects: jest.fn(async (keys: readonly string[]) => [...keys]),
    };
    const { service, apiPrisma } = storageService(r2);
    const originalTransaction = apiPrisma.$transaction.bind(apiPrisma) as unknown as (arg: unknown, options?: unknown) => Promise<unknown>;
    jest.spyOn(apiPrisma, "$transaction").mockImplementation((async (arg: unknown, options?: unknown) => {
      if (typeof arg !== "function") return originalTransaction(arg, options);
      transactionDepth += 1;
      try {
        return await originalTransaction(arg, options);
      } finally {
        transactionDepth -= 1;
      }
    }) as never);
    try {
      await service.sendMessage(userId, "ảnh", "web", new Date(), undefined, undefined, undefined, {
        fileName: "anh.png",
        bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      });
      expect(r2.putObject).toHaveBeenCalledTimes(1);
    } finally {
      await apiPrisma.$disconnect();
    }
  });

  it("keeps the write-ahead outbox row when appendPair rolls back its turn insert", async () => {
    const userId = BigInt(await createUser());
    const repo = new AssistantTurnsRepository(prisma as never);
    const key = `tro-ly/${userId}/${randomUUID()}/${randomUUID()}.png`;
    attachmentKeys.push(key);
    await repo.enqueueAttachmentDeleteOutboxKey(key);

    await expect(repo.appendPair(
      { phamVi: "rieng", userId },
      {
        askerUserId: userId,
        kenh: "web",
        question: "x".repeat(8001),
        reply: "đã đọc",
        attachment: { tepKey: key, tepMime: "image/png", tepTen: "anh.png" },
        now: new Date(),
      },
    )).rejects.toThrow();

    const { rows } = await client.query<{ tep_key: string }>(
      "SELECT tep_key FROM he_thong.tep_tro_ly_cho_xoa WHERE tep_key = $1",
      [key],
    );
    expect(rows).toEqual([{ tep_key: key }]);
  });

  it("write-ahead outbox survives a process death after R2 put and before append", async () => {
    const userId = BigInt(await createUser());
    const repo = new AssistantTurnsRepository(prisma as never);
    const sessionId = await (repo as unknown as { resolveSessionId: (stream: { phamVi: "rieng"; userId: bigint }, now: Date) => Promise<string> })
      .resolveSessionId({ phamVi: "rieng", userId }, new Date());
    const key = `tro-ly/${userId}/${sessionId}/${randomUUID()}.png`;
    const r2 = { putObject: jest.fn(async (putKey: string) => { attachmentKeys.push(putKey); }) };
    await repo.enqueueAttachmentDeleteOutboxKey(key);
    await expect((async () => {
      await r2.putObject(key);
      throw new Error("simulated process death before appendPair");
    })()).rejects.toThrow("simulated process death before appendPair");
    expect(r2.putObject).toHaveBeenCalledWith(key);
    const { rows } = await client.query<{ tep_key: string }>(
      "SELECT tep_key FROM he_thong.tep_tro_ly_cho_xoa WHERE tep_key = $1",
      [key],
    );
    expect(rows).toEqual([{ tep_key: key }]);
  });

  it("uses the final locked session id in every R2 key for concurrent first attachment messages", async () => {
    const userId = BigInt(await createUser());
    const r2 = {
      putObject: jest.fn(async (key: string) => { attachmentKeys.push(key); }),
      deleteAssistantAttachmentObjects: jest.fn(async (keys: readonly string[]) => [...keys]),
    };
    const first = storageService(r2);
    const second = storageService(r2);
    const attachment = { fileName: "anh.png", bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) };
    try {
      await Promise.all([
        first.service.sendMessage(userId, "ảnh một", "web", new Date(), undefined, undefined, undefined, attachment),
        second.service.sendMessage(userId, "ảnh hai", "web", new Date(), undefined, undefined, undefined, attachment),
      ]);
      const { rows } = await client.query<{ phien_id: string; tep_key: string }>(
        "SELECT phien_id, tep_key FROM he_thong.assistant_turns WHERE user_id = $1 AND tep_key IS NOT NULL ORDER BY id",
        [userId.toString()],
      );
      expect(rows).toHaveLength(2);
      expect(rows.every((row) => row.tep_key.includes(`/${row.phien_id}/`))).toBe(true);
    } finally {
      await Promise.all([first.apiPrisma.$disconnect(), second.apiPrisma.$disconnect()]);
    }
  });

  it("tin sau trong cùng phiên đọc lại tệp của tin trước từ R2 rồi lưu tệp mới cùng phiên", async () => {
    const userId = BigInt(await createUser());
    const r2 = {
      putObject: jest.fn(async (key: string) => { attachmentKeys.push(key); }),
      deleteAssistantAttachmentObjects: jest.fn(async (keys: readonly string[]) => [...keys]),
    };
    const first = storageService(r2);
    const second = storageService(r2);
    const attachment = { fileName: "anh.png", bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) };
    try {
      await first.service.sendMessage(userId, "ảnh một", "web", new Date(), undefined, undefined, undefined, attachment);
      await second.service.sendMessage(userId, "ảnh hai", "web", new Date(), undefined, undefined, undefined, attachment);
      const { rows } = await client.query<{ phien_id: string; tep_key: string }>(
        "SELECT phien_id, tep_key FROM he_thong.assistant_turns WHERE user_id = $1 AND tep_key IS NOT NULL ORDER BY id",
        [userId.toString()],
      );
      expect(rows).toHaveLength(2);
      expect(rows[0]?.phien_id).toBe(rows[1]?.phien_id);
      expect(rows.every((row) => r2Objects.has(row.tep_key))).toBe(true);
    } finally {
      await Promise.all([first.apiPrisma.$disconnect(), second.apiPrisma.$disconnect()]);
    }
  });
});
