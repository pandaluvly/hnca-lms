import type { PrismaClient } from "@prisma/client";

/**
 * Prisma transaction client type — cùng type Prisma cấp cho callback của
 * `prisma.$transaction(async (tx) => ...)`.
 */
export type PrismaTransactionClient = Omit<
  PrismaClient,
  "$connect" | "$disconnect" | "$on" | "$transaction" | "$use" | "$extends"
>;

/**
 * Mọi Repository method có ghi dữ liệu PHẢI nhận `tx?: PrismaTransactionClient`
 * optional cuối cùng, để Application Service có thể gộp nhiều repository
 * call vào cùng một transaction (business write + outbox write + idempotency
 * completion — xem SPEC-api §7, §9.3).
 *
 * Không tạo class base bắt buộc kế thừa ở đây (mỗi domain module tự định
 * nghĩa Repository theo entity của nó) — đây chỉ là type hợp đồng dùng chung.
 */
export interface RepositoryContext {
  tx?: PrismaTransactionClient;
}
