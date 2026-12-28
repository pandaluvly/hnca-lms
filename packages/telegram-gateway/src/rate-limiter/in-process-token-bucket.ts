// In-process Token Bucket (Cài đặt cục bộ trong RAM của từng instance)
// ĐÂY LÀ PHIÊN BẢN SAI / COUNTEREXAMPLE CHO ACCEPTANCE ROW 1:
// Khi có 2 hoặc nhiều instance worker chạy song song, mỗi instance tự duy trì bucket riêng,
// dẫn tới tổng số request vượt trần 15 rps của Telegram. (Chỉ dùng làm fixture test đối sánh).
import type { RateLimitLane, TokenAcquireResult, TokenBucket } from "../types.js";

interface LaneState {
  tokens: number;
  lastUpdated: number;
  capacity: number;
  ratePerSecond: number;
  pausedUntilMs: number;
}

export class InProcessTokenBucket implements TokenBucket {
  private lanes: Record<RateLimitLane, LaneState>;

  constructor(options?: { urgentRps?: number; batchRps?: number }) {
    const urgentRps = options?.urgentRps ?? 15;
    const batchRps = options?.batchRps ?? 10;

    this.lanes = {
      urgent: {
        tokens: urgentRps,
        lastUpdated: Date.now(),
        capacity: urgentRps,
        ratePerSecond: urgentRps,
        pausedUntilMs: 0,
      },
      batch: {
        tokens: batchRps,
        lastUpdated: Date.now(),
        capacity: batchRps,
        ratePerSecond: batchRps,
        pausedUntilMs: 0,
      },
    };
  }

  async acquire(lane: RateLimitLane, tokens = 1, nowMs = Date.now()): Promise<TokenAcquireResult> {
    const state = this.lanes[lane];

    // Kiểm tra pause
    if (state.pausedUntilMs > nowMs) {
      return {
        allowed: false,
        waitMs: state.pausedUntilMs - nowMs,
        remainingTokens: 0,
      };
    }

    const delta = Math.max(0, nowMs - state.lastUpdated);
    const refilled = (delta * state.ratePerSecond) / 1000;
    state.tokens = Math.min(state.capacity, state.tokens + refilled);
    state.lastUpdated = nowMs;

    if (state.tokens >= tokens) {
      state.tokens -= tokens;
      return {
        allowed: true,
        waitMs: 0,
        remainingTokens: Math.floor(state.tokens),
      };
    }

    const needed = tokens - state.tokens;
    const waitMs = Math.ceil((needed * 1000) / state.ratePerSecond);
    return {
      allowed: false,
      waitMs,
      remainingTokens: Math.floor(state.tokens),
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
            : Date.now();

      const res = await this.acquire(lane, tokens, currentNow);
      if (res.allowed) return;
      const sleepTime = Math.max(20, res.waitMs);
      if (simulatedNow !== undefined) {
        simulatedNow += sleepTime;
      }
      await new Promise((resolve) => setTimeout(resolve, sleepTime));
    }
  }

  async pauseLane(lane: RateLimitLane, pauseSeconds: number, nowMs = Date.now()): Promise<void> {
    this.lanes[lane].pausedUntilMs = nowMs + pauseSeconds * 1000;
  }

  async isLanePaused(lane: RateLimitLane, nowMs = Date.now()): Promise<{ paused: boolean; remainingPauseMs: number }> {
    const remaining = this.lanes[lane].pausedUntilMs - nowMs;
    if (remaining > 0) {
      return { paused: true, remainingPauseMs: remaining };
    }
    return { paused: false, remainingPauseMs: 0 };
  }

  async reset(lane?: RateLimitLane): Promise<void> {
    if (lane) {
      this.lanes[lane].tokens = this.lanes[lane].capacity;
      this.lanes[lane].lastUpdated = Date.now();
      this.lanes[lane].pausedUntilMs = 0;
    } else {
      for (const key of ["urgent", "batch"] as const) {
        this.lanes[key].tokens = this.lanes[key].capacity;
        this.lanes[key].lastUpdated = Date.now();
        this.lanes[key].pausedUntilMs = 0;
      }
    }
  }

  async close(): Promise<void> {
    // Không cần dọn tài nguyên mạng cho in-process
  }
}
