// Cron hằng ngày quét lịch sử hội thoại quá 12 tháng, đẩy Kuma push monitor riêng.
//
// Cùng khuôn `session-release.cron.ts`: advisory lock không chờ, tick tự bắt lỗi, `lastTickAt` đóng dấu
// trong `finally`. Khác ở chỗ có Kuma: nhịp chạy được việc ⇒ `up` kèm số luồng đã xoá; nhịp ném lỗi ⇒
// `down`; nhịp lỡ vì lock ⇒ không đẩy gì (replica khác đang chạy). Đẩy Kuma lỗi chỉ được log — nó không
// phải lỗi của công việc quét nên không tính vào chuỗi lỗi liên tiếp.
//
// Log và msg gửi Kuma chỉ chứa số hoặc chuỗi cố định: không nội dung hội thoại, không thông báo lỗi
// của bên ngoài.

import type { Pool } from "pg";
import type { Logger } from "pino";
import type { AssistantPurgeJobConfig } from "../../config/constants.js";
import type { Env } from "../../config/env.js";
import { withAdvisoryLock } from "../../db/tx.js";
import { pushKumaStatus } from "../../runtime/kuma-push.js";
import { redactErrorMessage } from "../../runtime/retry.js";
import type { CronHandle } from "../reconciliation/lease-reclaim.cron.js";
import { purgeExpiredAssistantHistory } from "./assistant-history-purge.repository.js";

export type KumaPush = (status: "up" | "down", msg: string) => Promise<void>;

export function startAssistantHistoryPurgeCron(
  config: AssistantPurgeJobConfig,
  pool: Pool,
  logger: Logger,
  /** `undefined` = chưa có monitor (env vắng mặt); job vẫn chạy. */
  push: KumaPush | undefined,
  /** Đồng hồ tiêm được CHỈ để test đo `lastTickAt`; production dùng mặc định. */
  now: () => number = Date.now,
): CronHandle {
  let stopped = false;
  let lastTickAt = now();
  let consecutiveFailures = 0;

  async function pushSafely(status: "up" | "down", msg: string): Promise<void> {
    if (!push) return;
    try {
      await push(status, msg);
    } catch (err) {
      logger.error(
        { job: config.name, status, err: redactErrorMessage(err instanceof Error ? err.message : String(err)) },
        "assistant purge: đẩy Kuma thất bại.",
      );
    }
  }

  async function tick(): Promise<void> {
    if (stopped) return;
    let threw = false;
    let ranWork = false;
    let outcome: { status: "up" | "down"; msg: string } | undefined;
    try {
      const deleted = await withAdvisoryLock(pool, config.lockId, purgeExpiredAssistantHistory);
      // undefined = replica khác đang giữ lock; bỏ lỡ một nhịp là bình thường.
      if (deleted === undefined) return;
      ranWork = true;
      logger.info({ job: config.name, deletedStreams: deleted }, "assistant purge: đã quét lịch sử quá hạn 12 tháng.");
      outcome = { status: "up", msg: `deleted=${deleted}` };
    } catch (err) {
      logger.error(
        { job: config.name, err: redactErrorMessage(err instanceof Error ? err.message : String(err)) },
        "assistant purge: lỗi khi chạy — thử lại ở nhịp kế tiếp.",
      );
      threw = true;
      outcome = { status: "down", msg: "purge_failed" };
    } finally {
      if (threw) consecutiveFailures += 1;
      else if (ranWork) consecutiveFailures = 0;
      lastTickAt = now();
    }
    if (outcome) await pushSafely(outcome.status, outcome.msg);
  }

  void tick();
  const timer = setInterval(() => void tick(), config.intervalMs);

  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    },
    name: config.name,
    intervalMs: config.intervalMs,
    lastTickAt: () => lastTickAt,
    consecutiveFailures: () => consecutiveFailures,
  };
}

/**
 * Nối env vào cron: dựng hàm đẩy Kuma từ `KUMA_ASSISTANT_PURGE_PUSH_URL` (+ cặp CF Access dùng chung
 * với heartbeat). Thiếu URL ⇒ log cảnh báo một lần và vẫn quét — việc xoá dữ liệu quá hạn không được
 * phụ thuộc vào việc có monitor hay không.
 */
export function startAssistantHistoryPurge(
  env: Pick<Env, "KUMA_ASSISTANT_PURGE_PUSH_URL" | "CF_ACCESS_CLIENT_ID" | "CF_ACCESS_CLIENT_SECRET">,
  config: AssistantPurgeJobConfig,
  pool: Pool,
  logger: Logger,
): CronHandle {
  const url = env.KUMA_ASSISTANT_PURGE_PUSH_URL;
  if (!url) {
    logger.warn(
      { job: config.name },
      "assistant purge: KUMA_ASSISTANT_PURGE_PUSH_URL chưa cấu hình — job quét lịch sử hội thoại ĐANG CHẠY KHÔNG CÓ PUSH MONITOR (RULES §V9).",
    );
  }
  const push: KumaPush | undefined = url
    ? (status, msg) =>
        pushKumaStatus(url, {
          status,
          msg,
          cfAccessClientId: env.CF_ACCESS_CLIENT_ID,
          cfAccessClientSecret: env.CF_ACCESS_CLIENT_SECRET,
        })
    : undefined;
  return startAssistantHistoryPurgeCron(config, pool, logger, push);
}
