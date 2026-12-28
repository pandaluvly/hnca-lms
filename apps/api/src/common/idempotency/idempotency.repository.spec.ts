import type { PrismaTransactionClient } from "../database/base.repository";
import type { PrismaService } from "../database/prisma.service";
import { HncaException } from "../exceptions/hnca.exception";
import { IdempotencyRepository } from "./idempotency.repository";
import type { IdempotencyReservationInput } from "./idempotency.types";

function makePrisma() {
  return { $queryRaw: jest.fn() } as unknown as PrismaService & {
    $queryRaw: jest.Mock;
  };
}

const baseInput: IdempotencyReservationInput = {
  serviceName: "bot",
  route: "/v1/bot/escalations/:id/messages",
  idempotencyKey: "idem-key-1",
  requestHash: "hash-abc",
};

/**
 * Gate: SPEC-api §19.2 IDEMP-01, IDEMP-02 (invariant "cùng transaction" —
 * enforced qua chữ ký hàm bắt buộc nhận `tx`), IDEMP-WEB-01.
 * Test viết TRƯỚC theo RESUME §5.1 (nhóm rủi ro cao: CAS Idempotency).
 */
describe("IdempotencyRepository.reserve (Phase 1)", () => {
  it("key mới -> INSERT thành công -> kind=reserved", async () => {
    const prisma = makePrisma();
    prisma.$queryRaw.mockResolvedValueOnce([
      { lock_token: "token-1", lock_generation: 1n },
    ]);
    const repo = new IdempotencyRepository(prisma);

    const result = await repo.reserve(baseInput);

    expect(result).toEqual({
      kind: "reserved",
      lockToken: "token-1",
      lockGeneration: 1n,
    });
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it("IDEMP-01: status=completed -> kind=replay, trả nguyên bản response_status/body", async () => {
    const prisma = makePrisma();
    prisma.$queryRaw
      .mockResolvedValueOnce([]) // INSERT conflict
      .mockResolvedValueOnce([
        {
          status: "completed",
          request_hash: baseInput.requestHash,
          lock_token: "token-x",
          lock_generation: 3n,
          lease_expires_at: new Date(),
          response_status: 201,
          response_body: { orderId: 42 },
          is_expired: false,
        },
      ]);
    const repo = new IdempotencyRepository(prisma);

    const result = await repo.reserve(baseInput);

    expect(result).toEqual({
      kind: "replay",
      responseStatus: 201,
      responseBody: { orderId: 42 },
    });
  });

  it("hash khác payload cũ -> kind=hash_mismatch", async () => {
    const prisma = makePrisma();
    prisma.$queryRaw
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          status: "processing",
          request_hash: "different-hash",
          lock_token: "token-x",
          lock_generation: 1n,
          lease_expires_at: new Date(),
          response_status: null,
          response_body: null,
          is_expired: false,
        },
      ]);
    const repo = new IdempotencyRepository(prisma);

    const result = await repo.reserve(baseInput);
    expect(result).toEqual({ kind: "hash_mismatch" });
  });

  it("processing chưa hết lease -> kind=concurrent", async () => {
    const prisma = makePrisma();
    prisma.$queryRaw
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          status: "processing",
          request_hash: baseInput.requestHash,
          lock_token: "token-x",
          lock_generation: 1n,
          lease_expires_at: new Date(),
          response_status: null,
          response_body: null,
          is_expired: false,
        },
      ]);
    const repo = new IdempotencyRepository(prisma);

    const result = await repo.reserve(baseInput);
    expect(result).toEqual({ kind: "concurrent" });
  });

  it("processing đã hết lease -> CAS reclaim thành công -> kind=reserved với lock mới", async () => {
    const prisma = makePrisma();
    prisma.$queryRaw
      .mockResolvedValueOnce([]) // INSERT conflict
      .mockResolvedValueOnce([
        {
          status: "processing",
          request_hash: baseInput.requestHash,
          lock_token: "old-token",
          lock_generation: 1n,
          lease_expires_at: new Date(0),
          response_status: null,
          response_body: null,
          is_expired: true,
        },
      ])
      .mockResolvedValueOnce([
        { lock_token: "new-token", lock_generation: 2n },
      ]);
    const repo = new IdempotencyRepository(prisma);

    const result = await repo.reserve(baseInput);
    expect(result).toEqual({
      kind: "reserved",
      lockToken: "new-token",
      lockGeneration: 2n,
    });
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(3);
  });

  it("reclaim thua race (ai đó reclaim trước) -> kind=concurrent, không đoán trạng thái mới", async () => {
    const prisma = makePrisma();
    prisma.$queryRaw
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          status: "processing",
          request_hash: baseInput.requestHash,
          lock_token: "old-token",
          lock_generation: 1n,
          lease_expires_at: new Date(0),
          response_status: null,
          response_body: null,
          is_expired: true,
        },
      ])
      .mockResolvedValueOnce([]); // UPDATE reclaim affected 0 rows
    const repo = new IdempotencyRepository(prisma);

    const result = await repo.reserve(baseInput);
    expect(result).toEqual({ kind: "concurrent" });
  });
});

