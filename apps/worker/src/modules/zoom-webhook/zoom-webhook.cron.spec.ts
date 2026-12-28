import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import type { Pool, PoolClient } from "pg";
import type { Logger } from "pino";
import { ZOOM_WEBHOOK_JOB } from "../../config/constants.js";
import type { KumaPush } from "../assistant/assistant-history-purge.cron.js";
import { startZoomWebhook, startZoomWebhookCron, zoomErrorCode } from "./zoom-webhook.cron.js";
import { ZoomIncompleteEventError, ZoomPayloadError } from "./zoom-webhook.processor.js";

test("zoomErrorCode: payload sai ⇒ bad_payload, lỗi Postgres ⇒ pg_<SQLSTATE>, còn lại ⇒ apply_failed", () => {
  assert.equal(zoomErrorCode(new ZoomPayloadError()), "bad_payload");
  assert.equal(zoomErrorCode(new ZoomIncompleteEventError()), "invalid_payload");
  assert.equal(zoomErrorCode(Object.assign(new Error("permission denied for table x"), { code: "42501" })), "pg_42501");
  assert.equal(zoomErrorCode(Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" })), "apply_failed");
  assert.equal(zoomErrorCode(new Error("secret chữ tự do của Zoom")), "apply_failed");
  assert.equal(zoomErrorCode(undefined), "apply_failed");
});

test("zoomErrorCode: mọi mã trả về khớp CHECK last_error_code của migration 058", () => {
  const check = /^[A-Za-z0-9_.:-]{1,64}$/;
  for (const error of [new ZoomPayloadError(), new ZoomIncompleteEventError(), Object.assign(new Error("x"), { code: "23514" }), new Error("x"), null]) {
    assert.match(zoomErrorCode(error), check);
  }
});

// ── Wiring của cron: lock, nhịp Kuma, nhịp dọn. Điều kiện áp từng loại event canh bằng DB thật ở
// `zoom-webhook.repository.integration.spec.ts`; ở đây canh thứ DB không canh được.


const JOB = ZOOM_WEBHOOK_JOB;
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  mock.timers.reset();
});

interface FakeOptions {
  lockGranted?: boolean;
  failing?: number;
  stuck?: number;
  purged?: number;
  fail?: boolean;
}

function makeFakePool(opts: FakeOptions): { pool: Pool; sqls: string[] } {
  const sqls: string[] = [];
  const client = {
    query: async (sql: string) => {
      sqls.push(sql);
      if (sql.includes("pg_try_advisory_lock")) return { rows: [{ locked: opts.lockGranted ?? true }] };
      if (sql.includes("pg_advisory_unlock")) return { rows: [] };
      if (sql.includes("processed_at IS NULL\n        AND process_attempts <")) {
        if (opts.fail) throw new Error("boom SECRET-PAYLOAD-TEXT");
        return { rows: [] };
      }
      if (sql.includes("DELETE FROM lop_hoc.zoom_webhook_events")) return { rows: [], rowCount: opts.purged ?? 0 };
      if (sql.includes("AS failing")) return { rows: [{ failing: String(opts.failing ?? 0), stuck: String(opts.stuck ?? 0) }] };
      return { rows: [] };
    },
    release: () => {},
  } as unknown as PoolClient;
  return { pool: { connect: async () => client } as unknown as Pool, sqls };
}

