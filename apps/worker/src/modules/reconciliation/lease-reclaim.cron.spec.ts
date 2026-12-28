// Unit test — KHÔNG mock `withAdvisoryLock`/`reclaimExpiredLeases` qua import
// (ES module namespace read-only, `mock.method` không gán được lên nó — cùng
// giới hạn đã ghi ở `outbox.poller.spec.ts`). Dùng fake `Pool`/`PoolClient`
// (dispatch theo SQL text substring) — pattern y hệt `db/tx.spec.ts` — để
// `withAdvisoryLock`/`reclaimExpiredLeases` chạy THẬT trên fake pool.
//
// `leaseReclaimedTotal` là singleton thật của `prom-client` (không mock được)
// — assert bằng `await leaseReclaimedTotal.get()`, `.reset()` đầu mỗi test
// đọc metric để tránh giá trị cộng dồn giữa các test trong cùng file.

import assert from "node:assert/strict";
import { mock, test } from "node:test";
import type { Pool, PoolClient } from "pg";
import type { Logger } from "pino";
import { LEASE_RECLAIM_JOBS } from "../../config/constants.js";
import { leaseReclaimedTotal } from "../../shared/metrics.js";
import { startLeaseReclaimCron } from "./lease-reclaim.cron.js";

const testConfig = LEASE_RECLAIM_JOBS[0]!; // outbox_lease_reclaim, lockId 9001, table "outbox_events"

interface Call {
  sql: string;
  params?: unknown[];
}

function makeFakeClient(queryImpl: (sql: string, params?: unknown[]) => { rows: unknown[] }) {
  const calls: Call[] = [];
  const client = {
    query: async (sql: string, params?: unknown[]) => {
      calls.push({ sql, params });
      return queryImpl(sql, params);
    },
    release: () => {},
  } as unknown as PoolClient;
  return { client, calls };
}

function makeFakePool(client: PoolClient): Pool {
  return { connect: async () => client } as unknown as Pool;
}

function countLockAttempts(calls: Call[]): number {
  return calls.filter((c) => c.sql.includes("pg_try_advisory_lock")).length;
}

async function flushMicrotasks(): Promise<void> {
  // tick()/withAdvisoryLock/reclaimExpiredLeases đều async, nhiều lớp await
  // lồng nhau (connect -> lock query -> fn(client) -> unlock trong finally)
  // — mock.timers.tick() chỉ advance đồng hồ giả, KHÔNG tự đợi promise bên
  // trong callback resolve. Đếm số lần Promise.resolve() không đủ tin cậy
  // (độ sâu await thay đổi theo nhánh) — dùng setImmediate (macrotask THẬT,
  // KHÔNG bị mock vì chỉ "setInterval" nằm trong apis) để đảm bảo TOÀN BỘ
  // microtask đang chờ (bất kể độ sâu) chạy xong trước khi resolve.
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

function makeSilentLogger(overrides: Partial<Record<"debug" | "info" | "warn" | "error", (...args: unknown[]) => void>> = {}): Logger {
  const noop = () => {};
  return {
    debug: overrides.debug ?? noop,
    info: overrides.info ?? noop,
    warn: overrides.warn ?? noop,
    error: overrides.error ?? noop,
  } as unknown as Logger;
}

test("startLeaseReclaimCron: gọi tick() ngay lập tức lúc bootstrap, không chờ intervalMs đầu tiên", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    const { client, calls } = makeFakeClient((sql) => {
      if (sql.includes("pg_try_advisory_lock")) return { rows: [{ locked: false }] };
      return { rows: [] };
    });
    const handle = startLeaseReclaimCron(testConfig, makeFakePool(client), makeSilentLogger());
    await flushMicrotasks();

    assert.equal(countLockAttempts(calls), 1, "phải thử lock ngay, không cần advance timer");
    handle.stop();
  } finally {
    mock.timers.reset();
  }
});

test("tick(): lock busy (undefined) -> KHÔNG gọi UPDATE reclaim, KHÔNG .inc()", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    leaseReclaimedTotal.reset();
    const { client, calls } = makeFakeClient((sql) => {
      if (sql.includes("pg_try_advisory_lock")) return { rows: [{ locked: false }] };
      throw new Error("KHÔNG được gọi câu nào khác khi lock busy");
    });
    const handle = startLeaseReclaimCron(testConfig, makeFakePool(client), makeSilentLogger());
    await flushMicrotasks();

    assert.equal(calls.length, 1, "chỉ đúng 1 câu — lock check, không có UPDATE theo sau");
    const metric = await leaseReclaimedTotal.get();
    assert.equal(metric.values.length, 0, "chưa .inc() lần nào vì lock busy");
    handle.stop();
  } finally {
    mock.timers.reset();
  }
});

