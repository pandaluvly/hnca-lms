// Wiring của cron quét lịch sử hội thoại. Quyết định "luồng nào quá hạn" nằm trong hàm SQL và được canh
// bằng DB thật ở `assistant-history-purge.integration.spec.ts`; ở đây chỉ canh những thứ DB thật không
// canh được: gọi đúng hàm, đẩy Kuma đúng nhánh, lỗi không giết cron, log chỉ có số.

import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import type { Pool, PoolClient } from "pg";
import type { Logger } from "pino";
import { ASSISTANT_PURGE_JOB } from "../../config/constants.js";
import {
  startAssistantHistoryPurge,
  startAssistantHistoryPurgeCron,
  type KumaPush,
} from "./assistant-history-purge.cron.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  mock.timers.reset();
});

interface Call {
  sql: string;
  params?: unknown[];
}

function makeFakePool(opts: { lockGranted?: boolean; deleted?: string; fail?: boolean }): { pool: Pool; calls: Call[] } {
  const calls: Call[] = [];
  const client = {
    query: async (sql: string, params?: unknown[]) => {
      calls.push({ sql, params });
      if (sql.includes("pg_try_advisory_lock")) return { rows: [{ locked: opts.lockGranted ?? true }] };
      if (sql.includes("pg_advisory_unlock")) return { rows: [] };
      if (sql.includes("xoa_lich_su_tro_ly_qua_han")) {
        if (opts.fail) throw new Error("boom-purge SECRET-CHAT-TEXT");
        return { rows: [{ deleted: opts.deleted ?? "0" }] };
      }
      return { rows: [] };
    },
    release: () => {},
  } as unknown as PoolClient;
  return { pool: { connect: async () => client } as unknown as Pool, calls };
}

function makeLogger(sink: { info?: unknown[]; warn?: unknown[]; error?: unknown[] } = {}): Logger {
  const collect = (bucket?: unknown[]) => (...args: unknown[]) => void bucket?.push(args);
  return { debug: () => {}, info: collect(sink.info), warn: collect(sink.warn), error: collect(sink.error) } as unknown as Logger;
}

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

function recordingPush(fail = false): { push: KumaPush; pushes: Array<[string, string]> } {
  const pushes: Array<[string, string]> = [];
  return {
    pushes,
    push: async (status, msg) => {
      pushes.push([status, msg]);
      if (fail) throw new Error("kuma unreachable");
    },
  };
}

test("chạy ngay lúc bootstrap, gọi ĐÚNG hàm quét dưới advisory lock của job", async () => {
  const { pool, calls } = makeFakePool({ deleted: "3" });
  const handle = startAssistantHistoryPurgeCron(ASSISTANT_PURGE_JOB, pool, makeLogger(), undefined);
  try {
    await flush();
    const lock = calls.find((c) => c.sql.includes("pg_try_advisory_lock"));
    assert.deepEqual(lock?.params, [ASSISTANT_PURGE_JOB.lockId]);
    const purge = calls.filter((c) => c.sql.includes("xoa_lich_su_tro_ly_qua_han"));
    assert.equal(purge.length, 1);
    assert.equal(purge[0]?.sql, "SELECT he_thong.xoa_lich_su_tro_ly_qua_han() AS deleted");
  } finally {
    handle.stop();
  }
});

test("thành công ⇒ đẩy Kuma up kèm số luồng đã xoá; log chỉ có số", async () => {
  const { pool } = makeFakePool({ deleted: "4" });
  const { push, pushes } = recordingPush();
  const info: unknown[] = [];
  const handle = startAssistantHistoryPurgeCron(ASSISTANT_PURGE_JOB, pool, makeLogger({ info }), push);
  try {
    await flush();
    assert.deepEqual(pushes, [["up", "deleted=4"]]);
    assert.deepEqual(info[0], [{ job: ASSISTANT_PURGE_JOB.name, deletedStreams: 4 }, "assistant purge: đã quét lịch sử quá hạn 12 tháng."]);
    assert.equal(handle.consecutiveFailures(), 0);
  } finally {
    handle.stop();
  }
});

test("lỗi DB ⇒ đẩy Kuma down với msg cố định, không lộ thông báo lỗi; cron vẫn sống", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  const { pool, calls } = makeFakePool({ fail: true });
  const { push, pushes } = recordingPush();
  const error: unknown[] = [];
  const handle = startAssistantHistoryPurgeCron(ASSISTANT_PURGE_JOB, pool, makeLogger({ error }), push);
  try {
    await flush();
    assert.deepEqual(pushes, [["down", "purge_failed"]]);
    assert.equal(handle.consecutiveFailures(), 1);
    assert.ok(!JSON.stringify(pushes).includes("SECRET-CHAT-TEXT"));

    const locksBefore = calls.filter((c) => c.sql.includes("pg_try_advisory_lock")).length;
    mock.timers.tick(ASSISTANT_PURGE_JOB.intervalMs);
    await flush();
    assert.ok(calls.filter((c) => c.sql.includes("pg_try_advisory_lock")).length > locksBefore, "nhịp sau vẫn chạy");
    assert.equal(handle.consecutiveFailures(), 2);
    assert.equal(error.length, 2);
  } finally {
    handle.stop();
  }
});

