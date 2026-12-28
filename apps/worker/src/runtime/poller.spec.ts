import assert from "node:assert/strict";
import { test } from "node:test";
import type { Pool } from "pg";
import { RETRY_MATRIX } from "../config/constants.js";
import { MAX_ADAPTIVE_BACKOFF_MS } from "../config/constants.js";
import type { ExternalEffectPollerConfig, InTransactionPollerConfig, SettleFailureOutcome } from "./poller.js";
import { Poller, computeNextPollDelay } from "./poller.js";

interface Item {
  id: number;
  attempts: number;
  correlation_id: string | null;
}

function makeFakePool() {
  const client = {
    query: async (_sql: string) => ({ rows: [], rowCount: 0 }),
    release: () => {},
  };
  return { connect: async () => client } as unknown as Pool;
}

// v2 — TÁCH `createTrackedConfig` cũ thành 2 helper riêng theo đúng nhánh
// (`.ai/PLAN-worker-poller-v2.md` §4): `PollerConfig<T>` giờ là discriminated
// union, `Partial<PollerConfig<T>>` phân phối trên union sẽ gãy type (field
// của nhánh này lẫn field `?: never` của nhánh kia) — không thể dùng chung 1
// helper `Partial` như Phase 0 nữa.

function createInTransactionConfig(
  overrides: Partial<InTransactionPollerConfig<Item>> & Pick<InTransactionPollerConfig<Item>, "claim">,
) {
  const calls = {
    dedupe: [] as Item[],
    settlePublished: [] as Item[],
    assertFence: [] as Item[],
    execute: [] as Item[],
    settleSuccess: [] as Item[],
    settleFailure: [] as { item: Item; outcome: SettleFailureOutcome }[],
    releaseLease: [] as Item[],
    onLoopError: [] as Error[],
  };

  const config: InTransactionPollerConfig<Item> = {
    hasExternalEffect: false,
    consumerName: "test_consumer",
    pollIntervalMs: 1_000,
    batchSize: 10,
    leaseTtlSec: 60,
    retryPolicyFor: overrides.retryPolicyFor ?? (() => RETRY_MATRIX.outbox_dispatch),
    claim: overrides.claim,
    dedupe:
      overrides.dedupe ??
      (async (item) => {
        calls.dedupe.push(item);
        return true;
      }),
    settlePublished:
      overrides.settlePublished ??
      (async (item) => {
        calls.settlePublished.push(item);
      }),
    assertFence:
      overrides.assertFence ??
      (async (item) => {
        calls.assertFence.push(item);
        return true;
      }),
    execute:
      overrides.execute ??
      (async (item) => {
        calls.execute.push(item);
      }),
    settleSuccess:
      overrides.settleSuccess ??
      (async (item) => {
        calls.settleSuccess.push(item);
      }),
    settleFailure:
      overrides.settleFailure ??
      (async (item, _tx, outcome) => {
        calls.settleFailure.push({ item, outcome });
      }),
    releaseLease:
      overrides.releaseLease ??
      (async (item) => {
        calls.releaseLease.push(item);
      }),
    onLoopError:
      overrides.onLoopError ??
      ((err) => {
        calls.onLoopError.push(err);
      }),
  };

  return { config, calls };
}

function createExternalEffectConfig(
  overrides: Partial<ExternalEffectPollerConfig<Item>> & Pick<ExternalEffectPollerConfig<Item>, "claim">,
) {
  const calls = {
    performExternalEffect: [] as Item[],
    // Ghi lại cả `leaseToken` — cần cho test threading `currentLeaseToken`
    // (bảng §5: `releaseUnfinishedLeases` truyền đúng token của batch hiện tại).
    recordEffectResult: [] as { item: Item; leaseToken: string; result: { ok: true } | { ok: false; outcome: SettleFailureOutcome } }[],
    releaseLease: [] as Item[],
    onLoopError: [] as Error[],
  };

  const config: ExternalEffectPollerConfig<Item> = {
    hasExternalEffect: true,
    consumerName: "test_consumer",
    pollIntervalMs: 1_000,
    batchSize: 10,
    leaseTtlSec: 60,
    retryPolicyFor: overrides.retryPolicyFor ?? (() => RETRY_MATRIX.outbox_dispatch),
    claim: overrides.claim,
    performExternalEffect:
      overrides.performExternalEffect ??
      (async (item) => {
        calls.performExternalEffect.push(item);
      }),
    recordEffectResult:
      overrides.recordEffectResult ??
      (async (item, _tx, leaseToken, result) => {
        calls.recordEffectResult.push({ item, leaseToken, result });
      }),
    releaseLease:
      overrides.releaseLease ??
      (async (item) => {
        calls.releaseLease.push(item);
      }),
    onLoopError:
      overrides.onLoopError ??
      ((err) => {
        calls.onLoopError.push(err);
      }),
  };

  return { config, calls };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000, intervalMs = 5): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor: timeout chờ điều kiện");
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