test("tick(): reclaim 0 row -> log debug, .inc(table, 0) vẫn được gọi", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    leaseReclaimedTotal.reset();
    const { client } = makeFakeClient((sql) => {
      if (sql.includes("pg_try_advisory_lock")) return { rows: [{ locked: true }] };
      if (sql.includes("pg_advisory_unlock")) return { rows: [] };
      return { rows: [] }; // UPDATE ... RETURNING id -> 0 row
    });
    const debugCalls: unknown[] = [];
    const logger = makeSilentLogger({
      debug: (...args) => debugCalls.push(args),
      warn: () => {
        throw new Error("KHÔNG được warn khi count=0");
      },
    });
    const handle = startLeaseReclaimCron(testConfig, makeFakePool(client), logger);
    await flushMicrotasks();

    assert.equal(debugCalls.length, 1);
    const metric = await leaseReclaimedTotal.get();
    const entry = metric.values.find((v) => v.labels.table === testConfig.table);
    assert.ok(entry, "label table phải được đăng ký dù count=0");
    assert.equal(entry!.value, 0);
    handle.stop();
  } finally {
    mock.timers.reset();
  }
});

test("tick(): reclaim 3 row -> log warn, .inc(table, 3)", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    leaseReclaimedTotal.reset();
    const { client } = makeFakeClient((sql) => {
      if (sql.includes("pg_try_advisory_lock")) return { rows: [{ locked: true }] };
      if (sql.includes("pg_advisory_unlock")) return { rows: [] };
      return { rows: [{ id: 1 }, { id: 2 }, { id: 3 }] };
    });
    const warnCalls: unknown[] = [];
    const logger = makeSilentLogger({
      warn: (...args) => warnCalls.push(args),
      debug: () => {
        throw new Error("KHÔNG được debug khi count>0");
      },
    });
    const handle = startLeaseReclaimCron(testConfig, makeFakePool(client), logger);
    await flushMicrotasks();

    assert.equal(warnCalls.length, 1);
    const metric = await leaseReclaimedTotal.get();
    const entry = metric.values.find((v) => v.labels.table === testConfig.table);
    assert.equal(entry!.value, 3);
    handle.stop();
  } finally {
    mock.timers.reset();
  }
});

test("tick(): lỗi khi reclaim -> logger.error, loop KHÔNG chết (tick kế tiếp vẫn chạy)", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    const { client, calls } = makeFakeClient((sql) => {
      if (sql.includes("pg_try_advisory_lock")) return { rows: [{ locked: true }] };
      if (sql.includes("pg_advisory_unlock")) return { rows: [] };
      throw new Error("boom trong lúc reclaim");
    });
    const errorCalls: unknown[] = [];
    const logger = makeSilentLogger({ error: (...args) => errorCalls.push(args) });
    const handle = startLeaseReclaimCron(testConfig, makeFakePool(client), logger);
    await flushMicrotasks();

    assert.equal(errorCalls.length, 1);
    assert.equal(countLockAttempts(calls), 1);

    mock.timers.tick(testConfig.intervalMs);
    await flushMicrotasks();

    assert.equal(countLockAttempts(calls), 2, "tick kế tiếp vẫn chạy sau khi tick trước lỗi");
    assert.equal(errorCalls.length, 2);
    handle.stop();
  } finally {
    mock.timers.reset();
  }
});

test(".stop(): dừng interval — không còn tick nào chạy thêm sau khi gọi", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    const { client, calls } = makeFakeClient((sql) => {
      if (sql.includes("pg_try_advisory_lock")) return { rows: [{ locked: true }] };
      if (sql.includes("pg_advisory_unlock")) return { rows: [] };
      return { rows: [] };
    });
    const handle = startLeaseReclaimCron(testConfig, makeFakePool(client), makeSilentLogger());
    await flushMicrotasks();
    const attemptsAfterStart = countLockAttempts(calls);

    handle.stop();
    mock.timers.tick(testConfig.intervalMs * 3);
    await flushMicrotasks();

    assert.equal(countLockAttempts(calls), attemptsAfterStart, "sau stop() không có tick nào chạy thêm");
  } finally {
    mock.timers.reset();
  }
});

// --- lastTickAt (thêm 2026-08-31, `runtime/cron-liveness.ts`) --------------

test("handle phơi ra name/intervalMs khớp config — heartbeat dựa vào đây để tính ngưỡng stale", (t) => {
  const { client } = makeFakeClient(() => ({ rows: [{ locked: false }] }));
  const handle = startLeaseReclaimCron(testConfig, makeFakePool(client), makeSilentLogger());
  // `t.after` chứ không phải `handle.stop()` ở cuối: assertion ném thì
  // dòng cuối không chạy, `setInterval` không được dọn, và node:test TREO
  // thay vì báo fail (đo được thật lúc chạy mutation: 98s rồi mới chịu đỏ).
  t.after(() => handle.stop());

  assert.equal(handle.name, testConfig.name);
  assert.equal(handle.intervalMs, testConfig.intervalMs);
});

