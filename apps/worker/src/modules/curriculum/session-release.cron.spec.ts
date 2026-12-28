// Unit test cho phần WIRING của cron — KHÔNG test vị từ "buổi nào được mở".
//
// Ranh giới đó là cố ý và quan trọng: toàn bộ quyết định mở buổi nằm trong
// `WHERE` của câu SQL, nên nó được canh ở `session-release.repository.integration.spec.ts`
// bằng DB thật (R-01..R-08). Fake client ở đây chỉ chứng minh được "hàm có gọi
// query", tức là lặp lại chính cái mình vừa viết — nếu để nó canh vị từ thì test
// sẽ xanh y nguyên khi SQL sai (`mock-o-tang-tren-khong-canh-duoc-tang-duoi`).
//
// Ở đây canh 5 thứ mà DB thật KHÔNG canh được:
//   1. tick chạy ngay lúc bootstrap, không chờ hết interval đầu;
//   2. advisory lock bị instance khác giữ -> bỏ lỡ nhịp IM LẶNG, không lỗi;
//   3. lỗi DB -> nuốt, log error, cron VẪN sống để tick nhịp sau;
//   4. `lastTickAt` đóng dấu trong `finally` (kể cả nhịp lỗi / nhịp mất lock) —
//      đây là thứ liveness đọc, sai chỗ này là "đèn xanh giả";
//   5. buổi quá hạn grace -> log `warn`, không im lặng.
//
// Không mock module qua import (ES namespace read-only) — dùng fake Pool/Client
// dispatch theo SQL text, pattern y hệt `lease-reclaim.cron.spec.ts`.

import assert from "node:assert/strict";
import { mock, test } from "node:test";
import type { Pool, PoolClient } from "pg";
import type { Logger } from "pino";
import { SESSION_RELEASE_JOB } from "../../config/constants.js";
import { sessionsReleasedTotal, sessionsReleaseMissedTotal } from "../../shared/metrics.js";
import { startSessionReleaseCron } from "./session-release.cron.js";

const PARAMS = { leadMinutes: 60, graceHours: 24 };

interface Call {
  sql: string;
  params?: unknown[];
}

/**
 * `lockGranted=false` mô phỏng instance khác đang giữ advisory lock.
 * `failOn` mô phỏng lỗi DB ở đúng một loại câu lệnh.
 */
function makeFakePool(opts: {
  lockGranted?: boolean;
  releasedRows?: unknown[];
  missedRows?: unknown[];
  failOn?: "update" | "select";
}): { pool: Pool; calls: Call[] } {
  const calls: Call[] = [];
  const client = {
    query: async (sql: string, params?: unknown[]) => {
      calls.push({ sql, params });
      if (sql.includes("pg_try_advisory_lock")) {
        return { rows: [{ locked: opts.lockGranted ?? true }] };
      }
      if (sql.includes("pg_advisory_unlock")) return { rows: [] };
      if (sql.includes("UPDATE lop_hoc.cohort_sessions")) {
        if (opts.failOn === "update") throw new Error("boom-update");
        return { rows: opts.releasedRows ?? [] };
      }
      if (sql.includes("SELECT s.id, s.cohort_id, s.session_date")) {
        if (opts.failOn === "select") throw new Error("boom-select");
        return { rows: opts.missedRows ?? [] };
      }
      return { rows: [] };
    },
    release: () => {},
  } as unknown as PoolClient;

  return { pool: { connect: async () => client } as unknown as Pool, calls };
}

function makeLogger(
  sink: Partial<Record<"debug" | "info" | "warn" | "error", (...args: unknown[]) => void>> = {},
): Logger {
  const noop = () => {};
  return {
    debug: sink.debug ?? noop,
    info: sink.info ?? noop,
    warn: sink.warn ?? noop,
    error: sink.error ?? noop,
  } as unknown as Logger;
}

