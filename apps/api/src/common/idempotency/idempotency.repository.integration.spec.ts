import { PrismaClient } from "@prisma/client";
import { IdempotencyRepository } from "./idempotency.repository";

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
    "idempotency.repository.integration.spec.ts requires DATABASE_URL; do not skip this integration test.",
  );
}
assertNotProductionDatabase(DATABASE_URL);

describe("IdempotencyRepository — reserve → verifyLock → verifyAndComplete trên PostgreSQL thật", () => {
  let prisma: PrismaClient;
  let repo: IdempotencyRepository;
  const route = `test/idempotency-integration/${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  beforeAll(() => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    repo = new IdempotencyRepository(prisma as never);
  });

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM he_thong.idempotency_records WHERE route = ${route}`;
    await prisma.$disconnect();
  });

  test("verifyAndComplete ghi completed; gửi lại cùng key ⇒ replay đúng response", async () => {
    const input = { serviceName: "bot" as const, route, idempotencyKey: "k-1", requestHash: "h-1" };
    const reserved = await repo.reserve(input);
    expect(reserved.kind).toBe("reserved");
    if (reserved.kind !== "reserved") return;

    const lock = { ...input, lockToken: reserved.lockToken, lockGeneration: reserved.lockGeneration };
    await prisma.$transaction(async (tx) => {
      await repo.verifyLock(tx as never, lock);
      await repo.verifyAndComplete(tx as never, { ...lock, responseStatus: 201, responseBody: { ok: 1 } });
    });

    const replay = await repo.reserve(input);
    expect(replay).toEqual({ kind: "replay", responseStatus: 201, responseBody: { ok: 1 } });
  });

  test("lock_token sai ⇒ không hoàn tất được (không ghi completed)", async () => {
    const input = { serviceName: "bot" as const, route, idempotencyKey: "k-2", requestHash: "h-2" };
    const reserved = await repo.reserve(input);
    if (reserved.kind !== "reserved") throw new Error("expected reserved");

    await expect(
      prisma.$transaction((tx) =>
        repo.verifyAndComplete(tx as never, {
          ...input,
          lockToken: "00000000-0000-4000-8000-000000000000",
          lockGeneration: reserved.lockGeneration,
          responseStatus: 201,
          responseBody: null,
        }),
      ),
    ).rejects.toBeDefined();

    const rows = await prisma.$queryRaw<Array<{ status: string }>>`
      SELECT status FROM he_thong.idempotency_records WHERE route = ${route} AND idempotency_key = 'k-2'`;
    expect(rows).toEqual([{ status: "processing" }]);
  });
});
