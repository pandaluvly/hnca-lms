// Cron mỗi phút đối soát registrant Zoom với ghi danh (tạo khi ghi danh/có meeting/backfill, huỷ khi rời lớp).
//
// Cùng khuôn `zoom-meetings.cron.ts`: advisory lock không chờ, tick tự bắt lỗi, `lastTickAt` đóng dấu trong
// `finally`. Kuma: nhịp có dòng lỗi ⇒ `down`; nhịp chạy trơn ⇒ `up` kèm số đếm; nhịp lỡ vì lock thì không đẩy
// gì. Log và msg gửi Kuma chỉ chứa số hoặc chuỗi cố định: không email, tên, `join_url`, chữ của Zoom.

import { ZoomClient } from "@hnca/zoom-client";
import type { Pool } from "pg";
import type { Logger } from "pino";
import { ZOOM_REGISTRANT_SYNC_JOB, ZOOM_REGISTRANT_SYNC_RETRY, type ZoomRegistrantSyncJobConfig } from "../../config/constants.js";
import type { Env } from "../../config/env.js";
import { withAdvisoryLock } from "../../db/tx.js";
import { pushKumaStatus } from "../../runtime/kuma-push.js";
import { redactErrorMessage } from "../../runtime/retry.js";
import type { KumaPush } from "../assistant/assistant-history-purge.cron.js";
import type { CronHandle } from "../reconciliation/lease-reclaim.cron.js";
import { syncZoomRegistrants, type ZoomRegistrantGateway } from "./zoom-registrants.service.js";

export interface ZoomRegistrantSyncCronDeps {
  readonly pool: Pool;
  readonly logger: Logger;
  readonly zoom: ZoomRegistrantGateway;
  /** `undefined` = chưa có monitor (env vắng mặt); job vẫn chạy. */
  readonly push: KumaPush | undefined;
  /** Đồng hồ tiêm được CHỈ để test; production dùng mặc định. */
  readonly now?: () => number;
}

export function startZoomRegistrantSyncCron(config: ZoomRegistrantSyncJobConfig, deps: ZoomRegistrantSyncCronDeps): CronHandle {
  const { pool, logger, push } = deps;
  const now = deps.now ?? Date.now;
  let stopped = false;
  let lastTickAt = now();
  let consecutiveFailures = 0;
  let pausedUntilMs = 0;

  async function pushSafely(status: "up" | "down", msg: string): Promise<void> {
    if (!push) return;
    try {
      await push(status, msg);
    } catch (err) {
      logger.error(
        { job: config.name, status, err: redactErrorMessage(err instanceof Error ? err.message : String(err)) },
        "zoom registrant sync: đẩy Kuma thất bại.",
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
        // `stop()` có thể đến khi nhịp này còn đang chờ kết nối hoặc chờ lock: đã dừng thì không seed, không gọi Zoom.
        if (stopped) return undefined;
        return syncZoomRegistrants({
          pool,
          zoom: deps.zoom,
          logger,
          maxCallsPerTick: config.maxCallsPerTick,
          retry: ZOOM_REGISTRANT_SYNC_RETRY,
        });
      });
      // undefined = replica khác đang giữ lock, hoặc cron đã dừng giữa chừng; bỏ lỡ một nhịp là bình thường.
      if (summary === undefined) return;
      ranWork = true;
      if (summary.pausedUntil) pausedUntilMs = summary.pausedUntil.getTime();
      logger.info(
        {
          job: config.name,
          seeded: summary.seeded,
          created: summary.created,
          cancelled: summary.cancelled,
          approved: summary.approved,
          failed: summary.failed,
          calls: summary.calls,
        },
        "zoom registrant sync: đã đối soát registrant.",
      );
      const msg = `seeded=${summary.seeded} created=${summary.created} cancelled=${summary.cancelled} approved=${summary.approved} failed=${summary.failed}`;
      outcome = { status: summary.failed > 0 || summary.pausedUntil ? "down" : "up", msg };
      if (summary.failed > 0 && summary.created + summary.cancelled + summary.approved === 0) threw = true;
    } catch (err) {
      logger.error(
        { job: config.name, err: redactErrorMessage(err instanceof Error ? err.message : String(err)) },
        "zoom registrant sync: lỗi khi chạy — thử lại ở nhịp kế tiếp.",
      );
      threw = true;
      outcome = { status: "down", msg: "zoom_registrant_sync_failed" };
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
 * không ném. Thiếu `KUMA_ZOOM_REGISTRANTS_PUSH_URL` thì job vẫn chạy, log cảnh báo chưa có monitor (RULES §V9).
 * `ZOOM_HOST_USER_ID` không dùng trong job này nhưng vẫn được đòi: cùng điều kiện bật với job đồng bộ meeting.
 */
export function startZoomRegistrantSync(
  env: Pick<
    Env,
    | "ZOOM_ACCOUNT_ID"
    | "ZOOM_CLIENT_ID"
    | "ZOOM_CLIENT_SECRET"
    | "ZOOM_HOST_USER_ID"
    | "KUMA_ZOOM_REGISTRANTS_PUSH_URL"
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
      { job: ZOOM_REGISTRANT_SYNC_JOB.name },
      "zoom registrant sync: thiếu ZOOM_ACCOUNT_ID / ZOOM_CLIENT_ID / ZOOM_CLIENT_SECRET / ZOOM_HOST_USER_ID — job đối soát registrant KHÔNG chạy.",
    );
    return undefined;
  }
  const url = env.KUMA_ZOOM_REGISTRANTS_PUSH_URL;
  if (!url) {
    logger.warn(
      { job: ZOOM_REGISTRANT_SYNC_JOB.name },
      "zoom registrant sync: KUMA_ZOOM_REGISTRANTS_PUSH_URL chưa cấu hình — job đối soát registrant ĐANG CHẠY KHÔNG CÓ PUSH MONITOR (RULES §V9).",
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
  return startZoomRegistrantSyncCron(ZOOM_REGISTRANT_SYNC_JOB, { pool, logger, zoom, push });
}
