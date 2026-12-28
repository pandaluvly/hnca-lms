// Wiring `ExternalEffectPollerConfig<OutboxClaimedItem>` — PLAN-worker-phase1a.md
// v2 §2.7, tổng quát hoá thành DISPATCHER ĐA-HANDLER ở PLAN-worker-phase2.md
// §0.1: `performExternalEffect` giờ lặp qua `OUTBOX_HANDLER_REGISTRY[event_type]`,
// gọi tuần tự từng consumer đăng ký cho event_type đó (có thể >1 — vd
// `session.rescheduled` cần cả `n8n_dispatcher` LẪN `notification_fanout`
// trên CÙNG 1 row). Mỗi consumer tự transaction/tự dedupe riêng — KHÔNG còn
// 1 dedupe chung cho cả row như Phase 1a.

import type { Pool } from "pg";
import type { Logger } from "pino";
import { CONSUMER_NAME, POLLER_DEFAULTS, RETRY_MATRIX, outboxHandlersFor } from "../../config/constants.js";
import type { Env } from "../../config/env.js";
import { withTransaction } from "../../db/tx.js";
import type { ExternalEffectPollerConfig } from "../../runtime/poller.js";
import { redactErrorMessage } from "../../runtime/retry.js";
import {
  jobsClaimedTotal,
  jobsCompletedTotal,
  jobsDeadLetterTotal,
  jobsFailedTotal,
  externalCallDurationSeconds,
} from "../../shared/metrics.js";
import { runNotificationFanoutHandler } from "../notification/notification-fanout.handler.js";
import { dispatchToN8n } from "./handlers/n8n-dispatcher.handler.js";
import * as outboxRepository from "./outbox.repository.js";
import type { OutboxClaimedItem } from "./outbox.types.js";

// Hằng số CÓ SẴN từ Phase 1a — dùng lại làm `consumerName` của config (§0.1
// D2, deviation ghi nhận tường minh): poller này dispatch NHIỀU consumer/row,
// không còn 1 consumer cố định như Phase 1a nữa, nên KHÔNG dùng
// `CONSUMER_NAME.N8N_DISPATCHER` làm consumerName của poller nữa (sai từ khi
// thành đa-handler). `dead_letter_metadata.consumer_name` (do ENGINE tự ghi,
// `runtime/poller.ts`, KHÔNG sửa được mà không đổi logic) vì vậy sẽ mang tên
// POLLER ("outbox") thay vì tên consumer THẬT đã fail — bù đắp bằng cách
// nhúng tên consumer thật vào `last_error_message` (xem `currentConsumer` bên
// dưới). Đăng ký ở Contradiction Register, PLAN-worker-phase2.md §0.2 mục 5.
const POLLER_LABEL = "outbox";

