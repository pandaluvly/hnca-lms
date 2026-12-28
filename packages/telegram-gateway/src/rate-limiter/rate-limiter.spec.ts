// Test acceptance row 1: Rate limit chặn thật, hai làn riêng (urgent 15 rps / batch 10 rps)
// Counterexample: Bucket in-process thay vì Redis: 2 instance song song vượt trần 15 rps -> đỏ.
// Fix: RedisTokenBucket phối hợp qua Redis -> xanh.

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { Redis } from "ioredis";
import { InProcessTokenBucket } from "./in-process-token-bucket.js";
import { RedisTokenBucket } from "./redis-token-bucket.js";

const TEST_REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379";

describe("Acceptance Row 1: Rate Limiter Dual-Lane & Multi-Instance Coordination", () => {
  let redis: Redis;

  before(async () => {
    redis = new Redis(TEST_REDIS_URL, { maxRetriesPerRequest: 3 });
  });

  after(async () => {
    await redis.quit();
  });

  beforeEach(async () => {
    const keys = await redis.keys("test:tg:ratelimit:*");
    if (keys.length > 0) {
      await redis.del(...keys);
    }
  });

  it("COUNTEREXAMPLE: InProcessTokenBucket cho phép 2 instance vượt trần 15 rps (bằng chứng vi phạm)", async () => {
    const instanceA = new InProcessTokenBucket({ urgentRps: 15, batchRps: 10 });
    const instanceB = new InProcessTokenBucket({ urgentRps: 15, batchRps: 10 });
    const now = 1_000_000;

    // Cả 2 instance cùng nhận 10 request trên làn urgent trần 15 rps
    const resA = await instanceA.acquire("urgent", 10, now);
    const resB = await instanceB.acquire("urgent", 10, now);

    // Với in-process, cả 2 đều cho phép -> tổng 20 tokens trong 1s (vi phạm trần 15 rps)
    const totalAllowedInstantly = (resA.allowed ? 10 : 0) + (resB.allowed ? 10 : 0);
    assert.equal(
      totalAllowedInstantly,
      20,
      "Chứng minh in-process cho phép 20 tokens > 15 rps vì không đồng bộ giữa 2 instance"
    );
  });

  it("ACCEPTANCE ROW 1: RedisTokenBucket chặn thật khi 2 instance chạy song song trên cùng Redis", async () => {
    const testPrefix = `test:tg:ratelimit:${Date.now()}`;
    const instanceA = new RedisTokenBucket({ redisClient: redis, keyPrefix: testPrefix, urgentRps: 15, batchRps: 10 });
    const instanceB = new RedisTokenBucket({ redisClient: redis, keyPrefix: testPrefix, urgentRps: 15, batchRps: 10 });

    const now = 2_000_000;

    // Instance A tiêu thụ 10 tokens trên làn urgent (tổng dung lượng 15)
    const resA = await instanceA.acquire("urgent", 10, now);
    assert.equal(resA.allowed, true, "Instance A tiêu thụ 10 token thành công");
    assert.equal(resA.remainingTokens, 5, "Còn lại 5 token trên Redis");

    // Cùng thời điểm đó, Instance B yêu cầu 10 tokens -> Redis chỉ còn 5 token -> KHÔNG ĐƯỢC PHÉP
    const resB = await instanceB.acquire("urgent", 10, now);
    assert.equal(resB.allowed, false, "Instance B bị chặn vì tổng cluster chỉ còn 5 token < 10 yêu cầu");
    assert.ok(resB.waitMs > 0, `Instance B phải chờ: waitMs = ${resB.waitMs}ms`);

    // Instance B yêu cầu 5 tokens (vừa khít số token còn lại) -> được phép
    const resBPartial = await instanceB.acquire("urgent", 5, now);
    assert.equal(resBPartial.allowed, true, "Instance B lấy nốt 5 token còn lại");
    assert.equal(resBPartial.remainingTokens, 0, "Hết sạch token trên Redis");

    // Sau khi hết token, yêu cầu tiếp 1 token phải bị từ chối
    const resOverLimit = await instanceA.acquire("urgent", 1, now);
    assert.equal(resOverLimit.allowed, false, "Bị chặn hoàn toàn khi hết token");

    // Sau 1000ms (1 giây), refill 15 tokens -> có thể lấy tiếp
    const resNextSecond = await instanceA.acquire("urgent", 15, now + 1000);
    assert.equal(resNextSecond.allowed, true, "Sau 1 giây, bucket refill đủ 15 tokens");
  });

  it("ACCEPTANCE ROW 1 (I-3): Dùng Redis Server TIME khi không truyền nowMs (miễn nhiễm clock skew)", async () => {
    const testPrefix = `test:tg:ratelimit:server_time:${Date.now()}`;
    const bucket = new RedisTokenBucket({ redisClient: redis, keyPrefix: testPrefix, urgentRps: 15, batchRps: 10 });

    // Không truyền nowMs -> Lua script tự gọi redis.call('TIME')
    const res1 = await bucket.acquire("urgent", 10);
    assert.equal(res1.allowed, true, "Lấy 10 tokens bằng Redis server time thành công");
    assert.equal(res1.remainingTokens, 5);

    const res2 = await bucket.acquire("urgent", 10);
    assert.equal(res2.allowed, false, "Lấy tiếp 10 tokens bị chặn vì chỉ còn 5 tokens");
  });

  // Task 1b · N-2: lưới phân biệt cho I-3. Test I-3 cũ (chỉ gọi acquire không truyền nowMs) vẫn
  // XANH kể cả khi acquire/acquireOrWait quay về `nowMs = Date.now()`, nên không chứng minh được gì.
  // Test này mô phỏng một worker instance có đồng hồ lệch -1 giờ bằng cách stub Date.now() quanh
  // các lời gọi của instance đó:
  //  - code ĐÚNG  : nowMs mặc định = 0 ⇒ Lua dùng redis.call('TIME') ⇒ stub vô hại ⇒ trần cụm giữ.
  //  - code SAI   : nowMs mặc định = Date.now() ⇒ instance lệch ghi last_updated lùi 1 giờ ⇒ mỗi
  //                 lượt của instance kia thấy delta ~1h ⇒ refill đầy ⇒ cấp gần như mọi request.
  it("ACCEPTANCE ROW 1 (N-2): trần cụm giữ nguyên khi một instance lệch đồng hồ -1 giờ", async () => {
    const testPrefix = `test:tg:ratelimit:skew:${Date.now()}`;
    const opts = { redisClient: redis, keyPrefix: testPrefix, urgentRps: 15, batchRps: 10 };
    const healthy = new RedisTokenBucket(opts);
    const skewed = new RedisTokenBucket(opts); // cùng keyPrefix ⇒ cùng bucket trên Redis

    const SKEW_MS = 60 * 60 * 1000; // lệch -1 giờ
    const realDateNow = Date.now;

    let allowed = 0;
    try {
      for (let i = 0; i < 30; i++) {
        const resHealthy = await healthy.acquire("urgent", 1);
        if (resHealthy.allowed) allowed++;

        // Chỉ trong lời gọi của instance lệch, Date.now() trả về thời điểm 1 giờ trước.
        Date.now = () => realDateNow.call(Date) - SKEW_MS;
        try {
          const resSkewed = await skewed.acquire("urgent", 1);
          if (resSkewed.allowed) allowed++;
        } finally {
          Date.now = realDateNow;
        }
      }
    } finally {
      Date.now = realDateNow;
    }

    // 60 lượt thử trong vài chục ms thực. Trần urgent = 15 rps, capacity 15 ⇒ tối đa ~16.
    // Ngưỡng đặt ở phía an toàn (30), không đặt sát 16, để không đỏ vì máy CI chậm.
    // Code cũ (Date.now) cấp 60/60 ⇒ vượt ngưỡng ⇒ đỏ dứt khoát, không có vùng xám.
    assert.ok(
      allowed <= 30,
      `Trần cụm bị phá bởi clock skew: cấp ${allowed}/60 token (kỳ vọng <= 30, trần thật ~16)`
    );
  });

  it("ACCEPTANCE ROW 1: Hai làn riêng biệt (urgent 15 rps / batch 10 rps) độc lập với nhau", async () => {
    const testPrefix = `test:tg:ratelimit:lanes:${Date.now()}`;
    const bucket = new RedisTokenBucket({ redisClient: redis, keyPrefix: testPrefix, urgentRps: 15, batchRps: 10 });
    const now = 3_000_000;

    // Tiêu thụ hết 10 tokens của làn batch
    const batchRes1 = await bucket.acquire("batch", 10, now);
    assert.equal(batchRes1.allowed, true, "Làn batch lấy đủ 10 token ban đầu");

    const batchRes2 = await bucket.acquire("batch", 1, now);
    assert.equal(batchRes2.allowed, false, "Làn batch đã cạn token");

    // Làn urgent KHÔNG bị ảnh hưởng bởi việc làn batch cạn token
    const urgentRes = await bucket.acquire("urgent", 15, now);
    assert.equal(urgentRes.allowed, true, "Làn urgent vẫn còn nguyên 15 token");
    assert.equal(urgentRes.remainingTokens, 0, "Làn urgent lấy trọn 15 token");

    // Yêu cầu thêm trên làn urgent bị chặn
    const urgentOver = await bucket.acquire("urgent", 1, now);
    assert.equal(urgentOver.allowed, false, "Làn urgent cạn token sau khi dùng hết 15");
  });

  it("ACCEPTANCE ROW 1 (I-2): pauseLane tự động khoá làn khi gặp 429 Retry-After (SPEC §7.4)", async () => {
    const testPrefix = `test:tg:ratelimit:pause:${Date.now()}`;
    const bucket = new RedisTokenBucket({ redisClient: redis, keyPrefix: testPrefix, urgentRps: 15, batchRps: 10 });
    const now = 4_000_000;

    // 1. Pause làn batch trong 3 giây
    await bucket.pauseLane("batch", 3, now);

    // 2. Kiểm tra làn batch bị chặn ngay cả khi còn nguyên tokens
    const batchRes = await bucket.acquire("batch", 1, now);
    assert.equal(batchRes.allowed, false, "Làn batch bị pause phải từ chối acquire");
    assert.ok(batchRes.waitMs > 0 && batchRes.waitMs <= 3000, `waitMs phản ánh thời gian pause còn lại (${batchRes.waitMs}ms)`);

    // 3. Làn urgent KHÔNG bị pause
    const urgentRes = await bucket.acquire("urgent", 1, now);
    assert.equal(urgentRes.allowed, true, "Làn urgent không bị ảnh hưởng khi làn batch bị pause");

    // 4. Sau 3 giây (3000ms), làn batch tự động resume
    const batchResAfter = await bucket.acquire("batch", 1, now + 3001);
    assert.equal(batchResAfter.allowed, true, "Sau thời gian pause, làn batch hoạt động trở lại bình thường");
  });

  it("ACCEPTANCE ROW 1: acquireOrWait chờ khi cạn token và tự giải phóng khi token được refill qua clock function", async () => {
    const testPrefix = `test:tg:ratelimit:wait_fn:${Date.now()}`;
    const bucket = new RedisTokenBucket({ redisClient: redis, keyPrefix: testPrefix, urgentRps: 15, batchRps: 10 });

    let mockTime = 5_000_000;
    const clock = () => {
      mockTime += 100;
      return mockTime;
    };

    // 1. Dùng hết 15 token
    await bucket.acquire("urgent", 15, 5_000_000);

    // 2. Gọi acquireOrWait: phải chờ và thành công sau khi thời gian trôi qua, không bị ném lỗi
    let completed = false;
    await bucket.acquireOrWait("urgent", 5, clock);
    completed = true;

    assert.equal(completed, true, "acquireOrWait với clock function phải hoàn thành êm dịu khi token refill");
  });

  it("ACCEPTANCE ROW 1: acquireOrWait hoạt động chính xác khi truyền timestamp dạng number (tự cộng thời gian mô phỏng)", async () => {
    const testPrefix = `test:tg:ratelimit:wait_num:${Date.now()}`;
    const bucket = new RedisTokenBucket({ redisClient: redis, keyPrefix: testPrefix, urgentRps: 15, batchRps: 10 });

    const fixedTime = 6_000_000;
    // 1. Dùng hết 15 token
    await bucket.acquire("urgent", 15, fixedTime);

    // 2. Gọi acquireOrWait với number timestamp: tự tăng simulatedNow sau mỗi lần sleep để không bị lặp vô hạn
    let completed = false;
    await bucket.acquireOrWait("urgent", 5, fixedTime);
    completed = true;

    assert.equal(completed, true, "acquireOrWait với number timestamp hoàn thành thành công, không bị lặp vô hạn");
  });
});
