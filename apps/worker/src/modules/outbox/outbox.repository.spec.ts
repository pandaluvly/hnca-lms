// Unit test (fake PoolClient/Pool, KHÔNG cần Postgres thật) — hành vi ĐỔI ở
// PLAN-worker-phase2.md §0.1/§0.5: `claim()` dùng registry keys thay vì
// `N8N_ELIGIBLE_EVENT_TYPES`; `recordEffectResult` KHÔNG còn ghi dedupe ledger
// ở nhánh ok=true (mỗi handler tự ghi dedupe riêng, xem `outbox.poller.ts`).

import assert from "node:assert/strict";
import { test } from "node:test";
import type { PoolClient } from "pg";
import { OUTBOX_HANDLER_REGISTRY } from "../../config/constants.js";
import type { OutboxClaimedItem } from "./outbox.types.js";
import * as outboxRepository from "./outbox.repository.js";

function fakeClient(rowCountByCall: number[]): { client: PoolClient; calls: { sql: string; params: unknown[] }[] } {
  const calls: { sql: string; params: unknown[] }[] = [];
  let i = 0;
  const client = {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      const rowCount = rowCountByCall[Math.min(i, rowCountByCall.length - 1)];
      i++;
      return { rowCount, rows: [] };
    },
  } as unknown as PoolClient;
  return { client, calls };
}

function makeItem(over: Partial<OutboxClaimedItem> = {}): OutboxClaimedItem {
  return {
    id: 1,
    attempts: 0,
    correlation_id: "corr-1",
    event_id: "11111111-1111-1111-1111-111111111111",
    event_type: "order.paid",
    aggregate_type: "order",
    aggregate_id: "42",
    payload_json: { foo: "bar" },
    schema_version: 1,
    occurred_at: new Date("2026-01-01T00:00:00.000Z"),
    max_attempts: 5,
    ...over,
  };
}

// --- claim() allowlist ------------------------------------------------------

test("claim(): allowlist $4 chứa TOÀN BỘ key của OUTBOX_HANDLER_REGISTRY, bao gồm submission.reviewed/escalation.answered (N6)", async () => {
  const { client, calls } = fakeClient([1]);
  // claim() dùng client.query trực tiếp, KHÔNG bọc — gọi thẳng.
  await outboxRepository.claim(client, 50, "lt-1", 60);

  const call = calls[0]!;
  const allowlist = call.params[3] as string[];
  assert.ok(allowlist.includes("submission.reviewed"), "submission.reviewed PHẢI có trong allowlist claim (N6)");
  assert.ok(allowlist.includes("escalation.answered"), "escalation.answered PHẢI có trong allowlist claim (N6)");
  assert.ok(allowlist.includes("order.paid"), "order.paid (n8n-only) vẫn phải còn trong allowlist — không được rơi mất");
  assert.deepEqual(allowlist.sort(), Object.keys(OUTBOX_HANDLER_REGISTRY).sort());
});

// --- insertConsumerProcessedEvent -------------------------------------------

test("insertConsumerProcessedEvent: rowCount=1 -> true (lần đầu); rowCount=0 -> false (đã tồn tại, ON CONFLICT)", async () => {
  const { client: clientA } = fakeClient([1]);
  assert.equal(await outboxRepository.insertConsumerProcessedEvent(clientA, "notification_fanout", "evt-1"), true);

  const { client: clientB } = fakeClient([0]);
  assert.equal(await outboxRepository.insertConsumerProcessedEvent(clientB, "notification_fanout", "evt-1"), false);
});

// --- recordEffectResult: KHÔNG còn ghi dedupe ở nhánh ok=true (regression Phase 1a -> Phase 2) ---

test("recordEffectResult ok=true: CHỈ 1 câu UPDATE (publish) — KHÔNG INSERT consumer_processed_events nữa", async () => {
  const { client, calls } = fakeClient([1]);
  const item = makeItem();

  await outboxRepository.recordEffectResult(item, client, "lt-1", { ok: true }, null);

  assert.equal(calls.length, 1, "chỉ đúng 1 câu lệnh SQL — settle published, không có dedupe INSERT nào ở đây nữa");
  assert.match(calls[0]!.sql, /UPDATE he_thong\.outbox_events/);
  assert.match(calls[0]!.sql, /status = 'published'/);
  assert.doesNotMatch(calls[0]!.sql, /consumer_processed_events/);
});

test("recordEffectResult ok=false, chưa dead-letter: dùng rawErrorMessage tham số thứ 5, KHÔNG đụng consumer_processed_events", async () => {
  const { client, calls } = fakeClient([1]);
  const item = makeItem({ id: 2 });
  const outcome = { attempts: 1, nextAttemptAt: new Date(), deadLetter: false, metadata: null };

  await outboxRepository.recordEffectResult(item, client, "lt-1", { ok: false, outcome }, "[n8n_dispatcher] lỗi giả");

  assert.equal(calls.length, 1);
  assert.doesNotMatch(calls[0]!.sql, /consumer_processed_events/);
  assert.equal(calls[0]!.params[6], "[n8n_dispatcher] lỗi giả");
});
