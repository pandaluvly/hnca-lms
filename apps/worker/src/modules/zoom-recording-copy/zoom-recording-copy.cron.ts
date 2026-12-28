// Cron chép bản ghi Zoom sang R2: mỗi nhịp báo staff các file lỗi quá hạn, chép tuần tự các file tới hạn, quét lại danh sách
// file Zoom của các lượt họp tới hạn để xếp hàng file riêng webhook không gửi (bỏ qua khi phần chép vừa gặp 429), rồi đẩy Kuma
// push monitor riêng (`down` khi còn file chép lỗi quá 24 giờ).
//
// Cùng khuôn `zoom-webhook.cron.ts`: advisory lock không chờ, tick tự bắt lỗi, `lastTickAt` đóng dấu trong `finally`.
// Khác ở chỗ nhịp có thể kéo dài vì file nhiều GB: nhịp timer tới lúc lock còn bị giữ (do chính tiến trình này hay một
// replica khác đang chép) đẩy `up` kèm `busy` để monitor không báo chết giả giữa một lượt chép dài. Lượt chép treo bị huỷ
// sau `copyTimeoutMs` nên "busy" không kéo dài vô hạn.
//
// Log và msg gửi Kuma chỉ chứa số hoặc chuỗi cố định — không URL, token, tên file, thông báo lỗi thô.

import { ZoomClient } from "@hnca/zoom-client";
import type { Pool } from "pg";
import type { Logger } from "pino";
import { ZOOM_RECORDING_COPY_JOB, type ZoomRecordingCopyJobConfig } from "../../config/constants.js";
import type { Env } from "../../config/env.js";
import { withAdvisoryLock, withTransaction } from "../../db/tx.js";
import { pushKumaStatus } from "../../runtime/kuma-push.js";
import { redactErrorMessage } from "../../runtime/retry.js";
import type { KumaPush } from "../assistant/assistant-history-purge.cron.js";
import type { CronHandle } from "../reconciliation/lease-reclaim.cron.js";
import { countCopyHealth } from "./zoom-recording-copy.repository.js";
import { alertOverdueFiles, copyDueRecordingFiles, type RecordingZoomGateway } from "./zoom-recording-copy.service.js";
import { quetDueMeetings, type ZoomRecordingQuetSummary } from "./zoom-recording-quet.service.js";
import { createRecordingObjectStore, createRecordingS3Client, type RecordingObjectStore } from "./zoom-recording-copy.store.js";

export interface ZoomRecordingCopyCronDeps {
  readonly pool: Pool;
  readonly logger: Logger;
  readonly zoom: RecordingZoomGateway;
  readonly store: RecordingObjectStore;
  /** `undefined` = chưa có monitor (env vắng mặt); job vẫn chạy. */
  readonly push: KumaPush | undefined;
  /** Đồng hồ tiêm được CHỈ để test; production dùng mặc định. */
  readonly now?: () => number;
}

