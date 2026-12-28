import http from "node:http";
import type pg from "pg";
import { createPool } from "./db.js";
import { startZaloHeartbeat, type StopHeartbeat } from "./heartbeat.js";
import type { CronLivenessSource } from "./cron-liveness.js";
import { ParseAlertTracker, readParseAlertConfigFromEnv } from "./parse-alert.js";
import { createWebhookServer } from "./server.js";
import type { ZaloBotApi, ZaloParsedEvent } from "./types.js";
import { resolveBotDisplayName, ZaloClient } from "./zalo.client.js";
import { createAssistantApiClient } from "./assistant-api.js";
import { createOutboundSender, startOutboundKumaAlert, type StopOutboundKuma } from "./outbound.js";
import { startInboundSilenceKumaAlert, type StopInboundSilenceKuma } from "./inbound-silence.js";
import { startWebsiteOrderAlertLoop, type StopWebsiteOrderAlert } from "./website-order-alert.js";
import { startSubmissionAlertLoop, type StopSubmissionAlert } from "./submission-alert.js";
import { startSessionReminderLoop, type StopSessionReminder } from "./session-reminder.js";
import { startThankYouLoop, type StopThankYou } from "./thank-you.js";
import { startVideoCatAlertLoop, type StopVideoCatAlert } from "./video-cat-alert.js";

export interface BootstrapOptions {
  env?: NodeJS.ProcessEnv;
  pool?: pg.Pool;
  zaloClient?: ZaloClient | ZaloBotApi;
  insertEventFn?: (pool: pg.Pool, event: ZaloParsedEvent) => Promise<{ inserted: boolean; id?: string }>;
  listen?: boolean;
}

export interface BootstrapResult {
  server: http.Server;
  pool: pg.Pool;
  botDisplayName?: string;
  zaloClient?: ZaloClient | ZaloBotApi;
  parseAlert: ParseAlertTracker;
  /**
   * `undefined` khi KUMA_PUSH_URL chưa cấu hình (đã warn lúc khởi động).
   * `await` được — nó chờ nhịp push đang bay hạ cánh.
   */
  stopHeartbeat?: StopHeartbeat;
  /** `undefined` khi `KUMA_ZALO_OUTBOUND_PUSH_URL` chưa cấu hình hoặc chưa listen. */
  stopOutboundKuma?: StopOutboundKuma;
  /** `undefined` khi `KUMA_ZALO_INBOUND_PUSH_URL` chưa cấu hình hoặc chưa listen. */
  stopInboundSilenceKuma?: StopInboundSilenceKuma;
  /** `undefined` khi chưa listen, thiếu Zalo client hoặc thiếu `HNCA_WEB_BASE_URL`. */
  stopWebsiteOrderAlert?: StopWebsiteOrderAlert;
  /** `undefined` khi chưa listen, thiếu Zalo client hoặc thiếu `HNCA_WEB_BASE_URL`. */
  stopSubmissionAlert?: StopSubmissionAlert;
  /** `undefined` khi chưa listen, thiếu Zalo client hoặc thiếu `HNCA_WEB_BASE_URL`. */
  stopSessionReminder?: StopSessionReminder;
  /** `undefined` khi chưa listen, thiếu Zalo client hoặc thiếu `HNCA_WEB_BASE_URL`. */
  stopThankYou?: StopThankYou;
  /** `undefined` khi chưa listen, thiếu Zalo client hoặc thiếu `HNCA_WEB_BASE_URL`. */
  stopVideoCatAlert?: StopVideoCatAlert;
  /**
   * ĐÚNG trình tự tắt máy mà signal handler dùng, KHÔNG kèm `process.exit`.
   *
   * Tách ra để test đi được chính đường production: bản trước test gọi thẳng
   * `stopHeartbeat()` nên đảo thứ tự `server.close()`/`stopHeartbeat()` vẫn
   * xanh — chứng minh một trình tự KHÁC với trình tự thật (review vòng 8 bắt).
   * Idempotent: gọi nhiều lần dùng chung một lần dừng.
   */
  shutdown: () => Promise<void>;
}

