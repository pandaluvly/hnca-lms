// Unit test (fake PoolClient, KHÔNG cần Postgres thật) — PLAN-worker-phase2.md §3.4.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { PoolClient } from "pg";
import * as deliveryRepository from "./delivery.repository.js";
import type { DeliveryClaimedItem } from "./delivery.types.js";

function fakeClient(rowCountByCall: number[] = [1]): { client: PoolClient; calls: { sql: string; params: unknown[] }[] } {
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

function makeItem(over: Partial<DeliveryClaimedItem> = {}): DeliveryClaimedItem {
  return { id: 1, attempts: 0, correlation_id: null, notification_id: 42, channel: "web", max_attempts: 5, ...over };
}

test("claim(): SQL chỉ claim channel='web' (Phase 2, §0.10)", async () => {
  const { client, calls } = fakeClient([1]);
  await deliveryRepository.claim(client, 50, "lt-1", 60);
  assert.match(calls[0]!.sql, /channel = 'web'/);
});

test("assertFence(): SELECT ... FOR UPDATE, đúng ý nghĩa true/false", async () => {
  const calls: { sql: string; params: unknown[] }[] = [];
  const client = {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      return { rows: [{ status: "processing", lease_token: "lt-1" }] };
    },
  } as unknown as PoolClient;

  const ok = await deliveryRepository.assertFence(makeItem(), client, "lt-1");
  assert.equal(ok, true);
  assert.match(calls[0]!.sql, /FOR UPDATE/);
});

test("assertFence(): lease_token không khớp -> false", async () => {
  const client = {
    query: async () => ({ rows: [{ status: "processing", lease_token: "lt-KHAC" }] }),
  } as unknown as PoolClient;

  assert.equal(await deliveryRepository.assertFence(makeItem(), client, "lt-1"), false);
});

test("settleSuccess(): UPDATE status='sent', sent_at=now(), KHÔNG cần fence lease_token (đã khoá row từ assertFence)", async () => {
  const { client, calls } = fakeClient([1]);
  await deliveryRepository.settleSuccess(makeItem(), client);

  assert.match(calls[0]!.sql, /status = 'sent'/);
  assert.match(calls[0]!.sql, /sent_at = now\(\)/);
  assert.doesNotMatch(calls[0]!.sql, /lease_token = \$2/, "KHÔNG fence bằng WHERE lease_token=$2 — hàng đã bị khoá từ assertFence");
});

test("settleFailure(): dead_letter=true dùng metadata.last_error_message; dead_letter=false giữ nguyên error_message cũ", async () => {
  const { client, calls } = fakeClient([1]);
  const metadata = { failed_at: "x", attempts: 5, last_error_class: "Y", last_error_message: "msg", consumer_name: "notification_delivery", correlation_id: null };
  await deliveryRepository.settleFailure(makeItem(), client, { attempts: 5, nextAttemptAt: null, deadLetter: true, metadata });

  assert.match(calls[0]!.sql, /status = CASE WHEN \$3::boolean THEN 'dead_letter'/);
  assert.equal(calls[0]!.params[2], true);
  assert.equal(calls[0]!.params[4], JSON.stringify(metadata));
});

test("releaseLease(): tự fence WHERE lease_token=$2 (khác settleSuccess/settleFailure — chạy NGOÀI transaction gốc)", async () => {
  const { client, calls } = fakeClient([1]);
  await deliveryRepository.releaseLease(makeItem(), client, "lt-1");

  assert.match(calls[0]!.sql, /WHERE id = \$1 AND lease_token = \$2/);
  assert.equal(calls[0]!.params[1], "lt-1");
});
