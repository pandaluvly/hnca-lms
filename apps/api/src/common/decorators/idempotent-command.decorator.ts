import { SetMetadata } from "@nestjs/common";
import type { IdempotencyServiceName } from "../idempotency/idempotency.types";

export const IDEMPOTENT_COMMAND_KEY = "hnca:idempotentCommand";

/**
 * Đánh dấu route thuộc "A. GENERIC IDEMPOTENT COMMAND" (§7 Request Lifecycle).
 * IdempotencyPreReservationInterceptor CHỈ chạy Phase 1 cho route có
 * decorator này — Protocol CAS (API-BOT-02..05), Webhook, và Read-only KHÔNG
 * được gắn decorator này (IDEMP-03/IDEMP-04, §19.2).
 */
export const IdempotentCommand = (serviceName: IdempotencyServiceName) =>
  SetMetadata(IDEMPOTENT_COMMAND_KEY, serviceName);
