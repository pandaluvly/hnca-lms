// Outbox Poller repository — PLAN-worker-phase1a.md v2 §2.4, tổng quát hoá
// thành đa-handler ở PLAN-worker-phase2.md §0.1/§0.5. `claim()` giờ lọc theo
// `Object.keys(OUTBOX_HANDLER_REGISTRY)` (THAY `N8N_ELIGIBLE_EVENT_TYPES`
// cũ — allowlist rộng hơn, thêm `submission.reviewed`/`escalation.answered`).
// `recordEffectResult()` KHÔNG còn ghi dedupe ledger ở nhánh ok=true — mỗi
// handler (n8n_dispatcher, notification_fanout) tự ghi dedupe CỦA RIÊNG NÓ
// ngay trong `outbox.poller.ts`'s `performExternalEffect`, CÙNG transaction
// với side effect của chính handler đó — xem `insertConsumerProcessedEvent()`.

import type { Pool, PoolClient } from "pg";
import { OUTBOX_HANDLER_REGISTRY } from "../../config/constants.js";
import type { SettleFailureOutcome } from "../../runtime/poller.js";
import type { OutboxClaimedItem } from "./outbox.types.js";

// §0.5 (N6) — claim() PHẢI dùng registry keys, không phải allowlist n8n cũ,
// nếu không `submission.reviewed`/`escalation.answered` sẽ không bao giờ được
// claim dù registry đã khai đúng.
const ELIGIBLE_EVENT_TYPES = Object.keys(OUTBOX_HANDLER_REGISTRY);

/**
 * TX1 (engine tự bọc `withTransaction`) — §2.4. Chữ ký PHẢI khớp CHÍNH XÁC
 * `PollerConfigBase.claim` (`poller.ts`) — `outbox.poller.ts` gán thẳng
 * `claim: outboxRepository.claim` (không bọc wrapper).
 *
 * `|| ' seconds'` (thay vì `make_interval`) — khớp đúng convention đã có, đã
 * review, đã merge ở `renewLease()` (`runtime/lease.ts`). Giữ nguyên để không
 * có 2 cách viết interval khác nhau trong cùng codebase.
 */
export async function claim(
  client: PoolClient,
  batchSize: number,
  leaseToken: string,
  leaseTtlSec: number,
): Promise<OutboxClaimedItem[]> {
  const { rows } = await client.query<{
    id: number;
    event_id: string;
    event_type: string;
    aggregate_type: string;
    aggregate_id: string;
    payload_json: unknown;
    correlation_id: string | null;
    attempts: number;
    schema_version: number;
    occurred_at: Date;
    max_attempts: number;
  }>(
    `WITH claimed AS (
       SELECT id
         FROM he_thong.outbox_events
        WHERE status = 'pending'
          AND next_attempt_at <= now()
          AND event_type = ANY($4::text[])
        ORDER BY id
        LIMIT $1
        FOR UPDATE SKIP LOCKED
     )
     UPDATE he_thong.outbox_events o
        SET status = 'processing', lease_token = $2, lease_expires_at = now() + ($3 || ' seconds')::interval
       FROM claimed c
      WHERE o.id = c.id
     RETURNING o.id, o.event_id, o.event_type, o.aggregate_type, o.aggregate_id,
               o.payload_json, o.correlation_id, o.attempts, o.schema_version, o.occurred_at,
               o.max_attempts`,
    [batchSize, leaseToken, leaseTtlSec, ELIGIBLE_EVENT_TYPES],
  );

  return rows.map((row) => ({
    id: row.id,
    event_id: row.event_id,
    event_type: row.event_type,
    aggregate_type: row.aggregate_type,
    aggregate_id: row.aggregate_id,
    payload_json: row.payload_json,
    correlation_id: row.correlation_id,
    attempts: row.attempts,
    schema_version: row.schema_version,
    occurred_at: row.occurred_at,
    max_attempts: row.max_attempts,
  }));
}

/**
 * Gọi TRƯỚC side effect gọi mạng ngoài (n8n) trong `performExternalEffect`,
 * KHÔNG phải trong transaction (chỉ 1 SELECT rời, `pool.query()`). Đóng
 * `WRK-IDEM-02`: "crash sau side effect trước settle -> retry phát hiện
 * dedupe TRƯỚC KHI chạy lại side effect", không phải sau. KHÔNG dùng cho
 * `notification_fanout` (side effect thuần DB — dedupe INSERT trực tiếp làm
 * pre-check, xem `insertConsumerProcessedEvent`, §0.1).
 */
