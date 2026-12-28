// Cron đối soát điểm danh Zoom: mỗi nhịp báo staff các buổi vừa chốt provisional, đối soát tuần tự các buổi tới hạn với Report,
// rồi đẩy Kuma push monitor riêng (`down` khi còn buổi lỗi quá hạn hoặc vừa chốt provisional).
//
// Cùng khuôn `zoom-recording-copy.cron.ts`: advisory lock không chờ, tick tự bắt lỗi, `lastTickAt` đóng dấu trong `finally`.
// Nhịp timer tới lúc lock còn bị giữ (lượt trước chưa xong) đẩy `up` kèm `busy` để monitor không báo chết giả.
//
// Log và msg gửi Kuma chỉ chứa số hoặc chuỗi cố định — không tên, uuid, thông báo lỗi thô.

import { ZoomClient } from "@hnca/zoom-client";
import type { Pool } from "pg";
import type { Logger } from "pino";
import { ZOOM_ATTENDANCE_JOB, type ZoomAttendanceJobConfig } from "../../config/constants.js";
import type { Env } from "../../config/env.js";
import { withAdvisoryLock } from "../../db/tx.js";
import { pushKumaStatus } from "../../runtime/kuma-push.js";
import { redactErrorMessage } from "../../runtime/retry.js";
import type { KumaPush } from "../assistant/assistant-history-purge.cron.js";
import type { CronHandle } from "../reconciliation/lease-reclaim.cron.js";
import { alertProvisionalSessions, readAttendanceHealth, reconcileDueSessions, type AttendanceZoomGateway } from "./zoom-attendance.service.js";

export interface ZoomAttendanceCronDeps {
  readonly pool: Pool;
  readonly logger: Logger;
  readonly zoom: AttendanceZoomGateway;
  /** `undefined` = chưa có monitor (env vắng mặt); job vẫn chạy. */
  readonly push: KumaPush | undefined;
  /** Đồng hồ tiêm được CHỈ để test; production dùng mặc định. */
  readonly now?: () => number;
}

export function startZoomAttendanceCron(config: ZoomAttendanceJobConfig, deps: ZoomAttendanceCronDeps): CronHandle {
  const { pool, logger, push } = deps;
  const now = deps.now ?? Date.now;
  let stopped = false;
  let lastTickAt = now();
  let consecutiveFailures = 0;
  let warnedNoRecipients = false;

  async function pushSafely(status: "up" | "down", msg: string): Promise<void> {
    if (!push) return;
    try {
      await push(status, msg);
    } catch (err) {
      logger.error(
        { job: config.name, status, err: redactErrorMessage(err instanceof Error ? err.message : String(err)) },
        "zoom attendance: đẩy Kuma thất bại.",
      );
    }
  }

  async function tick(): Promise<void> {
    if (stopped) return;
    let threw = false;
    let ranWork = false;
    let outcome: { status: "up" | "down"; msg: string } | undefined;
    try {
      const result = await withAdvisoryLock(pool, config.lockId, async () => {
        // `stop()` có thể đến khi nhịp này còn đang chờ kết nối hoặc chờ lock: đã dừng thì không ghi DB, không gọi Zoom.
        if (stopped) return { kind: "stopped" as const };
        const summary = await reconcileDueSessions({ pool, zoom: deps.zoom, logger, config, now });
        const alerts = await alertProvisionalSessions(pool);
        const health = await readAttendanceHealth(pool, config);
        return { kind: "ran" as const, summary, alerts, health };
      });
      if (result === undefined) {
        // Lock đang bị giữ: lượt trước chưa xong. Vẫn đẩy `up` kèm `busy` để monitor không báo chết giả.
        if (!stopped) outcome = { status: "up", msg: "busy" };
      } else if (result.kind === "ran") {
        ranWork = true;
        const { summary, alerts, health } = result;
        if (alerts.noRecipients && !warnedNoRecipients) {
          warnedNoRecipients = true;
          logger.warn({ job: config.name }, "zoom attendance: chưa có admin học vụ / super admin để nhận cảnh báo điểm danh tạm tính.");
        }
        if (summary.finalized + summary.provisional + summary.failed + alerts.alerted > 0) {
          logger.info(
            { job: config.name, finalized: summary.finalized, provisional: summary.provisional, failed: summary.failed, alerted: alerts.alerted },
            "zoom attendance: đã chạy.",
          );
        }
        const msg =
          `finalized=${summary.finalized} provisional=${summary.provisional} failed=${summary.failed} ` +
          `retrying=${health.retrying} stuck=${health.stuck} degraded=${health.degraded}`;
        outcome = { status: health.stuck > 0 || health.degraded > 0 ? "down" : "up", msg };
      }
    } catch (err) {
      logger.error(
        { job: config.name, err: redactErrorMessage(err instanceof Error ? err.message : String(err)) },
        "zoom attendance: lỗi khi chạy — thử lại ở nhịp kế tiếp.",
      );
      threw = true;
      outcome = { status: "down", msg: "zoom_attendance_failed" };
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
 * Nối env vào cron. Thiếu BẤT KỲ biến Zoom nào (`ZOOM_ACCOUNT_ID` / `ZOOM_CLIENT_ID` / `ZOOM_CLIENT_SECRET`) ⇒ log cảnh báo
 * một lần và KHÔNG chạy job (trả `undefined`). Thiếu `KUMA_ZOOM_ATTENDANCE_PUSH_URL` thì job vẫn chạy, log cảnh báo chưa có
 * monitor (RULES §V9).
 */
export function startZoomAttendance(
  env: Pick<
    Env,
    "ZOOM_ACCOUNT_ID" | "ZOOM_CLIENT_ID" | "ZOOM_CLIENT_SECRET" | "KUMA_ZOOM_ATTENDANCE_PUSH_URL" | "CF_ACCESS_CLIENT_ID" | "CF_ACCESS_CLIENT_SECRET"
  >,
  pool: Pool,
  logger: Logger,
): CronHandle | undefined {
  const { ZOOM_ACCOUNT_ID, ZOOM_CLIENT_ID, ZOOM_CLIENT_SECRET } = env;
  if (!ZOOM_ACCOUNT_ID || !ZOOM_CLIENT_ID || !ZOOM_CLIENT_SECRET) {
    logger.warn(
      { job: ZOOM_ATTENDANCE_JOB.name },
      "zoom attendance: thiếu ZOOM_ACCOUNT_ID / ZOOM_CLIENT_ID / ZOOM_CLIENT_SECRET — job đối soát điểm danh KHÔNG chạy.",
    );
    return undefined;
  }
  const url = env.KUMA_ZOOM_ATTENDANCE_PUSH_URL;
  if (!url) {
    logger.warn(
      { job: ZOOM_ATTENDANCE_JOB.name },
      "zoom attendance: KUMA_ZOOM_ATTENDANCE_PUSH_URL chưa cấu hình — job đối soát điểm danh ĐANG CHẠY KHÔNG CÓ PUSH MONITOR (RULES §V9).",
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
  const zoom = new ZoomClient({ accountId: ZOOM_ACCOUNT_ID, clientId: ZOOM_CLIENT_ID, clientSecret: ZOOM_CLIENT_SECRET });
  return startZoomAttendanceCron(ZOOM_ATTENDANCE_JOB, { pool, logger, zoom, push });
}
