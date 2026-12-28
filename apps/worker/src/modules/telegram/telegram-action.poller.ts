// Poller thứ ba `telegram_action` — PLAN-worker-phase3a.md §2 (task 3.1),
// luật nghiệp vụ ở `.ai/DR-worker-phase3-telegram.md` R1 + R2.
//
// Nhánh `ExternalEffectPollerConfig` (gọi Telegram thật ⇒ KHÔNG được giữ
// transaction lúc gọi, §4.3 rule 3). KHÔNG đi qua `OUTBOX_HANDLER_REGISTRY` —
// poller này claim thẳng `he_thong.telegram_action_receipts`.
//
// ┌─ THỨ TỰ KIỂM, KHÔNG ĐƯỢC ĐẢO (DR R1) ────────────────────────────────────┐
// │ 1. R1 lớp 1 — đọc lại `enrollments.status` THẬT, so với                   │
// │    `expected_enrollment_status`. Lệch ⇒ `skipped`, KHÔNG gọi Telegram.    │
// │ 2. R2      — đối chiếu `target_chat_id` với `cohorts.telegram_group_id`   │
// │    HIỆN TẠI. Lệch ⇒ `skipped`.                                            │
// │ 3. R1 lớp 2 — `getChatMember`, CHỈ cho action phá huỷ.                    │
// │ 4. Gọi gateway, settle.                                                   │
// └───────────────────────────────────────────────────────────────────────────┘
//
// Vì sao KHÔNG đảo lớp 2 lên trước lớp 1: `getChatMember` không biết gì về
// nghiệp vụ. Học viên đóng tiền lại và join hợp lệ thì vẫn là member ⇒ lớp 2
// trả "cứ đá đi". Chỉ lớp 1 chặn được, và đó là ca gây thiệt hại với người
// thật (DR R1). Đảo thứ tự cũng đồng nghĩa đã gọi Telegram một lần cho một
// receipt đáng lẽ không được chạm tới.
//
// Vì sao lớp 2 CHỈ cho action phá huỷ: với `send_*` thì `getChatMember` vô
// nghĩa mà vẫn ăn ngân sách rate limit (§7.4). Đây là loại sai KHÓ THẤY —
// nghiệp vụ vẫn đúng, chỉ tốn quota — nên nó được chốt bằng test ĐẾM SỐ LẦN
// GỌI, không phải bằng test chấm kết quả.
//
// N-5 (Task 1b) đã tính vào batch: gateway serialize theo `chat_id` với trần
// 1 msg/s, nên 20 receipt CÙNG một chat (`batchSize = 20`) mất ~20s — vẫn
// dưới `leaseTtlSec = 120`, còn biên ~6×. Ngưỡng vỡ là ~120 receipt cùng chat
// trong một batch, xa hơn batchSize hiện tại; nếu ai đó nâng `batchSize` quá
// ~100 thì lease sẽ hết hạn giữa batch và cron 9004 reclaim chồng lên.

import type { Pool, PoolClient } from "pg";
import type { Logger } from "pino";
import { POLLER_DEFAULTS, RETRY_MATRIX } from "../../config/constants.js";
import type { ExternalEffectPollerConfig, SettleFailureOutcome } from "../../runtime/poller.js";
import { jobsClaimedTotal, jobsCompletedTotal, jobsDeadLetterTotal, jobsFailedTotal } from "../../shared/metrics.js";
import { TelegramActionContractError, type TelegramActionExecutor } from "./telegram-action.executor.js";
import * as repository from "./telegram-action.repository.js";
import { SKIP_REASON, type SkipReason, type TelegramActionClaimedItem } from "./telegram-action.types.js";

const POLLER_LABEL = "telegram_action";

/**
 * R1 lớp 2 CHỈ áp cho những action này (DR R1). Danh sách là ALLOWLIST, không
 * phải blocklist: action_type mới xuất hiện sẽ KHÔNG tự nhiên được gọi thêm
 * một `getChatMember`. `kick_member`/`restrict_member` là tên trong ánh xạ
 * §7.3; `ban`/`restrict` là tên DR gọi đích danh — nhận cả hai để không phụ
 * thuộc vào việc producer (3.3) chọn tên nào.
 */
