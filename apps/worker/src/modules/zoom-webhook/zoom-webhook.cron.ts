// Cron áp webhook Zoom: mỗi nhịp lấy event thô chưa xử lý (cũ nhất trước), áp từng event trong transaction
// riêng, đẩy Kuma push monitor riêng; mỗi giờ một lần dọn event quá 90 ngày.
//
// Cùng khuôn `submission-upload-link-cleanup.cron.ts`: advisory lock không chờ, tick tự bắt lỗi, `lastTickAt`
// đóng dấu trong `finally`, nhịp lỡ vì lock không đẩy gì. Event lỗi được thử lại sau backoff có jitter
// (`next_attempt_at`); Kuma báo `down` khi còn event đang lỗi hoặc đã hết số lần thử.
//
// Log và msg gửi Kuma chỉ chứa số hoặc enum cố định — không payload, không tên, không thông báo lỗi thô.

import type { Pool, PoolClient } from "pg";
import type { Logger } from "pino";
import type { ZoomWebhookJobConfig } from "../../config/constants.js";
import type { Env } from "../../config/env.js";
import { withAdvisoryLock } from "../../db/tx.js";
import { pushKumaStatus } from "../../runtime/kuma-push.js";
import { computeNextAttempt, redactErrorMessage } from "../../runtime/retry.js";
import type { KumaPush } from "../assistant/assistant-history-purge.cron.js";
import type { CronHandle } from "../reconciliation/lease-reclaim.cron.js";
import { processZoomEvent, ZoomIncompleteEventError, ZoomPayloadError } from "./zoom-webhook.processor.js";
import {
  countFailingEvents,
  listDueEventIds,
  lockPendingEvent,
  markEventFailed,
  markEventProcessed,
  purgeExpiredEvents,
  type ZoomApplyOutcome,
} from "./zoom-webhook.repository.js";

/** Số lô tối đa mỗi lần dọn; tồn đọng lớn được dọn dần qua các giờ sau. */
const MAX_PURGE_BATCHES_PER_RUN = 10;

export interface ZoomWebhookTickSummary {
  readonly processed: number;
  readonly failed: number;
  readonly outcomes: Readonly<Record<string, number>>;
}

/** Mã lỗi ngắn ghi vào `last_error_code` (khớp CHECK của 058): mã SQLSTATE hoặc enum, không bao giờ chữ lỗi. */
export function zoomErrorCode(error: unknown): string {
  if (error instanceof ZoomPayloadError) return "bad_payload";
  if (error instanceof ZoomIncompleteEventError) return "invalid_payload";
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return `pg_${code}`;
  return "apply_failed";
}

/**
 * Xử lý các event đến hạn trên `client` (đã giữ advisory lock). Mỗi event một transaction: lỗi ⇒ ROLLBACK
 * rồi ghi một lần thử lỗi (`process_attempts + 1`, mã lỗi, `next_attempt_at` theo backoff). Payload sai cấu
 * trúc là lỗi cuối (thử lại không sửa được): đánh dấu xử lý xong với mã `bad_payload`. Event đúng cấu trúc nhưng
 * thiếu trường bắt buộc (`ZoomIncompleteEventError`) KHÔNG được coi là xong: mã `invalid_payload`, tăng
 * `process_attempts`, `next_attempt_at` ở trần backoff.
 */
export async function processDueZoomEvents(
  client: PoolClient,
  config: ZoomWebhookJobConfig,
  logger: Logger,
): Promise<ZoomWebhookTickSummary> {
  const ids = await listDueEventIds(client, { batchSize: config.batchSize, maxAttempts: config.retry.maxAttempts });
  const outcomes: Record<string, number> = {};
  let processed = 0;
  let failed = 0;
  const count = (key: string): void => {
    outcomes[key] = (outcomes[key] ?? 0) + 1;
  };

  for (const id of ids) {
    let attemptsBefore = 0;
    try {
      await client.query("BEGIN");
      const event = await lockPendingEvent(client, id);
      if (!event) {
        await client.query("COMMIT");
        continue;
      }
      attemptsBefore = event.processAttempts;
      const outcome: ZoomApplyOutcome = await processZoomEvent(client, event);
      await markEventProcessed(client, id, null);
      await client.query("COMMIT");
      processed += 1;
      count(outcome);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      const code = zoomErrorCode(error);
      if (error instanceof ZoomPayloadError) {
        await markEventProcessed(client, id, code);
        processed += 1;
        count(code);
      } else if (error instanceof ZoomIncompleteEventError) {
        // Thiếu trường bắt buộc: không ghi buổi, không đặt processed_at; lần thử kế tiếp ở trần backoff.
        await markEventFailed(client, id, code, new Date(Date.now() + config.retry.maxMs));
        failed += 1;
        count(code);
      } else {
        await markEventFailed(client, id, code, computeNextAttempt(config.retry, attemptsBefore + 1));
        failed += 1;
        count(code);
      }
    }
  }
  if (ids.length > 0) logger.info({ job: config.name, processed, failed, outcomes }, "zoom webhook: đã áp event.");
  return { processed, failed, outcomes };
}