describe("IdempotencyRepository.verifyLock (§7 bước 1 — verify sớm, trước business writes)", () => {
  const lockInput = {
    serviceName: "bot" as const,
    route: baseInput.route,
    idempotencyKey: baseInput.idempotencyKey,
    lockToken: "token-1",
    lockGeneration: 1n,
    requestHash: baseInput.requestHash,
  };

  function makeTx() {
    return { $queryRaw: jest.fn() } as unknown as PrismaTransactionClient & {
      $queryRaw: jest.Mock;
    };
  }

  it("fence hợp lệ -> resolve, CHỈ 1 SELECT (KHÔNG UPDATE completed)", async () => {
    const prisma = makePrisma();
    const tx = makeTx();
    tx.$queryRaw.mockResolvedValueOnce([
      {
        status: "processing",
        lock_token: "token-1",
        lock_generation: 1n,
        lease_expires_at: new Date(Date.now() + 10_000),
        request_hash: baseInput.requestHash,
        is_expired: false,
      },
    ]);
    const repo = new IdempotencyRepository(prisma);

    await expect(repo.verifyLock(tx, lockInput)).resolves.toBeUndefined();

    // Bug thật phát hiện qua review_diff B12 lượt 4: verify phải chạy
    // SỚM (bước 1, §7), tách biệt khỏi completion (bước 5) — verifyLock
    // KHÔNG được đụng tới status='completed'/response_body.
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it("lock_generation không khớp -> throw LEASE_LOST", async () => {
    const prisma = makePrisma();
    const tx = makeTx();
    tx.$queryRaw.mockResolvedValueOnce([
      {
        status: "processing",
        lock_token: "token-1",
        lock_generation: 2n,
        lease_expires_at: new Date(Date.now() + 10_000),
        request_hash: baseInput.requestHash,
        is_expired: false,
      },
    ]);
    const repo = new IdempotencyRepository(prisma);

    await expect(
      repo.verifyLock(tx, lockInput),
    ).rejects.toMatchObject({ code: "LEASE_LOST" } as Partial<HncaException>);
  });
});

describe("IdempotencyRepository.verifyAndComplete (Phase 2)", () => {
  const completionInput = {
    serviceName: "bot" as const,
    route: baseInput.route,
    idempotencyKey: baseInput.idempotencyKey,
    lockToken: "token-1",
    lockGeneration: 1n,
    requestHash: baseInput.requestHash,
    responseStatus: 201,
    responseBody: { ok: true },
  };

  function makeTx() {
    return { $queryRaw: jest.fn() } as unknown as PrismaTransactionClient & {
      $queryRaw: jest.Mock;
    };
  }

  it("IDEMP-02: fence hợp lệ -> UPDATE completed trong CÙNG tx được truyền vào", async () => {
    const prisma = makePrisma();
    const tx = makeTx();
    tx.$queryRaw
      .mockResolvedValueOnce([
        {
          status: "processing",
          lock_token: "token-1",
          lock_generation: 1n,
          lease_expires_at: new Date(Date.now() + 10_000),
          request_hash: baseInput.requestHash,
          is_expired: false,
        },
      ])
      .mockResolvedValueOnce([{ service_name: "bot" }]);
    const repo = new IdempotencyRepository(prisma);

    await expect(
      repo.verifyAndComplete(tx, completionInput),
    ).resolves.toBeUndefined();

    // Dùng đúng tx được truyền vào, KHÔNG dùng prisma (connection ngoài tx).
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it("lock_token không khớp -> throw LEASE_LOST", async () => {
    const prisma = makePrisma();
    const tx = makeTx();
    tx.$queryRaw.mockResolvedValueOnce([
      {
        status: "processing",
        lock_token: "different-token",
        lock_generation: 1n,
        lease_expires_at: new Date(Date.now() + 10_000),
        request_hash: baseInput.requestHash,
        is_expired: false,
      },
    ]);
    const repo = new IdempotencyRepository(prisma);

    await expect(
      repo.verifyAndComplete(tx, completionInput),
    ).rejects.toMatchObject({ code: "LEASE_LOST" } as Partial<HncaException>);
  });

  it("lease đã hết hạn tại thời điểm complete -> throw LEASE_LOST", async () => {
    const prisma = makePrisma();
    const tx = makeTx();
    tx.$queryRaw.mockResolvedValueOnce([
      {
        status: "processing",
        lock_token: "token-1",
        lock_generation: 1n,
        lease_expires_at: new Date(Date.now() - 1),
        request_hash: baseInput.requestHash,
        is_expired: true,
      },
    ]);
    const repo = new IdempotencyRepository(prisma);

    await expect(
      repo.verifyAndComplete(tx, completionInput),
    ).rejects.toMatchObject({ code: "LEASE_LOST" } as Partial<HncaException>);
  });

  it("UPDATE completion affected 0 rows (CAS thua) -> throw LEASE_LOST", async () => {
    const prisma = makePrisma();
    const tx = makeTx();
    tx.$queryRaw
      .mockResolvedValueOnce([
        {
          status: "processing",
          lock_token: "token-1",
          lock_generation: 1n,
          lease_expires_at: new Date(Date.now() + 10_000),
          request_hash: baseInput.requestHash,
          is_expired: false,
        },
      ])
      .mockResolvedValueOnce([]); // UPDATE affected 0 rows
    const repo = new IdempotencyRepository(prisma);

    await expect(
      repo.verifyAndComplete(tx, completionInput),
    ).rejects.toMatchObject({ code: "LEASE_LOST" } as Partial<HncaException>);
  });
});
