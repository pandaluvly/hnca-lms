// Redis Token Bucket phân tán (SPEC-cross-core-bot §8.3, SPEC-worker-v2.0 §7.4)
// Đảm bảo trần rate limit cluster-wide giữa nhiều worker instance: urgent 15 rps / batch 10 rps.
import { Redis } from "ioredis";
import type { RateLimitLane, TokenAcquireResult, TokenBucket } from "../types.js";

const LUA_TOKEN_BUCKET_SCRIPT = `
local key = KEYS[1]
local pause_key = KEYS[2]
local capacity = tonumber(ARGV[1])
local rate = tonumber(ARGV[2])
local requested = tonumber(ARGV[3])
local now_arg = tonumber(ARGV[4])

-- 1. I-3: Nguồn thời gian mặc định là Redis Server TIME để triệt tiêu hoàn toàn clock skew giữa các worker instance
local now
if now_arg and now_arg > 0 then
  now = now_arg
else
  local r_time = redis.call('TIME')
  now = tonumber(r_time[1]) * 1000 + math.floor(tonumber(r_time[2]) / 1000)
end

-- 2. I-2: Kiểm tra pause lane do Telegram 429 Retry-After
if pause_key then
  local resume_at = redis.call('GET', pause_key)
  if resume_at then
    local resume_num = tonumber(resume_at)
    if resume_num and resume_num > now then
      local wait_ms = resume_num - now
      return { 0, wait_ms, 0 }
    end
  end
end

-- 3. Token bucket
local data = redis.call('HMGET', key, 'tokens', 'last_updated')
local tokens = tonumber(data[1])
local last_updated = tonumber(data[2])

if not tokens or not last_updated then
  tokens = capacity
  last_updated = now
else
  local delta = math.max(0, now - last_updated)
  local refilled = (delta * rate) / 1000.0
  tokens = math.min(capacity, tokens + refilled)
  last_updated = now
end

local allowed = 0
local wait_ms = 0

if tokens >= requested then
  tokens = tokens - requested
  allowed = 1
  wait_ms = 0
else
  allowed = 0
  local needed = requested - tokens
  wait_ms = math.ceil((needed * 1000.0) / rate)
end

redis.call('HMSET', key, 'tokens', tostring(tokens), 'last_updated', tostring(last_updated))
redis.call('EXPIRE', key, 120)

return { allowed, wait_ms, math.floor(tokens) }
`;

export interface RedisTokenBucketOptions {
  redisUrl?: string;
  redisClient?: Redis;
  keyPrefix?: string;
  urgentRps?: number; // mặc định 15
  batchRps?: number;  // mặc định 10
}

export class RedisTokenBucket implements TokenBucket {
  private redis: Redis;
  private isOwnedRedis: boolean;
  private keyPrefix: string;
  private rates: Record<RateLimitLane, { capacity: number; ratePerSecond: number }>;

  constructor(options?: RedisTokenBucketOptions) {
    this.keyPrefix = options?.keyPrefix ?? "hnca:tg:ratelimit";
    const urgentRps = options?.urgentRps ?? 15;
    const batchRps = options?.batchRps ?? 10;

    this.rates = {
      urgent: { capacity: urgentRps, ratePerSecond: urgentRps },
      batch: { capacity: batchRps, ratePerSecond: batchRps },
    };

    if (options?.redisClient) {
      this.redis = options.redisClient;
      this.isOwnedRedis = false;
    } else {
      const url = options?.redisUrl || process.env.REDIS_URL || "redis://localhost:6379";
      this.redis = new Redis(url, {
        maxRetriesPerRequest: 3,
        enableReadyCheck: true,
        lazyConnect: false,
      });
      this.isOwnedRedis = true;
    }
  }

  private getBucketKey(lane: RateLimitLane): string {
    return `${this.keyPrefix}:${lane}`;
  }

  private getPauseKey(lane: RateLimitLane): string {
    return `${this.keyPrefix}:pause:${lane}`;
  }

  async acquire(lane: RateLimitLane, tokens = 1, nowMs = 0): Promise<TokenAcquireResult> {
    const key = this.getBucketKey(lane);
    const pauseKey = this.getPauseKey(lane);
    const { capacity, ratePerSecond } = this.rates[lane];

    const result = (await this.redis.eval(
      LUA_TOKEN_BUCKET_SCRIPT,
      2,
      key,
      pauseKey,
      capacity,
      ratePerSecond,
      tokens,
      nowMs
    )) as [number, number, number];

    const [allowedNum, waitMs, remainingTokens] = result;
    return {
      allowed: allowedNum === 1,
      waitMs: Number(waitMs),
      remainingTokens: Number(remainingTokens),
    };
  }

  async acquireOrWait(lane: RateLimitLane, tokens = 1, nowProvider?: number | (() => number)): Promise<void> {
    let simulatedNow = typeof nowProvider === "number" ? nowProvider : undefined;
    while (true) {
      const currentNow =
        typeof nowProvider === "function"
          ? nowProvider()
          : simulatedNow !== undefined
            ? simulatedNow
            : 0; // 0 để Lua tự dùng redis TIME

      const res = await this.acquire(lane, tokens, currentNow);
      if (res.allowed) {
        return;
      }
      // Chờ waitMs trước khi thử lại
      const sleepTime = Math.max(20, res.waitMs);
      if (simulatedNow !== undefined) {
        simulatedNow += sleepTime;
      }
      await new Promise((resolve) => setTimeout(resolve, sleepTime));
    }
  }

  async pauseLane(lane: RateLimitLane, pauseSeconds: number, nowMs?: number): Promise<void> {
    const pauseKey = this.getPauseKey(lane);
    let now = nowMs;
    if (!now) {
      const rTime = await this.redis.time();
      now = Number(rTime[0]) * 1000 + Math.floor(Number(rTime[1]) / 1000);
    }
    const resumeAt = now + pauseSeconds * 1000;
    await this.redis.set(pauseKey, String(resumeAt), "EX", Math.ceil(pauseSeconds) + 5);
  }

  async isLanePaused(lane: RateLimitLane, nowMs?: number): Promise<{ paused: boolean; remainingPauseMs: number }> {
    const pauseKey = this.getPauseKey(lane);
    const resumeAtStr = await this.redis.get(pauseKey);
    if (!resumeAtStr) return { paused: false, remainingPauseMs: 0 };
    let now = nowMs;
    if (!now) {
      const rTime = await this.redis.time();
      now = Number(rTime[0]) * 1000 + Math.floor(Number(rTime[1]) / 1000);
    }
    const resumeAt = Number(resumeAtStr);
    if (resumeAt > now) {
      return { paused: true, remainingPauseMs: resumeAt - now };
    }
    return { paused: false, remainingPauseMs: 0 };
  }

  async reset(lane?: RateLimitLane): Promise<void> {
    if (lane) {
      await this.redis.del(this.getBucketKey(lane), this.getPauseKey(lane));
    } else {
      await this.redis.del(
        this.getBucketKey("urgent"),
        this.getBucketKey("batch"),
        this.getPauseKey("urgent"),
        this.getPauseKey("batch")
      );
    }
  }

  async close(): Promise<void> {
    if (this.isOwnedRedis) {
      await this.redis.quit();
    }
  }
}