test("lỡ nhịp vì advisory lock ⇒ không quét, không đẩy Kuma, không đổi chuỗi lỗi", async () => {
  const { pool, calls } = makeFakePool({ lockGranted: false });
  const { push, pushes } = recordingPush();
  const handle = startAssistantHistoryPurgeCron(ASSISTANT_PURGE_JOB, pool, makeLogger(), push);
  try {
    await flush();
    assert.equal(calls.filter((c) => c.sql.includes("xoa_lich_su_tro_ly_qua_han")).length, 0);
    assert.deepEqual(pushes, []);
    assert.equal(handle.consecutiveFailures(), 0);
  } finally {
    handle.stop();
  }
});

test("đẩy Kuma lỗi chỉ được log, không tính là job lỗi", async () => {
  const { pool } = makeFakePool({ deleted: "1" });
  const { push, pushes } = recordingPush(true);
  const error: unknown[] = [];
  const handle = startAssistantHistoryPurgeCron(ASSISTANT_PURGE_JOB, pool, makeLogger({ error }), push);
  try {
    await flush();
    assert.equal(pushes.length, 1);
    assert.equal(handle.consecutiveFailures(), 0);
    assert.equal(error.length, 1);
  } finally {
    handle.stop();
  }
});

test("lastTickAt đóng dấu ở mọi lối ra, kể cả tick lỗi", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  let clock = 1_000;
  const { pool } = makeFakePool({ fail: true });
  const handle = startAssistantHistoryPurgeCron(ASSISTANT_PURGE_JOB, pool, makeLogger(), undefined, () => clock);
  try {
    await flush();
    clock = 777_000;
    mock.timers.tick(ASSISTANT_PURGE_JOB.intervalMs);
    await flush();
    assert.equal(handle.lastTickAt(), 777_000);
  } finally {
    handle.stop();
  }
});

test("job chạy mỗi 24 giờ trên lockId riêng", () => {
  assert.equal(ASSISTANT_PURGE_JOB.intervalMs, 24 * 60 * 60_000);
  assert.equal(ASSISTANT_PURGE_JOB.lockId, 9006);
});

test("startAssistantHistoryPurge: env có URL ⇒ tick chạy được việc đẩy đúng URL Kuma kèm CF Access, up rồi down theo kết quả", async () => {
  const seen: Array<{ url: URL; headers: Record<string, string> }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({ url: new URL(String(input)), headers: (init?.headers ?? {}) as Record<string, string> });
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  const env = {
    KUMA_ASSISTANT_PURGE_PUSH_URL: "https://status.example.test/api/push/PURGE?status=up&msg=OK&ping=",
    CF_ACCESS_CLIENT_ID: "cf-id",
    CF_ACCESS_CLIENT_SECRET: "cf-secret",
  };

  const okPool = makeFakePool({ deleted: "2" }).pool;
  startAssistantHistoryPurge(env, ASSISTANT_PURGE_JOB, okPool, makeLogger()).stop();
  await flush();
  const failPool = makeFakePool({ fail: true }).pool;
  startAssistantHistoryPurge(env, ASSISTANT_PURGE_JOB, failPool, makeLogger()).stop();
  await flush();

  assert.deepEqual(
    seen.map((s) => [s.url.pathname, s.url.searchParams.get("status"), s.url.searchParams.get("msg")]),
    [
      ["/api/push/PURGE", "up", "deleted=2"],
      ["/api/push/PURGE", "down", "purge_failed"],
    ],
  );
  assert.deepEqual(seen[0]?.headers, { "CF-Access-Client-Id": "cf-id", "CF-Access-Client-Secret": "cf-secret" });
});

test("startAssistantHistoryPurge: thiếu URL ⇒ log cảnh báo một lần và VẪN quét, không gọi fetch", async () => {
  let fetched = 0;
  globalThis.fetch = (async () => {
    fetched += 1;
    return new Response("{}");
  }) as typeof fetch;
  const warn: unknown[] = [];
  const { pool, calls } = makeFakePool({ deleted: "0" });
  const handle = startAssistantHistoryPurge({}, ASSISTANT_PURGE_JOB, pool, makeLogger({ warn }));
  try {
    await flush();
    assert.equal(warn.length, 1);
    assert.equal(calls.filter((c) => c.sql.includes("xoa_lich_su_tro_ly_qua_han")).length, 1);
    assert.equal(fetched, 0);
  } finally {
    handle.stop();
  }
});
