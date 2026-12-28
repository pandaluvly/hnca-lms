// Graceful shutdown — §3.3, đúng 6 bước tuần tự. Nhận vào danh sách poller
// (interface tối giản `ManagedPoller`, `Poller<T>` ở poller.ts thoả mãn cấu
// trúc này) — Phase 0 registry rỗng (main.ts), Phase 1+ đăng ký poller thật.

export interface ManagedPoller {
  /** §3.3 bước 2 — dừng nhận batch MỚI, KHÔNG hủy batch đang chạy. */
  stopAcceptingNewBatches(): void;
  /** Resolve khi vòng lặp hiện tại của poller kết thúc hẳn (mọi item trong batch đã settle). */
  waitUntilIdle(): Promise<void>;
  /** §3.3 bước 4 — nhả lease của item CHƯA settle khi hết grace. attempts KHÔNG tăng (INV-LEASE-01 tinh thần). */
  releaseUnfinishedLeases(): Promise<void>;
}

export interface ClosablePool {
  end(): Promise<void>;
}

export interface ShutdownDeps {
  pollers: ManagedPoller[];
  pool: ClosablePool;
  /** Bước 1 — lật readyz sang false NGAY, trước bất kỳ việc gì khác. */
  setReady(ready: boolean): void;
  gracefulMs: number;
  /** Injectable cho test — mặc định `process.exit`. */
  exitFn?: (code: number) => void;
}

const TIMED_OUT = Symbol("shutdown-grace-timed-out");

/**
 * Trả về 1 hàm shutdown idempotent — gọi nhiều lần (SIGTERM + SIGINT trùng,
 * hoặc 2 signal liên tiếp) chỉ thực thi đúng 1 lần.
 *
 * GIỚI HẠN ĐÃ BIẾT (Phase 0, ghi rõ không che giấu): sau khi hết grace và ta
 * quyết định "đóng pool", các Promise `waitUntilIdle()`/việc bên trong poller
 * vẫn có thể tiếp tục chạy nền một nhịp nữa (không có cơ chế abort cứng ở
 * Phase 0) — rủi ro race hiếm giữa "poller vừa hoàn tất tự nhiên" và "ta vừa
 * ép nhả lease". Chấp nhận được ở Phase 0 vì registry poller rỗng (không
 * poller thật nào chạy); Phase 1+ khi có poller thật nên cân nhắc AbortController
 * xuyên suốt nếu rủi ro này trở nên đáng kể ở quy mô thật.
 */
export function createShutdownHandler(deps: ShutdownDeps): () => Promise<void> {
  const exit = deps.exitFn ?? ((code: number) => process.exit(code));
  let shuttingDown = false;

  return async function shutdown(): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;

    // 1. /readyz -> 503 ngay
    deps.setReady(false);

    // 2. Dừng nhận batch MỚI ở mọi poller
    for (const poller of deps.pollers) {
      poller.stopAcceptingNewBatches();
    }

    // 3. Chờ handler đang chạy hoàn tất, tối đa SHUTDOWN_GRACE_MS
    const allIdle = Promise.all(deps.pollers.map((p) => p.waitUntilIdle())).then(() => "idle" as const);
    const timeout = new Promise<typeof TIMED_OUT>((resolve) => setTimeout(() => resolve(TIMED_OUT), deps.gracefulMs));
    const outcome = await Promise.race([allIdle, timeout]);

    // 4. Hết grace mà chưa xong -> nhả lease, attempts KHÔNG tăng
    if (outcome === TIMED_OUT) {
      await Promise.all(deps.pollers.map((p) => p.releaseUnfinishedLeases()));
    }

    // 5. Đóng pg Pool
    await deps.pool.end();

    // 6. exit(0) — LUÔN 0, kể cả khi hết grace (đây là shutdown chủ động
    // thành công theo đúng thiết kế, không phải lỗi).
    exit(0);
  };
}
