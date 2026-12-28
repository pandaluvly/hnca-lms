// Cron cắt đầu/cuối video buổi học: mỗi nhịp chạy `chayNhip` dưới advisory lock không chờ, rồi đẩy Kuma push monitor
// riêng (`down` khi có buổi cắt lỗi hoặc bước tìm mốc/cắt treo quá hạn). Lock đang bị giữ (một lượt cắt dài đang chạy)
// ⇒ đẩy `up` kèm `busy` để monitor không báo chết giả. Cùng khuôn `zoom-recording-copy.cron.ts`.
//
// Buổi chờ duyệt KHÔNG làm monitor đỏ: đó là việc của người duyệt, Zalo nhắc riêng.
// Log và msg gửi Kuma chỉ chứa số hoặc chuỗi cố định.

import type { Pool } from "pg";
import type { Logger } from "pino";
import { VIDEO_CAT_JOB, type VideoCatJobConfig } from "../../config/constants.js";
import type { Env } from "../../config/env.js";
import { withAdvisoryLock, withTransaction } from "../../db/tx.js";
import { pushKumaStatus } from "../../runtime/kuma-push.js";
import { redactErrorMessage } from "../../runtime/retry.js";
import type { KumaPush } from "../assistant/assistant-history-purge.cron.js";
import type { CronHandle } from "../reconciliation/lease-reclaim.cron.js";
import { createRecordingS3Client } from "../zoom-recording-copy/zoom-recording-copy.store.js";
import { createGeminiTimMoc } from "./video-cat.ai.js";
import { ffmpegTools } from "./video-cat.media.js";
import { demSucKhoe } from "./video-cat.repository.js";
import { chayNhip, type VideoCatDeps } from "./video-cat.service.js";
import { createVideoCatStore } from "./video-cat.store.js";

export interface VideoCatCronDeps extends Omit<VideoCatDeps, "config"> {
  readonly push: KumaPush | undefined;
}

export function startVideoCatCron(config: VideoCatJobConfig, deps: VideoCatCronDeps): CronHandle {
  const { pool, logger, push } = deps;
  let stopped = false;
  let lastTickAt = Date.now();
  let consecutiveFailures = 0;

  async function pushSafely(status: "up" | "down", msg: string): Promise<void> {
    if (!push) return;
    try {
      await push(status, msg);
    } catch (err) {
      logger.error({ job: config.name, status, err: redactErrorMessage(err instanceof Error ? err.message : String(err)) }, "video cat: đẩy Kuma thất bại.");
    }
  }

  async function tick(): Promise<void> {
    if (stopped) return;
    let threw = false;
    let ranWork = false;
    let outcome: { status: "up" | "down"; msg: string } | undefined;
    try {
      const result = await withAdvisoryLock(pool, config.lockId, async () => {
        if (stopped) return { kind: "stopped" as const };
        const tom = await chayNhip({ ...deps, config });
        const sk = await withTransaction(pool, (client) =>
          demSucKhoe(client, { timReclaimAfterMs: config.timReclaimAfterMs, catReclaimAfterMs: config.catReclaimAfterMs }),
        );
        return { kind: "ran" as const, tom, sk };
      });
      if (result === undefined) {
        if (!stopped) outcome = { status: "up", msg: "busy" };
      } else if (result.kind === "ran") {
        ranWork = true;
        const { tom, sk } = result;
        if (tom.moHoSo + tom.sangTimMoc + tom.daTimMoc + tom.daCat + tom.catLoi + tom.baoChuong > 0) {
          logger.info({ job: config.name, ...tom }, "video cat: đã chạy.");
        }
        const msg = `cho_duyet=${sk.choDuyet} dang_xu_ly=${sk.dangXuLy} loi_cat=${sk.loiCat} treo=${sk.treo}`;
        outcome = { status: sk.loiCat + sk.treo > 0 ? "down" : "up", msg };
      }
    } catch (err) {
      logger.error({ job: config.name, err: redactErrorMessage(err instanceof Error ? err.message : String(err)) }, "video cat: lỗi khi chạy — thử lại ở nhịp kế tiếp.");
      threw = true;
      outcome = { status: "down", msg: "video_cat_failed" };
    } finally {
      if (threw) consecutiveFailures += 1;
      else if (ranWork) consecutiveFailures = 0;
      lastTickAt = Date.now();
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
 * Nối env vào cron. Job luôn chạy (khoá R2 là biến bắt buộc của worker): thiếu `GEMINI_API_KEY` thì không tìm mốc tự động —
 * mọi buổi vào hàng chờ duyệt — và log cảnh báo một lần; thiếu `KUMA_VIDEO_CAT_PUSH_URL` thì log cảnh báo chưa có monitor.
 */
export function startVideoCat(
  env: Pick<
    Env,
    | "R2_ACCOUNT_ID"
    | "R2_ACCESS_KEY_ID"
    | "R2_SECRET_ACCESS_KEY"
    | "R2_BUCKET"
    | "GEMINI_API_KEY"
    | "VIDEO_CAT_AI_MODEL"
    | "VIDEO_CAT_TU_MO"
    | "KUMA_VIDEO_CAT_PUSH_URL"
    | "CF_ACCESS_CLIENT_ID"
    | "CF_ACCESS_CLIENT_SECRET"
  >,
  pool: Pool,
  logger: Logger,
): CronHandle {
  if (!env.GEMINI_API_KEY) {
    logger.warn({ job: VIDEO_CAT_JOB.name }, "video cat: thiếu GEMINI_API_KEY — không tìm mốc tự động, mọi video buổi học chờ người duyệt.");
  }
  const url = env.KUMA_VIDEO_CAT_PUSH_URL;
  if (!url) {
    logger.warn({ job: VIDEO_CAT_JOB.name }, "video cat: KUMA_VIDEO_CAT_PUSH_URL chưa cấu hình — job cắt video ĐANG CHẠY KHÔNG CÓ PUSH MONITOR (RULES §V9).");
  }
  const push: KumaPush | undefined = url
    ? (status, msg) => pushKumaStatus(url, { status, msg, cfAccessClientId: env.CF_ACCESS_CLIENT_ID, cfAccessClientSecret: env.CF_ACCESS_CLIENT_SECRET })
    : undefined;
  const store = createVideoCatStore(createRecordingS3Client(env), env.R2_BUCKET, {
    partSizeBytes: VIDEO_CAT_JOB.partSizeBytes,
    queueSize: VIDEO_CAT_JOB.queueSize,
  });
  logger.info({ job: VIDEO_CAT_JOB.name, tuMo: env.VIDEO_CAT_TU_MO, coAi: Boolean(env.GEMINI_API_KEY) }, "video cat: khởi động.");
  return startVideoCatCron(VIDEO_CAT_JOB, {
    pool,
    logger,
    store,
    media: ffmpegTools,
    timMocAi: env.GEMINI_API_KEY ? createGeminiTimMoc({ apiKey: env.GEMINI_API_KEY, model: env.VIDEO_CAT_AI_MODEL }) : undefined,
    tuMo: env.VIDEO_CAT_TU_MO,
    push,
  });
}