const item = (over: Partial<Item> = {}): Item => ({ id: 1, attempts: 0, correlation_id: "corr-1", ...over });

// =============================================================================
// Nhánh InTransactionPollerConfig — Y HỆT Phase 0, 0 THAY ĐỔI ASSERTION.
// Chỉ đổi cách dựng config (helper mới) theo DoD `.ai/PLAN-worker-poller-v2.md`.
// =============================================================================

// --- WRK-IDEM-01/WRK-IDEM-02: dedupe rowCount=0 -> chỉ settle, không execute ---

test("WRK-IDEM-01/WRK-IDEM-02: dedupe=false (đã xử lý trước đó) -> chỉ settlePublished, KHÔNG gọi execute", async () => {
  const it = item();
  const { config, calls } = createInTransactionConfig({
    claim: async () => [it],
    dedupe: async () => false,
  });
  // BUG (phát hiện lúc chạy test thật trên máy Panda, không phải review tĩnh):
  // `claim` ở trên trả về [it] MÃI MÃI (không có state để trả rỗng ở lần
  // sau). sleepFn cũ `async () => {}` KHÔNG dừng poller và KHÔNG có timer
  // thật nào (chỉ resolve microtask ngay) -> loop() spin vô hạn thuần bằng
  // microtask, "đói" (starve) timer thật của `waitFor()` (dùng setTimeout),
  // khiến cả process treo cứng — không phải deadlock DB, mà là JS event loop
  // không bao giờ nhường cho timer phase. Sửa bằng cách để sleepFn tự dừng
  // poller sau đúng 1 vòng (giống mọi test khác trong file này) -> loop() chỉ
  // chạy hữu hạn bước rồi thoát, không starve timer.
  const poller = new Poller(makeFakePool(), config, async () => {
    poller.stopAcceptingNewBatches();
  });
  poller.start();
  await waitFor(() => calls.settlePublished.length === 1);

  assert.equal(calls.execute.length, 0);
  assert.equal(calls.settleSuccess.length, 0);
  assert.deepEqual(calls.settlePublished[0], it);

  // `sleepFn` gọi `stopAcceptingNewBatches()` nhưng KHÔNG tự đóng loopPromise
  // — phải tự `await waitUntilIdle()` ở đây (giống mọi test khác trong file
  // này) để test function không return trong khi loop() còn 1 nhịp dở dang.
  // Thiếu bước này khiến node:test báo "Promise resolution is still pending
  // but the event loop has already resolved" ở CUỐI FILE (phát hiện lúc chạy
  // test thật trên máy Panda — loop chưa kịp resolve khi process muốn thoát).
  await poller.waitUntilIdle();
});

// --- WRK-CLAIM-03: fence fail -> ROLLBACK, không ghi gì cả -------------------

test("WRK-CLAIM-03: assertFence=false (lease đã bị reclaim) -> KHÔNG gọi execute/settleSuccess/settleFailure/settlePublished", async () => {
  const it = item();
  const { config, calls } = createInTransactionConfig({
    claim: async () => [it],
    assertFence: async () => false,
  });
  const poller = new Poller(makeFakePool(), config, async () => {
    poller.stopAcceptingNewBatches();
  });
  poller.start();
  await poller.waitUntilIdle();

  assert.equal(calls.execute.length, 0);
  assert.equal(calls.settleSuccess.length, 0);
  assert.equal(calls.settleFailure.length, 0);
  assert.equal(calls.settlePublished.length, 0);
});

// --- Nhánh thành công ---------------------------------------------------------

