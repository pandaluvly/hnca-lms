// Entrypoint — bootstrap đúng 8 bước tuần tự §3.1. Phase 0: registry poller/cron
// RỖNG (chưa có module nghiệp vụ nào). Phase 1a thêm poller `n8n_dispatcher`
// (bước 6). Phase 1b thêm 4 cron lease-reclaim (bước 7, §10.2 9001-9004).
// Phase 2 thêm poller thứ 2 `notification_delivery` (bước 6, §0.10
// PLAN-worker-phase2.md) — outbox poller giờ dispatch đa-handler
// (n8n_dispatcher + notification_fanout, §0.1), không còn 1 consumer/row.

import { SESSION_RELEASE_LEAD_MINUTES } from "@hnca/shared";
import { TelegramGateway } from "@hnca/telegram-gateway";
import {
  ASSISTANT_ATTACHMENT_PURGE_JOB,
  ASSISTANT_PURGE_JOB,
  LEASE_RECLAIM_JOBS,
  SESSION_RELEASE_JOB,
  SUBMISSION_UPLOAD_LINK_CLEANUP_JOB,
  ZOOM_WEBHOOK_JOB,
} from "./config/constants.js";
import { EnvValidationError, enrollmentEmailConfig, loadEnv, mailGatewayConfig } from "./config/env.js";
import { assertConnected, createPool } from "./db/pool.js";
import { createConfiguredMailSender } from "./modules/mail/configured-mail-sender.js";
import { checkSchemaGuard } from "./db/schema-guard.js";
import { createDeliveryPollerConfig } from "./modules/notification/delivery.poller.js";
import { createEmailDeliveryPollerConfig } from "./modules/notification/email-delivery.poller.js";
import { createOutboxPollerConfig } from "./modules/outbox/outbox.poller.js";
import { GatewayTelegramActionExecutor } from "./modules/telegram/telegram-action.executor.js";
import { createTelegramActionPollerConfig } from "./modules/telegram/telegram-action.poller.js";
import { startLeaseReclaimCron, type CronHandle } from "./modules/reconciliation/lease-reclaim.cron.js";
import { startSessionReleaseCron } from "./modules/curriculum/session-release.cron.js";
import { startAssistantHistoryPurge } from "./modules/assistant/assistant-history-purge.cron.js";
import { startAssistantAttachmentPurge } from "./modules/assistant/assistant-attachment-purge.cron.js";
import { startSubmissionUploadLinkCleanup } from "./modules/submission/submission-upload-link-cleanup.cron.js";
import { startSessionReminderLoop } from "./modules/session-reminder/session-reminder.cron.js";
import { startThankYou } from "./modules/thank-you/thank-you.cron.js";
import { startZoomWebhook } from "./modules/zoom-webhook/zoom-webhook.cron.js";
import { startZoomMeetingSync } from "./modules/zoom-meetings/zoom-meetings.cron.js";
import { startZoomRegistrantSync } from "./modules/zoom-registrants/zoom-registrants.cron.js";
import { startVideoCat } from "./modules/video-cat/video-cat.cron.js";
import { startZoomRecordingCopy } from "./modules/zoom-recording-copy/zoom-recording-copy.cron.js";
import { startZoomAttendance } from "./modules/zoom-attendance/zoom-attendance.cron.js";
import { Poller } from "./runtime/poller.js";
import { createCronLivenessCheck } from "./runtime/cron-liveness.js";
import { createHealthServer } from "./runtime/health.js";
import { startHeartbeat } from "./runtime/heartbeat.js";
import { createShutdownHandler, type ManagedPoller } from "./runtime/shutdown.js";
import { createLogger } from "./shared/logger.js";
import { registry as metricsRegistry } from "./shared/metrics.js";
import { captureError, flushObservability, initObservability } from "./shared/observability.js";

/**
 * Trần cứng cho flush GlitchTip lúc shutdown. Cộng THÊM vào
 * `SHUTDOWN_GRACE_MS` chứ không nằm trong đó — xem `exitFn` bên dưới.
 */
const SHUTDOWN_FLUSH_TIMEOUT_MS = 1_500;

