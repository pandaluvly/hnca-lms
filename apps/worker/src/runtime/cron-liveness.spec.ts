import { test } from "node:test";
import assert from "node:assert/strict";
import { createCronLivenessCheck, type CronLivenessSource } from "./cron-liveness.js";

/**
 * Điểm mù được đóng ở đây: 4 cron ngưng tick mà 2 poller vẫn chạy ⇒ trước
 * 2026-08-31 heartbeat vẫn push ⇒ Kuma vẫn xanh. Bộ test này chấm đúng cái
 * ranh giới đó, và chấm cả hai chiều — báo đỏ khi im quá lâu, và KHÔNG báo
 * đỏ ở những trường hợp §10.1 coi là bình thường.
 */

function source(name: string, intervalMs: number, lastTickAt: number, consecutiveFailures = 0): CronLivenessSource {
  return { name, intervalMs, lastTickAt: () => lastTickAt, consecutiveFailures: () => consecutiveFailures };
}

test("không có cron nào đăng ký ⇒ ok (không có gì đứng hình thì không phải lỗi)", () => {
  assert.deepEqual(createCronLivenessCheck([], () => 1_000)(), { ok: true, stale: [], failing: [] });
});

test("cron vừa tick ⇒ ok", () => {
  const now = 10_000_000;
  const check = createCronLivenessCheck([source("outbox_lease_reclaim", 300_000, now - 1_000)], () => now);
  assert.equal(check().ok, true);
});

test("im ĐÚNG BẰNG ngưỡng 3× vẫn ok — biên là `>`, không phải `>=`", () => {
  const now = 10_000_000;
  const interval = 300_000;
  const check = createCronLivenessCheck([source("outbox_lease_reclaim", interval, now - interval * 3)], () => now);
  assert.equal(check().ok, true, "đúng biên không được báo đỏ — đây là chỗ sinh flapping");
});

test("im QUÁ ngưỡng 3× ⇒ báo đỏ, kèm tên job và số ms", () => {
  const now = 10_000_000;
  const interval = 300_000;
  const check = createCronLivenessCheck([source("outbox_lease_reclaim", interval, now - interval * 3 - 1)], () => now);
  const result = check();

  assert.equal(result.ok, false);
  assert.equal(result.stale.length, 1);
  assert.equal(result.stale[0]?.name, "outbox_lease_reclaim");
  assert.equal(result.stale[0]?.thresholdMs, 900_000);
  assert.equal(result.stale[0]?.staleMs, 900_001);
});

test("ngưỡng tính RIÊNG theo chu kỳ từng job, không dùng một hằng số chung", () => {
  const now = 10_000_000;
  // payment_lease_reclaim chạy 10 phút (constants.ts) — im 20 phút vẫn trong
  // ngưỡng 30 phút của CHÍNH nó, trong khi cùng khoảng im đó thì job 5 phút
  // (ngưỡng 15 phút) đã phải đỏ. Lấy một ngưỡng chung sẽ sai một trong hai.
  const twentyMinAgo = now - 1_200_000;
  const check = createCronLivenessCheck(
    [source("payment_lease_reclaim", 600_000, twentyMinAgo), source("outbox_lease_reclaim", 300_000, twentyMinAgo)],
    () => now,
  );
  const result = check();

  assert.equal(result.ok, false);
  assert.deepEqual(
    result.stale.map((s) => s.name),
    ["outbox_lease_reclaim"],
    "chỉ job 5 phút được coi là đứng hình ở mốc 20 phút",
  );
});

test("nhiều job cùng đứng hình ⇒ liệt kê đủ, không dừng ở job đầu tiên", () => {
  const now = 10_000_000;
  const check = createCronLivenessCheck(
    [source("a", 1_000, 0), source("b", 1_000, now - 100), source("c", 1_000, 0)],
    () => now,
  );
  const result = check();

  assert.equal(result.ok, false);
  assert.deepEqual(
    result.stale.map((s) => s.name),
    ["a", "c"],
  );
});

/**
 * Vế THỨ HAI, thêm 2026-09-09. Ca đã trả giá: `session_release` ném
 * `permission denied for table cohort_sessions` ở 100% số nhịp suốt nhiều
 * ngày, mà cron vẫn tick đều nên toàn bộ bộ test phía trên vẫn xanh — đúng
 * nghĩa "không phép đo nào phân biệt được". Sáu test dưới đây là phép đo đó.
 */

test("cron tick đều nhưng lỗi LIÊN TIẾP quá ngưỡng ⇒ đỏ, dù KHÔNG hề đứng hình", () => {
  const now = 10_000_000;
  // Vừa tick 1ms trước ⇒ `stale` rỗng. Nếu bản cũ (chỉ đo "còn tick") chạy
  // test này, nó trả ok:true — đây chính là chỗ nó để lọt sự cố thật.
  const check = createCronLivenessCheck([source("session_release", 300_000, now - 1, 3)], () => now);
  const result = check();

  assert.equal(result.ok, false, "lỗi mọi nhịp phải làm heartbeat đỏ");
  assert.deepEqual(result.stale, [], "job vẫn tick đều — KHÔNG được báo là đứng hình");
  assert.equal(result.failing.length, 1);
  assert.equal(result.failing[0]?.name, "session_release");
  assert.equal(result.failing[0]?.failures, 3);
  assert.equal(result.failing[0]?.limit, 3);
});

test("ĐÚNG BẰNG ngưỡng đã đỏ — biên là `>=`, khác biên `>` của stale", () => {
  const now = 10_000_000;
  const check = createCronLivenessCheck([source("session_release", 300_000, now, 3)], () => now);
  assert.equal(check().ok, false, "nhịp lỗi thứ 3 là lúc kêu, không phải thứ 4");
});

test("DƯỚI ngưỡng vẫn xanh — lỗi thoáng qua không được đánh thức ai", () => {
  const now = 10_000_000;
  const check = createCronLivenessCheck([source("session_release", 300_000, now, 2)], () => now);
  const result = check();

  assert.equal(result.ok, true, "2 nhịp lỗi chưa phải sự cố — báo ở đây là cảnh báo giả");
  assert.deepEqual(result.failing, []);
});

test("một job lỗi KHÔNG kéo job khoẻ vào danh sách", () => {
  const now = 10_000_000;
  const check = createCronLivenessCheck(
    [source("session_release", 300_000, now, 5), source("outbox_lease_reclaim", 300_000, now, 0)],
    () => now,
  );
  const result = check();

  assert.equal(result.ok, false);
  assert.deepEqual(
    result.failing.map((f) => f.name),
    ["session_release"],
  );
});

test("vừa đứng hình vừa lỗi ⇒ hiện ở CẢ HAI danh sách, không nuốt mất một vế", () => {
  const now = 10_000_000;
  const interval = 300_000;
  const check = createCronLivenessCheck([source("session_release", interval, now - interval * 3 - 1, 4)], () => now);
  const result = check();

  assert.equal(result.ok, false);
  assert.equal(result.stale.length, 1, "vế đứng hình phải còn nguyên");
  assert.equal(result.failing.length, 1, "vế lỗi liên tiếp phải còn nguyên");
});

test("hai vế ĐỘC LẬP: đứng hình mà chuỗi lỗi = 0 vẫn đỏ đúng như trước", () => {
  const now = 10_000_000;
  const interval = 300_000;
  const check = createCronLivenessCheck([source("a", interval, now - interval * 3 - 1, 0)], () => now);
  const result = check();

  assert.equal(result.ok, false, "không được vô tình bắt vế cũ phụ thuộc vế mới");
  assert.deepEqual(result.failing, []);
});