function makeLogger(sink: { warn?: unknown[]; error?: unknown[] } = {}): Logger {
  const collect = (bucket?: unknown[]) => (...args: unknown[]) => void bucket?.push(args);
  return { debug: () => {}, info: () => {}, warn: collect(sink.warn), error: collect(sink.error) } as unknown as Logger;
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

function recordingPush(): { push: KumaPush; pushes: Array<[string, string]> } {
  const pushes: Array<[string, string]> = [];
  return { pushes, push: async (status, msg) => void pushes.push([status, msg]) };
}

const isPurge = (sql: string) => sql.includes("DELETE FROM lop_hoc.zoom_webhook_events");

test("nhịp sạch ⇒ Kuma up kèm các số; chạy dưới advisory lock của job", async () => {
  const { pool, sqls } = makeFakePool({ purged: 0 });
  const { push, pushes } = recordingPush();
  const handle = startZoomWebhookCron(JOB, pool, makeLogger(), push);
  try {
    await flush();
    assert.deepEqual(pushes, [["up", "processed=0 failed=0 failing=0 stuck=0 purged=0"]]);
    assert.ok(sqls.some((sql) => sql.includes("pg_try_advisory_lock")));
  } finally {
    handle.stop();
  }
});

test("còn event đang lỗi hoặc đã hết số lần thử ⇒ Kuma down kèm số, dù nhịp này không ném", async () => {
  const { pool } = makeFakePool({ failing: 2, stuck: 1 });
  const { push, pushes } = recordingPush();
  const handle = startZoomWebhookCron(JOB, pool, makeLogger(), push);
  try {
    await flush();
    assert.deepEqual(pushes, [["down", "processed=0 failed=0 failing=2 stuck=1 purged=0"]]);
    assert.equal(handle.consecutiveFailures(), 0);
  } finally {
    handle.stop();
  }
});

test("nhịp ném lỗi ⇒ Kuma down với msg cố định, không lộ chữ lỗi; nhịp sau vẫn chạy", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  const { pool, sqls } = makeFakePool({ fail: true });
  const { push, pushes } = recordingPush();
  const error: unknown[] = [];
  const handle = startZoomWebhookCron(JOB, pool, makeLogger({ error }), push);
  try {
    await flush();
    assert.deepEqual(pushes, [["down", "zoom_webhook_failed"]]);
    assert.equal(handle.consecutiveFailures(), 1);
    const locksBefore = sqls.filter((sql) => sql.includes("pg_try_advisory_lock")).length;
    mock.timers.tick(JOB.intervalMs);
    await flush();
    assert.ok(sqls.filter((sql) => sql.includes("pg_try_advisory_lock")).length > locksBefore);
    assert.equal(handle.consecutiveFailures(), 2);
    assert.ok(!JSON.stringify(pushes).includes("SECRET-PAYLOAD-TEXT"));
  } finally {
    handle.stop();
  }
});

test("lỡ nhịp vì advisory lock ⇒ không xử lý, không đẩy Kuma, không đổi chuỗi lỗi", async () => {
  const { pool, sqls } = makeFakePool({ lockGranted: false });
  const { push, pushes } = recordingPush();
  const handle = startZoomWebhookCron(JOB, pool, makeLogger(), push);
  try {
    await flush();
    assert.deepEqual(pushes, []);
    assert.equal(sqls.filter(isPurge).length, 0);
    assert.equal(handle.consecutiveFailures(), 0);
  } finally {
    handle.stop();
  }
});

test("stop() đến khi nhịp còn chờ kết nối ⇒ giữ được lock rồi vẫn không xử lý, không dọn, không đẩy Kuma; đối chứng không stop ⇒ có chạy", async () => {
  const isDueSelect = (sql: string) => sql.includes("processed_at IS NULL\n        AND process_attempts <");
  const gated = (inner: Pool) => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const pool = { connect: async () => (await gate, inner.connect()) } as unknown as Pool;
    return { pool, release: open };
  };

  // Đối chứng: không stop ⇒ nhịp bị giữ lại rồi thả ra chắc chắn xử lý, dọn và đẩy Kuma.
  const control = makeFakePool({ purged: 0 });
  const controlGate = gated(control.pool);
  const controlPush = recordingPush();
  const controlHandle = startZoomWebhookCron(JOB, controlGate.pool, makeLogger(), controlPush.push);
  try {
    await flush();
    assert.deepEqual(control.sqls, [], "nhịp đang bị giữ ở connect() thì chưa chạm DB");
    controlGate.release();
    await flush();
    assert.ok(control.sqls.some(isDueSelect), "đối chứng: nhịp không bị stop phải xử lý event");
    assert.equal(control.sqls.filter(isPurge).length, 1, "đối chứng: nhịp không bị stop phải dọn");
    assert.deepEqual(controlPush.pushes, [["up", "processed=0 failed=0 failing=0 stuck=0 purged=0"]]);
  } finally {
    controlHandle.stop();
  }

  // Ca chính: stop() trong lúc nhịp còn chờ kết nối, rồi mới thả.
  const held = makeFakePool({ purged: 0 });
  const heldGate = gated(held.pool);
  const heldPush = recordingPush();
  const heldHandle = startZoomWebhookCron(JOB, heldGate.pool, makeLogger(), heldPush.push);
  heldHandle.stop();
  heldGate.release();
  await flush();
  assert.equal(held.sqls.filter((sql) => sql.includes("pg_try_advisory_lock")).length, 1, "nhịp phải thật sự lấy lock");
  assert.equal(held.sqls.filter(isDueSelect).length, 0, "đã stop ⇒ không xử lý event");
  assert.equal(held.sqls.filter(isPurge).length, 0, "đã stop ⇒ không dọn");
  assert.ok(!held.sqls.some((sql) => sql.includes("AS failing")), "đã stop ⇒ không đếm event lỗi");
  assert.ok(held.sqls.some((sql) => sql.includes("pg_advisory_unlock")), "đã stop vẫn phải nhả lock");
  assert.deepEqual(heldPush.pushes, [], "đã stop ⇒ không đẩy Kuma");
  assert.equal(heldHandle.consecutiveFailures(), 0);
});