async function main(): Promise<void> {
  // 1. Load + validate env (Zod). Thiếu biến -> exit(1) NGAY, không chạy nửa vời.
  let env: ReturnType<typeof loadEnv>;
  try {
    env = loadEnv();
  } catch (err) {
    if (err instanceof EnvValidationError) {
      // Chỉ tên biến/lý do sai format — KHÔNG log giá trị thật, không có gì nhạy cảm ở đây.
      console.error(`[hnca-worker] Bootstrap FAIL (bước 1 — env): ${err.message}`);
    } else {
      console.error("[hnca-worker] Bootstrap FAIL (bước 1 — env): lỗi không xác định.", err);
    }
    process.exit(1);
    return; // giữ TypeScript control-flow rõ ràng dù process.exit không bao giờ return thật
  }

  const logger = createLogger(env.LOG_LEVEL);
  logger.info("[bootstrap 1/8] env hợp lệ.");

  // 1b. GlitchTip (RULES §V9) — đặt NGAY sau env và TRƯỚC pool/schema guard,
  // vì lỗi bootstrap (bước 2/3) cũng là lỗi đáng báo. Không đánh số bước
  // riêng: §3.1 chốt "8 bước", đây là lớp giám sát bọc ngoài chứ không phải
  // bước bootstrap thứ 9. Vắng SENTRY_DSN ⇒ no-op + warn, không đổi hành vi.
  initObservability({ dsn: env.SENTRY_DSN }, logger);

  // 2. Tạo pg Pool. Chạy SELECT 1. Không kết nối được -> exit(1).
  const pool = createPool(env);
  const connected = await assertConnected(pool, 5_000);
  if (!connected) {
    logger.error("[bootstrap 2/8] FAIL: không kết nối được Postgres.");
    await pool.end().catch(() => {});
    process.exit(1);
    return;
  }
  logger.info("[bootstrap 2/8] kết nối Postgres OK.");

  // 3. Kiểm tra schema drift. Drift -> exit(1).
  const schemaResult = await checkSchemaGuard(pool);
  if (!schemaResult.ok) {
    logger.error({ missing: schemaResult.missing }, "[bootstrap 3/8] FAIL: thiếu cột vận hành bắt buộc (schema guard §3.2).");
    await pool.end().catch(() => {});
    process.exit(1);
    return;
  }
  logger.info("[bootstrap 3/8] schema guard PASS (đủ 10 cột vận hành).");

  // 4. Mở HTTP health server (/healthz, /readyz, /metrics) — nội bộ network
  // `coolify`, KHÔNG public domain/Traefik (quyết định §0.1, PLAN-worker-phase0.md).
  // `outboxPollerHealthy` (§0.5 PLAN-worker-phase1a.md v2) — `onLoopError()`
  // của outbox poller (bước 6 bên dưới) lật cờ này khi loop chết hẳn, `/readyz`
  // phản ánh đúng thay vì tiếp tục trả 200 (đúng bài học RULES §V9).
  // `deliveryPollerHealthy` (Phase 2, §2.5 PLAN-worker-phase2.md) — CÙNG cơ
  // chế cho poller thứ 2 (`notification_delivery`).
  let shuttingDown = false;
  let outboxPollerHealthy = true;
  let deliveryPollerHealthy = true;
  let emailDeliveryPollerHealthy = true;
  // Phase 3A — cùng cơ chế cho poller thứ 3 (`telegram_action`).
  let telegramActionPollerHealthy = true;
  // Phase 1b — rỗng cho tới bước 7, KHÔNG `undefined` (signal handler ở bước
  // 5 đọc biến này; nếu SIGTERM/SIGINT tới trước bước 7, `.forEach` trên
  // `undefined` sẽ throw ngay trong handler, chặn luôn `void shutdown()`).
  let cronHandles: CronHandle[] = [];
  // Phase heartbeat — cùng lý do `cronHandles` ở trên: signal handler (bước
  // 5) đăng ký TRƯỚC khi heartbeat khởi động (bước 7b), nên đọc qua closure
  // biến ngoài thay vì đóng gói trực tiếp giá trị lúc đăng ký handler.
  // Khởi tạo TƯỜNG MINH `undefined` (không để khai báo trần) — cùng dạng với
  // `cronHandles = []` ngay trên. Đây là giá trị mà signal handler bước 5 THẬT SỰ
  // đọc được nếu SIGTERM tới trước bước 7b, nên viết ra đúng thứ nó thấy.
  // Không dùng `const` tại chỗ gán (bước 7b) dù `prefer-const` gợi ý vậy: handler
  // đăng ký TRƯỚC điểm đó, nên `const` sẽ cho ReferenceError trong vùng chết TDZ
  // đúng lúc đang tắt máy — chỗ khó thấy nhất.
  let stopHeartbeat: (() => void) | undefined = undefined;
  const healthServer = createHealthServer({
    pool,
    schemaGuardOk: schemaResult.ok,
    commit: env.SOURCE_COMMIT,
    isShuttingDown: () => shuttingDown,
    metricsRegistry,
    isPollerHealthy: () => outboxPollerHealthy && deliveryPollerHealthy && emailDeliveryPollerHealthy && telegramActionPollerHealthy,
  });
  await new Promise<void>((resolve) => healthServer.listen(env.WORKER_HEALTH_PORT, resolve));
  logger.info({ port: env.WORKER_HEALTH_PORT }, "[bootstrap 4/8] health server đã mở.");

  // Registry poller — Phase 1a đăng ký `n8n_dispatcher` (Outbox Poller).
  // Phase 2+ sẽ thêm các poller còn lại vào đây.
  const pollers: ManagedPoller[] = [];

  // 5. Đăng ký signal handlers (SIGTERM, SIGINT).
  const shutdown = createShutdownHandler({
    pollers,
    pool,
    setReady: (ready) => {
      shuttingDown = !ready;
    },
    gracefulMs: env.SHUTDOWN_GRACE_MS,
    // `shutdown()` tự gọi exit ở bước 6, nên đây là chỗ DUY NHẤT chèn được
    // flush trước khi process biến mất. Không chèn thì event bắn ra trong
    // lúc drain (poller đang xử lý dở lỗi) sẽ mất — đúng những giây đáng
    // xem nhất.
    //
    // ⚠️ NÓI ĐÚNG VỀ THỜI GIAN: `exitFn` chạy ở bước 6, tức SAU `pool.end()`
    // (bước 5) và SAU khi `SHUTDOWN_GRACE_MS` đã tiêu hết. Nên flush là
    // phần CỘNG THÊM ngoài grace, không nằm trong đó — tổng thời gian
    // shutdown xấu nhất = `SHUTDOWN_GRACE_MS` + `FLUSH_TIMEOUT_MS`.
    // Chấp nhận có ý thức: chọn 1500ms để phần vượt nhỏ và có trần cứng, và
    // vì flush tự nuốt lỗi nên nó không bao giờ chặn `process.exit`. Nếu
    // container bị SIGKILL trước khi flush xong thì chỉ mất event, không
    // ảnh hưởng gì tới drain — drain đã xong từ bước 5.
    // Vắng `SENTRY_DSN` ⇒ flush là no-op, không cộng thêm mili giây nào.
    exitFn: (code: number) => {
      void flushObservability(SHUTDOWN_FLUSH_TIMEOUT_MS).finally(() => process.exit(code));
    },
  });
  process.once("SIGTERM", () => {
    logger.info("Nhận SIGTERM — bắt đầu graceful shutdown.");
    cronHandles.forEach((h) => h.stop()); // dừng nhận tick mới TRƯỚC khi shutdown() xử lý poller.
    stopHeartbeat?.(); // tránh push "còn sống" sau khi pool sắp đóng.
    void shutdown();
  });
  process.once("SIGINT", () => {
    logger.info("Nhận SIGINT — bắt đầu graceful shutdown.");
    cronHandles.forEach((h) => h.stop());
    stopHeartbeat?.();
    void shutdown();
  });
  logger.info("[bootstrap 5/8] signal handlers đã đăng ký.");

  // 6. Khởi động các poller — Phase 1a: `n8n_dispatcher` (Outbox Poller, giờ
  // dispatch đa-handler §0.1). Phase 2: `notification_delivery` (Delivery Poller).
  const outboxPoller = new Poller(
    pool,
    createOutboxPollerConfig(pool, env, logger, (ok) => {
      outboxPollerHealthy = ok;
    }),
  );
  outboxPoller.start();
  pollers.push(outboxPoller);

  const deliveryPoller = new Poller(
    pool,
    createDeliveryPollerConfig(logger, (ok) => {
      deliveryPollerHealthy = ok;
    }),
  );
  deliveryPoller.start();
  pollers.push(deliveryPoller);

  const emailDeliveryPoller = new Poller(
    pool,
    createEmailDeliveryPollerConfig({
      pool,
      sender: createConfiguredMailSender(mailGatewayConfig(env)),
      logger,
      setPollerHealthy: (ok) => {
        emailDeliveryPollerHealthy = ok;
      },
      ...enrollmentEmailConfig(env),
    }),
  );
  emailDeliveryPoller.start();
  pollers.push(emailDeliveryPoller);

  // Phase 3A task 3.1 — poller THỨ BA `telegram_action`. Claim thẳng
  // `he_thong.telegram_action_receipts`, KHÔNG đi qua `OUTBOX_HANDLER_REGISTRY`.
  // `TELEGRAM_BOT_TOKEN`/`REDIS_URL` đã bắt buộc sẵn ở `config/env.ts` — không
  // thêm biến môi trường mới nào.
  const telegramGateway = new TelegramGateway({
    botToken: env.TELEGRAM_BOT_TOKEN,
    redisUrl: env.REDIS_URL,
    logger: {
      info: (msg, ...args) => logger.info({ args }, msg),
      warn: (msg, ...args) => logger.warn({ args }, msg),
      error: (msg, ...args) => logger.error({ args }, msg),
    },
  });
  const telegramActionPoller = new Poller(
    pool,
    createTelegramActionPollerConfig({
      pool,
      executor: new GatewayTelegramActionExecutor(telegramGateway),
      logger,
      setPollerHealthy: (ok) => {
        telegramActionPollerHealthy = ok;
      },
    }),
  );
  telegramActionPoller.start();
  pollers.push(telegramActionPoller);

  logger.info({ pollerCount: pollers.length }, "[bootstrap 6/8] poller đã khởi động.");

  // 7. Khởi động cron scheduler — Phase 1b: 4 job lease-reclaim (§10.2 9001-9004),
  //    cộng `session_release` (9005, SPEC-worker-release-session.md).
  cronHandles = LEASE_RECLAIM_JOBS.map((config) => startLeaseReclaimCron(config, pool, logger));

  // `session_release` có cờ tắt khẩn cấp. Tắt thì KHÔNG đăng ký cron — và phải
  // LOG RÕ một dòng: đăng ký rồi im lặng không làm gì chính là đèn xanh giả mà
  // RULES §V9 cấm. Ở trạng thái tắt, buổi học sẽ KHÔNG tự mở và không có gì báo,
  // nên dòng log này là manh mối duy nhất khi ai đó đi tìm lý do.
  if (env.SESSION_RELEASE_ENABLED) {
    cronHandles.push(
      startSessionReleaseCron(
        SESSION_RELEASE_JOB,
        { leadMinutes: SESSION_RELEASE_LEAD_MINUTES, graceHours: env.RELEASE_GRACE_HOURS },
        pool,
        logger,
      ),
    );
  } else {
    logger.warn(
      { job: SESSION_RELEASE_JOB.name },
      "[bootstrap 7/8] SESSION_RELEASE_ENABLED=false — cron mở buổi học KHÔNG chạy. Buổi học sẽ không tự mở, phải mở tay.",
    );
  }

  // Quét lịch sử hội thoại quá 12 tháng (DR lịch sử hội thoại §2b) — mỗi ngày một lần, Kuma push riêng.
  cronHandles.push(startAssistantHistoryPurge(env, ASSISTANT_PURGE_JOB, pool, logger));
  cronHandles.push(startAssistantAttachmentPurge(env, ASSISTANT_ATTACHMENT_PURGE_JOB, pool, logger));
  // Dọn link tải file bài nộp đã hết hạn/đã dùng quá 24 giờ (migration 043/046) — mỗi giờ, Kuma push riêng.
  cronHandles.push(startSubmissionUploadLinkCleanup(env, SUBMISSION_UPLOAD_LINK_CLEANUP_JOB, pool, logger));
  cronHandles.push(startSessionReminderLoop(pool, logger));
  cronHandles.push(startThankYou(env, pool, logger));
  // Áp webhook Zoom thô thành giờ thực / khoảng có mặt / file bản ghi, dọn event quá 90 ngày (migration 058/062).
  cronHandles.push(startZoomWebhook(env, ZOOM_WEBHOOK_JOB, pool, logger));
  // Đồng bộ meeting Zoom theo lịch buổi — thiếu env Zoom thì `startZoomMeetingSync` tự log và trả `undefined`.
  const zoomMeetingSync = startZoomMeetingSync(env, pool, logger);
  if (zoomMeetingSync) cronHandles.push(zoomMeetingSync);
  // Đối soát registrant Zoom theo ghi danh — cùng điều kiện env với job đồng bộ meeting.
  const zoomRegistrantSync = startZoomRegistrantSync(env, pool, logger);
  if (zoomRegistrantSync) cronHandles.push(zoomRegistrantSync);
  // Chép bản ghi cloud Zoom sang R2 (migration 064) — thiếu env Zoom thì `startZoomRecordingCopy` tự log và trả `undefined`.
  const zoomRecordingCopy = startZoomRecordingCopy(env, pool, logger);
  if (zoomRecordingCopy) cronHandles.push(zoomRecordingCopy);
  // Đối soát điểm danh theo Report Zoom (migration 068) — thiếu env Zoom thì `startZoomAttendance` tự log và trả `undefined`.
  const zoomAttendance = startZoomAttendance(env, pool, logger);
  if (zoomAttendance) cronHandles.push(zoomAttendance);
  // Cắt đầu/cuối video buổi học trước khi mở cho học viên (migration 081). Luôn chạy; thiếu khoá AI thì mọi buổi chờ duyệt.
  cronHandles.push(startVideoCat(env, pool, logger));

  logger.info(
    { cronCount: cronHandles.length, sessionRelease: env.SESSION_RELEASE_ENABLED },
    "[bootstrap 7/8] cron scheduler đã khởi động.",
  );

  // 7b. Push-heartbeat Kuma (RULES §V9, memory `hnca-worker-monitoring-gap.md`).
  // KUMA_PUSH_URL chưa cấu hình -> startHeartbeat() tự log cảnh báo + trả
  // undefined, không dựng interval — gán vào biến đã khai báo ở bước 5 để
  // signal handler đọc được qua closure.
  // Liveness cron đọc `cronHandles` đã gán ở bước 7 ngay trên — thứ tự này
  // bắt buộc: dựng check trước bước 7 thì nó soi một mảng rỗng và luôn báo OK.
  const cronsLiveness = createCronLivenessCheck(cronHandles);
  stopHeartbeat = startHeartbeat(
    pool,
    () => outboxPollerHealthy && deliveryPollerHealthy && emailDeliveryPollerHealthy && telegramActionPollerHealthy,
    {
      kumaPushUrl: env.KUMA_PUSH_URL,
      intervalMs: env.KUMA_HEARTBEAT_INTERVAL_MS,
      cfAccessClientId: env.CF_ACCESS_CLIENT_ID,
      cfAccessClientSecret: env.CF_ACCESS_CLIENT_SECRET,
    },
    logger,
    cronsLiveness,
  );

  // 8. /readyz trả 200.
  shuttingDown = false;
  logger.info("[bootstrap 8/8] hnca-worker đã bootstrap xong, /readyz sẵn sàng trả 200.");
}

main().catch((err) => {
  console.error("[hnca-worker] Lỗi không bắt được trong bootstrap:", err);
  // Báo GlitchTip rồi mới thoát — lỗi làm chết bootstrap là loại đáng quan
  // tâm nhất, mà cũng là loại dễ mất nhất nếu exit trước khi SDK kịp gửi.
  // `initObservability` chưa chạy (vd env fail) ⇒ cả hai hàm là no-op.
  captureError(err, { phase: "bootstrap" });
  void flushObservability().finally(() => process.exit(1));
});