async function flushMicrotasks(): Promise<void> {
  // tick()/withAdvisoryLock/repository đều async nhiều lớp await lồng nhau.
  // `setImmediate` là macrotask THẬT (không bị mock vì chỉ mock "setInterval"),
  // nên đảm bảo mọi microtask đang chờ chạy xong bất kể độ sâu.
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

const ROW = { id: "1", cohort_id: "7", session_date: new Date("2026-09-14T13:00:00Z") };

test("chạy tick() NGAY lúc bootstrap, không chờ hết intervalMs đầu tiên", async () => {
  const { pool, calls } = makeFakePool({});
  const handle = startSessionReleaseCron(SESSION_RELEASE_JOB, PARAMS, pool, makeLogger());
  try {
    await flushMicrotasks();
    assert.ok(
      calls.some((c) => c.sql.includes("UPDATE lop_hoc.cohort_sessions")),
      "phải quét ngay — worker restart lúc 19:30 mà chờ 5 phút là 5 phút học viên không thấy link",
    );
  } finally {
    handle.stop();
  }
});

test("truyền ĐÚNG leadMinutes/graceHours xuống SQL (hợp đồng với SPEC-web-ui §4.2.1)", async () => {
  const { pool, calls } = makeFakePool({});
  const handle = startSessionReleaseCron(SESSION_RELEASE_JOB, { leadMinutes: 45, graceHours: 12 }, pool, makeLogger());
  try {
    await flushMicrotasks();
    const update = calls.find((c) => c.sql.includes("UPDATE lop_hoc.cohort_sessions"));
    assert.deepEqual(update?.params, [45, 12], "tham số phải đi thẳng từ config xuống SQL, không bị hằng số cứng ghi đè");
  } finally {
    handle.stop();
  }
});

test("advisory lock bị instance khác giữ -> bỏ lỡ nhịp IM LẶNG (không log error, không chạy UPDATE)", async () => {
  let errorCalls = 0;
  let warnCalls = 0;
  const { pool, calls } = makeFakePool({ lockGranted: false });
  const handle = startSessionReleaseCron(
    SESSION_RELEASE_JOB,
    PARAMS,
    pool,
    makeLogger({ error: () => { errorCalls += 1; }, warn: () => { warnCalls += 1; } }),
  );
  try {
    await flushMicrotasks();
    assert.equal(errorCalls, 0, "mất lock là BÌNH THƯỜNG khi chạy nhiều instance, không phải lỗi");
    assert.equal(warnCalls, 0);
    assert.ok(
      !calls.some((c) => c.sql.includes("UPDATE lop_hoc.cohort_sessions")),
      "không giữ được lock thì KHÔNG được ghi",
    );
  } finally {
    handle.stop();
  }
});

test("lỗi DB -> nuốt lỗi, log error, cron VẪN sống (tick nhịp sau vẫn chạy)", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    let errorCalls = 0;
    const { pool, calls } = makeFakePool({ failOn: "update" });
    const handle = startSessionReleaseCron(
      SESSION_RELEASE_JOB,
      PARAMS,
      pool,
      makeLogger({ error: () => { errorCalls += 1; } }),
    );
    try {
      await flushMicrotasks();
      assert.equal(errorCalls, 1, "lỗi phải được log");

      const attemptsAfterFirst = calls.filter((c) => c.sql.includes("pg_try_advisory_lock")).length;
      mock.timers.tick(SESSION_RELEASE_JOB.intervalMs);
      await flushMicrotasks();

      assert.ok(
        calls.filter((c) => c.sql.includes("pg_try_advisory_lock")).length > attemptsAfterFirst,
        "một tick lỗi KHÔNG được giết cron — phải thử lại nhịp sau",
      );
    } finally {
      handle.stop();
    }
  } finally {
    mock.timers.reset();
  }
});

