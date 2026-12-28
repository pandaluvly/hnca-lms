// Unit test (mock repository/fetch, KHÔNG cần DB thật) — PLAN-worker-phase1a.md
// v2 §3, mở rộng cho dispatch đa-handler PLAN-worker-phase2.md §0.1/§3.2. Test
// qua đúng bề mặt `createOutboxPollerConfig` trả về — không mock module ES
// (namespace read-only), dùng fake `pool`/`tx` với `.query()`/`.connect()`
// giả lập, override `globalThis.fetch` tạm thời cho lớp gọi n8n.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Pool, PoolClient } from "pg";
import type { Logger } from "pino";
import { CONSUMER_NAME, RETRY_MATRIX } from "../../config/constants.js";
import type { Env } from "../../config/env.js";
import { createOutboxPollerConfig } from "./outbox.poller.js";
import type { OutboxClaimedItem } from "./outbox.types.js";

function makeEnv(over: Partial<Env> = {}): Env {
  return {
    DATABASE_URL: "postgres://user:pass@localhost:5432/hnca_test",
    DATABASE_POOL_MAX: 10,
    DATABASE_STATEMENT_TIMEOUT_MS: 30_000,
    REDIS_URL: "redis://localhost:6379",
    TELEGRAM_BOT_TOKEN: "fake-token",
    TELEGRAM_STAFF_CHAT_ID: 1,
    TELEGRAM_TRIAGE_THREAD_ID: 0,
    N8N_WEBHOOK_URL: "https://n8n.example.test/webhook/hnca",
    N8N_SHARED_SECRET: "a".repeat(32),
    N8N_TIMEOUT_MS: 3_000,
    R2_ACCOUNT_ID: "acct",
    R2_ACCESS_KEY_ID: "key",
    R2_SECRET_ACCESS_KEY: "secret",
    R2_BUCKET: "bucket",
    SOURCE_COMMIT: "testsha",
    WORKER_HEALTH_PORT: 3002,
    SHUTDOWN_GRACE_MS: 30_000,
    LOG_LEVEL: "info",
    NOTIFICATION_FANOUT_MIN_OCCURRED_AT: new Date("2020-01-01T00:00:00Z"),
    RELEASE_GRACE_HOURS: 24,
    SESSION_RELEASE_ENABLED: true,
    VIDEO_CAT_TU_MO: false,
    VIDEO_CAT_AI_MODEL: "gemini-3.6-flash",
    ZALO_BOT_CHAT_URL: "https://zalo.me/1000000000000000000",
    ...over,
  };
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

function fakeLogger(): { logger: Logger; errors: unknown[]; infos: unknown[] } {
  const errors: unknown[] = [];
  const infos: unknown[] = [];
  const logger = {
    error: (obj: unknown) => errors.push(obj),
    info: (obj: unknown) => infos.push(obj),
  } as unknown as Logger;
  return { logger, errors, infos };
}

interface RouteResult {
  rowCount?: number;
  rows?: unknown[];
}

/** Pool giả lập ĐẦY ĐỦ — hỗ trợ cả `.query()` (isAlreadyProcessed) lẫn `.connect()` (withTransaction). */
function fakePool(opts: {
  alreadyProcessed?: boolean;
  route?: (sql: string, params: unknown[]) => RouteResult | undefined;
}): { pool: Pool; calls: { sql: string; params: unknown[] }[] } {
  const calls: { sql: string; params: unknown[] }[] = [];
  const defaultResult: RouteResult = { rowCount: 1, rows: [] };

  const route = (sql: string, params: unknown[]): RouteResult => {
    calls.push({ sql, params });
    if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rowCount: 0, rows: [] };
    if (/already_processed/.test(sql)) return { rows: [{ already_processed: opts.alreadyProcessed ?? false }] };
    return opts.route?.(sql, params) ?? defaultResult;
  };

  const pool = {
    query: async (sql: string, params: unknown[] = []) => route(sql, params),
    connect: async () =>
      ({
        query: async (sql: string, params: unknown[] = []) => route(sql, params),
        release: () => {},
      }) as unknown as PoolClient,
  } as unknown as Pool;

  return { pool, calls };
}

function fakePoolAlreadyProcessed(value: boolean): { pool: Pool; calls: { sql: string; params: unknown[] }[] } {
  return fakePool({ alreadyProcessed: value });
}

function fakeTx(rowCount = 1): { tx: PoolClient; calls: { sql: string; params: unknown[] }[] } {
  const calls: { sql: string; params: unknown[] }[] = [];
  const tx = {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      return { rowCount, rows: [] };
    },
  } as unknown as PoolClient;
  return { tx, calls };
}

