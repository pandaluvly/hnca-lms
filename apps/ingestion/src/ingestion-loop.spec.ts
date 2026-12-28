import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { runIngestionLoop, type IngestionLoopDeps } from "./ingestion-loop.js";
import type { IngestionRunResult } from "./ingestion-run.js";

type Step = IngestionRunResult | Error;

/**
 * Dựng vòng lặp với `runOnce` theo kịch bản và `sleep` giả: sleep không chờ
 * thật, chỉ đếm; hết kịch bản thì abort để vòng lặp dừng.
 */
function harness(steps: Step[], opts: { kuma?: boolean; abortDuringRun?: number } = {}) {
  const controller = new AbortController();
  const calls = { runs: 0, pushes: [] as number[], sleeps: [] as number[], inFlight: 0, maxInFlight: 0 };
  const logs: string[] = [];
  const deps: IngestionLoopDeps = {
    runOnce: async () => {
      const i = calls.runs++;
      calls.inFlight += 1;
      calls.maxInFlight = Math.max(calls.maxInFlight, calls.inFlight);
      await Promise.resolve();
      if (opts.abortDuringRun === i) controller.abort();
      calls.inFlight -= 1;
      const step = steps[i];
      if (step instanceof Error) throw step;
      return step;
    },
    sleep: async (ms) => {
      calls.sleeps.push(ms);
      if (calls.runs >= steps.length) controller.abort();
    },
    pushHeartbeat: opts.kuma === false ? undefined : async () => void calls.pushes.push(calls.runs - 1),
    intervalMs: 600_000,
    signal: controller.signal,
    log: (l) => logs.push(l),
  };
  return { deps, calls, logs, controller };
}

describe("runIngestionLoop", () => {
  it("lượt ném lỗi không dừng vòng lặp — lượt sau vẫn chạy", async () => {
    const h = harness([new TypeError("x"), { errorCount: 0 }]);
    await runIngestionLoop(h.deps);
    assert.equal(h.calls.runs, 2);
    assert.ok(h.logs.some((l) => l.includes("outcome=failed error=TypeError")));
  });

  it("heartbeat chỉ đẩy sau lượt sạch, không đẩy khi lượt ném lỗi hoặc có lỗi từng phần", async () => {
    const h = harness([{ errorCount: 0 }, new Error("boom"), { errorCount: 2 }, { errorCount: 0 }]);
    await runIngestionLoop(h.deps);
    assert.deepEqual(h.calls.pushes, [0, 3]);
  });

  it("KUMA_PUSH_URL trống (pushHeartbeat undefined) ⇒ vẫn chạy, không đẩy", async () => {
    const h = harness([{ errorCount: 0 }, { errorCount: 0 }], { kuma: false });
    await runIngestionLoop(h.deps);
    assert.equal(h.calls.runs, 2);
    assert.deepEqual(h.calls.pushes, []);
  });

  it("đẩy heartbeat lỗi không dừng vòng lặp", async () => {
    const h = harness([{ errorCount: 0 }, { errorCount: 0 }]);
    h.deps.pushHeartbeat = async () => {
      throw new Error("down");
    };
    await runIngestionLoop(h.deps);
    assert.equal(h.calls.runs, 2);
    assert.ok(h.logs.some((l) => l.includes("heartbeat push failed")));
  });

  it("không chồng lượt; nghỉ đúng interval giữa hai lượt", async () => {
    const h = harness([{ errorCount: 0 }, { errorCount: 0 }, { errorCount: 0 }]);
    await runIngestionLoop(h.deps);
    assert.equal(h.calls.maxInFlight, 1);
    assert.deepEqual(h.calls.sleeps, [600_000, 600_000, 600_000]);
  });

  it("abort (SIGTERM) giữa lượt ⇒ lượt đó chạy xong, không ngủ, không bắt đầu lượt mới", async () => {
    const h = harness([{ errorCount: 0 }, { errorCount: 0 }, { errorCount: 0 }], { abortDuringRun: 1 });
    await runIngestionLoop(h.deps);
    assert.equal(h.calls.runs, 2);
    assert.deepEqual(h.calls.sleeps, [600_000]);
    assert.equal(h.logs.at(-1), "[ingestion-loop] stopped");
  });

  it("abort trước khi bắt đầu ⇒ không chạy lượt nào", async () => {
    const h = harness([{ errorCount: 0 }]);
    h.controller.abort();
    await runIngestionLoop(h.deps);
    assert.equal(h.calls.runs, 0);
  });

  it("log lượt lỗi không chứa message của lỗi", async () => {
    const h = harness([new Error("secret-from-outside")]);
    await runIngestionLoop(h.deps);
    assert.ok(h.logs.every((l) => !l.includes("secret-from-outside")));
  });
});
