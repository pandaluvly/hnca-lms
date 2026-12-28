// Delivery Poller repository — PLAN-worker-phase2.md §0.10. Chỉ claim
// `channel='web'` ở Phase 2 (Phase 3+ mở rộng dần theo gateway thật —
// telegram/push/email — CÙNG LÚC với logic tạo row tương ứng ở
// `notification-fanout.handler.ts` §0.8, không tách rời 2 thời điểm).
//
// `assertFence()` dùng `SELECT ... FOR UPDATE` (giữ row lock tới hết
// transaction TX2) — vì vậy `settleSuccess`/`settleFailure` (chạy SAU trong
// CÙNG transaction) không cần tự fence lại bằng `WHERE lease_token=$X` nữa,
// hàng đã bị khoá độc quyền từ bước `assertFence`. Khác `releaseLease()` (gọi
// trên connection MỚI, NGOÀI transaction của item — dùng lúc shutdown) vẫn
// PHẢI tự fence tường minh.

import type { PoolClient } from "pg";
import type { SettleFailureOutcome } from "../../runtime/poller.js";
import type { DeliveryClaimedItem } from "./delivery.types.js";

export async function claim(
  client: PoolClient,
  batchSize: number,
  leaseToken: string,
  leaseTtlSec: number,
): Promise<DeliveryClaimedItem[]> {
  const { rows } = await client.query<{
    id: number;
    notification_id: number;
    channel: string;
    attempts: number;
    max_attempts: number;
  }>(
    `WITH claimed AS (
       SELECT id
         FROM he_thong.notification_deliveries
        WHERE status = 'pending'
          AND next_retry_at <= now()
          AND channel = 'web'
        ORDER BY id
        LIMIT $1
        FOR UPDATE SKIP LOCKED
     )
     UPDATE he_thong.notification_deliveries d
        SET status = 'processing', lease_token = $2, lease_expires_at = now() + ($3 || ' seconds')::interval
       FROM claimed c
      WHERE d.id = c.id
     RETURNING d.id, d.notification_id, d.channel, d.attempts, d.max_attempts`,
    [batchSize, leaseToken, leaseTtlSec],
  );

  return rows.map((row) => ({
    id: row.id,
    attempts: row.attempts,
    correlation_id: null, // bảng KHÔNG có cột này — xem delivery.types.ts.
    notification_id: row.notification_id,
    channel: row.channel,
    max_attempts: row.max_attempts,
  }));
}

export async function assertFence(item: DeliveryClaimedItem, tx: PoolClient, leaseToken: string): Promise<boolean> {
  const { rows } = await tx.query<{ status: string; lease_token: string | null }>(
    `SELECT status, lease_token FROM he_thong.notification_deliveries WHERE id = $1 FOR UPDATE`,
    [item.id],
  );
  const row = rows[0];
  return row !== undefined && row.status === "processing" && row.lease_token === leaseToken;
}

export async function settleSuccess(item: DeliveryClaimedItem, tx: PoolClient): Promise<void> {
  await tx.query(
    `UPDATE he_thong.notification_deliveries
        SET status = 'sent', sent_at = now(), lease_token = NULL, lease_expires_at = NULL
      WHERE id = $1`,
    [item.id],
  );
}

export async function settleFailure(item: DeliveryClaimedItem, tx: PoolClient, outcome: SettleFailureOutcome): Promise<void> {
  await tx.query(
    `UPDATE he_thong.notification_deliveries
        SET status = CASE WHEN $3::boolean THEN 'dead_letter' ELSE 'pending' END,
            attempts = $2,
            next_retry_at = COALESCE($4, next_retry_at),
            error_message = CASE WHEN $3::boolean THEN $5::jsonb ->> 'last_error_message' ELSE error_message END,
            dead_letter_metadata = CASE WHEN $3::boolean THEN $5::jsonb ELSE dead_letter_metadata END,
            lease_token = NULL, lease_expires_at = NULL
      WHERE id = $1`,
    [item.id, outcome.attempts, outcome.deadLetter, outcome.nextAttemptAt, outcome.metadata ? JSON.stringify(outcome.metadata) : null],
  );
}

/**
 * §3.3 bước 4 graceful shutdown — nhả lease, KHÔNG tăng attempts. Gọi trên
 * connection MỚI (`this.pool.connect()` ở engine), NGOÀI transaction của
 * item — PHẢI tự fence `WHERE lease_token=$leaseToken` (khác `settleSuccess`/
 * `settleFailure` ở trên, đã được bảo vệ bởi row lock của `assertFence`).
 */
export async function releaseLease(item: DeliveryClaimedItem, client: PoolClient, leaseToken: string): Promise<void> {
  await client.query(
    `UPDATE he_thong.notification_deliveries
        SET status = 'pending', lease_token = NULL, lease_expires_at = NULL
      WHERE id = $1 AND lease_token = $2`,
    [item.id, leaseToken],
  );
}
