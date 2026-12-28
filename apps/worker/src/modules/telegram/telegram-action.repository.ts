// Repository của poller `telegram_action` — PLAN-worker-phase3a.md §2.
// Mẫu sát nhất đã có: `modules/notification/delivery.repository.ts` (claim
// FOR UPDATE SKIP LOCKED + settle + releaseLease) và
// `modules/outbox/outbox.repository.ts` (`recordEffectResult` tự fence
// `WHERE lease_token = $x` vì chạy ở TX-B, NGOÀI transaction đã claim).
//
// Bảng này đi nhánh `ExternalEffectPollerConfig` (gọi Telegram thật), nên MỌI
// UPDATE ghi kết quả PHẢI tự fence — khác `delivery.repository.ts` (nhánh
// in-transaction, đã được row lock của `assertFence` bảo vệ).

import type { PoolClient } from "pg";
import type { SettleFailureOutcome } from "../../runtime/poller.js";
import type { ActionGuardContext, SkipReason, TelegramActionClaimedItem } from "./telegram-action.types.js";

/**
 * TX1 — claim. Lọc `status IN ('pending','failed')` khớp CHÍNH XÁC partial
 * index `idx_action_receipts_claim` (007:369). Đây cũng là lý do `skipped`
 * KHÔNG BAO GIỜ bị claim lại (011:17-18) — không phải nhờ code, mà nhờ chính
 * mệnh đề WHERE này.
 *
 * `correlation_id`/`payload_json` phải lấy từ `outbox_events` (bảng receipt
 * không có 2 cột đó) — JOIN trong CTE `claimed` không được (UPDATE ... FROM
 * chỉ thấy CTE), nên đọc ở câu SELECT thứ hai theo `event_id` vừa RETURNING.
 */
export async function claim(
  client: PoolClient,
  batchSize: number,
  leaseToken: string,
  leaseTtlSec: number,
): Promise<TelegramActionClaimedItem[]> {
  const { rows } = await client.query<{
    id: number;
    action_key: string;
    consumer_name: string;
    event_id: string;
    action_type: string;
    target_chat_id: string;
    user_id: string;
    attempts: number;
    max_attempts: number;
    enrollment_id: string | null;
    expected_enrollment_status: string | null;
  }>(
    `WITH claimed AS (
       SELECT id
         FROM he_thong.telegram_action_receipts
        WHERE status IN ('pending', 'failed')
          AND next_retry_at <= now()
        ORDER BY next_retry_at, id
        LIMIT $1
        FOR UPDATE SKIP LOCKED
     )
     UPDATE he_thong.telegram_action_receipts r
        SET status = 'processing',
            lease_token = $2,
            lease_expires_at = now() + ($3 || ' seconds')::interval,
            claimed_at = now()
       FROM claimed c
      WHERE r.id = c.id
     RETURNING r.id, r.action_key, r.consumer_name, r.event_id::text AS event_id, r.action_type,
               r.target_chat_id::text AS target_chat_id, r.user_id::text AS user_id,
               r.attempts, r.max_attempts,
               r.enrollment_id::text AS enrollment_id, r.expected_enrollment_status`,
    [batchSize, leaseToken, leaseTtlSec],
  );

  if (rows.length === 0) return [];

  const { rows: eventRows } = await client.query<{
    event_id: string;
    correlation_id: string | null;
    payload_json: unknown;
  }>(
    `SELECT event_id::text AS event_id, correlation_id, payload_json
       FROM he_thong.outbox_events
      WHERE event_id = ANY($1::uuid[])`,
    [rows.map((row) => row.event_id)],
  );
  const eventById = new Map(eventRows.map((row) => [row.event_id, row]));

  return rows.map((row) => {
    const event = eventById.get(row.event_id);
    return {
      id: row.id,
      attempts: row.attempts,
      correlation_id: event?.correlation_id ?? null,
      action_key: row.action_key,
      consumer_name: row.consumer_name,
      event_id: row.event_id,
      action_type: row.action_type,
      target_chat_id: row.target_chat_id,
      user_id: row.user_id,
      max_attempts: row.max_attempts,
      enrollment_id: row.enrollment_id,
      expected_enrollment_status: row.expected_enrollment_status,
      payload_json: event?.payload_json ?? null,
    };
  });
}

/**
 * R1 lớp 1 + R2 — đọc SỰ THẬT HIỆN TẠI, không đọc lại thứ receipt đang mang.
 * Trả `undefined` khi enrollment không còn (FK `ON DELETE SET NULL` của 011
 * chỉ gỡ liên kết ở receipt; enrollment bị xoá thật vẫn phải xử lý được).
 */
