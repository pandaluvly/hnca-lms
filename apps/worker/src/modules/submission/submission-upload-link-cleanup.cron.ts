// Cron mỗi giờ dọn link tải file bài nộp đã hết hạn/đã dùng quá 24 giờ, đẩy Kuma push monitor riêng.
//
// Cùng khuôn `assistant-history-purge.cron.ts`: advisory lock không chờ, tick tự bắt lỗi, `lastTickAt`
// đóng dấu trong `finally`. Nhịp chạy được việc ⇒ `up` kèm số link đã xoá; nhịp ném lỗi ⇒ `down`; nhịp
// lỡ vì lock ⇒ không đẩy gì. Đẩy Kuma lỗi chỉ được log, không tính vào chuỗi lỗi liên tiếp.
//
// Log và msg gửi Kuma chỉ chứa số hoặc chuỗi cố định — không băm token, không id người dùng, không
// thông báo lỗi thô.

import type { Pool } from "pg";
import type { Logger } from "pino";
import type { SubmissionUploadLinkCleanupJobConfig } from "../../config/constants.js";
import type { Env } from "../../config/env.js";
import { withAdvisoryLock } from "../../db/tx.js";
import { pushKumaStatus } from "../../runtime/kuma-push.js";
import { redactErrorMessage } from "../../runtime/retry.js";
import type { KumaPush } from "../assistant/assistant-history-purge.cron.js";
import type { CronHandle } from "../reconciliation/lease-reclaim.cron.js";
import { deleteStaleSubmissionUploadLinks } from "./submission-upload-link-cleanup.repository.js";

export function startSubmissionUploadLinkCleanupCron(
  config: SubmissionUploadLinkCleanupJobConfig,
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
        "upload link cleanup: đẩy Kuma thất bại.",
      );
    }
  }

  async function tick(): Promise<void> {
    if (stopped) return;
    let threw = false;
    let ranWork = false;
    let outcome: { status: "up" | "down"; msg: string } | undefined;
    try {
      const deleted = await withAdvisoryLock(pool, config.lockId, (client) =>
        deleteStaleSubmissionUploadLinks(client, { graceHours: config.graceHours, batchSize: config.batchSize }),
      );
      // undefined = replica khác đang giữ lock; bỏ lỡ một nhịp là bình thường.
      if (deleted === undefined) return;
      ranWork = true;
      logger.info({ job: config.name, deletedLinks: deleted }, "upload link cleanup: đã dọn link hết hạn/đã dùng.");
      outcome = { status: "up", msg: `deleted=${deleted}` };
    } catch (err) {
      logger.error(
        { job: config.name, err: redactErrorMessage(err instanceof Error ? err.message : String(err)) },
        "upload link cleanup: lỗi khi chạy — thử lại ở nhịp kế tiếp.",
      );
      threw = true;
      outcome = { status: "down", msg: "upload_link_cleanup_failed" };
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
 * Nối env vào cron: dựng hàm đẩy Kuma từ `KUMA_SUBMISSION_UPLOAD_LINK_CLEANUP_PUSH_URL` (+ cặp CF Access
 * dùng chung với heartbeat). Thiếu URL ⇒ log cảnh báo một lần và vẫn dọn.
 */
export function startSubmissionUploadLinkCleanup(
  env: Pick<Env, "KUMA_SUBMISSION_UPLOAD_LINK_CLEANUP_PUSH_URL" | "CF_ACCESS_CLIENT_ID" | "CF_ACCESS_CLIENT_SECRET">,
  config: SubmissionUploadLinkCleanupJobConfig,
  pool: Pool,
  logger: Logger,
): CronHandle {
  const url = env.KUMA_SUBMISSION_UPLOAD_LINK_CLEANUP_PUSH_URL;
  if (!url) {
    logger.warn(
      { job: config.name },
      "upload link cleanup: KUMA_SUBMISSION_UPLOAD_LINK_CLEANUP_PUSH_URL chưa cấu hình — job dọn link ĐANG CHẠY KHÔNG CÓ PUSH MONITOR (RULES §V9).",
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
  return startSubmissionUploadLinkCleanupCron(config, pool, logger, push);
}