export async function isAlreadyProcessed(pool: Pool, consumerName: string, eventId: string): Promise<boolean> {
  const { rows } = await pool.query<{ already_processed: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM he_thong.consumer_processed_events
        WHERE consumer_name = $1 AND event_id = $2
     ) AS already_processed`,
    [consumerName, eventId],
  );
  return rows[0]?.already_processed ?? false;
}

/**
 * Dedupe ledger INSERT dùng CHUNG cho MỌI handler của poller `outbox` (cả
 * `n8n_dispatcher` lẫn `notification_fanout`) — PLAN-worker-phase2.md §0.1.
 * Trả `true` nếu INSERT thành công (lần đầu xử lý), `false` nếu đã tồn tại
 * (`ON CONFLICT DO NOTHING`, idempotent — race giữa 2 instance: bên COMMIT
 * trước thấy `true`, bên COMMIT sau/rollback thấy `false`, KHÔNG BAO GIỜ cả
 * hai cùng thấy `true` — xem cơ chế MVCC ở §0.1).
 *
 * Caller (`outbox.poller.ts`) chịu trách nhiệm gọi hàm này CÙNG transaction
 * với side effect DB thuần (`notification_fanout`), hoặc NGAY SAU KHI side
 * effect mạng ngoài đã thành công, trong transaction RIÊNG (`n8n_dispatcher`)
 * — KHÔNG BAO GIỜ trước khi biết effect thành công.
 */
export async function insertConsumerProcessedEvent(client: PoolClient, consumerName: string, eventId: string): Promise<boolean> {
  const { rowCount } = await client.query(
    `INSERT INTO he_thong.consumer_processed_events (consumer_name, event_id)
     VALUES ($1, $2)
     ON CONFLICT (consumer_name, event_id) DO NOTHING`,
    [consumerName, eventId],
  );
  return (rowCount ?? 0) > 0;
}

/**
 * TX-B, gọi SAU khi `performExternalEffect` đã resolve/reject (dispatch tuần
 * tự MỌI consumer đăng ký cho `event_type` này, xem `outbox.poller.ts`).
 * CHỈ settle trạng thái `outbox_events` — KHÔNG còn ghi dedupe ledger ở đây
 * (đổi so với Phase 1a — mỗi handler tự ghi dedupe CỦA RIÊNG NÓ ngay trong
 * `performExternalEffect`, xem `insertConsumerProcessedEvent` ở trên).
 *
 * Tham số thứ 5 `rawErrorMessage` (đã redact, lấy từ Map tạm ở
 * `outbox.poller.ts`) dùng cho `last_error` ở nhánh retry-chưa-dead-letter —
 * nhánh dead-letter vẫn dùng `metadata.last_error_message` như cũ.
 *
 * Mọi UPDATE tự fence `WHERE lease_token=$leaseToken`; `rowCount=0` -> log
 * warning (không throw, không có gì để rollback).
 */
export async function recordEffectResult(
  item: OutboxClaimedItem,
  tx: PoolClient,
  leaseToken: string,
  result: { ok: true } | { ok: false; outcome: SettleFailureOutcome },
  rawErrorMessage: string | null,
): Promise<void> {
  if (result.ok) {
    const publishResult = await tx.query(
      `UPDATE he_thong.outbox_events
          SET status = 'published', published_at = now(), lease_token = NULL, lease_expires_at = NULL
        WHERE id = $1 AND lease_token = $2`,
      [item.id, leaseToken],
    );
    if (publishResult.rowCount === 0) {
      // Mọi handler ĐÃ xử lý xong (dedupe của từng handler đã COMMIT riêng)
      // nhưng KHÔNG ghi được publish — lease đã bị instance khác cầm. KHÔNG
      // throw (không có gì để rollback, dedupe của handler VẪN đã COMMIT —
      // đúng ý đồ, các handler đã chạy KHÔNG chạy lại nữa dù row chưa published).
      console.warn(
        JSON.stringify({
          level: "warn",
          msg: "outbox publish mất fence sau khi mọi handler đã chạy xong (dedupe từng handler vẫn đã ghi, an toàn)",
          event_id: item.event_id,
          correlation_id: item.correlation_id,
          outbox_id: item.id,
        }),
      );
    }
    return;
  }

  // Nhánh fail — không có bước dedupe nào cần lo (mỗi handler tự bảo vệ
  // chính nó bằng dedupe ledger riêng, chưa chắc TẤT CẢ handler đã fail —
  // có thể 1 handler đã ghi dedupe/chạy xong, 1 handler khác throw; lần claim
  // sau, handler đã xong sẽ tự bỏ qua nhờ dedupe của chính nó).
  const { outcome } = result;
  const failResult = await tx.query(
    `UPDATE he_thong.outbox_events
        SET status = CASE WHEN $4::boolean THEN 'dead_letter' ELSE 'pending' END,
            attempts = $2,
            next_attempt_at = COALESCE($3, next_attempt_at),
            last_error = CASE WHEN $4::boolean THEN $5::jsonb ->> 'last_error_message' ELSE $7 END,
            dead_letter_metadata = CASE WHEN $4::boolean THEN $5::jsonb ELSE dead_letter_metadata END,
            lease_token = NULL, lease_expires_at = NULL
      WHERE id = $1 AND lease_token = $6`,
    [
      item.id,
      outcome.attempts,
      outcome.nextAttemptAt,
      outcome.deadLetter,
      outcome.metadata ? JSON.stringify(outcome.metadata) : null,
      leaseToken,
      rawErrorMessage,
    ],
  );
  if (failResult.rowCount === 0) {
    console.warn(
      JSON.stringify({
        level: "warn",
        msg: "outbox settle-failure mất fence",
        event_id: item.event_id,
        correlation_id: item.correlation_id,
        outbox_id: item.id,
      }),
    );
  }
}

/**
 * Dùng chung graceful shutdown (§3.3 bước 4) VÀ nhánh "mất fence" nếu engine
 * gọi tới. `attempts` KHÔNG đổi (INV-LEASE-01, shutdown chủ động ≠ failure
 * nghiệp vụ). `rowCount=0` an toàn (fence tự bảo vệ).
 */
export async function releaseLease(item: OutboxClaimedItem, client: PoolClient, leaseToken: string): Promise<void> {
  await client.query(
    `UPDATE he_thong.outbox_events
        SET status = 'pending', lease_token = NULL, lease_expires_at = NULL
      WHERE id = $1 AND lease_token = $2`,
    [item.id, leaseToken],
  );
}