async function withFakeFetch<T>(impl: typeof fetch, fn: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

test("consumerName === POLLER_LABEL ('outbox') — KHÔNG còn CONSUMER_NAME.N8N_DISPATCHER (§0.1 D2, poller giờ đa-handler)", () => {
  const { logger } = fakeLogger();
  const { pool } = fakePoolAlreadyProcessed(false);
  const config = createOutboxPollerConfig(pool, makeEnv(), logger, () => {});
  assert.equal(config.consumerName, "outbox");
  assert.notEqual(config.consumerName, CONSUMER_NAME.N8N_DISPATCHER);
});

test("retryPolicyFor(item) trả maxAttempts=item.max_attempts (khác nhau theo item)", () => {
  const { logger } = fakeLogger();
  const { pool } = fakePoolAlreadyProcessed(false);
  const config = createOutboxPollerConfig(pool, makeEnv(), logger, () => {});

  const policyA = config.retryPolicyFor(makeItem({ max_attempts: 3 }));
  const policyB = config.retryPolicyFor(makeItem({ max_attempts: 5 }));

  assert.equal(policyA.maxAttempts, 3);
  assert.equal(policyB.maxAttempts, 5);
  assert.equal(policyA.baseMs, RETRY_MATRIX.outbox_dispatch.baseMs);
  assert.equal(policyA.maxMs, RETRY_MATRIX.outbox_dispatch.maxMs);
});

// --- single-handler (n8n_dispatcher) — event_type "order.paid" ------------

test("performExternalEffect (order.paid): đã có ledger n8n -> KHÔNG gọi dispatchToN8n", async () => {
  const { logger } = fakeLogger();
  const { pool } = fakePoolAlreadyProcessed(true);
  const config = createOutboxPollerConfig(pool, makeEnv(), logger, () => {});

  let fetchCallCount = 0;
  const fakeFetch = (async () => {
    fetchCallCount++;
    return new Response(null, { status: 200 });
  }) as typeof fetch;

  await withFakeFetch(fakeFetch, async () => {
    await assert.doesNotReject(config.performExternalEffect(makeItem(), { leaseToken: "lt-1" }));
  });

  assert.equal(fetchCallCount, 0, "dispatchToN8n KHÔNG được gọi khi ledger n8n đã tồn tại");
});

test("performExternalEffect (order.paid): chưa xử lý -> gọi dispatchToN8n đúng URL, ghi dedupe SAU khi thành công", async () => {
  const env = makeEnv({ N8N_WEBHOOK_URL: "https://n8n.example.test/webhook/duy-nhat" });
  const { logger } = fakeLogger();
  const { pool, calls } = fakePoolAlreadyProcessed(false);
  const config = createOutboxPollerConfig(pool, env, logger, () => {});

  let calledUrl = "";
  const fakeFetch = (async (url: string) => {
    calledUrl = url;
    return new Response(null, { status: 200 });
  }) as typeof fetch;

  await withFakeFetch(fakeFetch, async () => {
    await config.performExternalEffect(makeItem(), { leaseToken: "lt-1" });
  });

  assert.equal(calledUrl, "https://n8n.example.test/webhook/duy-nhat");
  const dedupeCall = calls.find((c) => c.sql.includes("consumer_processed_events"));
  assert.ok(dedupeCall, "dedupe INSERT phải được gọi sau khi dispatchToN8n thành công");
  assert.equal(dedupeCall!.params[0], CONSUMER_NAME.N8N_DISPATCHER);
});

test("performExternalEffect (order.paid): dispatchToN8n throw -> rethrow, lastErrorByItemId nhúng tên consumer thật", async () => {
  const { logger } = fakeLogger();
  const { pool } = fakePoolAlreadyProcessed(false);
  const config = createOutboxPollerConfig(pool, makeEnv(), logger, () => {});

  const fakeFetch = (async () => new Response("payload sai", { status: 400 })) as typeof fetch;

  await withFakeFetch(fakeFetch, async () => {
    await assert.rejects(config.performExternalEffect(makeItem(), { leaseToken: "lt-1" }), (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal((err as { status?: number }).status, 400);
      return true;
    });
  });

  const { tx, calls } = fakeTx();
  await config.recordEffectResult(makeItem(), tx, "lt-1", { ok: false, outcome: { attempts: 1, nextAttemptAt: new Date(), deadLetter: false, metadata: null } });
  const rawMessage = calls[0]!.params[6] as string;
  assert.match(rawMessage, /^\[n8n_dispatcher\] /, "N1 — message lỗi PHẢI nhúng tên consumer thật đã fail");
});

// --- multi-handler (n8n_dispatcher + notification_fanout) — event_type "session.rescheduled" ---

test("performExternalEffect (session.rescheduled): CẢ n8n_dispatcher LẪN notification_fanout đều chạy, mỗi bên tự ghi dedupe riêng", async () => {
  const { logger } = fakeLogger();
  const { pool, calls } = fakePool({
    alreadyProcessed: false,
    route: (sql) => {
      if (sql.includes("SELECT user_id FROM lop_hoc.enrollments")) return { rows: [{ user_id: 501 }] };
      if (sql.includes("notification_preferences")) return { rows: [] }; // fallback DEFAULT_NOTIFICATION_PREFERENCE
      if (sql.includes("to_char(now() AT TIME ZONE")) return { rows: [{ local_time: "12:00:00" }] };
      if (sql.startsWith("INSERT INTO he_thong.notifications")) return { rows: [{ id: 9001 }] };
      return undefined;
    },
  });
  const config = createOutboxPollerConfig(pool, makeEnv(), logger, () => {});

  let fetchCallCount = 0;
  const fakeFetch = (async () => {
    fetchCallCount++;
    return new Response(null, { status: 200 });
  }) as typeof fetch;

  const item = makeItem({ event_type: "session.rescheduled", payload_json: { cohort_session_id: 1, cohort_id: 77 } });

  await withFakeFetch(fakeFetch, async () => {
    await assert.doesNotReject(config.performExternalEffect(item, { leaseToken: "lt-1" }));
  });

  assert.equal(fetchCallCount, 1, "n8n_dispatcher PHẢI gọi dispatchToN8n đúng 1 lần");

  const dedupeCalls = calls.filter((c) => c.sql.includes("INSERT INTO he_thong.consumer_processed_events"));
  const consumerNames = dedupeCalls.map((c) => c.params[0]);
  assert.ok(consumerNames.includes(CONSUMER_NAME.N8N_DISPATCHER), "phải có dedupe cho n8n_dispatcher");
  assert.ok(consumerNames.includes(CONSUMER_NAME.NOTIFICATION_FANOUT), "phải có dedupe cho notification_fanout");

  const notificationInsert = calls.find((c) => c.sql.startsWith("INSERT INTO he_thong.notifications"));
  assert.ok(notificationInsert, "notification_fanout PHẢI tạo notifications row cho user resolve được");

  const deliveryInsert = calls.find((c) => c.sql.startsWith("INSERT INTO he_thong.notification_deliveries"));
  assert.ok(deliveryInsert, "web_enabled mặc định true -> PHẢI tạo delivery row");
});

test("performExternalEffect (session.rescheduled): notification_fanout dedupe rowCount=0 (race) -> KHÔNG chạy fan-out, n8n vẫn chạy bình thường", async () => {
  const { logger } = fakeLogger();

  // Cần route biết PARAMS để trả rowCount khác nhau theo consumer_name — viết
  // pool riêng cho test này thay vì dùng helper `fakePool()` (route ở đó chỉ
  // nhận `sql`, không đủ để phân biệt theo tham số $1).
  const calls: { sql: string; params: unknown[] }[] = [];
  const client = {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      if (sql === "BEGIN" || sql === "COMMIT") return { rowCount: 0, rows: [] };
      if (sql.includes("already_processed")) return { rows: [{ already_processed: false }] };
      if (sql.includes("INSERT INTO he_thong.consumer_processed_events")) {
        const consumerName = params[0];
        return { rowCount: consumerName === CONSUMER_NAME.NOTIFICATION_FANOUT ? 0 : 1, rows: [] };
      }
      return { rowCount: 1, rows: [] };
    },
    release: () => {},
  } as unknown as PoolClient;
  const raceyPool = { query: client.query, connect: async () => client } as unknown as Pool;

  const config = createOutboxPollerConfig(raceyPool, makeEnv(), logger, () => {});

  const fakeFetch = (async () => new Response(null, { status: 200 })) as typeof fetch;
  const item = makeItem({ event_type: "session.rescheduled", payload_json: { cohort_session_id: 1, cohort_id: 77 } });

  await withFakeFetch(fakeFetch, async () => {
    await assert.doesNotReject(config.performExternalEffect(item, { leaseToken: "lt-1" }));
  });

  const notificationInsert = calls.find((c) => c.sql.startsWith("INSERT INTO he_thong.notifications"));
  assert.equal(notificationInsert, undefined, "dedupe rowCount=0 -> notification_fanout KHÔNG được chạy tiếp (race, §0.1)");
});

test("onLoopError: gọi setPollerHealthy(false) và log lỗi có cấu trúc", () => {
  const { logger, errors } = fakeLogger();
  const { pool } = fakePoolAlreadyProcessed(false);
  let healthy = true;
  const config = createOutboxPollerConfig(pool, makeEnv(), logger, (ok) => {
    healthy = ok;
  });

  const boom = new Error("DB mất kết nối");
  config.onLoopError(boom);

  assert.equal(healthy, false);
  assert.equal(errors.length, 1);
});
