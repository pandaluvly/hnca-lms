import assert from "node:assert/strict";
import { test } from "node:test";
import type { ManagedPoller } from "./shutdown.js";
import { createShutdownHandler } from "./shutdown.js";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeFakePoller(overrides: Partial<Pick<ManagedPoller, "waitUntilIdle">> = {}) {
  const calls = { stop: 0, waitUntilIdle: 0, releaseUnfinishedLeases: 0 };
  const poller: ManagedPoller = {
    stopAcceptingNewBatches: () => {
      calls.stop++;
    },
    waitUntilIdle:
      overrides.waitUntilIdle ??
      (async () => {
        calls.waitUntilIdle++;
      }),
    releaseUnfinishedLeases: async () => {
      calls.releaseUnfinishedLeases++;
    },
  };
  return { poller, calls };
}

test("WRK-OPS-02: SIGTERM khi đang xử lý (xong trong grace) -> chờ xong rồi exit(0), KHÔNG nhả lease", async () => {
  const { poller, calls } = makeFakePoller({ waitUntilIdle: async () => sleep(5) });
  let readyState = true;
  const exitCalls: number[] = [];
  let poolEndCalls = 0;

  const shutdown = createShutdownHandler({
    pollers: [poller],
    pool: {
      end: async () => {
        poolEndCalls++;
      },
    },
    setReady: (r) => {
      readyState = r;
    },
    gracefulMs: 500,
    exitFn: (code) => exitCalls.push(code),
  });

  await shutdown();

  assert.equal(readyState, false, "readyz phải chuyển false");
  assert.equal(calls.stop, 1, "phải gọi stopAcceptingNewBatches");
  assert.equal(calls.releaseUnfinishedLeases, 0, "xong trong grace -> KHÔNG cần nhả lease");
  assert.deepEqual(exitCalls, [0]);
  assert.equal(poolEndCalls, 1);
});

test("WRK-OPS-03: SIGTERM, handler vượt grace -> nhả lease (attempts không đổi), vẫn đóng pool + exit(0)", async () => {
  let releaseStuck: () => void = () => {};
  const stuckForever = new Promise<void>((resolve) => {
    releaseStuck = resolve;
  });
  const { poller, calls } = makeFakePoller({ waitUntilIdle: () => stuckForever });
  const exitCalls: number[] = [];
  let poolEndCalls = 0;

  const shutdown = createShutdownHandler({
    pollers: [poller],
    pool: {
      end: async () => {
        poolEndCalls++;
      },
    },
    setReady: () => {},
    gracefulMs: 20, // ngắn để test nhanh — handler "vượt grace" ngay
    exitFn: (code) => exitCalls.push(code),
  });

  await shutdown();

  assert.equal(calls.releaseUnfinishedLeases, 1, "hết grace -> PHẢI nhả lease");
  assert.equal(poolEndCalls, 1, "vẫn phải đóng pool dù timeout");
  assert.deepEqual(exitCalls, [0], "exit(0) — shutdown chủ động, không phải lỗi");

  releaseStuck(); // dọn dẹp promise treo, tránh unhandled ở cuối test file
});

test("readyz chuyển false NGAY LẬP TỨC (bước 1), trước khi chờ inflight — không phụ thuộc poller nhanh hay chậm", async () => {
  const { poller } = makeFakePoller({ waitUntilIdle: async () => sleep(50) });
  let readyState = true;
  let readyFlippedBeforeIdleWait = false;

  const shutdown = createShutdownHandler({
    pollers: [poller],
    pool: { end: async () => {} },
    setReady: (r) => {
      readyState = r;
      readyFlippedBeforeIdleWait = true;
    },
    gracefulMs: 500,
    exitFn: () => {},
  });

  const shutdownPromise = shutdown();
  await sleep(0); // nhường 1 tick cho microtask đầu tiên chạy — đủ để bước 1 xảy ra
  assert.equal(readyFlippedBeforeIdleWait, true);
  assert.equal(readyState, false);

  await shutdownPromise;
});

test("gọi shutdown() nhiều lần (SIGTERM + SIGINT trùng) -> chỉ thực thi đúng 1 lần", async () => {
  const { poller } = makeFakePoller();
  const exitCalls: number[] = [];
  let poolEndCalls = 0;

  const shutdown = createShutdownHandler({
    pollers: [poller],
    pool: {
      end: async () => {
        poolEndCalls++;
      },
    },
    setReady: () => {},
    gracefulMs: 100,
    exitFn: (code) => exitCalls.push(code),
  });

  await Promise.all([shutdown(), shutdown(), shutdown()]);

  assert.equal(exitCalls.length, 1);
  assert.equal(poolEndCalls, 1);
});
