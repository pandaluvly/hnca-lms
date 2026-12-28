// Per-Chat Serializer (SPEC-cross-core-bot §8.3, PLAN-worker-phase3a §73-84)
// Tuần tự hoá lệnh theo từng chat_id, đảm bảo không bao giờ gửi quá 1 msg/s trên cùng 1 chat (§8.3),
// nhưng các chat khác nhau được xử lý song song độc lập (KHÔNG dùng khoá toàn cục).

export interface Serializer {
  enqueue<T>(chatId: number | string, task: () => Promise<T>): Promise<T>;
}

/**
 * Cài đặt SAI / COUNTEREXAMPLE: Khoá toàn cục (Global Lock).
 * Giữ đúng thứ tự cho 1 chat nhưng làm nghẽn toàn bộ hệ thống vì các chat khác nhau
 * bị tuần tự hoá oan. (Chỉ dùng làm fixture kiểm thử đối sánh).
 */
export class GlobalLockSerializer implements Serializer {
  private globalChain: Promise<unknown> = Promise.resolve();

  enqueue<T>(_chatId: number | string, task: () => Promise<T>): Promise<T> {
    const next = this.globalChain.then(task, task);
    this.globalChain = next.catch(() => {});
    return next;
  }
}

export interface ChatSerializerOptions {
  minIntervalMs?: number; // Mặc định 1000ms (1 msg/s theo cross-core §8.3)
}

/**
 * Cài đặt ĐÚNG: Per-Chat Queue Serializer với trần 1 msg/s trên từng chat.
 * Mỗi chat_id có một promise chain riêng biệt và khoảng cách tối thiểu giữa 2 lệnh liên tiếp.
 * Các chat khác nhau chạy song song 100%.
 */
export class ChatSerializer implements Serializer {
  private queues = new Map<string, Promise<unknown>>();
  private lastExecuted = new Map<string, number>();
  private minIntervalMs: number;

  constructor(options?: ChatSerializerOptions) {
    this.minIntervalMs = options?.minIntervalMs ?? 1000;
  }

  enqueue<T>(chatId: number | string, task: () => Promise<T>): Promise<T> {
    const key = String(chatId);
    const prev = this.queues.get(key) ?? Promise.resolve();

    const next = prev.then(async () => {
      // Thực thi trần 1 msg/s per-chat (§8.3)
      if (this.minIntervalMs > 0) {
        const now = Date.now();
        const lastTime = this.lastExecuted.get(key) ?? 0;
        const elapsed = now - lastTime;
        if (elapsed < this.minIntervalMs) {
          const delay = this.minIntervalMs - elapsed;
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
      this.lastExecuted.set(key, Date.now());
      return task();
    }, async () => {
      // Trường hợp prev bị reject vẫn đảm bảo rate limit cho task tiếp theo
      if (this.minIntervalMs > 0) {
        const now = Date.now();
        const lastTime = this.lastExecuted.get(key) ?? 0;
        const elapsed = now - lastTime;
        if (elapsed < this.minIntervalMs) {
          const delay = this.minIntervalMs - elapsed;
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
      this.lastExecuted.set(key, Date.now());
      return task();
    });

    // Bắt buộc nuốt lỗi ở chuỗi nội bộ lưu trong Map để tránh unhandled rejection khi task đơn lẻ fail
    const tail: Promise<unknown> = next
      .then(
        () => {},
        () => {}
      )
      .finally(() => {
        // Tự dọn dẹp map khi hàng đợi của chat này đã cạn để tránh rò rỉ RAM
        if (this.queues.get(key) === tail) {
          this.queues.delete(key);
          if (this.minIntervalMs > 0) {
            setTimeout(() => {
              if (!this.queues.has(key)) {
                this.lastExecuted.delete(key);
              }
            }, this.minIntervalMs).unref?.();
          } else {
            this.lastExecuted.delete(key);
          }
        }
      });
    this.queues.set(key, tail);

    return next;
  }

  /**
   * Đếm số lượng chat đang có hàng đợi pending (dùng cho unit test kiểm tra dọn RAM)
   */
  getActiveQueueCount(): number {
    return this.queues.size;
  }
}
