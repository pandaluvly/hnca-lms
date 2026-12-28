// Wiring của cron dọn link tải file bài nộp. Điều kiện "link nào được xoá" canh bằng DB thật ở
// `submission-upload-link-cleanup.integration.spec.ts`; ở đây canh thứ DB không canh được: chạy dưới
// đúng advisory lock, truyền đúng grace/batch, đẩy Kuma đúng nhánh, lỗi không giết cron, log chỉ có số.

import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import type { Pool, PoolClient } from "pg";
import type { Logger } from "pino";
import { SUBMISSION_UPLOAD_LINK_CLEANUP_JOB } from "../../config/constants.js";
import type { KumaPush } from "../assistant/assistant-history-purge.cron.js";
import {
  startSubmissionUploadLinkCleanup,
  startSubmissionUploadLinkCleanupCron,
} from "./submission-upload-link-cleanup.cron.js";

const JOB = SUBMISSION_UPLOAD_LINK_CLEANUP_JOB;
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  mock.timers.reset();
});

interface Call {
  sql: string;
  params?: unknown[];
}

const isCleanup = (sql: string) => sql.includes("DELETE FROM lop_hoc.submission_upload_links");

function makeFakePool(opts: { lockGranted?: boolean; deleted?: number; fail?: boolean }): { pool: Pool; calls: Call[] } {
  const calls: Call[] = [];
  const client = {
    query: async (sql: string, params?: unknown[]) => {
      calls.push({ sql, params });
      if (sql.includes("pg_try_advisory_lock")) return { rows: [{ locked: opts.lockGranted ?? true }] };
      if (sql.includes("pg_advisory_unlock")) return { rows: [] };
      if (isCleanup(sql)) {
        if (opts.fail) throw new Error("boom SECRET-TOKEN-HASH");
        return { rows: [], rowCount: opts.deleted ?? 0 };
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

test("chạy ngay lúc bootstrap dưới advisory lock của job, truyền grace và batch của job", async () => {
  const { pool, calls } = makeFakePool({ deleted: 3 });
  const handle = startSubmissionUploadLinkCleanupCron(JOB, pool, makeLogger(), undefined);
  try {
    await flush();
    assert.deepEqual(calls.find((c) => c.sql.includes("pg_try_advisory_lock"))?.params, [JOB.lockId]);
    const cleanup = calls.filter((c) => isCleanup(c.sql));
    assert.equal(cleanup.length, 1);
    assert.deepEqual(cleanup[0]?.params, [JOB.graceHours, JOB.batchSize]);
  } finally {
    handle.stop();
  }
});

test("thành công ⇒ đẩy Kuma up kèm số link đã xoá; log chỉ có số", async () => {
  const { pool } = makeFakePool({ deleted: 4 });
  const { push, pushes } = recordingPush();
  const info: unknown[] = [];
  const handle = startSubmissionUploadLinkCleanupCron(JOB, pool, makeLogger({ info }), push);
  try {
    await flush();
    assert.deepEqual(pushes, [["up", "deleted=4"]]);
    assert.deepEqual(info[0], [{ job: JOB.name, deletedLinks: 4 }, "upload link cleanup: đã dọn link hết hạn/đã dùng."]);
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
  const handle = startSubmissionUploadLinkCleanupCron(JOB, pool, makeLogger({ error }), push);
  try {
    await flush();
    assert.deepEqual(pushes, [["down", "upload_link_cleanup_failed"]]);
    assert.equal(handle.consecutiveFailures(), 1);

    const locksBefore = calls.filter((c) => c.sql.includes("pg_try_advisory_lock")).length;
    mock.timers.tick(JOB.intervalMs);
    await flush();
    assert.ok(calls.filter((c) => c.sql.includes("pg_try_advisory_lock")).length > locksBefore, "nhịp sau vẫn chạy");
    assert.equal(handle.consecutiveFailures(), 2);
    assert.equal(error.length, 2);
    assert.ok(!JSON.stringify(pushes).includes("SECRET-TOKEN-HASH"));
  } finally {
    handle.stop();
  }
});

test("lỡ nhịp vì advisory lock ⇒ không xoá, không đẩy Kuma, không đổi chuỗi lỗi", async () => {
  const { pool, calls } = makeFakePool({ lockGranted: false });
  const { push, pushes } = recordingPush();
  const handle = startSubmissionUploadLinkCleanupCron(JOB, pool, makeLogger(), push);
  try {
    await flush();
    assert.equal(calls.filter((c) => isCleanup(c.sql)).length, 0);
    assert.deepEqual(pushes, []);
    assert.equal(handle.consecutiveFailures(), 0);
  } finally {
    handle.stop();
  }
});

test("đẩy Kuma lỗi chỉ được log, không tính là job lỗi", async () => {
  const { pool } = makeFakePool({ deleted: 1 });
  const { push, pushes } = recordingPush(true);
  const error: unknown[] = [];
  const handle = startSubmissionUploadLinkCleanupCron(JOB, pool, makeLogger({ error }), push);
  try {
    await flush();
    assert.equal(pushes.length, 1);
    assert.equal(handle.consecutiveFailures(), 0);
    assert.equal(error.length, 1);
  } finally {
    handle.stop();
  }
});

test("job chạy mỗi giờ trên lockId riêng, grace 24 giờ, batch có trần", () => {
  assert.equal(JOB.intervalMs, 60 * 60_000);
  assert.equal(JOB.lockId, 9008);
  assert.equal(JOB.graceHours, 24);
  assert.equal(JOB.batchSize, 1000);
});

test("startSubmissionUploadLinkCleanup: env có URL ⇒ đẩy đúng URL Kuma kèm CF Access, up rồi down theo kết quả", async () => {
  const seen: Array<{ url: URL; headers: Record<string, string> }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({ url: new URL(String(input)), headers: (init?.headers ?? {}) as Record<string, string> });
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  const env = {
    KUMA_SUBMISSION_UPLOAD_LINK_CLEANUP_PUSH_URL: "https://status.example.test/api/push/LINKS?status=up&msg=OK&ping=",
    CF_ACCESS_CLIENT_ID: "cf-id",
    CF_ACCESS_CLIENT_SECRET: "cf-secret",
  };

  startSubmissionUploadLinkCleanup(env, JOB, makeFakePool({ deleted: 2 }).pool, makeLogger()).stop();
  await flush();
  startSubmissionUploadLinkCleanup(env, JOB, makeFakePool({ fail: true }).pool, makeLogger()).stop();
  await flush();

  assert.deepEqual(
    seen.map((s) => [s.url.pathname, s.url.searchParams.get("status"), s.url.searchParams.get("msg")]),
    [
      ["/api/push/LINKS", "up", "deleted=2"],
      ["/api/push/LINKS", "down", "upload_link_cleanup_failed"],
    ],
  );
  assert.deepEqual(seen[0]?.headers, { "CF-Access-Client-Id": "cf-id", "CF-Access-Client-Secret": "cf-secret" });
});

test("startSubmissionUploadLinkCleanup: thiếu URL ⇒ log cảnh báo một lần và VẪN dọn, không gọi fetch", async () => {
  let fetched = 0;
  globalThis.fetch = (async () => {
    fetched += 1;
    return new Response("{}");
  }) as typeof fetch;
  const warn: unknown[] = [];
  const { pool, calls } = makeFakePool({ deleted: 0 });
  startSubmissionUploadLinkCleanup({}, JOB, pool, makeLogger({ warn })).stop();
  await flush();
  assert.equal(warn.length, 1);
  assert.equal(calls.filter((c) => isCleanup(c.sql)).length, 1);
  assert.equal(fetched, 0);
});