export async function loadGuardContext(
  client: PoolClient,
  enrollmentId: string,
): Promise<ActionGuardContext | undefined> {
  const { rows } = await client.query<{
    enrollment_status: ActionGuardContext["enrollment_status"];
    cohort_id: string;
    cohort_telegram_group_id: string | null;
  }>(
    `SELECT e.status AS enrollment_status,
            e.cohort_id::text AS cohort_id,
            c.telegram_group_id::text AS cohort_telegram_group_id
       FROM lop_hoc.enrollments e
       JOIN lop_hoc.cohorts c ON c.id = e.cohort_id
      WHERE e.id = $1`,
    [enrollmentId],
  );
  return rows[0];
}

/**
 * Telegram định danh người dùng bằng `telegram_user_id`, còn receipt mang
 * `user_id` NỘI BỘ (FK `he_thong.nguoi_dung`). Không map được ⇒ không có gì
 * để gọi API — caller quyết định xử lý (xem `telegram-action.poller.ts`).
 */
export async function findTelegramUserId(client: PoolClient, userId: string): Promise<string | undefined> {
  const { rows } = await client.query<{ telegram_user_id: string }>(
    `SELECT telegram_user_id::text AS telegram_user_id
       FROM he_thong.telegram_accounts
      WHERE user_id = $1`,
    [userId],
  );
  return rows[0]?.telegram_user_id;
}

/** TX-B nhánh thành công. `completed_at` bắt buộc — `chk_action_completed_consistency` (007). */
export async function settleCompleted(
  item: TelegramActionClaimedItem,
  tx: PoolClient,
  leaseToken: string,
  externalResult: unknown,
): Promise<number> {
  const { rowCount } = await tx.query(
    `UPDATE he_thong.telegram_action_receipts
        SET status = 'completed',
            completed_at = now(),
            external_result = $3::jsonb,
            lease_token = NULL, lease_expires_at = NULL
      WHERE id = $1 AND lease_token = $2`,
    [item.id, leaseToken, externalResult === undefined ? null : JSON.stringify(externalResult)],
  );
  return rowCount ?? 0;
}

/**
 * TX-B nhánh "cố ý không làm, và ĐÚNG khi không làm" (R1/R2).
 *
 * KHÔNG dùng `failed` thay cho `skipped`: `failed` nằm trong mệnh đề WHERE của
 * `claim()` ⇒ `RETRY_MATRIX.telegram_action` sẽ đá receipt đi đá lại tới cạn
 * 5 attempt, đúng vòng lặp mà R1 sinh ra để chặn (011:9-12).
 *
 * `skip_reason` BẮT BUỘC (`chk_action_skip_reason_consistency`) và lease BẮT
 * BUỘC được nhả (`chk_action_lease_consistency`: `skipped` <> 'processing').
 * Hai constraint đó là lưới chặn thật ở tầng DB — hàm này chỉ đang đi đúng
 * đường mà chúng cho phép, không phải đang tự bảo vệ lấy mình.
 */
export async function settleSkipped(
  item: TelegramActionClaimedItem,
  tx: PoolClient,
  leaseToken: string,
  skipReason: SkipReason,
): Promise<number> {
  const { rowCount } = await tx.query(
    `UPDATE he_thong.telegram_action_receipts
        SET status = 'skipped',
            skip_reason = $3,
            lease_token = NULL, lease_expires_at = NULL
      WHERE id = $1 AND lease_token = $2`,
    [item.id, leaseToken, skipReason],
  );
  return rowCount ?? 0;
}

/**
 * TX-B nhánh thất bại. Về `failed` (KHÔNG phải `pending`) — `failed` là trạng
 * thái retry của bảng này theo `idx_action_receipts_claim`; `pending` cũng
 * được claim nhưng dùng nó sẽ xoá mất dấu vết "đã thử và hỏng".
 */
export async function settleFailure(
  item: TelegramActionClaimedItem,
  tx: PoolClient,
  leaseToken: string,
  outcome: SettleFailureOutcome,
): Promise<number> {
  const { rowCount } = await tx.query(
    `UPDATE he_thong.telegram_action_receipts
        SET status = CASE WHEN $4::boolean THEN 'dead_letter' ELSE 'failed' END,
            attempts = $2,
            next_retry_at = COALESCE($3, next_retry_at),
            lease_token = NULL, lease_expires_at = NULL
      WHERE id = $1 AND lease_token = $5`,
    [item.id, outcome.attempts, outcome.nextAttemptAt, outcome.deadLetter, leaseToken],
  );
  return rowCount ?? 0;
}

/** §3.3 bước 4 graceful shutdown — nhả lease, KHÔNG tăng attempts. Tự fence. */
export async function releaseLease(
  item: TelegramActionClaimedItem,
  client: PoolClient,
  leaseToken: string,
): Promise<void> {
  await client.query(
    `UPDATE he_thong.telegram_action_receipts
        SET status = 'pending', lease_token = NULL, lease_expires_at = NULL
      WHERE id = $1 AND lease_token = $2`,
    [item.id, leaseToken],
  );
}
