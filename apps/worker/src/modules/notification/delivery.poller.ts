// Wiring `InTransactionPollerConfig<DeliveryClaimedItem>` — PLAN-worker-phase2.md
// §0.9/§0.10. Kênh 'web' không có side effect mạng ngoài thật (dữ liệu đã có
// sẵn ở `he_thong.notifications`, Web đọc thẳng bảng đó) — dùng nhánh
// `InTransactionPollerConfig` (đơn giản hơn `ExternalEffectPollerConfig`,
// tiện gộp emit `notification.delivered`/`notification.failed` vào CÙNG
// transaction settle, không cần TX-B riêng).

import type { Logger } from "pino";
import { POLLER_DEFAULTS, RETRY_MATRIX } from "../../config/constants.js";
import { emitOutboxEvent } from "../../db/outbox-writer.js";
import type { InTransactionPollerConfig } from "../../runtime/poller.js";
import { jobsClaimedTotal, jobsCompletedTotal, jobsDeadLetterTotal, jobsFailedTotal } from "../../shared/metrics.js";
import * as deliveryRepository from "./delivery.repository.js";
import type { DeliveryClaimedItem } from "./delivery.types.js";

// Tên POLLER đã freeze §2.3 SPEC-worker — bảng `notification_deliveries`
// KHÔNG dùng `consumer_processed_events` (không có cột `event_id`), nên
// KHÔNG có 1 `consumer_name` thật để gán ở đây — dùng tên poller (§0.10).
const POLLER_LABEL = "notification_delivery";

export function createDeliveryPollerConfig(
  logger: Logger,
  setPollerHealthy: (ok: boolean) => void,
): InTransactionPollerConfig<DeliveryClaimedItem> {
  return {
    hasExternalEffect: false,
    consumerName: POLLER_LABEL,

    pollIntervalMs: POLLER_DEFAULTS.notification_delivery.pollIntervalMs,
    batchSize: POLLER_DEFAULTS.notification_delivery.batchSize,
    leaseTtlSec: POLLER_DEFAULTS.notification_delivery.leaseTtlSec,

    retryPolicyFor(item) {
      return {
        baseMs: RETRY_MATRIX.notification_delivery.baseMs,
        maxMs: RETRY_MATRIX.notification_delivery.maxMs,
        maxAttempts: item.max_attempts,
      };
    },

    async claim(client, batchSize, leaseToken, leaseTtlSec) {
      const items = await deliveryRepository.claim(client, batchSize, leaseToken, leaseTtlSec);
      jobsClaimedTotal.inc({ poller: POLLER_LABEL }, items.length);
      return items;
    },

    async dedupe() {
      // §0.10 — bảng KHÔNG dùng `consumer_processed_events` (không có
      // event_id). Claim SKIP LOCKED + status machine ĐÃ là ranh giới
      // exactly-once của chính bảng này — LUÔN "mới" theo nghĩa dedupe engine cần.
      return true;
    },

    async settlePublished() {
      // Không thể tới nhánh này (dedupe() luôn true) — no-op, giữ để khớp
      // chữ ký bắt buộc của InTransactionPollerConfig.
    },

    assertFence: deliveryRepository.assertFence,

    async execute() {
      // 'web' không có side effect thật — dữ liệu đã có sẵn ở
      // he_thong.notifications, Web đọc thẳng bảng đó. Bước này chỉ để khớp
      // Claim Protocol chuẩn §4 (TX2 bước c).
    },

    async settleSuccess(item, tx) {
      await deliveryRepository.settleSuccess(item, tx);
      // §0.9 — emit CÙNG transaction settle (khác outbox: không cần TX-B
      // riêng vì đây không phải external effect).
      await emitOutboxEvent(tx, {
        eventType: "notification.delivered",
        aggregateType: "notification",
        aggregateId: item.notification_id,
        payload: { notification_id: item.notification_id, channel: item.channel },
      });
      jobsCompletedTotal.inc({ poller: POLLER_LABEL, consumer: POLLER_LABEL });
    },

    async settleFailure(item, tx, outcome) {
      await deliveryRepository.settleFailure(item, tx, outcome);
      jobsFailedTotal.inc({
        poller: POLLER_LABEL,
        consumer: POLLER_LABEL,
        error_class: outcome.deadLetter ? "dead_letter" : "retry_scheduled",
      });
      if (outcome.deadLetter) {
        jobsDeadLetterTotal.inc({ poller: POLLER_LABEL, consumer: POLLER_LABEL });
        await emitOutboxEvent(tx, {
          eventType: "notification.failed",
          aggregateType: "notification",
          aggregateId: item.notification_id,
          payload: { notification_id: item.notification_id, channel: item.channel },
        });
      }
    },

    releaseLease: deliveryRepository.releaseLease,

    onLoopError(err) {
      logger.error({ err }, "notification_delivery poller loop dừng do lỗi hạ tầng");
      setPollerHealthy(false);
    },
  };
}
