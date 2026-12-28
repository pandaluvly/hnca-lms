// Producer-side outbox INSERT — PLAN-worker-phase2.md §2.1. `apps/worker` tự
// PHÁT event lần đầu ở Phase 2 (`notification.delivered`/`notification.failed`,
// đã có sẵn trong registry từ Phase 1a nhưng chưa ai emit thật). §5.3: CÙNG
// transaction với business write của caller — hàm này KHÔNG BAO GIỜ tự mở
// transaction riêng, nhận thẳng `tx` của caller.

import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";

export interface EmitOutboxEventInput {
  eventType: string;
  aggregateType: string;
  aggregateId: number | string;
  payload: unknown;
  correlationId?: string | null;
}

export async function emitOutboxEvent(tx: PoolClient, input: EmitOutboxEventInput): Promise<void> {
  await tx.query(
    `INSERT INTO he_thong.outbox_events (event_id, event_type, aggregate_type, aggregate_id, payload_json, correlation_id)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [randomUUID(), input.eventType, input.aggregateType, input.aggregateId, JSON.stringify(input.payload), input.correlationId ?? null],
  );
}