test("dọn event quá hạn chạy ở nhịp đầu rồi chỉ mỗi purgeEveryMs một lần", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  let nowMs = 1_000_000;
  const { pool, sqls } = makeFakePool({ purged: 0 });
  const handle = startZoomWebhookCron(JOB, pool, makeLogger(), undefined, () => nowMs);
  try {
    await flush();
    assert.equal(sqls.filter(isPurge).length, 1, "nhịp đầu dọn");

    nowMs += JOB.purgeEveryMs - 1;
    mock.timers.tick(JOB.intervalMs);
    await flush();
    assert.equal(sqls.filter(isPurge).length, 1, "chưa tới giờ dọn");

    nowMs += 1;
    mock.timers.tick(JOB.intervalMs);
    await flush();
    assert.equal(sqls.filter(isPurge).length, 2, "đủ purgeEveryMs thì dọn lại");
  } finally {
    handle.stop();
  }
});

test("hằng số job: nhịp 20 giây, thử lại 8 lần, giữ event 90 ngày, dọn mỗi giờ", () => {
  assert.equal(JOB.intervalMs, 20_000);
  assert.equal(JOB.retry.maxAttempts, 8);
  assert.equal(JOB.retentionDays, 90);
  assert.equal(JOB.purgeEveryMs, 60 * 60_000);
});

test("startZoomWebhook: env có URL ⇒ đẩy đúng URL Kuma kèm CF Access", async () => {
  const seen: Array<{ url: URL; headers: Record<string, string> }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({ url: new URL(String(input)), headers: (init?.headers ?? {}) as Record<string, string> });
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  const env = {
    KUMA_ZOOM_WEBHOOK_PUSH_URL: "https://status.example.test/api/push/ZOOM?status=up&msg=OK&ping=",
    CF_ACCESS_CLIENT_ID: "cf-id",
    CF_ACCESS_CLIENT_SECRET: "cf-secret",
  };

  const handle = startZoomWebhook(env, JOB, makeFakePool({}).pool, makeLogger());
  await flush();
  handle.stop();

  assert.deepEqual(
    seen.map((s) => [s.url.pathname, s.url.searchParams.get("status")]),
    [["/api/push/ZOOM", "up"]],
  );
  assert.deepEqual(seen[0]?.headers, { "CF-Access-Client-Id": "cf-id", "CF-Access-Client-Secret": "cf-secret" });
});

test("startZoomWebhook: thiếu URL ⇒ log cảnh báo một lần và VẪN chạy, không gọi fetch", async () => {
  let fetched = 0;
  globalThis.fetch = (async () => {
    fetched += 1;
    return new Response("{}");
  }) as typeof fetch;
  const warn: unknown[] = [];
  const { pool, sqls } = makeFakePool({});
  const handle = startZoomWebhook({}, JOB, pool, makeLogger({ warn }));
  await flush();
  handle.stop();
  assert.equal(warn.length, 1);
  assert.ok(sqls.some((sql) => sql.includes("pg_try_advisory_lock")));
  assert.equal(fetched, 0);
});
