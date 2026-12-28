import { Injectable } from "@nestjs/common";
import { PrismaService } from "../database/prisma.service";
import type { PrismaTransactionClient } from "../database/base.repository";
import { HncaException } from "../exceptions/hnca.exception";
import type {
  IdempotencyCompletionInput,
  IdempotencyReservationInput,
  IdempotencyReservationResult,
} from "./idempotency.types";

interface InsertedRow {
  lock_token: string;
  lock_generation: bigint;
}

interface ExistingRow {
  status: "processing" | "completed";
  request_hash: string;
  lock_token: string;
  lock_generation: bigint;
  lease_expires_at: Date;
  response_status: number | null;
  response_body: unknown;
  is_expired: boolean;
}

/**
 * Atomic 2-Phase CAS Idempotency Engine — SPEC-api §9.2 (Phase 1) / §9.3
 * (Phase 2). Raw SQL bắt buộc: hành vi CAS (ON CONFLICT DO NOTHING, reclaim
 * có điều kiện, verify-then-complete trong cùng transaction) không diễn tả
 * an toàn được bằng Prisma ORM update/upsert thông thường.
 */
@Injectable()
export class IdempotencyRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Phase 1: Pre-Reservation Interceptor (§9.2). Chạy TRƯỚC transaction
   * nghiệp vụ, dùng connection thường (không cần tx) — mục đích là INSERT
   * "giữ chỗ" cực nhanh trước khi vào handler.
   */
  async reserve(
    input: IdempotencyReservationInput,
  ): Promise<IdempotencyReservationResult> {
    const inserted = await this.prisma.$queryRaw<InsertedRow[]>`
      INSERT INTO he_thong.idempotency_records
        (service_name, route, idempotency_key, request_hash, status,
         lock_generation, locked_at, lease_expires_at, retention_expires_at)
      VALUES
        (${input.serviceName}, ${input.route}, ${input.idempotencyKey}, ${input.requestHash},
         'processing', 1, now(), now() + interval '30 seconds', now() + interval '72 hours')
      ON CONFLICT (service_name, route, idempotency_key) DO NOTHING
      RETURNING lock_token, lock_generation
    `;

    if (inserted.length === 1) {
      return {
        kind: "reserved",
        lockToken: inserted[0].lock_token,
        lockGeneration: inserted[0].lock_generation,
      };
    }

    return this.handleConflict(input);
  }

  /**
   * Chỉ đọc: kết quả đã hoàn tất của đúng khoá + `request_hash`, không giữ chỗ, không khoá.
   * `null` khi chưa có bản ghi, đang xử lý, hoặc khác `request_hash`. Dùng để phát lại trước khi
   * caller làm việc chậm (gọi mạng) mà không giữ lease trong lúc đó.
   */
  async findCompleted(
    input: IdempotencyReservationInput,
  ): Promise<{ responseStatus: number; responseBody: unknown } | null> {
    const rows = await this.prisma.$queryRaw<Array<{ response_status: number | null; response_body: unknown }>>`
      SELECT response_status, response_body
      FROM he_thong.idempotency_records
      WHERE service_name = ${input.serviceName}
        AND route = ${input.route}
        AND idempotency_key = ${input.idempotencyKey}
        AND request_hash = ${input.requestHash}
        AND status = 'completed'
    `;
    const row = rows[0];
    return row ? { responseStatus: row.response_status ?? 500, responseBody: row.response_body } : null;
  }

  private async handleConflict(
    input: IdempotencyReservationInput,
  ): Promise<IdempotencyReservationResult> {
    const rows = await this.prisma.$queryRaw<ExistingRow[]>`
      SELECT status, request_hash, lock_token, lock_generation, lease_expires_at,
             response_status, response_body,
             (status = 'processing' AND lease_expires_at <= now()) AS is_expired
      FROM he_thong.idempotency_records
      WHERE service_name = ${input.serviceName}
        AND route = ${input.route}
        AND idempotency_key = ${input.idempotencyKey}
    `;

    // Row biến mất giữa INSERT conflict và SELECT là không thể xảy ra (PK
    // không bị xoá bởi bất kỳ luồng nào — bảng append/update-only theo status).
    const row = rows[0];
    if (!row) {
      return { kind: "concurrent" };
    }

    if (row.request_hash !== input.requestHash) {
      return { kind: "hash_mismatch" };
    }

    if (row.status === "completed") {
      return {
        kind: "replay",
        responseStatus: row.response_status ?? 500,
        responseBody: row.response_body,
      };
    }

    // status === 'processing'
    if (!row.is_expired) {
      return { kind: "concurrent" };
    }

    // Lease hết hạn -> CAS Reclaim (chỉ thành công nếu KHÔNG ai reclaim
    // trước ta trong race window — điều kiện WHERE lặp lại is_expired).
    const reclaimed = await this.prisma.$queryRaw<InsertedRow[]>`
      UPDATE he_thong.idempotency_records
      SET lock_token = gen_random_uuid(),
          lock_generation = lock_generation + 1,
          locked_at = now(),
          lease_expires_at = now() + interval '30 seconds'
      WHERE service_name = ${input.serviceName}
        AND route = ${input.route}
        AND idempotency_key = ${input.idempotencyKey}
        AND status = 'processing'
        AND lease_expires_at <= now()
      RETURNING lock_token, lock_generation
    `;

    if (reclaimed.length === 0) {
      // Ai đó đã reclaim/complete trước ta trong khoảng giữa SELECT và UPDATE —
      // an toàn nhất là báo client thử lại, không đoán trạng thái mới.
      return { kind: "concurrent" };
    }

    return {
      kind: "reserved",
      lockToken: reclaimed[0].lock_token,
      lockGeneration: reclaimed[0].lock_generation,
    };
  }

  /**
   * §7 Request Lifecycle, bước 1 của transaction 6-bước (branch A):
   * "SELECT idempotency row FOR UPDATE + fence verify" — chạy SỚM, TRƯỚC
   * domain invariant checks/business writes/outbox (bước 2-4), để fail-fast
   * nếu lock đã mất hiệu lực (khác lock_token/lock_generation, hết hạn,
   * hoặc request_hash trôi) mà KHÔNG lãng phí business writes trong
   * transaction (dù transaction rollback vẫn an toàn nếu bỏ qua bước này,
   * literal §7 vẫn tách 2 bước riêng — verify sớm rồi complete muộn, không
   * gộp làm một, xem `verifyAndComplete` cho bước 5).
   *
   * KHÔNG UPDATE gì — chỉ SELECT FOR UPDATE + validate, throw nếu invalid.
   * Gọi lại `SELECT FOR UPDATE` một lần nữa ở `verifyAndComplete` (bước 5)
   * là an toàn — lock trên cùng row do CHÍNH transaction này giữ là no-op
   * (Postgres không tự deadlock với chính nó), và việc verify lại ngay
   * trước COMMIT tránh tin tưởng mù quáng vào kết quả check đã cũ.
   */
  async verifyLock(
    tx: PrismaTransactionClient,
    input: Omit<IdempotencyCompletionInput, "responseStatus" | "responseBody">,
  ): Promise<void> {
    await this.assertLockValid(tx, input);
  }

  /**
   * Phase 2: In-Transaction Verification & Completion (§9.3, §7 bước 5:
   * "idempotency completion"). PHẢI được gọi bên trong transaction nghiệp
   * vụ của Application Service, SAU business writes + outbox write, ngay
   * trước COMMIT — `tx` bắt buộc truyền vào để đảm bảo cùng một
   * transaction. Tự verify lại lock (xem `assertLockValid`) trước khi
   * UPDATE — không giả định lock vẫn hợp lệ chỉ vì `verifyLock` (bước 1)
   * đã pass trước đó.
   */
  async verifyAndComplete(
    tx: PrismaTransactionClient,
    input: IdempotencyCompletionInput,
  ): Promise<void> {
    await this.assertLockValid(tx, input);

    const completed = await tx.$queryRaw<Array<{ service_name: string }>>`
      UPDATE he_thong.idempotency_records
      SET status = 'completed',
          response_status = ${input.responseStatus},
          response_body = ${JSON.stringify(input.responseBody ?? null)}::jsonb
      WHERE service_name = ${input.serviceName}
        AND route = ${input.route}
        AND idempotency_key = ${input.idempotencyKey}
        AND lock_token = ${input.lockToken}::uuid
        AND lock_generation = ${input.lockGeneration}
      RETURNING service_name
    `;

    if (completed.length !== 1) {
      throw new HncaException({
        code: "LEASE_LOST",
        message: "Idempotency completion UPDATE affected 0 rows (CAS lost).",
      });
    }
  }

  /** SELECT FOR UPDATE + validate (lock_token/lock_generation/hash khớp, chưa hết hạn, còn 'processing') — logic dùng chung cho `verifyLock` (bước 1) và `verifyAndComplete` (bước 5). */
  private async assertLockValid(
    tx: PrismaTransactionClient,
    input: Omit<IdempotencyCompletionInput, "responseStatus" | "responseBody">,
  ): Promise<void> {
    const rows = await tx.$queryRaw<
      Array<{
        status: string;
        lock_token: string;
        lock_generation: bigint;
        lease_expires_at: Date;
        request_hash: string;
        is_expired: boolean;
      }>
    >`
      SELECT status, lock_token, lock_generation, lease_expires_at, request_hash,
             (lease_expires_at <= now()) AS is_expired
      FROM he_thong.idempotency_records
      WHERE service_name = ${input.serviceName}
        AND route = ${input.route}
        AND idempotency_key = ${input.idempotencyKey}
      FOR UPDATE
    `;

    const row = rows[0];
    const valid =
      row !== undefined &&
      row.status === "processing" &&
      row.lock_token === input.lockToken &&
      row.lock_generation === input.lockGeneration &&
      !row.is_expired &&
      row.request_hash === input.requestHash;

    if (!valid) {
      throw new HncaException({
        code: "LEASE_LOST",
        message:
          "Idempotency lease no longer valid (expired, reclaimed, or hash drift).",
      });
    }
  }
}