test("lastTickAt đóng dấu trong finally — nhịp LỖI vẫn tính là 'còn tick' (chống đèn xanh giả)", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    let clock = 1_000;
    const { pool } = makeFakePool({ failOn: "update" });
    const handle = startSessionReleaseCron(SESSION_RELEASE_JOB, PARAMS, pool, makeLogger(), () => clock);
    try {
      await flushMicrotasks();
      const afterFirst = handle.lastTickAt();

      clock = 999_000;
      mock.timers.tick(SESSION_RELEASE_JOB.intervalMs);
      await flushMicrotasks();

      assert.equal(
        handle.lastTickAt(),
        999_000,
        "tick lỗi vẫn phải đóng dấu: `lastTickAt` đo 'còn tick', KHÔNG đo 'tick thành công'. Vế 'tick có lỗi hay không' là `consecutiveFailures`, đo riêng — xem các test cuối file.",
      );
      assert.notEqual(handle.lastTickAt(), afterFirst);
    } finally {
      handle.stop();
    }
  } finally {
    mock.timers.reset();
  }
});

test("lastTickAt cũng đóng dấu khi MẤT LOCK (return sớm, không phải nhánh thành công)", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    let clock = 1_000;
    const { pool } = makeFakePool({ lockGranted: false });
    const handle = startSessionReleaseCron(SESSION_RELEASE_JOB, PARAMS, pool, makeLogger(), () => clock);
    try {
      await flushMicrotasks();
      clock = 555_000;
      mock.timers.tick(SESSION_RELEASE_JOB.intervalMs);
      await flushMicrotasks();

      assert.equal(
        handle.lastTickAt(),
        555_000,
        "mất lock là `return` sớm — nếu đóng dấu ở cuối nhánh thành công thì instance không giữ lock sẽ bị báo stale giả",
      );
    } finally {
      handle.stop();
    }
  } finally {
    mock.timers.reset();
  }
});

test("stop() -> không tick nữa", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    const { pool, calls } = makeFakePool({});
    const handle = startSessionReleaseCron(SESSION_RELEASE_JOB, PARAMS, pool, makeLogger());
    await flushMicrotasks();
    const before = calls.length;

    handle.stop();
    mock.timers.tick(SESSION_RELEASE_JOB.intervalMs * 3);
    await flushMicrotasks();

    assert.equal(calls.length, before, "sau stop() không được chạm DB nữa");
  } finally {
    mock.timers.reset();
  }
});

test("có buổi được mở -> log info kèm id (đây là manh mối khi ai đó hỏi 'link hiện lúc mấy giờ')", async () => {
  sessionsReleasedTotal.reset();
  const logged: unknown[] = [];
  const { pool } = makeFakePool({ releasedRows: [ROW] });
  const handle = startSessionReleaseCron(
    SESSION_RELEASE_JOB,
    PARAMS,
    pool,
    makeLogger({ info: (obj) => logged.push(obj) }),
  );
  try {
    await flushMicrotasks();
    assert.equal(logged.length, 1);
    const payload = logged[0] as { count: number; sessions: { id: string }[] };
    assert.equal(payload.count, 1);
    assert.equal(payload.sessions[0]?.id, "1");

    const metric = await sessionsReleasedTotal.get();
    assert.equal(metric.values[0]?.value, 1);
  } finally {
    handle.stop();
  }
});

test("buổi quá hạn grace -> log WARN, không im lặng bỏ qua", async () => {
  const warned: unknown[] = [];
  const { pool } = makeFakePool({ missedRows: [ROW] });
  const handle = startSessionReleaseCron(
    SESSION_RELEASE_JOB,
    PARAMS,
    pool,
    makeLogger({ warn: (obj) => warned.push(obj) }),
  );
  try {
    await flushMicrotasks();
    assert.equal(warned.length, 1, "buổi trôi qua mà link chưa từng hiện là thứ PHẢI nói ra");
    const payload = warned[0] as { count: number; graceHours: number };
    assert.equal(payload.count, 1);
    assert.equal(payload.graceHours, 24);

    const metric = await sessionsReleaseMissedTotal.get();
    assert.equal(metric.values[0]?.value, 1);
  } finally {
    handle.stop();
  }
});

