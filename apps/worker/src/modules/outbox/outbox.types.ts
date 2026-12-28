// Types cho Outbox Poller (Phase 1a, `n8n_dispatcher`) — PLAN-worker-phase1a.md
// v2 §2.3. `max_attempts` là field MỚI so với v1 (review round 1, blocker B2)
// — cột DB (migration 006), dùng làm nguồn `retryPolicyFor(item).maxAttempts`
// (§0.3), KHÔNG hard-code trong code worker.

import type { ClaimedItem } from "../../runtime/poller.js";

export interface OutboxClaimedItem extends ClaimedItem {
  event_id: string; // UUID — dùng cho dedupe key + n8n replay defense
  event_type: string;
  aggregate_type: string;
  aggregate_id: string | number; // BIGINT -> pg trả string, giữ nguyên không ép number (tránh mất độ chính xác > 2^53)
  payload_json: unknown;
  schema_version: number;
  occurred_at: Date;
  max_attempts: number; // cột DB — dùng làm SettleFailureOutcome maxAttempts (§0.3)
}

// §4.1 cross-core / §3.3 payload envelope — "data" = outbox_events.payload_json nguyên văn (§0.4).
export interface OutboxEnvelope {
  event_id: string;
  event_type: string;
  aggregate_type: string;
  aggregate_id: string | number;
  correlation_id: string | null;
  schema_version: number;
  occurred_at: string; // ISO8601 UTC
  data: unknown;
}