/** Dọn event quá hạn theo lô; trả tổng số dòng đã xoá. */
export async function purgeZoomEvents(client: PoolClient, config: ZoomWebhookJobConfig): Promise<number> {
  let total = 0;
  for (let i = 0; i < MAX_PURGE_BATCHES_PER_RUN; i += 1) {
    const deleted = await purgeExpiredEvents(client, { retentionDays: config.retentionDays, batchSize: config.purgeBatchSize });
    total += deleted;
    if (deleted < config.purgeBatchSize) break;
  }
  return total;
}

export function startZoomWebhookCron(
  config: ZoomWebhookJobConfig,
  pool: Pool,
  logger: Logger,
  /** `undefined` = chưa có monitor (env vắng mặt); job vẫn chạy. */
  push: KumaPush | undefined,
  /** Đồng hồ tiêm được CHỈ để test đo `lastTickAt` và nhịp dọn; production dùng mặc định. */
  now: () => number = Date.now,
): CronHandle {
  let stopped = false;
  let lastTickAt = now();
  let lastPurgeAt: number | undefined;
  let consecutiveFailures = 0;

  async function pushSafely(status: "up" | "down", msg: string): Promise<void> {
    if (!push) return;
    try {
      await push(status, msg);
    } catch (err) {
      logger.error(
        { job: config.name, status, err: redactErrorMessage(err instanceof Error ? err.message : String(err)) },
        "zoom webhook: đẩy Kuma thất bại.",
      );
    }
  }

  async function tick(): Promise<void> {
    if (stopped) return;
    let threw = false;
    let ranWork = false;
    let outcome: { status: "up" | "down"; msg: string } | undefined;
    try {
      const result = await withAdvisoryLock(pool, config.lockId, async (client) => {
        // `stop()` có thể đến khi nhịp này còn đang chờ kết nối hoặc chờ lock: đã dừng thì không xử lý, không dọn.
        if (stopped) return undefined;
        const summary = await processDueZoomEvents(client, config, logger);
        let purged = 0;
        if (lastPurgeAt === undefined || now() - lastPurgeAt >= config.purgeEveryMs) {
          purged = await purgeZoomEvents(client, config);
          lastPurgeAt = now();
          if (purged > 0) logger.info({ job: config.name, purged }, "zoom webhook: đã dọn event quá hạn.");
        }
        const health = await countFailingEvents(client, config.retry.maxAttempts);
        return { summary, purged, health };
      });
      // undefined = replica khác đang giữ lock, hoặc cron đã dừng giữa chừng; bỏ lỡ một nhịp là bình thường.
      if (result === undefined) return;
      ranWork = true;
      const { summary, purged, health } = result;
      const msg = `processed=${summary.processed} failed=${summary.failed} failing=${health.failing} stuck=${health.stuck} purged=${purged}`;
      outcome = { status: health.failing > 0 ? "down" : "up", msg };
    } catch (err) {
      logger.error(
        { job: config.name, err: redactErrorMessage(err instanceof Error ? err.message : String(err)) },
        "zoom webhook: lỗi khi chạy — thử lại ở nhịp kế tiếp.",
      );
      threw = true;
      outcome = { status: "down", msg: "zoom_webhook_failed" };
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
 * Nối env vào cron: dựng hàm đẩy Kuma từ `KUMA_ZOOM_WEBHOOK_PUSH_URL` (+ cặp CF Access dùng chung với
 * heartbeat). Thiếu URL ⇒ log cảnh báo một lần và vẫn chạy.
 */
export function startZoomWebhook(
  env: Pick<Env, "KUMA_ZOOM_WEBHOOK_PUSH_URL" | "CF_ACCESS_CLIENT_ID" | "CF_ACCESS_CLIENT_SECRET">,
  config: ZoomWebhookJobConfig,
  pool: Pool,
  logger: Logger,
): CronHandle {
  const url = env.KUMA_ZOOM_WEBHOOK_PUSH_URL;
  if (!url) {
    logger.warn(
      { job: config.name },
      "zoom webhook: KUMA_ZOOM_WEBHOOK_PUSH_URL chưa cấu hình — job áp webhook Zoom ĐANG CHẠY KHÔNG CÓ PUSH MONITOR (RULES §V9).",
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
  return startZoomWebhookCron(config, pool, logger, push);
}
