// Unit test (fake PoolClient, KHÔNG cần Postgres thật) — PLAN-worker-phase2.md §3.4.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { PoolClient } from "pg";
import type { Logger } from "pino";
import { createDeliveryPollerConfig } from "./delivery.poller.js";
import type { DeliveryClaimedItem } from "./delivery.types.js";

function fakeLogger(): { logger: Logger; errors: unknown[] } {
  const errors: unknown[] = [];
  const logger = { error: (obj: unknown) => errors.push(obj) } as unknown as Logger;
  return { logger, errors };
}

function fakeTx(): { tx: PoolClient; calls: { sql: string; params: unknown[] }[] } {
  const calls: { sql: string; params: unknown[] }[] = [];
  const tx = {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      return { rowCount: 1, rows: [] };
    },
  } as unknown as PoolClient;
  return { tx, calls };
}

function makeItem(over: Partial<DeliveryClaimedItem> = {}): DeliveryClaimedItem {
  return { id: 1, attempts: 0, correlation_id: null, notification_id: 42, channel: "web", max_attempts: 5, ...over };
}

test("consumerName === 'notification_delivery' (tên poller đã freeze §2.3, §0.10)", () => {
  const { logger } = fakeLogger();
  const config = createDeliveryPollerConfig(logger, () => {});
  assert.equal(config.consumerName, "notification_delivery");
});

test("dedupe() LUÔN true (bảng không dùng consumer_processed_events, §0.10)", async () => {
  const { logger } = fakeLogger();
  const config = createDeliveryPollerConfig(logger, () => {});
  assert.equal(await config.dedupe(makeItem(), {} as PoolClient), true);
});

test("settleSuccess: UPDATE settle + emitOutboxEvent('notification.delivered') CÙNG transaction", async () => {
  const { logger } = fakeLogger();
  const config = createDeliveryPollerConfig(logger, () => {});
  const { tx, calls } = fakeTx();

  await config.settleSuccess(makeItem(), tx);

  const settleCall = calls.find((c) => c.sql.includes("notification_deliveries") && c.sql.includes("status = 'sent'"));
  assert.ok(settleCall);
  const emitCall = calls.find((c) => c.sql.includes("outbox_events"));
  assert.ok(emitCall);
  assert.equal(emitCall!.params[1], "notification.delivered");
});

test("settleFailure: dead_letter=true -> emit 'notification.failed'; dead_letter=false -> KHÔNG emit gì", async () => {
  const { logger } = fakeLogger();
  const config = createDeliveryPollerConfig(logger, () => {});

  const { tx: txDead, calls: callsDead } = fakeTx();
  await config.settleFailure(makeItem(), txDead, { attempts: 5, nextAttemptAt: null, deadLetter: true, metadata: null });
  assert.ok(callsDead.find((c) => c.sql.includes("outbox_events") && c.params[1] === "notification.failed"));

  const { tx: txRetry, calls: callsRetry } = fakeTx();
  await config.settleFailure(makeItem(), txRetry, { attempts: 1, nextAttemptAt: new Date(), deadLetter: false, metadata: null });
  assert.equal(
    callsRetry.find((c) => c.sql.includes("outbox_events")),
    undefined,
    "chưa dead-letter -> KHÔNG emit notification.failed",
  );
});

test("onLoopError: setPollerHealthy(false) + log lỗi có cấu trúc", () => {
  const { logger, errors } = fakeLogger();
  let healthy = true;
  const config = createDeliveryPollerConfig(logger, (ok) => {
    healthy = ok;
  });

  config.onLoopError(new Error("DB mất kết nối"));

  assert.equal(healthy, false);
  assert.equal(errors.length, 1);
});