test("execute thành công -> settleSuccess được gọi, settleFailure KHÔNG được gọi", async () => {
  const it = item();
  const { config, calls } = createInTransactionConfig({ claim: async () => [it] });
  const poller = new Poller(makeFakePool(), config, async () => {
    poller.stopAcceptingNewBatches();
  });
  poller.start();
  await poller.waitUntilIdle();

  assert.equal(calls.execute.length, 1);
  assert.equal(calls.settleSuccess.length, 1);
  assert.equal(calls.settleFailure.length, 0);
});

// --- Nhánh thất bại: retryable, còn lượt -------------------------------------

test("execute throw lỗi retryable, còn lượt attempts -> settleFailure(deadLetter=false, nextAttemptAt là Date, metadata=null)", async () => {
  const it = item({ attempts: 0 }); // maxAttempts của outbox_dispatch = 5 -> attempts+1=1, còn xa ngưỡng
  const { config, calls } = createInTransactionConfig({
    claim: async () => [it],
    execute: async () => {
      throw Object.assign(new Error("n8n unreachable"), { code: "ECONNREFUSED" }); // retryable (network)
    },
  });
  const poller = new Poller(makeFakePool(), config, async () => {
    poller.stopAcceptingNewBatches();
  });
  poller.start();
  await poller.waitUntilIdle();

  assert.equal(calls.settleFailure.length, 1);
  const outcome = calls.settleFailure[0]!.outcome;
  assert.equal(outcome.deadLetter, false);
  assert.equal(outcome.attempts, 1);
  assert.ok(outcome.nextAttemptAt instanceof Date);
  assert.equal(outcome.metadata, null);
});

// --- Nhánh thất bại: terminal -> dead-letter ngay lập tức --------------------

test("execute throw lỗi terminal (HTTP 400) -> settleFailure(deadLetter=true, nextAttemptAt=null, metadata đầy đủ)", async () => {
  const it = item({ attempts: 0, correlation_id: "corr-xyz" });
  const { config, calls } = createInTransactionConfig({
    claim: async () => [it],
    execute: async () => {
      throw Object.assign(new Error("payload sai định dạng"), { status: 400 });
    },
  });
  const poller = new Poller(makeFakePool(), config, async () => {
    poller.stopAcceptingNewBatches();
  });
  poller.start();
  await poller.waitUntilIdle();

  const outcome = calls.settleFailure[0]!.outcome;
  assert.equal(outcome.deadLetter, true);
  assert.equal(outcome.nextAttemptAt, null);
  assert.ok(outcome.metadata);
  assert.equal(outcome.metadata!.correlation_id, "corr-xyz");
  assert.equal(outcome.metadata!.consumer_name, "test_consumer");
  // Regression: dead_letter_metadata.attempts PHẢI khớp outcome.attempts
  // (item.attempts+1) — bug lệch-1 phát hiện ở review code thật (dùng nhầm
  // item.attempts CHƯA tăng khi build metadata).
  assert.equal(outcome.metadata!.attempts, outcome.attempts);
});

// --- Nhánh thất bại: retryable nhưng đã cạn attempts -> dead-letter ----------

test("lỗi retryable nhưng attempts+1 >= maxAttempts -> vẫn dead-letter (không retry vô hạn)", async () => {
  const maxAttempts = RETRY_MATRIX.outbox_dispatch.maxAttempts; // 5
  const it = item({ attempts: maxAttempts - 1 }); // attempts+1 === maxAttempts
  const { config, calls } = createInTransactionConfig({
    claim: async () => [it],
    execute: async () => {
      throw Object.assign(new Error("timeout"), {});
    },
  });
  const poller = new Poller(makeFakePool(), config, async () => {
    poller.stopAcceptingNewBatches();
  });
  poller.start();
  await poller.waitUntilIdle();

  const outcome = calls.settleFailure[0]!.outcome;
  assert.equal(outcome.deadLetter, true);
  assert.equal(outcome.attempts, maxAttempts);
});

// --- releaseUnfinishedLeases: chỉ nhả lease item CHƯA settle -----------------

