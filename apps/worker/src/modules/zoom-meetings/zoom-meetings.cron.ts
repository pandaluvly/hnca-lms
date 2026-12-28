// Cron mỗi phút đồng bộ meeting Zoom theo lịch buổi (tạo mới, đẩy lại giờ khi buổi dời).
//
// Cùng khuôn `assistant-history-purge.cron.ts`: advisory lock không chờ, tick tự bắt lỗi, `lastTickAt` đóng
// dấu trong `finally`. Kuma: nhịp có buổi lỗi ⇒ `down`; nhịp chạy trơn ⇒ `up` kèm số đếm; nhịp lỡ vì lock
// thì không đẩy gì. Log và msg gửi Kuma chỉ chứa số hoặc chuỗi cố định: không chữ tự do từ Zoom.

import { ZoomClient } from "@hnca/zoom-client";
import type { Pool } from "pg";
import type { Logger } from "pino";
import { ZOOM_MEETING_SYNC_JOB, ZOOM_MEETING_SYNC_RETRY, type ZoomMeetingSyncJobConfig } from "../../config/constants.js";
import type { Env } from "../../config/env.js";
import { withAdvisoryLock } from "../../db/tx.js";
import { pushKumaStatus } from "../../runtime/kuma-push.js";
import { redactErrorMessage } from "../../runtime/retry.js";
import type { KumaPush } from "../assistant/assistant-history-purge.cron.js";
import type { CronHandle } from "../reconciliation/lease-reclaim.cron.js";
import { syncDueZoomMeetings, type ZoomMeetingGateway } from "./zoom-meetings.service.js";

export interface ZoomMeetingSyncCronDeps {
  readonly pool: Pool;
  readonly logger: Logger;
  readonly zoom: ZoomMeetingGateway;
  readonly hostUserId: string;
  /** `undefined` = chưa có monitor (env vắng mặt); job vẫn chạy. */
  readonly push: KumaPush | undefined;
  /** Đồng hồ tiêm được CHỈ để test; production dùng mặc định. */
  readonly now?: () => number;
}

export function startZoomMeetingSyncCron(config: ZoomMeetingSyncJobConfig, deps: ZoomMeetingSyncCronDeps): CronHandle {
  const { pool, logger, push } = deps;
  const now = deps.now ?? Date.now;
  let stopped = false;
  let lastTickAt = now();
  let consecutiveFailures = 0;
  let pausedUntilMs = 0;
  const passcodeAskAgainAt = new Map<string, number>();

  async function pushSafely(status: "up" | "down", msg: string): Promise<void> {
    if (!push) return;
    try {
      await push(status, msg);
    } catch (err) {
      logger.error(
        { job: config.name, status, err: redactErrorMessage(err instanceof Error ? err.message : String(err)) },
        "zoom meeting sync: đẩy Kuma thất bại.",
      );
    }
  }

  async function tick(): Promise<void> {
    if (stopped) return;
    if (now() < pausedUntilMs) {
      lastTickAt = now();
      await pushSafely("down", "rate_limited_paused");
      return;
    }
    let threw = false;
    let ranWork = false;
    let outcome: { status: "up" | "down"; msg: string } | undefined;
    try {
      const summary = await withAdvisoryLock(pool, config.lockId, async () => {
        // `stop()` có thể đến khi nhịp này còn đang chờ kết nối hoặc chờ lock: đã dừng thì không ghi, không gọi Zoom.
        if (stopped) return undefined;
        return syncDueZoomMeetings({
          pool,
          zoom: deps.zoom,
          hostUserId: deps.hostUserId,
          logger,
          batchSize: config.batchSize,
          retry: ZOOM_MEETING_SYNC_RETRY,
          passcodeAskAgainAt,
        });
      });
      // undefined = replica khác đang giữ lock, hoặc cron đã dừng giữa chừng; bỏ lỡ một nhịp là bình thường.
      if (summary === undefined) return;
      ranWork = true;
      if (summary.pausedUntil) pausedUntilMs = summary.pausedUntil.getTime();
      logger.info(
        { job: config.name, created: summary.created, updated: summary.updated, passcodesFilled: summary.passcodesFilled, failed: summary.failed },
        "zoom meeting sync: đã xử lý buổi tới hạn.",
      );
      const msg = `created=${summary.created} updated=${summary.updated} passcodes=${summary.passcodesFilled} failed=${summary.failed}`;
      outcome = { status: summary.failed > 0 ? "down" : "up", msg };
      if (summary.failed > 0 && summary.created + summary.updated + summary.passcodesFilled === 0) threw = true;
    } catch (err) {
      logger.error(
        { job: config.name, err: redactErrorMessage(err instanceof Error ? err.message : String(err)) },
        "zoom meeting sync: lỗi khi chạy — thử lại ở nhịp kế tiếp.",
      );
      threw = true;
      outcome = { status: "down", msg: "zoom_meeting_sync_failed" };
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
 * Nối env vào cron. Thiếu BẤT KỲ biến Zoom nào ⇒ log cảnh báo một lần và KHÔNG chạy job (trả `undefined`),
 * không ném. Thiếu `KUMA_ZOOM_MEETINGS_PUSH_URL` thì job vẫn chạy, log cảnh báo chưa có monitor (RULES §V9).
 */
export function startZoomMeetingSync(
  env: Pick<
    Env,
    | "ZOOM_ACCOUNT_ID"
    | "ZOOM_CLIENT_ID"
    | "ZOOM_CLIENT_SECRET"
    | "ZOOM_HOST_USER_ID"
    | "KUMA_ZOOM_MEETINGS_PUSH_URL"
    | "CF_ACCESS_CLIENT_ID"
    | "CF_ACCESS_CLIENT_SECRET"
  >,
  pool: Pool,
  logger: Logger,
  /** Chỉ để test đi qua đường nối env mà không gọi Zoom thật; production dùng `fetch` toàn cục. */
  fetchFn?: typeof fetch,
): CronHandle | undefined {
  const { ZOOM_ACCOUNT_ID, ZOOM_CLIENT_ID, ZOOM_CLIENT_SECRET, ZOOM_HOST_USER_ID } = env;
  if (!ZOOM_ACCOUNT_ID || !ZOOM_CLIENT_ID || !ZOOM_CLIENT_SECRET || !ZOOM_HOST_USER_ID) {
    logger.warn(
      { job: ZOOM_MEETING_SYNC_JOB.name },
      "zoom meeting sync: thiếu ZOOM_ACCOUNT_ID / ZOOM_CLIENT_ID / ZOOM_CLIENT_SECRET / ZOOM_HOST_USER_ID — job đồng bộ meeting KHÔNG chạy.",
    );
    return undefined;
  }
  const url = env.KUMA_ZOOM_MEETINGS_PUSH_URL;
  if (!url) {
    logger.warn(
      { job: ZOOM_MEETING_SYNC_JOB.name },
      "zoom meeting sync: KUMA_ZOOM_MEETINGS_PUSH_URL chưa cấu hình — job đồng bộ meeting ĐANG CHẠY KHÔNG CÓ PUSH MONITOR (RULES §V9).",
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
  const zoom = new ZoomClient({
    accountId: ZOOM_ACCOUNT_ID,
    clientId: ZOOM_CLIENT_ID,
    clientSecret: ZOOM_CLIENT_SECRET,
    ...(fetchFn ? { fetchFn } : {}),
  });
  return startZoomMeetingSyncCron(ZOOM_MEETING_SYNC_JOB, { pool, logger, zoom, hostUserId: ZOOM_HOST_USER_ID, push });
}