test("lastTickAt khởi tạo bằng thời điểm bootstrap, KHÔNG phải 0 (tránh stale giả lúc khởi động)", (t) => {
  const { client } = makeFakeClient(() => ({ rows: [{ locked: false }] }));
  const handle = startLeaseReclaimCron(testConfig, makeFakePool(client), makeSilentLogger(), () => 5_000);
  // `t.after` chứ không phải `handle.stop()` ở cuối: assertion ném thì
  // dòng cuối không chạy, `setInterval` không được dọn, và node:test TREO
  // thay vì báo fail (đo được thật lúc chạy mutation: 98s rồi mới chịu đỏ).
  t.after(() => handle.stop());

  assert.equal(handle.lastTickAt(), 5_000, "để 0 thì heartbeat đọc trúng khoảng trước tick đầu sẽ báo stale giả");
});

test("lastTickAt được đóng dấu CẢ KHI tick ném lỗi — đo 'còn tick', không đo 'tick thành công'", async (t) => {
  // Đồng hồ giả nhích 1000ms mỗi lần đọc: giá trị khởi tạo là 1000, nên mọi
  // giá trị > 1000 CHỈ có thể đến từ lần gán trong `finally`. Đây là chỗ
  // `>=` sẽ nói dối (luôn đúng dù không đóng dấu gì) — phải là `>`.
  let clock = 0;
  const { client } = makeFakeClient(() => {
    throw new Error("Postgres sập");
  });
  const handle = startLeaseReclaimCron(testConfig, makeFakePool(client), makeSilentLogger(), () => (clock += 1_000));
  // `t.after` chứ không phải `handle.stop()` ở cuối: assertion ném thì
  // dòng cuối không chạy, `setInterval` không được dọn, và node:test TREO
  // thay vì báo fail (đo được thật lúc chạy mutation: 98s rồi mới chịu đỏ).
  t.after(() => handle.stop());

  await flushMicrotasks();

  assert.ok(
    handle.lastTickAt() > 1_000,
    `tick lỗi vẫn phải cập nhật lastTickAt (đo được ${handle.lastTickAt()}, khởi tạo 1000) — \`lastTickAt\` đo "cron CÒN TICK", không đo "tick thành công". Vế "tick có lỗi không" là \`consecutiveFailures\`, đo riêng (KHÔNG phải checkDb của heartbeat — nó chỉ thăm dò kết nối nên mù với lỗi phân quyền, xem cron-liveness.ts)`,
  );
});

test("lastTickAt được đóng dấu cả khi bỏ lỡ nhịp vì advisory lock (§10.1 coi là bình thường)", async (t) => {
  // `locked: false` = instance khác đang giữ lock -> tick `return` sớm, KHÔNG
  // qua nhánh thành công lẫn nhánh catch. Chỉ `finally` cứu được trường hợp này.
  let clock = 0;
  const { client } = makeFakeClient(() => ({ rows: [{ locked: false }] }));
  const handle = startLeaseReclaimCron(testConfig, makeFakePool(client), makeSilentLogger(), () => (clock += 1_000));
  // `t.after` chứ không phải `handle.stop()` ở cuối: assertion ném thì
  // dòng cuối không chạy, `setInterval` không được dọn, và node:test TREO
  // thay vì báo fail (đo được thật lúc chạy mutation: 98s rồi mới chịu đỏ).
  t.after(() => handle.stop());

  await flushMicrotasks();

  assert.ok(
    handle.lastTickAt() > 1_000,
    `bỏ lỡ nhịp vì lock KHÔNG phải sự cố, không được coi là đứng hình (đo được ${handle.lastTickAt()})`,
  );
});

// `consecutiveFailures` — thêm 2026-09-09 cùng lúc với `session_release`.
// Bốn cron lease-reclaim dùng CHUNG khuôn này, nên nếu chỉ canh ở
// `session-release.cron.spec.ts` thì việc gỡ mất chuỗi lỗi ở ĐÂY sẽ không
// test nào đỏ. Xem `runtime/cron-liveness.ts` cho lý do có tín hiệu thứ hai.
test("consecutiveFailures: cộng dồn khi lỗi liên tiếp, reset ngay khi một nhịp chạy được", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    let shouldFail = true;
    const client = {
      query: async (sql: string) => {
        if (sql.includes("pg_try_advisory_lock")) return { rows: [{ locked: true }] };
        if (sql.includes("pg_advisory_unlock")) return { rows: [] };
        if (shouldFail) throw new Error("boom");
        return { rows: [] };
      },
      release: () => {},
    } as unknown as PoolClient;

    const handle = startLeaseReclaimCron(testConfig, makeFakePool(client), makeSilentLogger());
    try {
      await flushMicrotasks();
      assert.equal(handle.consecutiveFailures(), 1);

      mock.timers.tick(testConfig.intervalMs);
      await flushMicrotasks();
      assert.equal(handle.consecutiveFailures(), 2, "lỗi liên tiếp phải dồn — đó là tín hiệu phân biệt hỏng thật với trục trặc thoáng qua");

      shouldFail = false;
      mock.timers.tick(testConfig.intervalMs);
      await flushMicrotasks();
      assert.equal(handle.consecutiveFailures(), 0, "một nhịp chạy được là hết sự cố — không được giữ chuỗi cũ");
    } finally {
      handle.stop();
    }
  } finally {
    mock.timers.reset();
  }
});