test("releaseUnfinishedLeases: chỉ nhả lease item CHƯA settle trong batch hiện tại, không đụng item đã xong", async () => {
  const item1 = item({ id: 1 });
  const item2 = item({ id: 2 });

  let openGate: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    openGate = resolve;
  });

  const { config, calls } = createInTransactionConfig({
    claim: async () => [item1, item2],
    execute: async (target) => {
      if (target.id === 2) {
        await gate; // giữ item2 "đang xử lý" cho tới khi test chủ động mở gate
      }
    },
  });

  const pool = makeFakePool();
  // BUG (phát hiện lúc chạy test thật, lần 2): `claim` trả [item1, item2] MÃI
  // MÃI (không có state đánh dấu đã claim). sleepFn cũ `async () => {}` KHÔNG
  // dừng poller sau round 1 -> ngay khi `gate` mở, loop() claim LẠI y hệt 2
  // item đó vô hạn lần (round 2, 3, 4, ... không còn bị gate chặn nữa vì
  // Promise đã resolved) — cùng họ bug microtask-starvation như WRK-IDEM-01
  // (không hẳn treo cứng lần này vì round 1 có yield thật qua `gate`, nhưng
  // vẫn chạy nền vô tận, khiến node:test báo "Promise resolution is still
  // pending" ở cuối file). Sửa bằng đúng pattern dùng xuyên suốt file này:
  // sleepFn tự dừng poller ngay sau khi round 1 (batch đầu tiên) xử lý xong —
  // đảm bảo `claim()` chỉ được gọi ĐÚNG 1 LẦN trong suốt test.
  const poller = new Poller(pool, config, async () => {
    poller.stopAcceptingNewBatches();
  });
  poller.start();

  // item1 không bị gate nên settle gần như ngay; item2 còn treo ở gate.
  await waitFor(() => calls.settleSuccess.some((i) => i.id === 1));
  assert.equal(calls.releaseLease.length, 0);

  await poller.releaseUnfinishedLeases();
  assert.deepEqual(
    calls.releaseLease.map((i) => i.id),
    [2],
  );

  openGate(); // dọn dẹp — để item2 hoàn tất, tránh unhandled rejection/promise treo
  await waitFor(() => calls.settleSuccess.some((i) => i.id === 2));
  poller.stopAcceptingNewBatches();
  await poller.waitUntilIdle();
});

// --- WRK-OPS-06: adaptive backoff --------------------------------------------

test("WRK-OPS-06: batch rỗng liên tiếp -> interval tăng dần (nhân đôi) tới trần MAX_ADAPTIVE_BACKOFF_MS", () => {
  const base = 2_000; // giống poller outbox thật (§2.3)
  let delay = base;
  delay = computeNextPollDelay(delay, true, base);
  assert.equal(delay, 4_000);
  delay = computeNextPollDelay(delay, true, base);
  assert.equal(delay, 8_000);
  delay = computeNextPollDelay(delay, true, base);
  assert.equal(delay, MAX_ADAPTIVE_BACKOFF_MS); // 16_000 bị cap về 15_000
  delay = computeNextPollDelay(delay, true, base);
  assert.equal(delay, MAX_ADAPTIVE_BACKOFF_MS); // giữ nguyên ở trần
});

test("WRK-OPS-06: batch có việc -> reset ngay về interval gốc bất kể đang backoff cao", () => {
  const base = 2_000;
  const delay = computeNextPollDelay(MAX_ADAPTIVE_BACKOFF_MS, false, base);
  assert.equal(delay, base);
});

// --- Lỗi hạ tầng trong loop() KHÔNG được reject ra ngoài ---------------------
// Trước fix (review code thật): lỗi throw trong claim/withTransaction bubble
// thẳng ra khỏi `loop()`, làm `this.loopPromise` reject. Nếu không ai `await
// waitUntilIdle()` đúng lúc lỗi xảy ra (bình thường — loop chạy nền), Node
// coi là unhandled rejection và mặc định GIẾT CẢ PROCESS vì 1 lỗi DB thoáng
// qua — sai tinh thần Forbidden #18. Test dưới chứng minh loop dừng êm thay vì reject.

