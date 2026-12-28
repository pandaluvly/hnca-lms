import type { IngestionRunResult } from "./ingestion-run.js";

/** Kết quả một lượt — enum cố định, là thứ duy nhất vòng lặp ghi ra log. */
export type RunOutcome = "ok" | "completed_with_errors" | "failed";

export interface IngestionLoopDeps {
  runOnce: () => Promise<IngestionRunResult>;
  /** Nghỉ `ms`; phải trả về sớm khi `signal` bị abort. */
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Đẩy heartbeat Kuma; `undefined` khi chưa khai `KUMA_PUSH_URL`. */
  pushHeartbeat?: () => Promise<void>;
  intervalMs: number;
  /** Abort (SIGTERM/SIGINT) ⇒ dừng sau lượt đang chạy, không bắt đầu lượt mới. */
  signal: AbortSignal;
  log: (line: string) => void;
}

function errorName(err: unknown): string {
  return err instanceof Error ? err.name : "non_error";
}

/**
 * Chạy `runOnce` lặp mãi, nghỉ `intervalMs` giữa hai lượt. Các lượt nối tiếp
 * nhau qua `await` nên không bao giờ chồng lên nhau. Lượt ném lỗi hoặc có lỗi
 * từng phần không làm dừng vòng lặp. Chỉ lượt sạch (`errorCount === 0`) mới
 * đẩy heartbeat, nên Kuma báo down khi nạp hỏng kéo dài quá cửa sổ chờ.
 */
export async function runIngestionLoop(deps: IngestionLoopDeps): Promise<void> {
  const { signal, log } = deps;
  while (!signal.aborted) {
    let outcome: RunOutcome;
    try {
      const result = await deps.runOnce();
      outcome = result.errorCount === 0 ? "ok" : "completed_with_errors";
      log(`[ingestion-loop] run outcome=${outcome} errors=${result.errorCount}`);
    } catch (err) {
      outcome = "failed";
      log(`[ingestion-loop] run outcome=failed error=${errorName(err)}`);
    }

    if (outcome === "ok" && deps.pushHeartbeat) {
      try {
        await deps.pushHeartbeat();
      } catch (err) {
        const reason = err instanceof Error && "reason" in err ? String((err as { reason: unknown }).reason) : errorName(err);
        log(`[ingestion-loop] heartbeat push failed reason=${reason}`);
      }
    }

    if (signal.aborted) break;
    await deps.sleep(deps.intervalMs, signal);
  }
  log("[ingestion-loop] stopped");
}

/** `sleep` thật: setTimeout, huỷ sớm khi abort. */
export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