export function createOutboxPollerConfig(
  pool: Pool,
  env: Env,
  logger: Logger,
  setPollerHealthy: (ok: boolean) => void,
): ExternalEffectPollerConfig<OutboxClaimedItem> {
  // §2.4 Phase 1a — Map tạm giữ message lỗi giữa performExternalEffect và
  // recordEffectResult (2 hook tuần tự, CÙNG 1 lời gọi processExternalEffect()
  // của engine). Sống trong closure của config này.
  const lastErrorByItemId = new Map<OutboxClaimedItem["id"], string>();

  return {
    hasExternalEffect: true,
    consumerName: POLLER_LABEL,

    pollIntervalMs: POLLER_DEFAULTS.outbox.pollIntervalMs,
    batchSize: POLLER_DEFAULTS.outbox.batchSize,
    leaseTtlSec: POLLER_DEFAULTS.outbox.leaseTtlSec,

    retryPolicyFor(item) {
      return {
        baseMs: RETRY_MATRIX.outbox_dispatch.baseMs,
        maxMs: RETRY_MATRIX.outbox_dispatch.maxMs,
        maxAttempts: item.max_attempts,
      };
    },

    async claim(client, batchSize, leaseToken, leaseTtlSec) {
      const items = await outboxRepository.claim(client, batchSize, leaseToken, leaseTtlSec);
      jobsClaimedTotal.inc({ poller: POLLER_LABEL }, items.length);
      return items;
    },

    async performExternalEffect(item, _ctx) {
      const consumers = outboxHandlersFor(item.event_type);
      let currentConsumer = "unknown";
      try {
        for (const consumerName of consumers) {
          currentConsumer = consumerName;

          if (consumerName === CONSUMER_NAME.N8N_DISPATCHER) {
            // §0.2.1 Phase 1a (B1) — dedupe pre-check TRƯỚC khi POST, đóng WRK-IDEM-02.
            const already = await outboxRepository.isAlreadyProcessed(pool, CONSUMER_NAME.N8N_DISPATCHER, item.event_id);
            if (already) continue; // handler NÀY đã xong lần trước — bỏ qua, KHÔNG bỏ cả row.

            const stopTimer = externalCallDurationSeconds.startTimer({ target: "n8n" });
            try {
              await dispatchToN8n(item, {
                webhookUrl: env.N8N_WEBHOOK_URL,
                sharedSecret: env.N8N_SHARED_SECRET,
                timeoutMs: env.N8N_TIMEOUT_MS,
              });
            } finally {
              stopTimer();
            }
            // Dedupe NGAY sau side effect mạng ngoài thành công — transaction
            // RIÊNG, ngắn (§0.1) — KHÔNG BAO GIỜ trước khi biết effect thành công.
            await withTransaction(pool, (client) =>
              outboxRepository.insertConsumerProcessedEvent(client, CONSUMER_NAME.N8N_DISPATCHER, item.event_id),
            );
            continue;
          }

          if (consumerName === CONSUMER_NAME.NOTIFICATION_FANOUT) {
            // Side effect THUẦN DB (không gọi mạng ngoài) — dedupe INSERT +
            // toàn bộ business write CÙNG 1 transaction (§0.1 rule 1, khác
            // nhánh n8n ở trên là external effect thật).
            await withTransaction(pool, async (client) => {
              const inserted = await outboxRepository.insertConsumerProcessedEvent(client, CONSUMER_NAME.NOTIFICATION_FANOUT, item.event_id);
              if (!inserted) return; // race — instance khác đã COMMIT dedupe này trước (§0.1, cơ chế MVCC).
              await runNotificationFanoutHandler(client, item, env, logger);
            });
            continue;
          }

          // Không nên tới đây — `outboxHandlersFor()` chỉ trả `ConsumerName`
          // đã biết trước (registry freeze), nhưng giữ nhánh này để lỗi rõ
          // ràng thay vì âm thầm bỏ qua nếu tương lai thêm consumer mới vào
          // registry mà quên wire dispatch ở đây.
          throw new Error(`outbox poller: chưa có dispatch logic cho consumer "${consumerName}" (event_type=${item.event_type})`);
        }
      } catch (err) {
        // Map tạm giữa 2 hook — để last_error có giá trị ngay cả khi CHƯA
        // dead-letter, NHÚNG tên consumer thật đã fail (N1 — bù đắp cho việc
        // `dead_letter_metadata.consumer_name` của engine chỉ ghi được tên
        // poller, không phải tên consumer cụ thể).
        lastErrorByItemId.set(item.id, `[${currentConsumer}] ${redactErrorMessage(err instanceof Error ? err.message : String(err))}`);
        throw err; // BẮT BUỘC — engine cần throw này để tự classifyError()/tính outcome cho CẢ ROW.
      }
    },

    async recordEffectResult(item, tx, leaseToken, result) {
      const rawMessage = lastErrorByItemId.get(item.id) ?? null;
      lastErrorByItemId.delete(item.id); // dọn ngay, Map không tích luỹ.

      await outboxRepository.recordEffectResult(item, tx, leaseToken, result, rawMessage);

      const labels = { poller: POLLER_LABEL, consumer: POLLER_LABEL };
      if (result.ok) {
        jobsCompletedTotal.inc(labels);
      } else {
        jobsFailedTotal.inc({ ...labels, error_class: result.outcome.deadLetter ? "dead_letter" : "retry_scheduled" });
        if (result.outcome.deadLetter) {
          jobsDeadLetterTotal.inc(labels);
        }
      }
    },

    releaseLease: outboxRepository.releaseLease,

    onLoopError(err) {
      logger.error({ err }, "outbox poller loop dừng do lỗi hạ tầng");
      setPollerHealthy(false);
    },
  };
}