test("loop(): lỗi hạ tầng (claim throw) -> loop dừng êm, waitUntilIdle() KHÔNG reject, lastError + onLoopError đều nhận đúng lỗi", async () => {
  const boom = new Error("DB mất kết nối giữa transaction");
  const { config, calls } = createInTransactionConfig({
    claim: async () => {
      throw boom;
    },
  });
  const poller = new Poller(makeFakePool(), config, async () => {});
  poller.start();

  await assert.doesNotReject(poller.waitUntilIdle());
  assert.equal(poller.lastError, boom);
  // onLoopError() BẮT BUỘC (không optional trong PollerConfig) — đây là tín
  // hiệu thật Phase 1+ phải wire vào log/metric/readyz, không chỉ lưu nội bộ
  // `_lastError` (mà không ai đọc) — xem comment ở PollerConfig.onLoopError.
  assert.deepEqual(calls.onLoopError, [boom]);
});

test("loop(): onLoopError() tự nó throw -> vẫn không làm loop chết theo kiểu unhandled rejection (nuốt lỗi bọc riêng)", async () => {
  const boom = new Error("claim lỗi hạ tầng");
  const { config } = createInTransactionConfig({
    claim: async () => {
      throw boom;
    },
    onLoopError: () => {
      throw new Error("bug giả lập trong chính onLoopError()");
    },
  });
  const poller = new Poller(makeFakePool(), config, async () => {});
  poller.start();

  await assert.doesNotReject(poller.waitUntilIdle());
  assert.equal(poller.lastError, boom);
});

// =============================================================================
// Nhánh ExternalEffectPollerConfig — MỚI (v2), bảng test bắt buộc
// `.ai/PLAN-worker-poller-v2.md` §5.
// =============================================================================

test("external-effect: thành công -> gọi ĐÚNG THỨ TỰ performExternalEffect rồi recordEffectResult({ok:true}), leaseToken khớp token `claim()` nhận được", async () => {
  const it = item();
  const order: string[] = [];
  let claimedLeaseToken = "";
  const { config, calls } = createExternalEffectConfig({
    claim: async (_client, _batchSize, leaseToken) => {
      claimedLeaseToken = leaseToken;
      return [it];
    },
    performExternalEffect: async () => {
      order.push("performExternalEffect");
    },
    recordEffectResult: async (recordedItem, _tx, leaseToken, result) => {
      order.push("recordEffectResult");
      calls.recordEffectResult.push({ item: recordedItem, leaseToken, result });
    },
  });
  const poller = new Poller(makeFakePool(), config, async () => {
    poller.stopAcceptingNewBatches();
  });
  poller.start();
  await poller.waitUntilIdle();

  assert.deepEqual(order, ["performExternalEffect", "recordEffectResult"]);
  assert.equal(calls.recordEffectResult.length, 1);
  assert.deepEqual(calls.recordEffectResult[0]!.result, { ok: true });
  // Khoá thật sự việc `recordEffectResult` nhận ĐÚNG `leaseToken` mà `claim()`
  // của chính batch đó vừa nhận — không phải string rỗng/token của batch khác
  // (trước đây chỉ ghi field này vào `calls` mà không assert gì, per nit review).
  assert.ok(claimedLeaseToken.length > 0);
  assert.equal(calls.recordEffectResult[0]!.leaseToken, claimedLeaseToken);
});

test("external-effect: performExternalEffect throw lỗi retryable -> recordEffectResult nhận {ok:false, outcome:{deadLetter:false, nextAttemptAt:Date}}", async () => {
  const it = item({ attempts: 0 });
  const { config, calls } = createExternalEffectConfig({
    claim: async () => [it],
    performExternalEffect: async () => {
      throw Object.assign(new Error("n8n unreachable"), { code: "ECONNREFUSED" });
    },
  });
  const poller = new Poller(makeFakePool(), config, async () => {
    poller.stopAcceptingNewBatches();
  });
  poller.start();
  await poller.waitUntilIdle();

  const result = calls.recordEffectResult[0]!.result;
  assert.equal(result.ok, false);
  if (result.ok === false) {
    assert.equal(result.outcome.deadLetter, false);
    assert.equal(result.outcome.attempts, 1);
    assert.ok(result.outcome.nextAttemptAt instanceof Date);
    assert.equal(result.outcome.metadata, null);
  }
});