export function startZoomRecordingCopyCron(config: ZoomRecordingCopyJobConfig, deps: ZoomRecordingCopyCronDeps): CronHandle {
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
        "zoom recording copy: đẩy Kuma thất bại.",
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
        // `stop()` có thể đến khi nhịp này còn đang chờ kết nối hoặc chờ lock: đã dừng thì không ghi DB, không gọi Zoom,
        // không đẩy Kuma. Trả dấu riêng (không phải `undefined`) để không bị nhầm với "lock đang bị giữ".
        if (stopped) return { kind: "stopped" as const };
        const alerts = await alertOverdueFiles(pool, { alertAfterMs: config.alertAfterMs });
        const summary = await copyDueRecordingFiles({
          pool,
          zoom: deps.zoom,
          store: deps.store,
          logger,
          retry: config.retry,
          reclaimAfterMs: config.reclaimAfterMs,
          copyTimeoutMs: config.copyTimeoutMs,
          maxFilesPerTick: config.maxFilesPerTick,
        });
        const quet: ZoomRecordingQuetSummary | undefined =
          summary.pausedUntil === undefined && !stopped
            ? await quetDueMeetings({
                pool,
                zoom: deps.zoom,
                logger,
                retry: config.retry,
                quetSauMs: config.quetSauMs,
                maxQuetPerTick: config.maxQuetPerTick,
                quetWindowDays: config.quetWindowDays,
              })
            : undefined;
        const health = await withTransaction(pool, (client) => countCopyHealth(client, config.alertAfterMs));
        return { kind: "ran" as const, alerts, summary, quet, health };
      });
      if (result === undefined) {
        // Lock đang bị giữ: một lượt chép dài (ở đây hoặc replica khác) đang chạy. Vẫn đẩy `up` kèm `busy` (xuống cuối
        // hàm) để monitor không báo chết giả giữa lượt chép dài; không `return` ở đây vì sẽ bỏ qua lần đẩy đó.
        if (!stopped) outcome = { status: "up", msg: "busy" };
      } else if (result.kind === "ran") {
        ranWork = true;
        const { alerts, summary, quet, health } = result;
        if (alerts.noRecipients && !warnedNoRecipients) {
          warnedNoRecipients = true;
          logger.warn({ job: config.name }, "zoom recording copy: chưa có admin học vụ / super admin để nhận cảnh báo chép lỗi.");
        }
        if (summary.copied + summary.alreadyOnR2 + summary.failed + alerts.alerted > 0) {
          logger.info(
            { job: config.name, copied: summary.copied, alreadyOnR2: summary.alreadyOnR2, failed: summary.failed, alerted: alerts.alerted },
            "zoom recording copy: đã chạy.",
          );
        }
        if (quet && quet.opened + quet.scanned + quet.gone + quet.failed > 0) {
          logger.info(
            { job: config.name, quetOpened: quet.opened, quetScanned: quet.scanned, quetQueued: quet.queued, quetGone: quet.gone, quetFailed: quet.failed },
            "zoom recording copy: đã quét lại danh sách file Zoom.",
          );
        }
        const msg = `copied=${summary.copied} already=${summary.alreadyOnR2} failed=${summary.failed} pending=${health.pending} retrying=${health.failed} overdue=${health.overdue} quet=${quet?.scanned ?? 0} queued=${quet?.queued ?? 0}`;
        outcome = { status: health.overdue > 0 ? "down" : "up", msg };
      }
    } catch (err) {
      logger.error(
        { job: config.name, err: redactErrorMessage(err instanceof Error ? err.message : String(err)) },
        "zoom recording copy: lỗi khi chạy — thử lại ở nhịp kế tiếp.",
      );
      threw = true;
      outcome = { status: "down", msg: "zoom_recording_copy_failed" };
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
 * một lần và KHÔNG chạy job (trả `undefined`). Thiếu `KUMA_ZOOM_RECORDING_COPY_PUSH_URL` thì job vẫn chạy, log cảnh báo
 * chưa có monitor (RULES §V9). Khoá R2 (`R2_*`) là biến bắt buộc của worker nên luôn có.
 */
export function startZoomRecordingCopy(
  env: Pick<
    Env,
    | "ZOOM_ACCOUNT_ID"
    | "ZOOM_CLIENT_ID"
    | "ZOOM_CLIENT_SECRET"
    | "R2_ACCOUNT_ID"
    | "R2_ACCESS_KEY_ID"
    | "R2_SECRET_ACCESS_KEY"
    | "R2_BUCKET"
    | "KUMA_ZOOM_RECORDING_COPY_PUSH_URL"
    | "CF_ACCESS_CLIENT_ID"
    | "CF_ACCESS_CLIENT_SECRET"
  >,
  pool: Pool,
  logger: Logger,
): CronHandle | undefined {
  const { ZOOM_ACCOUNT_ID, ZOOM_CLIENT_ID, ZOOM_CLIENT_SECRET } = env;
  if (!ZOOM_ACCOUNT_ID || !ZOOM_CLIENT_ID || !ZOOM_CLIENT_SECRET) {
    logger.warn(
      { job: ZOOM_RECORDING_COPY_JOB.name },
      "zoom recording copy: thiếu ZOOM_ACCOUNT_ID / ZOOM_CLIENT_ID / ZOOM_CLIENT_SECRET — job chép bản ghi KHÔNG chạy.",
    );
    return undefined;
  }
  const url = env.KUMA_ZOOM_RECORDING_COPY_PUSH_URL;
  if (!url) {
    logger.warn(
      { job: ZOOM_RECORDING_COPY_JOB.name },
      "zoom recording copy: KUMA_ZOOM_RECORDING_COPY_PUSH_URL chưa cấu hình — job chép bản ghi ĐANG CHẠY KHÔNG CÓ PUSH MONITOR (RULES §V9).",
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
  const store = createRecordingObjectStore(createRecordingS3Client(env), env.R2_BUCKET, {
    partSizeBytes: ZOOM_RECORDING_COPY_JOB.partSizeBytes,
    queueSize: ZOOM_RECORDING_COPY_JOB.queueSize,
  });
  return startZoomRecordingCopyCron(ZOOM_RECORDING_COPY_JOB, { pool, logger, zoom, store, push });
}
