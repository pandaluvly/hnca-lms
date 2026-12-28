import assert from "node:assert/strict";
import { test } from "node:test";
import type { Pool } from "pg";
import { withAdvisoryLock, withTransaction } from "./tx.js";

interface Call {
  sql: string;
  params?: unknown[];
}

function makeFakeClient(queryImpl?: (sql: string, params?: unknown[]) => unknown) {
  const calls: Call[] = [];
  let released = false;
  const client = {
    query: async (sql: string, params?: unknown[]) => {
      calls.push({ sql, params });
      if (queryImpl) {
        return queryImpl(sql, params);
      }
      return { rows: [] };
    },
    release: () => {
      released = true;
    },
  };
  return { client, calls, isReleased: () => released };
}

function makeFakePool(client: unknown) {
  return { connect: async () => client } as unknown as Pool;
}

test("withTransaction: fn thành công -> BEGIN...COMMIT, client được release", async () => {
  const { client, calls, isReleased } = makeFakeClient();
  const pool = makeFakePool(client);

  const result = await withTransaction(pool, async () => 42);

  assert.equal(result, 42);
  assert.deepEqual(
    calls.map((c) => c.sql),
    ["BEGIN", "COMMIT"],
  );
  assert.equal(isReleased(), true);
});

test("withTransaction: fn throw -> ROLLBACK thay vì COMMIT, rethrow lỗi gốc, client vẫn release", async () => {
  const { client, calls, isReleased } = makeFakeClient();
  const pool = makeFakePool(client);
  const boom = new Error("boom");

  await assert.rejects(
    withTransaction(pool, async () => {
      throw boom;
    }),
    boom,
  );
  assert.deepEqual(
    calls.map((c) => c.sql),
    ["BEGIN", "ROLLBACK"],
  );
  assert.equal(isReleased(), true);
});

test("withAdvisoryLock: lock thất bại -> không gọi fn, không gọi unlock, vẫn release client", async () => {
  let fnCalled = false;
  const { client, calls, isReleased } = makeFakeClient((sql) => {
    if (sql.includes("pg_try_advisory_lock")) {
      return { rows: [{ locked: false }] };
    }
    return { rows: [] };
  });
  const pool = makeFakePool(client);

  const result = await withAdvisoryLock(pool, 9999, async () => {
    fnCalled = true;
    return "should not run";
  });

  assert.equal(result, undefined);
  assert.equal(fnCalled, false);
  assert.deepEqual(
    calls.map((c) => c.sql),
    ["SELECT pg_try_advisory_lock($1) AS locked"],
  );
  assert.equal(isReleased(), true);
});

test("withAdvisoryLock: lock thành công -> fn chạy trên ĐÚNG client đã lock, unlock đúng 1 lần cùng client, release luôn được gọi", async () => {
  const { client, calls, isReleased } = makeFakeClient((sql) => {
    if (sql.includes("pg_try_advisory_lock")) {
      return { rows: [{ locked: true }] };
    }
    return { rows: [] };
  });
  const pool = makeFakePool(client);

  let clientSeenInFn: unknown;
  const result = await withAdvisoryLock(pool, 9001, async (c) => {
    clientSeenInFn = c;
    return "done";
  });

  assert.equal(result, "done");
  assert.equal(clientSeenInFn, client);
  assert.deepEqual(
    calls.map((c) => c.sql),
    ["SELECT pg_try_advisory_lock($1) AS locked", "SELECT pg_advisory_unlock($1)"],
  );
  assert.equal(isReleased(), true);
});

test("withAdvisoryLock: lock thành công nhưng fn throw -> vẫn unlock đúng 1 lần và release client", async () => {
  const { client, calls, isReleased } = makeFakeClient((sql) => {
    if (sql.includes("pg_try_advisory_lock")) {
      return { rows: [{ locked: true }] };
    }
    return { rows: [] };
  });
  const pool = makeFakePool(client);
  const boom = new Error("boom in cron");

  await assert.rejects(
    withAdvisoryLock(pool, 9002, async () => {
      throw boom;
    }),
    boom,
  );
  assert.deepEqual(
    calls.map((c) => c.sql),
    ["SELECT pg_try_advisory_lock($1) AS locked", "SELECT pg_advisory_unlock($1)"],
  );
  assert.equal(isReleased(), true);
});