test("external-effect: performExternalEffect throw lỗi terminal -> recordEffectResult nhận {ok:false, outcome:{deadLetter:true, metadata đầy đủ}} ngay lần đầu", async () => {
  const it = item({ attempts: 0, correlation_id: "corr-xyz" });
  const { config, calls } = createExternalEffectConfig({
    claim: async () => [it],
    performExternalEffect: async () => {
      throw Object.assign(new Error("payload sai định dạng"), { status: 400 });
    },
  });
  const poller = new Poller(makeFakePool(), config, async () => {
    poller.stopAcceptingNewBatches();
  });
  poller.start();
  await poller.waitUntilIdle();

  const result = calls.recordEffectResult[0]!.result;
  assert.equal(result.ok, false);
  if (result.ok === false) {
    assert.equal(result.outcome.deadLetter, true);
    assert.equal(result.outcome.nextAttemptAt, null);
    assert.ok(result.outcome.metadata);
    assert.equal(result.outcome.metadata!.correlation_id, "corr-xyz");
    // Regression y hệt bản in-transaction (dòng ~219 phía trên): khoá lại ca
    // lệch-1 giữa `dead_letter_metadata.attempts` và `outcome.attempts` — nêu
    // ở nit review code thật (bản trước thiếu assert này ở nhánh external-effect).
    assert.equal(result.outcome.metadata!.attempts, result.outcome.attempts);
  }
});

test("external-effect: lỗi retryable nhưng attempts+1 >= maxAttempts -> vẫn deadLetter:true (không retry vô hạn)", async () => {
  const maxAttempts = RETRY_MATRIX.outbox_dispatch.maxAttempts;
  const it = item({ attempts: maxAttempts - 1 });
  const { config, calls } = createExternalEffectConfig({
    claim: async () => [it],
    performExternalEffect: async () => {
      throw Object.assign(new Error("timeout"), {});
    },
  });
  const poller = new Poller(makeFakePool(), config, async () => {
    poller.stopAcceptingNewBatches();
  });
  poller.start();
  await poller.waitUntilIdle();

  const result = calls.recordEffectResult[0]!.result;
  assert.equal(result.ok, false);
  if (result.ok === false) {
    assert.equal(result.outcome.deadLetter, true);
    assert.equal(result.outcome.attempts, maxAttempts);
  }
});

test("external-effect: performExternalEffect throw ĐỒNG BỘ (không phải rejected promise) -> vẫn bị bắt như promise reject (khoá hành vi)", async () => {
  const it = item();
  const { config, calls } = createExternalEffectConfig({
    claim: async () => [it],
    // Cố tình KHÔNG `async` — throw xảy ra NGAY lúc gọi hàm, không phải lúc
    // 1 promise trả về sau đó reject.
    performExternalEffect: ((): never => {
      throw new Error("sync boom");
    }) as unknown as ExternalEffectPollerConfig<Item>["performExternalEffect"],
  });
  const poller = new Poller(makeFakePool(), config, async () => {
    poller.stopAcceptingNewBatches();
  });
  poller.start();
  await poller.waitUntilIdle();

  assert.equal(calls.recordEffectResult.length, 1);
  assert.equal(calls.recordEffectResult[0]!.result.ok, false);
});

test("external-effect: recordEffectResult (TX-B) throw lỗi hạ tầng -> bubble lên loop(), onLoopError được gọi", async () => {
  const it = item();
  const boom = new Error("DB mất kết nối lúc ghi kết quả effect");
  const { config, calls } = createExternalEffectConfig({
    claim: async () => [it],
    recordEffectResult: async () => {
      throw boom;
    },
  });
  const poller = new Poller(makeFakePool(), config, async () => {});
  poller.start();

  await assert.doesNotReject(poller.waitUntilIdle());
  assert.equal(poller.lastError, boom);
  assert.deepEqual(calls.onLoopError, [boom]);
});