/**
 * Đóng HTTP server nhưng KHÔNG chờ vô hạn.
 *
 * `server.close()` chỉ ngừng nhận kết nối MỚI — nó chờ mọi kết nối đang mở tự
 * đóng. Zalo (và bất kỳ client keep-alive nào) giữ kết nối sống hàng chục giây
 * ⇒ shutdown treo, SIGTERM hoá thành SIGKILL sau grace period của Docker, và
 * nhịp flush cuối không bao giờ chạy. Phát hiện khi test shutdown treo vĩnh
 * viễn với `fetch` keep-alive — cùng cơ chế y hệt ngoài production.
 *
 * Nên: đóng ngay kết nối rảnh, chờ có hạn, hết hạn thì cắt nốt kết nối còn lại.
 */
function closeServerBounded(server: http.Server, timeoutMs = 3_000): Promise<void> {
  return new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      console.warn(
        `[apps/zalo-bot] con ket noi mo sau ${timeoutMs}ms — cat not de con chay nhip flush cuoi`,
      );
      server.closeAllConnections?.();
      finish();
    }, timeoutMs);
    timer.unref?.();

    server.close(() => finish());
    server.closeIdleConnections?.();
  });
}

export async function bootstrap(options: BootstrapOptions = {}): Promise<BootstrapResult> {
  const env = options.env || process.env;
  const port = parseInt(env.PORT || "3000", 10);
  const secretToken = env.ZALO_WEBHOOK_SECRET || env.ZALO_SECRET_TOKEN;

  if (!secretToken) {
    throw new Error("FATAL: Missing ZALO_WEBHOOK_SECRET or ZALO_SECRET_TOKEN environment variable.");
  }

  let pool = options.pool;
  if (!pool) {
    const databaseUrl = env.DATABASE_URL;
    if (!databaseUrl) {
      throw new Error("FATAL: Missing DATABASE_URL environment variable.");
    }
    pool = createPool(databaseUrl);
  }

  const botToken = env.ZALO_BOT_TOKEN;
  let zaloClient: ZaloClient | ZaloBotApi | undefined = options.zaloClient;
  let botDisplayName: string | undefined;

  if (!zaloClient && botToken) {
    zaloClient = new ZaloClient({
      botToken,
      baseUrl: env.ZALO_API_BASE_URL,
    });
  }

  if (zaloClient) {
    botDisplayName = await resolveBotDisplayName(zaloClient);
  }

  const echoConfirmEnabled = env.ZALO_ECHO_CONFIRM === "true";

  // Nợ N9 — MẶC ĐỊNH BẬT, khác hẳn ZALO_ECHO_CONFIRM (mặc định tắt).
  // Echo là tiện ích; thông báo lưu dữ liệu là nghĩa vụ với học viên, nên phải
  // TỰ TẮT có chủ ý (`ZALO_PRIVACY_NOTICE=false`), không phải tự bật có chủ ý.
  const privacyNoticeEnabled = env.ZALO_PRIVACY_NOTICE !== "false";
  const configuredTimeout = Number(env.ZALO_API_TIMEOUT_MS);
  const assistantApiClient = env.HNCA_API_URL && env.ZALO_BOT_SERVICE_SECRET
    ? createAssistantApiClient({
        baseUrl: env.HNCA_API_URL,
        serviceSecret: env.ZALO_BOT_SERVICE_SECRET,
        timeoutMs: Number.isFinite(configuredTimeout) && configuredTimeout > 0 ? configuredTimeout : undefined,
      })
    : undefined;
  if (!assistantApiClient) console.warn("[zalo-bot] assistant_reply_disabled_missing_env");
  if (!env.KUMA_ZALO_OUTBOUND_PUSH_URL) console.warn("[zalo-bot] outbound_kuma_disabled_missing_env");
  if (!env.KUMA_ZALO_INBOUND_PUSH_URL) console.warn("[zalo-bot] inbound_silence_kuma_disabled_missing_env");
  const sendOutbound = zaloClient ? createOutboundSender({ pool, zaloClient }) : undefined;

  const parseAlert = new ParseAlertTracker(readParseAlertConfigFromEnv(env));

  const server = createWebhookServer({
    pool,
    secretToken,
    zaloClient,
    echoConfirmEnabled,
    botDisplayName,
    parseAlert,
    privacyNoticeEnabled,
    insertEventFn: options.insertEventFn,
    assistantApiClient,
    sendOutbound,
  });

  // Heartbeat chỉ dựng khi thật sự chạy (listen) — test gọi bootstrap với
  // listen:false không được phép bắn request ra mạng.
  let stopHeartbeat: StopHeartbeat | undefined;
  let stopOutboundKuma: StopOutboundKuma | undefined;
  let stopInboundSilenceKuma: StopInboundSilenceKuma | undefined;
  let stopWebsiteOrderAlert: StopWebsiteOrderAlert | undefined;
  let stopSubmissionAlert: StopSubmissionAlert | undefined;
  let stopSessionReminder: StopSessionReminder | undefined;
  let stopThankYou: StopThankYou | undefined;
  let stopVideoCatAlert: StopVideoCatAlert | undefined;
  const cronLivenessSources: CronLivenessSource[] = [];

  const shouldListen = options.listen ?? true;
  if (shouldListen) {
    stopOutboundKuma = startOutboundKumaAlert({
      pool,
      kumaPushUrl: env.KUMA_ZALO_OUTBOUND_PUSH_URL,
      intervalMs: env.KUMA_ZALO_OUTBOUND_PUSH_INTERVAL_MS === undefined ? undefined : Number(env.KUMA_ZALO_OUTBOUND_PUSH_INTERVAL_MS),
      cfAccessClientId: env.CF_ACCESS_CLIENT_ID,
      cfAccessClientSecret: env.CF_ACCESS_CLIENT_SECRET,
    });

    stopInboundSilenceKuma = startInboundSilenceKumaAlert({
      pool,
      kumaPushUrl: env.KUMA_ZALO_INBOUND_PUSH_URL,
      intervalMs: env.KUMA_ZALO_INBOUND_PUSH_INTERVAL_MS === undefined ? undefined : Number(env.KUMA_ZALO_INBOUND_PUSH_INTERVAL_MS),
      silenceHours: env.ZALO_INBOUND_SILENCE_HOURS === undefined ? undefined : Number(env.ZALO_INBOUND_SILENCE_HOURS),
      cfAccessClientId: env.CF_ACCESS_CLIENT_ID,
      cfAccessClientSecret: env.CF_ACCESS_CLIENT_SECRET,
    });

    if (sendOutbound && env.HNCA_WEB_BASE_URL) {
      if (!env.KUMA_WEBSITE_ORDER_ALERT_PUSH_URL) console.warn("[zalo-bot] website_order_alert_kuma_disabled_missing_env");
      stopWebsiteOrderAlert = startWebsiteOrderAlertLoop({
        pool,
        send: sendOutbound,
        webBaseUrl: env.HNCA_WEB_BASE_URL,
        intervalMs: env.WEBSITE_ORDER_ALERT_INTERVAL_MS === undefined ? undefined : Number(env.WEBSITE_ORDER_ALERT_INTERVAL_MS),
        kumaPushUrl: env.KUMA_WEBSITE_ORDER_ALERT_PUSH_URL,
        cfAccessClientId: env.CF_ACCESS_CLIENT_ID,
        cfAccessClientSecret: env.CF_ACCESS_CLIENT_SECRET,
      });
      if (!env.KUMA_SUBMISSION_ALERT_PUSH_URL) console.warn("[zalo-bot] submission_alert_kuma_disabled_missing_env");
      stopSubmissionAlert = startSubmissionAlertLoop({
        pool,
        send: sendOutbound,
        webBaseUrl: env.HNCA_WEB_BASE_URL,
        intervalMs: env.SUBMISSION_ALERT_INTERVAL_MS === undefined ? undefined : Number(env.SUBMISSION_ALERT_INTERVAL_MS),
        kumaPushUrl: env.KUMA_SUBMISSION_ALERT_PUSH_URL,
        cfAccessClientId: env.CF_ACCESS_CLIENT_ID,
        cfAccessClientSecret: env.CF_ACCESS_CLIENT_SECRET,
      });
      stopSessionReminder = startSessionReminderLoop({
        pool,
        send: sendOutbound,
        webBaseUrl: env.HNCA_WEB_BASE_URL,
      });
      cronLivenessSources.push(stopSessionReminder);
      stopThankYou = startThankYouLoop({
        pool,
        send: sendOutbound,
        webBaseUrl: env.HNCA_WEB_BASE_URL,
      });
      cronLivenessSources.push(stopThankYou);
      stopVideoCatAlert = startVideoCatAlertLoop({
        pool,
        send: sendOutbound,
        webBaseUrl: env.HNCA_WEB_BASE_URL,
        intervalMs: env.VIDEO_CAT_ALERT_INTERVAL_MS === undefined ? undefined : Number(env.VIDEO_CAT_ALERT_INTERVAL_MS),
      });
      cronLivenessSources.push(stopVideoCatAlert);
    } else {
      console.warn("[zalo-bot] website_order_alert_disabled_missing_env");
    }

    stopHeartbeat = startZaloHeartbeat(pool, parseAlert, {
      kumaPushUrl: env.KUMA_PUSH_URL,
      intervalMs: env.KUMA_PUSH_INTERVAL_MS ? Number(env.KUMA_PUSH_INTERVAL_MS) : undefined,
      cfAccessClientId: env.CF_ACCESS_CLIENT_ID,
      cfAccessClientSecret: env.CF_ACCESS_CLIENT_SECRET,
    }, cronLivenessSources);

    server.listen(port, () => {
      console.log(`[apps/zalo-bot] Webhook receiver listening on port ${port}`);
      console.log(`[apps/zalo-bot] Echo confirmation enabled: ${echoConfirmEnabled}`);
      console.log(`[apps/zalo-bot] Privacy notice (N9) enabled: ${privacyNoticeEnabled}`);
    });

    const onSignal = async (signal: string) => {
      console.log(`Received ${signal}, shutting down gracefully...`);
      await shutdown();
      console.log("Server closed and DB pool drained.");
      process.exit(0);
    };

    process.on("SIGTERM", () => void onSignal("SIGTERM"));
    process.on("SIGINT", () => void onSignal("SIGINT"));
  }

  // THỨ TỰ NÀY LÀ CÓ LÝ DO — đừng đảo (review độc lập vòng 5, 7, 8):
  //  1. Đóng HTTP server TRƯỚC: ngừng nhận webhook mới. Dừng heartbeat trước
  //     sẽ để lọt tin hỏng đến trong lúc đang dừng, sinh chốt mà không còn
  //     nhịp nào đẩy ⇒ cảnh báo biến mất đúng lúc tắt máy.
  //  2. Dừng heartbeat: chờ nhịp đang bay + nhịp flush cuối (có retry).
  //  3. Đóng pool SAU CÙNG: nhịp flush còn cần `select 1`.
  let shuttingDown: Promise<void> | undefined;
  const shutdown = (): Promise<void> => {
    shuttingDown ??= (async () => {
      if (server.listening) {
        await closeServerBounded(server);
      }
      await stopHeartbeat?.();
      await stopOutboundKuma?.();
      await stopInboundSilenceKuma?.();
      await stopWebsiteOrderAlert?.();
      await stopSubmissionAlert?.();
      await stopSessionReminder?.();
      await stopThankYou?.();
      await stopVideoCatAlert?.();
      await pool?.end();
    })();
    return shuttingDown;
  };

  return {
    server,
    pool,
    botDisplayName,
    zaloClient,
    parseAlert,
    stopHeartbeat,
    stopOutboundKuma,
    stopInboundSilenceKuma,
    stopWebsiteOrderAlert,
    stopSubmissionAlert,
    stopSessionReminder,
    stopThankYou,
    stopVideoCatAlert,
    shutdown,
  };
}