test("không có gì để mở -> KHÔNG log info/warn (tránh spam mỗi 5 phút mãi mãi)", async () => {
  let infoCalls = 0;
  let warnCalls = 0;
  const { pool } = makeFakePool({});
  const handle = startSessionReleaseCron(
    SESSION_RELEASE_JOB,
    PARAMS,
    pool,
    makeLogger({ info: () => { infoCalls += 1; }, warn: () => { warnCalls += 1; } }),
  );
  try {
    await flushMicrotasks();
    assert.equal(infoCalls, 0);
    assert.equal(warnCalls, 0);
  } finally {
    handle.stop();
  }
});

test("thoả CronLivenessSource — name/intervalMs khớp config đã đăng ký", () => {
  const { pool } = makeFakePool({});
  const handle = startSessionReleaseCron(SESSION_RELEASE_JOB, PARAMS, pool, makeLogger());
  try {
    assert.equal(handle.name, "session_release");
    assert.equal(handle.intervalMs, SESSION_RELEASE_JOB.intervalMs);
    assert.equal(typeof handle.lastTickAt(), "number");
  } finally {
    handle.stop();
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// `consecutiveFailures` — thêm 2026-09-09.
//
// VÌ SAO PHẢI CANH Ở ĐÂY chứ không chỉ ở `cron-liveness.spec.ts`: bộ test kia
// dùng một `CronLivenessSource` GIẢ, nên nó xanh y nguyên nếu cron THẬT không
// bao giờ cộng chuỗi. Đúng bẫy `mock-o-tang-tren-khong-canh-duoc-tang-duoi`.
// Bốn test dưới đây chấm chính cái biến trong `session-release.cron.ts`.
//
// Ca đã trả giá: job này ném `permission denied for table cohort_sessions` ở
// 100% số nhịp suốt nhiều ngày mà mọi đèn vẫn xanh.

/** Pool đổi được hành vi GIỮA các nhịp — `makeFakePool` chốt cứng lúc tạo. */
function makeToggleablePool(state: { fail: boolean; lockGranted: boolean }): Pool {
  const client = {
    query: async (sql: string) => {
      if (sql.includes("pg_try_advisory_lock")) return { rows: [{ locked: state.lockGranted }] };
      if (sql.includes("pg_advisory_unlock")) return { rows: [] };
      if (sql.includes("UPDATE lop_hoc.cohort_sessions")) {
        if (state.fail) throw new Error("permission denied for table cohort_sessions");
        return { rows: [] };
      }
      if (sql.includes("SELECT s.id, s.cohort_id, s.session_date")) return { rows: [] };
      return { rows: [] };
    },
    release: () => {},
  } as unknown as PoolClient;
  return { connect: async () => client } as unknown as Pool;
}

test("consecutiveFailures = 0 lúc vừa bootstrap (nhịp đầu thành công)", async () => {
  const { pool } = makeFakePool({});
  const handle = startSessionReleaseCron(SESSION_RELEASE_JOB, PARAMS, pool, makeLogger());
  try {
    await flushMicrotasks();
    assert.equal(handle.consecutiveFailures(), 0);
  } finally {
    handle.stop();
  }
});

test("lỗi LIÊN TIẾP ⇒ chuỗi cộng dồn 1 → 2 → 3 (đúng hình dạng sự cố 2026-09-09)", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    const state = { fail: true, lockGranted: true };
    const handle = startSessionReleaseCron(SESSION_RELEASE_JOB, PARAMS, makeToggleablePool(state), makeLogger());
    try {
      await flushMicrotasks();
      assert.equal(handle.consecutiveFailures(), 1, "nhịp bootstrap lỗi phải tính là 1");

      mock.timers.tick(SESSION_RELEASE_JOB.intervalMs);
      await flushMicrotasks();
      assert.equal(handle.consecutiveFailures(), 2);

      mock.timers.tick(SESSION_RELEASE_JOB.intervalMs);
      await flushMicrotasks();
      assert.equal(handle.consecutiveFailures(), 3, "tới đây cron-liveness mới được phép báo đỏ");
    } finally {
      handle.stop();
    }
  } finally {
    mock.timers.reset();
  }
});

test("một nhịp THÀNH CÔNG reset chuỗi về 0 — lỗi thoáng qua không được dồn mãi", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    const state = { fail: true, lockGranted: true };
    const handle = startSessionReleaseCron(SESSION_RELEASE_JOB, PARAMS, makeToggleablePool(state), makeLogger());
    try {
      await flushMicrotasks();
      mock.timers.tick(SESSION_RELEASE_JOB.intervalMs);
      await flushMicrotasks();
      assert.equal(handle.consecutiveFailures(), 2, "tiền đề: đang có chuỗi lỗi thật");

      state.fail = false;
      mock.timers.tick(SESSION_RELEASE_JOB.intervalMs);
      await flushMicrotasks();
      assert.equal(handle.consecutiveFailures(), 0, "DB khỏi lại ⇒ phải quên chuỗi cũ, nếu không sẽ báo đỏ một sự cố đã hết");
    } finally {
      handle.stop();
    }
  } finally {
    mock.timers.reset();
  }
});