test("external-effect: retryPolicyFor(item) khác nhau theo event_type -> mỗi item dùng đúng maxAttempts của chính nó", async () => {
  interface ItemWithType extends Item {
    event_type: string;
  }

  // Giá trị `attempts` chọn CỐ Ý để mỗi item nằm ĐÚNG ngưỡng dead-letter của
  // policy CỦA RIÊNG NÓ nhưng KHÔNG PHẢI của policy kia — nếu engine lỡ áp
  // dùng chung 1 policy cho cả batch (bug thật có thể xảy ra nếu code quên
  // gọi `retryPolicyFor(item)` theo từng item), y hệt phát hiện ở review code
  // thật (bản trước dùng `attempts` không phân biệt được ca này — 2 policy
  // cho cùng 1 giá trị attempts đều ra cùng kết luận deadLetter).
  const fastItem: ItemWithType = { id: 1, attempts: 4, correlation_id: null, event_type: "outbox_dispatch" }; // attempts+1=5 === maxAttempts(outbox_dispatch) -> deadLetter ĐÚNG phải true; nếu lỡ áp payment_inbox (max=8) -> false (lộ bug)
  const slowItem: ItemWithType = { id: 2, attempts: 6, correlation_id: null, event_type: "payment_inbox" }; // attempts+1=7 < maxAttempts(payment_inbox)=8 -> deadLetter ĐÚNG phải false; nếu lỡ áp outbox_dispatch (max=5) -> true (lộ bug)

  const results: { id: number; result: { ok: true } | { ok: false; outcome: SettleFailureOutcome } }[] = [];

  const config: ExternalEffectPollerConfig<ItemWithType> = {
    hasExternalEffect: true,
    consumerName: "test_consumer",
    pollIntervalMs: 1_000,
    batchSize: 10,
    leaseTtlSec: 60,
    retryPolicyFor: (it) => (it.event_type === "payment_inbox" ? RETRY_MATRIX.payment_inbox : RETRY_MATRIX.outbox_dispatch),
    claim: async () => [fastItem, slowItem],
    performExternalEffect: async () => {
      throw Object.assign(new Error("timeout"), {});
    },
    recordEffectResult: async (it, _tx, _leaseToken, result) => {
      results.push({ id: it.id, result });
    },
    releaseLease: async () => {},
    onLoopError: () => {},
  };

  const poller = new Poller(makeFakePool(), config, async () => {
    poller.stopAcceptingNewBatches();
  });
  poller.start();
  await poller.waitUntilIdle();

  const fastResult = results.find((r) => r.id === 1)!.result;
  const slowResult = results.find((r) => r.id === 2)!.result;
  // fastItem: attempts+1=5 === maxAttempts(outbox_dispatch)=5 -> hết lượt, dead-letter.
  // Nếu engine lỡ áp nhầm policy payment_inbox (max=8) cho item này -> 5>=8
  // false -> assert này FAIL, lộ đúng bug "dùng chung 1 policy cho cả batch".
  assert.equal(fastResult.ok, false);
  if (fastResult.ok === false) assert.equal(fastResult.outcome.deadLetter, true);
  // slowItem: attempts+1=7 < maxAttempts(payment_inbox)=8 -> còn lượt, retry tiếp.
  // Nếu engine lỡ áp nhầm policy outbox_dispatch (max=5) cho item này -> 7>=5
  // true -> assert này FAIL, lộ đúng bug theo chiều ngược lại.
  assert.equal(slowResult.ok, false);
  if (slowResult.ok === false) {
    assert.equal(slowResult.outcome.deadLetter, false);
    // baseMs khác nhau rõ (5_000 vs 60_000) giữa 2 policy — thêm 1 lớp xác
    // nhận độc lập với deadLetter, theo đúng gợi ý review code thật.
    assert.ok(slowResult.outcome.nextAttemptAt instanceof Date);
    const deltaMs = slowResult.outcome.nextAttemptAt!.getTime() - Date.now();
    assert.ok(deltaMs > RETRY_MATRIX.outbox_dispatch.maxMs, "nextAttemptAt phải dùng baseMs/maxMs của payment_inbox, không phải outbox_dispatch");
  }
});

// --- releaseUnfinishedLeases + effectInFlightIds -----------------------------

