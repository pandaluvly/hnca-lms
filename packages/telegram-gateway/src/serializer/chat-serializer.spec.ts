// Test acceptance row 2: Thứ tự per-chat không lẫn & trần 1 msg/s per-chat (cross-core §8.3)
// Counterexample: Khoá toàn cục thay vì per-chat: giữ đúng thứ tự (pass) nhưng test đo chat khác nhau chạy song song ⇒ đỏ vì bị tuần tự hoá.
// Fix: ChatSerializer xử lý song song giữa các chat, tuần tự trên cùng một chat, và áp dụng trần 1 msg/s trên từng chat -> xanh.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ChatSerializer, GlobalLockSerializer } from "./chat-serializer.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("Acceptance Row 2: Per-Chat Serialization, Rate Limiting & Concurrency", () => {
  it("COUNTEREXAMPLE: GlobalLockSerializer làm nghẽn các chat khác nhau (bằng chứng tuần tự hoá nhầm)", async () => {
    const globalSerializer = new GlobalLockSerializer();
    const executionOrder: string[] = [];

    // Chat 1: task mất 60ms
    const p1 = globalSerializer.enqueue("chat_1", async () => {
      await sleep(60);
      executionOrder.push("chat_1_done");
    });

    // Chat 2: task chỉ mất 10ms, phát đi ngay sau Chat 1
    const p2 = globalSerializer.enqueue("chat_2", async () => {
      await sleep(10);
      executionOrder.push("chat_2_done");
    });

    await Promise.all([p1, p2]);

    // Với GlobalLockSerializer, chat_2_done bị ép về sau chat_1_done (bị tuần tự hoá toàn cục)
    assert.deepEqual(
      executionOrder,
      ["chat_1_done", "chat_2_done"],
      "Chứng minh Global Lock làm Chat 2 bị nghẽn sau Chat 1"
    );
  });

  it("ACCEPTANCE ROW 2: Thứ tự trên cùng một chat_id được bảo toàn tuyệt đối (1, 2, 3, 4, 5)", async () => {
    const serializer = new ChatSerializer({ minIntervalMs: 10 });
    const results: number[] = [];

    // Gửi 5 lệnh đồng thời vào cùng 1 chat_id với độ trễ ngẫu nhiên mô phỏng
    const tasks = [1, 2, 3, 4, 5].map((id) =>
      serializer.enqueue("chat_same_id", async () => {
        await sleep(Math.floor(Math.random() * 10) + 5);
        results.push(id);
      })
    );

    await Promise.all(tasks);

    assert.deepEqual(
      results,
      [1, 2, 3, 4, 5],
      "Nhiều lệnh đồng thời trên cùng chat_id phải thực thi theo đúng thứ tự đưa vào"
    );
  });

  it("ACCEPTANCE ROW 2: Các chat_id khác nhau chạy song song, không bị chặn lẫn nhau", async () => {
    const serializer = new ChatSerializer({ minIntervalMs: 0 });
    const completionOrder: string[] = [];

    // Chat 100: task chậm (mất 120ms)
    const taskChat100 = serializer.enqueue(100, async () => {
      await sleep(120);
      completionOrder.push("chat_100_done");
    });

    // Chat 200: task nhanh (chỉ mất 10ms), gửi cùng lúc
    const taskChat200 = serializer.enqueue(200, async () => {
      await sleep(10);
      completionOrder.push("chat_200_done");
    });

    await Promise.all([taskChat100, taskChat200]);

    // Chat 200 phải hoàn thành TRƯỚC Chat 100
    assert.equal(
      completionOrder[0],
      "chat_200_done",
      "Chat 200 nhanh hơn phải hoàn thành trước, chứng minh không bị Chat 100 chặn"
    );
    assert.equal(completionOrder[1], "chat_100_done");
  });

  it("ACCEPTANCE ROW 2 (I-1): Trần 1 msg/s trên cùng một chat_id được thực thi (SPEC §8.3)", async () => {
    // Cấu hình minIntervalMs = 60ms cho bài test nhanh
    const serializer = new ChatSerializer({ minIntervalMs: 60 });
    const executionTimestamps: number[] = [];

    const p1 = serializer.enqueue("chat_rate_limit", async () => {
      executionTimestamps.push(Date.now());
    });
    const p2 = serializer.enqueue("chat_rate_limit", async () => {
      executionTimestamps.push(Date.now());
    });
    const p3 = serializer.enqueue("chat_rate_limit", async () => {
      executionTimestamps.push(Date.now());
    });

    await Promise.all([p1, p2, p3]);

    const delta1 = executionTimestamps[1] - executionTimestamps[0];
    const delta2 = executionTimestamps[2] - executionTimestamps[1];

    assert.ok(
      delta1 >= 50,
      `Khoảng cách giữa msg 1 và msg 2 phải >= 50ms (thực tế: ${delta1}ms)`
    );
    assert.ok(
      delta2 >= 50,
      `Khoảng cách giữa msg 2 và msg 3 phải >= 50ms (thực tế: ${delta2}ms)`
    );
  });

  it("ACCEPTANCE ROW 2: Lỗi ở một task không làm vỡ các task tiếp theo trên cùng chat", async () => {
    const serializer = new ChatSerializer({ minIntervalMs: 5 });
    const results: string[] = [];

    // Task 1: ném lỗi
    const p1 = serializer
      .enqueue("chat_error_test", async () => {
        await sleep(10);
        throw new Error("Lỗi API Telegram");
      })
      .catch((err: Error) => {
        results.push(`p1_caught:${err.message}`);
      });

    // Task 2: chạy bình thường ngay sau task 1
    const p2 = serializer.enqueue("chat_error_test", async () => {
      await sleep(10);
      results.push("p2_success");
    });

    await Promise.all([p1, p2]);

    assert.deepEqual(results, ["p1_caught:Lỗi API Telegram", "p2_success"]);
  });

  it("ACCEPTANCE ROW 2: Task đơn lẻ bị lỗi KHÔNG sinh unhandled rejection và Map vẫn được dọn sạch", async () => {
    const serializer = new ChatSerializer({ minIntervalMs: 5 });

    let errorThrown = false;
    try {
      await serializer.enqueue("chat_single_error", async () => {
        await sleep(10);
        throw new Error("Lỗi đơn lẻ");
      });
    } catch (err: unknown) {
      errorThrown = true;
      assert.equal((err as Error).message, "Lỗi đơn lẻ");
    }

    assert.equal(errorThrown, true, "Caller nhận được lỗi từ task");

    await sleep(20);
    assert.equal(
      serializer.getActiveQueueCount(),
      0,
      "Map phải được dọn sạch kể cả khi task duy nhất bị lỗi"
    );
  });

  it("ACCEPTANCE ROW 2: Tự động dọn dẹp Map sau khi hoàn tất để tránh rò rỉ RAM", async () => {
    const serializer = new ChatSerializer({ minIntervalMs: 5 });

    assert.equal(serializer.getActiveQueueCount(), 0, "Ban đầu Map rỗng");

    const p1 = serializer.enqueue("chat_cleanup_1", async () => {
      await sleep(20);
      return 1;
    });
    const p2 = serializer.enqueue("chat_cleanup_2", async () => {
      await sleep(20);
      return 2;
    });

    assert.equal(serializer.getActiveQueueCount(), 2, "Có 2 chat đang trong hàng đợi");

    await Promise.all([p1, p2]);

    // Chờ để handler finally và cleanup timer hoàn thành
    await sleep(20);

    assert.equal(
      serializer.getActiveQueueCount(),
      0,
      "Sau khi hoàn tất, toàn bộ key trong Map phải được xoá sạch (không rò rỉ RAM)"
    );
  });
});
