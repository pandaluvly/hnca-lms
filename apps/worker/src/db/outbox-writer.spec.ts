// Unit test (fake PoolClient, không cần Postgres thật).

import assert from "node:assert/strict";
import { test } from "node:test";
import type { PoolClient } from "pg";
import { emitOutboxEvent } from "./outbox-writer.js";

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

test("emitOutboxEvent: INSERT đúng bảng, payload serialize JSON, correlation_id mặc định null khi không truyền", async () => {
  const { tx, calls } = fakeTx();
  await emitOutboxEvent(tx, {
    eventType: "notification.delivered",
    aggregateType: "notification",
    aggregateId: 42,
    payload: { notification_id: 42, channel: "web" },
  });

  assert.equal(calls.length, 1);
  assert.match(calls[0]!.sql, /INSERT INTO he_thong\.outbox_events/);
  const params = calls[0]!.params;
  assert.equal(typeof params[0], "string"); // event_id UUID tự sinh
  assert.equal(params[1], "notification.delivered");
  assert.equal(params[2], "notification");
  assert.equal(params[3], 42);
  assert.equal(params[4], JSON.stringify({ notification_id: 42, channel: "web" }));
  assert.equal(params[5], null);
});

test("emitOutboxEvent: correlationId truyền vào thì dùng đúng giá trị đó", async () => {
  const { tx, calls } = fakeTx();
  await emitOutboxEvent(tx, {
    eventType: "notification.failed",
    aggregateType: "notification",
    aggregateId: "42",
    payload: {},
    correlationId: "corr-abc",
  });

  assert.equal(calls[0]!.params[5], "corr-abc");
});

test("emitOutboxEvent: mỗi lần gọi sinh event_id UUID khác nhau", async () => {
  const { tx, calls } = fakeTx();
  await emitOutboxEvent(tx, { eventType: "x", aggregateType: "y", aggregateId: 1, payload: {} });
  await emitOutboxEvent(tx, { eventType: "x", aggregateType: "y", aggregateId: 1, payload: {} });

  assert.notEqual(calls[0]!.params[0], calls[1]!.params[0]);
});
