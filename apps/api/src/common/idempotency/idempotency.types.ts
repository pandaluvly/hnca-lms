/** `idempotency_records.service_name` — SPEC-api §9.1b, phân biệt Bot / Web. */
export type IdempotencyServiceName = "bot" | "web" | "assistant";

export interface IdempotencyReservationInput {
  serviceName: IdempotencyServiceName;
  route: string;
  idempotencyKey: string;
  requestHash: string;
}

/**
 * Kết quả Phase 1 Pre-Reservation (§9.2) — discriminated union, ép caller
 * (interceptor) phải xử lý cả 4 nhánh, không thể bỏ sót nhánh nào.
 */
export type IdempotencyReservationResult =
  | {
      kind: "reserved";
      lockToken: string;
      lockGeneration: bigint;
    }
  | {
      kind: "replay";
      responseStatus: number;
      responseBody: unknown;
    }
  | { kind: "hash_mismatch" }
  | { kind: "concurrent" };

export interface IdempotencyCompletionInput {
  serviceName: IdempotencyServiceName;
  route: string;
  idempotencyKey: string;
  lockToken: string;
  lockGeneration: bigint;
  requestHash: string;
  responseStatus: number;
  responseBody: unknown;
}