test("external-effect: releaseUnfinishedLeases() gọi trong lúc performExternalEffect đang bay -> KHÔNG nhả lease item đó, CÓ nhả lease item khác trong batch chưa tới lượt", async () => {
  const item1 = item({ id: 1 });
  const item2 = item({ id: 2 });

  let openGate: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    openGate = resolve;
  });

  const { config, calls } = createExternalEffectConfig({
    claim: async () => [item1, item2],
    performExternalEffect: async (target) => {
      // Override thay hẳn hook mặc định (vốn tự push vào `calls.performExternalEffect`)
      // — phải tự ghi lại ở đây, nếu không `waitFor` bên dưới treo vô thời hạn
      // vì mảng theo dõi không bao giờ có phần tử (phát hiện lúc chạy test thật).
      calls.performExternalEffect.push(target);
      if (target.id === 1) {
        await gate; // giữ item1 "đang bay effect" cho tới khi test mở gate
      }
    },
  });

  const poller = new Poller(makeFakePool(), config, async () => {
    poller.stopAcceptingNewBatches();
  });
  poller.start();

  // Loop xử lý TUẦN TỰ trong batch (`for (const item of batch) { await
  // this.processOne(...) }`) — item2 CHƯA từng được xử lý (chưa gọi
  // performExternalEffect) khi item1 còn treo ở gate. Đây chính là ca "item
  // khác trong batch CHƯA settle VÀ chưa bắt đầu effect" ở bảng §5.
  await waitFor(() => calls.performExternalEffect.some((i) => i.id === 1));
  assert.equal(calls.performExternalEffect.some((i) => i.id === 2), false);

  await poller.releaseUnfinishedLeases();
  assert.deepEqual(
    calls.releaseLease.map((i) => i.id),
    [2],
  );

  openGate(); // dọn dẹp
  await waitFor(() => calls.recordEffectResult.some((c) => c.item.id === 1));
  poller.stopAcceptingNewBatches();
  await poller.waitUntilIdle();
});

test("external-effect: releaseUnfinishedLeases() gọi trong lúc TX-B (recordEffectResult) đang bay -> VẪN KHÔNG nhả lease item đó", async () => {
  const it = item();

  let openGate: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    openGate = resolve;
  });

  const { config, calls } = createExternalEffectConfig({
    claim: async () => [it],
    recordEffectResult: async (recordedItem, _tx, leaseToken, result) => {
      await gate; // giữ TX-B "đang bay" — effect ĐÃ xong, kết quả CHƯA ghi
      calls.recordEffectResult.push({ item: recordedItem, leaseToken, result });
    },
  });

  const poller = new Poller(makeFakePool(), config, async () => {
    poller.stopAcceptingNewBatches();
  });
  poller.start();

  await waitFor(() => calls.performExternalEffect.length === 1);
  // performExternalEffect đã resolve (effect xảy ra thật), TX-B còn treo ở
  // gate — đúng cửa sổ nguy hiểm nhất mà `effectInFlightIds` phải bảo vệ
  // (review vòng 2 blocker: xoá khỏi set quá sớm sẽ để item này bị nhả lease
  // ngay lúc này, khiến TX-B mất fence khi nó chạy xong).
  await poller.releaseUnfinishedLeases();
  assert.equal(calls.releaseLease.length, 0);

  openGate();
  await waitFor(() => calls.recordEffectResult.length === 1);
  await poller.waitUntilIdle();
});

test("external-effect: recordEffectResult (TX-B) throw lỗi hạ tầng, SAU ĐÓ releaseUnfinishedLeases() chạy -> CÓ nhả lease (item đã rời effectInFlightIds, không nằm settledIds)", async () => {
  const it = item();
  const boom = new Error("DB mất kết nối lúc ghi kết quả effect");
  const { config, calls } = createExternalEffectConfig({
    claim: async () => [it],
    recordEffectResult: async () => {
      throw boom;
    },
  });

  const poller = new Poller(makeFakePool(), config, async () => {});
  poller.start();

  // `processExternalEffect` throw -> bubble lên `loop()` -> loop dừng êm
  // (giống mọi lỗi hạ tầng khác). `finally` bên trong `processExternalEffect`
  // đã chạy trước khi exception thoát ra, nên item KHÔNG còn nằm
  // `effectInFlightIds` — và vì `processOne` throw, dòng `settledIds.add()`
  // không bao giờ chạy. Đây LÀ hành vi đúng theo thiết kế (an toàn nhờ fence
  // trong `releaseLease`, không phải nhờ "tránh gọi nó" — xem §1/§2 của plan).
  await assert.doesNotReject(poller.waitUntilIdle());
  assert.equal(poller.lastError, boom);

  await poller.releaseUnfinishedLeases();
  assert.deepEqual(
    calls.releaseLease.map((i) => i.id),
    [it.id],
  );
});