export const DESTRUCTIVE_ACTION_TYPES: ReadonlySet<string> = new Set([
  "kick_member",
  "ban",
  "restrict_member",
  "restrict",
]);

/** Action cần định danh Telegram của học viên (không phải mọi action đều cần). */
const USER_SCOPED_ACTION_TYPES: ReadonlySet<string> = new Set([
  ...DESTRUCTIVE_ACTION_TYPES,
  "approve_join",
  "decline_join",
]);

export interface TelegramActionPollerDeps {
  pool: Pool;
  executor: TelegramActionExecutor;
  logger: Logger;
  setPollerHealthy: (ok: boolean) => void;
}

export function createTelegramActionPollerConfig(
  deps: TelegramActionPollerDeps,
): ExternalEffectPollerConfig<TelegramActionClaimedItem> {
  const { pool, executor, logger, setPollerHealthy } = deps;

  // Quyết định "cố ý bỏ qua" sinh ra ở `performExternalEffect` (ngoài mọi
  // transaction) nhưng chỉ ghi được ở TX-B. Engine chỉ mang qua được
  // `{ok:true} | {ok:false, outcome}` nên kênh truyền là map tạm này — cùng
  // kỹ thuật `outbox.poller.ts` dùng cho `rawErrorMessage`. Xoá ngay khi tiêu
  // thụ để không rò rỉ giữa các batch.
  const skipDecisions = new Map<TelegramActionClaimedItem["id"], SkipReason>();
  // Kết quả trả về của gateway, ghi vào `external_result` ở TX-B.
  const effectResults = new Map<TelegramActionClaimedItem["id"], unknown>();

  function warnIfFenceLost(rowCount: number, message: string): void {
    if (rowCount === 0) {
      // Hợp đồng `recordEffectResult`: rowCount=0 nghĩa là effect ĐÃ xảy ra
      // thật nhưng không ghi được kết quả — log warning, KHÔNG throw (không
      // có gì để rollback).
      logger.warn(message);
    }
  }

  async function settleFailureBranch(
    item: TelegramActionClaimedItem,
    tx: PoolClient,
    leaseToken: string,
    outcome: SettleFailureOutcome,
  ): Promise<void> {
    const rowCount = await repository.settleFailure(item, tx, leaseToken, outcome);
    warnIfFenceLost(rowCount, "telegram_action settle-failure mất fence");
    jobsFailedTotal.inc({
      poller: POLLER_LABEL,
      consumer: POLLER_LABEL,
      error_class: outcome.deadLetter ? "dead_letter" : "retry_scheduled",
    });
    if (outcome.deadLetter) {
      jobsDeadLetterTotal.inc({ poller: POLLER_LABEL, consumer: POLLER_LABEL });
      logger.error(
        {
          receipt_id: item.id,
          action_key: item.action_key,
          correlation_id: item.correlation_id,
          last_error: outcome.metadata?.last_error_message,
        },
        "telegram_action receipt vào dead_letter",
      );
    }
  }

  return {
    hasExternalEffect: true,
    consumerName: POLLER_LABEL,

    pollIntervalMs: POLLER_DEFAULTS.telegram_action.pollIntervalMs,
    batchSize: POLLER_DEFAULTS.telegram_action.batchSize,
    leaseTtlSec: POLLER_DEFAULTS.telegram_action.leaseTtlSec,

    retryPolicyFor(item) {
      return {
        baseMs: RETRY_MATRIX.telegram_action.baseMs,
        maxMs: RETRY_MATRIX.telegram_action.maxMs,
        // Cột `max_attempts` của chính row là nguồn, mặc định DB = 5 (007) —
        // khớp `RETRY_MATRIX.telegram_action.maxAttempts`.
        maxAttempts: item.max_attempts,
      };
    },

    async claim(client, batchSize, leaseToken, leaseTtlSec) {
      const items = await repository.claim(client, batchSize, leaseToken, leaseTtlSec);
      jobsClaimedTotal.inc({ poller: POLLER_LABEL }, items.length);
      return items;
    },

    async performExternalEffect(item) {
      skipDecisions.delete(item.id);
      effectResults.delete(item.id);

      const client: PoolClient = await pool.connect();
      let telegramUserId: string | undefined;
      try {
        // ---- 1. R1 lớp 1 -------------------------------------------------
        // Receipt KHÔNG gắn enrollment (`telegram_notifier` 3.2, kênh
        // telegram của delivery poller 3.4) là hợp lệ theo migration 011:41-45
        // ⇒ bỏ qua bước này, KHÔNG phải lỗi.
        if (item.enrollment_id !== null) {
          const guard = await repository.loadGuardContext(client, item.enrollment_id);
          if (guard === undefined) {
            skipDecisions.set(item.id, SKIP_REASON.ENROLLMENT_MISSING);
            return;
          }
          if (guard.enrollment_status !== item.expected_enrollment_status) {
            skipDecisions.set(item.id, SKIP_REASON.ENROLLMENT_STATUS_CHANGED);
            return;
          }

          // ---- 2. R2 re-verify ------------------------------------------
          // Cohort đổi `telegram_group_id` giữa lúc GHI và lúc CHẠY thì
          // `target_chat_id` đóng băng trong `action_key` đã trỏ nhóm cũ.
          // Gửi vào nhóm cũ tệ hơn không gửi (DR R2).
          if (guard.cohort_telegram_group_id !== item.target_chat_id) {
            skipDecisions.set(item.id, SKIP_REASON.CHAT_MAPPING_CHANGED);
            return;
          }
        }

        if (USER_SCOPED_ACTION_TYPES.has(item.action_type)) {
          telegramUserId = await repository.findTelegramUserId(client, item.user_id);
          if (telegramUserId === undefined) {
            // KHÔNG phải `skipped`: đây không phải "đúng khi không làm", mà là
            // dữ liệu thiếu — phải có người nhìn (dead_letter), đúng tinh thần
            // fail-fast của R2.
            throw new TelegramActionContractError(
              `user_id=${item.user_id} chưa liên kết telegram_accounts — không có định danh để gọi API.`,
            );
          }
        }
      } finally {
        client.release();
      }

      // ---- 3. R1 lớp 2 — CHỈ action phá huỷ -----------------------------
      if (DESTRUCTIVE_ACTION_TYPES.has(item.action_type)) {
        const stillMember = await executor.isStillMember(item.target_chat_id, telegramUserId!);
        if (!stillMember) {
          skipDecisions.set(item.id, SKIP_REASON.NOT_A_MEMBER);
          return;
        }
      }

      // ---- 4. Gọi gateway ------------------------------------------------
      const result = await executor.perform({
        action_type: item.action_type,
        chat_id: item.target_chat_id,
        telegram_user_id: telegramUserId ?? item.user_id,
        payload_json: item.payload_json,
      });
      effectResults.set(item.id, result);
    },

    async recordEffectResult(item, tx, leaseToken, result) {
      const skipReason = skipDecisions.get(item.id);
      skipDecisions.delete(item.id);
      const externalResult = effectResults.get(item.id);
      effectResults.delete(item.id);

      if (result.ok && skipReason !== undefined) {
        const rowCount = await repository.settleSkipped(item, tx, leaseToken, skipReason);
        warnIfFenceLost(rowCount, "telegram_action settle-skipped mất fence");
        // Không đếm vào `jobsCompletedTotal`: không có lệnh nào được gửi.
        logger.info(
          { receipt_id: item.id, action_key: item.action_key, skip_reason: skipReason, correlation_id: item.correlation_id },
          "telegram_action: CỐ Ý bỏ qua receipt (R1/R2)",
        );
        return;
      }

      if (result.ok) {
        const rowCount = await repository.settleCompleted(item, tx, leaseToken, externalResult);
        warnIfFenceLost(rowCount, "telegram_action settle-completed mất fence");
        jobsCompletedTotal.inc({ poller: POLLER_LABEL, consumer: POLLER_LABEL });
        return;
      }

      await settleFailureBranch(item, tx, leaseToken, result.outcome);
    },

    releaseLease: repository.releaseLease,

    onLoopError(err) {
      logger.error({ err }, "telegram_action poller loop dừng do lỗi hạ tầng");
      setPollerHealthy(false);
    },
  };
}