test("MẤT LOCK GIỮ NGUYÊN chuỗi — không reset, không cộng (reviewer bắt 2026-09-09)", async () => {
  // Bản đầu RESET ở đây, và đó là lỗ hổng thật: chạy nhiều replica mà quyền
  // thắng advisory lock luân phiên thì một job hỏng vĩnh viễn sẽ không replica
  // nào đạt nổi 3 nhịp LIÊN TIẾP — cảnh báo bị NUỐT, đúng thứ tính năng này
  // sinh ra để chống. Lỡ nhịp không mang thông tin gì về sức khoẻ, nên câu trả
  // lời đúng là "giữ nguyên", không phải "reset" cũng không phải "cộng".
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    const state = { fail: true, lockGranted: true };
    const handle = startSessionReleaseCron(SESSION_RELEASE_JOB, PARAMS, makeToggleablePool(state), makeLogger());
    try {
      await flushMicrotasks();
      assert.equal(handle.consecutiveFailures(), 1, "tiền đề: đã có 1 nhịp lỗi");

      state.lockGranted = false;
      mock.timers.tick(SESSION_RELEASE_JOB.intervalMs);
      await flushMicrotasks();
      assert.equal(handle.consecutiveFailures(), 1, "lỡ nhịp KHÔNG được xoá lịch sử lỗi");

      mock.timers.tick(SESSION_RELEASE_JOB.intervalMs);
      await flushMicrotasks();
      assert.equal(handle.consecutiveFailures(), 1, "lỡ nhịp lần nữa cũng không cộng — nó không phải lỗi");
    } finally {
      handle.stop();
    }
  } finally {
    mock.timers.reset();
  }
});

test("lỗi XEN KẼ lỡ nhịp VẪN dồn tới ngưỡng — đây là ca cụm nhiều replica", async () => {
  // Kịch bản reviewer nêu: hai replica thay nhau thắng lock, job hỏng vĩnh viễn.
  // Mô phỏng từ góc nhìn MỘT replica: lỗi · lỡ · lỗi · lỡ · lỗi. Nếu lỡ nhịp
  // reset chuỗi thì replica này mãi mãi kẹt ở 1 và Kuma không bao giờ đỏ.
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    const state = { fail: true, lockGranted: true };
    const handle = startSessionReleaseCron(SESSION_RELEASE_JOB, PARAMS, makeToggleablePool(state), makeLogger());
    try {
      await flushMicrotasks();
      for (const lockGranted of [false, true, false, true]) {
        state.lockGranted = lockGranted;
        mock.timers.tick(SESSION_RELEASE_JOB.intervalMs);
        await flushMicrotasks();
      }
      assert.equal(
        handle.consecutiveFailures(),
        3,
        "3 nhịp CHẠY ĐƯỢC đều lỗi ⇒ phải đạt ngưỡng, dù xen giữa là những nhịp lỡ lock",
      );
    } finally {
      handle.stop();
    }
  } finally {
    mock.timers.reset();
  }
});
