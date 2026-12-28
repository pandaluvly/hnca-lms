// Test tích hợp THẬT — cần Postgres sống (`hnca_test`, xem `docs/spec/10. SPEC-testing.md
// §5`). Chạy qua `pnpm test:integration`.
//
// QUAN TRỌNG: `reclaimExpiredLeases` là UPDATE TOÀN BẢNG theo điều kiện
// `status/processing_status = 'processing' AND lease_expires_at < now()` —
// KHÔNG lọc theo test marker (đúng hành vi production). Assertion ở đây LUÔN
// đọc lại đúng row đã seed bằng `id` (`fetchRow*`), TUYỆT ĐỐI KHÔNG đếm tổng
// `RETURNING id` hay tổng row trong bảng — cùng kỷ luật đã dùng ở
// `outbox.repository.integration.spec.ts`.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import "dotenv/config";
import { Pool } from "pg";
import { LEASE_RECLAIM_JOBS } from "../../config/constants.js";
import { reclaimExpiredLeases } from "./lease-reclaim.repository.js";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

const MARKER = `lease_reclaim_test.${randomUUID()}`;
const NOT_N8N_ELIGIBLE_EVENT_TYPE = "escalation.created"; // §4.2 — không có n8n_dispatcher, tránh outbox poller claim mất row khi chạy song song.

const outboxConfig = LEASE_RECLAIM_JOBS.find((c) => c.name === "outbox_lease_reclaim")!;
const deliveryConfig = LEASE_RECLAIM_JOBS.find((c) => c.name === "delivery_lease_reclaim")!;
const paymentConfig = LEASE_RECLAIM_JOBS.find((c) => c.name === "payment_lease_reclaim")!;
const actionConfig = LEASE_RECLAIM_JOBS.find((c) => c.name === "action_lease_reclaim")!;

let userId: number;
let connectionId: number;
let providerCode: string;
let connectionCode: string;

before(async () => {
  const { rows: userRows } = await pool.query<{ id: number }>(
    `INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Lease Reclaim Test') RETURNING id`,
    [`${MARKER}@test.local`],
  );
  userId = userRows[0]!.id;

  providerCode = `test_provider.${MARKER}`;
  connectionCode = `test_conn.${MARKER}`;
  const { rows: providerRows } = await pool.query<{ id: number }>(
    `INSERT INTO dang_ky.payment_providers (code, display_name, provider_type) VALUES ($1, 'Test Provider', 'manual') RETURNING id`,
    [providerCode],
  );
  const { rows: connectionRows } = await pool.query<{ id: number }>(
    `INSERT INTO dang_ky.payment_provider_connections (provider_id, code, environment, secret_ref)
     VALUES ($1, $2, 'sandbox', 'vault://test') RETURNING id`,
    [providerRows[0]!.id, connectionCode],
  );
  connectionId = connectionRows[0]!.id;
});

after(async () => {
  // Con trước cha.
  await pool.query(`DELETE FROM he_thong.telegram_action_receipts WHERE user_id = $1`, [userId]);
  await pool.query(
    `DELETE FROM he_thong.notification_deliveries WHERE notification_id IN (SELECT id FROM he_thong.notifications WHERE user_id = $1)`,
    [userId],
  );
  await pool.query(`DELETE FROM he_thong.notifications WHERE user_id = $1`, [userId]);
  await pool.query(`DELETE FROM he_thong.outbox_events WHERE correlation_id = $1`, [MARKER]);
  await pool.query(`DELETE FROM dang_ky.payment_provider_events WHERE connection_id = $1`, [connectionId]);
  await pool.query(`DELETE FROM dang_ky.payment_provider_connections WHERE id = $1`, [connectionId]);
  await pool.query(`DELETE FROM dang_ky.payment_providers WHERE code = $1`, [providerCode]);
  await pool.query(`DELETE FROM he_thong.nguoi_dung WHERE id = $1`, [userId]);
  await pool.end();
});

// --- seed helpers ---------------------------------------------------------

async function seedOutbox(expired: boolean): Promise<number> {
  const leaseExpiresAt = expired ? "now() - interval '1 minute'" : "now() + interval '5 minutes'";
  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO he_thong.outbox_events
       (event_id, event_type, aggregate_type, aggregate_id, payload_json, correlation_id,
        status, attempts, lease_token, lease_expires_at)
     VALUES ($1, $2, 'test_aggregate', 1, '{}'::jsonb, $3, 'processing', 3, $4, ${leaseExpiresAt})
     RETURNING id`,
    [randomUUID(), NOT_N8N_ELIGIBLE_EVENT_TYPE, MARKER, randomUUID()],
  );
  return rows[0]!.id;
}

async function fetchOutbox(id: number) {
  const { rows } = await pool.query(`SELECT status, attempts, lease_token, lease_expires_at FROM he_thong.outbox_events WHERE id = $1`, [id]);
  return rows[0];
}

async function seedNotificationDelivery(expired: boolean): Promise<number> {
  const { rows: notifRows } = await pool.query<{ id: number }>(
    `INSERT INTO he_thong.notifications (user_id, target_type, type, title, body)
     VALUES ($1, 'user', 'test_type', 'Test', 'Test body') RETURNING id`,
    [userId],
  );
  const leaseExpiresAt = expired ? "now() - interval '1 minute'" : "now() + interval '5 minutes'";
  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO he_thong.notification_deliveries
       (notification_id, channel, status, attempts, lease_token, lease_expires_at)
     VALUES ($1, 'telegram', 'processing', 2, $2, ${leaseExpiresAt})
     RETURNING id`,
    [notifRows[0]!.id, randomUUID()],
  );
  return rows[0]!.id;
}

async function fetchDelivery(id: number) {
  const { rows } = await pool.query(`SELECT status, attempts, lease_token, lease_expires_at FROM he_thong.notification_deliveries WHERE id = $1`, [id]);
  return rows[0];
}

async function seedPaymentEvent(expired: boolean): Promise<number> {
  const leaseExpiresAt = expired ? "now() - interval '1 minute'" : "now() + interval '5 minutes'";
  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO dang_ky.payment_provider_events
       (connection_id, provider_event_key, payload_json, raw_body, processing_status, attempts, lease_token, lease_expires_at)
     VALUES ($1, $2, '{}'::jsonb, '{}', 'processing', 1, $3, ${leaseExpiresAt})
     RETURNING id`,
    [connectionId, `test_event.${randomUUID()}`, randomUUID()],
  );
  return rows[0]!.id;
}

async function fetchPaymentEvent(id: number) {
  const { rows } = await pool.query(
    `SELECT processing_status, attempts, lease_token, lease_expires_at FROM dang_ky.payment_provider_events WHERE id = $1`,
    [id],
  );
  return rows[0];
}

async function seedActionReceipt(expired: boolean): Promise<{ id: number; eventId: string }> {
  const eventId = await seedOutbox(false); // action_receipts cần FK event_id (UUID) -> outbox_events(event_id), không phải id
  const { rows: eventRows } = await pool.query<{ event_id: string }>(`SELECT event_id FROM he_thong.outbox_events WHERE id = $1`, [eventId]);
  const leaseExpiresAt = expired ? "now() - interval '1 minute'" : "now() + interval '5 minutes'";
  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO he_thong.telegram_action_receipts
       (action_key, consumer_name, event_id, action_type, target_chat_id, user_id, status, attempts, lease_token, lease_expires_at)
     VALUES ($1, 'telegram_notifier', $2, 'test_action', 1, $3, 'processing', 1, $4, ${leaseExpiresAt})
     RETURNING id`,
    [`test_action.${randomUUID()}`, eventRows[0]!.event_id, userId, randomUUID()],
  );
  return { id: rows[0]!.id, eventId: eventRows[0]!.event_id };
}

async function fetchActionReceipt(id: number) {
  const { rows } = await pool.query(`SELECT status, attempts, lease_token, lease_expires_at FROM he_thong.telegram_action_receipts WHERE id = $1`, [id]);
  return rows[0];
}

// --- outbox_lease_reclaim --------------------------------------------------

test("outbox_events: lease hết hạn -> reclaim về 'pending', lease nhả, attempts không đổi", async () => {
  const id = await seedOutbox(true);
  const client = await pool.connect();
  try {
    await reclaimExpiredLeases(client, outboxConfig);
  } finally {
    client.release();
  }
  const row = await fetchOutbox(id);
  assert.equal(row.status, "pending");
  assert.equal(row.lease_token, null);
  assert.equal(row.lease_expires_at, null);
  assert.equal(row.attempts, 3, "attempts KHÔNG đổi (INV-LEASE-01) — seed cố ý khác giá trị DEFAULT 0 để khoá chặt assertion");
});

test("outbox_events: lease CHƯA hết hạn -> không bị đụng", async () => {
  const id = await seedOutbox(false);
  const client = await pool.connect();
  try {
    await reclaimExpiredLeases(client, outboxConfig);
  } finally {
    client.release();
  }
  const row = await fetchOutbox(id);
  assert.equal(row.status, "processing", "lease còn hiệu lực -> KHÔNG reclaim");
  assert.ok(row.lease_token, "lease_token giữ nguyên");
});

// --- delivery_lease_reclaim -------------------------------------------------

test("notification_deliveries: lease hết hạn -> reclaim về 'pending', attempts không đổi", async () => {
  const id = await seedNotificationDelivery(true);
  const client = await pool.connect();
  try {
    await reclaimExpiredLeases(client, deliveryConfig);
  } finally {
    client.release();
  }
  const row = await fetchDelivery(id);
  assert.equal(row.status, "pending");
  assert.equal(row.lease_token, null);
  assert.equal(row.attempts, 2, "attempts KHÔNG đổi (INV-LEASE-01)");
});

test("notification_deliveries: lease CHƯA hết hạn -> không bị đụng", async () => {
  const id = await seedNotificationDelivery(false);
  const client = await pool.connect();
  try {
    await reclaimExpiredLeases(client, deliveryConfig);
  } finally {
    client.release();
  }
  const row = await fetchDelivery(id);
  assert.equal(row.status, "processing");
});

// --- payment_lease_reclaim ---------------------------------------------------

test("payment_provider_events: lease hết hạn -> reclaim về 'received' (KHÔNG phải 'pending'), attempts không đổi", async () => {
  const id = await seedPaymentEvent(true);
  const client = await pool.connect();
  try {
    await reclaimExpiredLeases(client, paymentConfig);
  } finally {
    client.release();
  }
  const row = await fetchPaymentEvent(id);
  assert.equal(row.processing_status, "received", "target đúng §0.1 — KHÔNG phải 'pending'");
  assert.equal(row.lease_token, null);
  assert.equal(row.attempts, 1, "attempts KHÔNG đổi (INV-LEASE-01)");
});

test("payment_provider_events: lease CHƯA hết hạn -> không bị đụng", async () => {
  const id = await seedPaymentEvent(false);
  const client = await pool.connect();
  try {
    await reclaimExpiredLeases(client, paymentConfig);
  } finally {
    client.release();
  }
  const row = await fetchPaymentEvent(id);
  assert.equal(row.processing_status, "processing");
});

// --- action_lease_reclaim -----------------------------------------------------

test("telegram_action_receipts: lease hết hạn -> reclaim về 'pending', attempts không đổi", async () => {
  const { id } = await seedActionReceipt(true);
  const client = await pool.connect();
  try {
    await reclaimExpiredLeases(client, actionConfig);
  } finally {
    client.release();
  }
  const row = await fetchActionReceipt(id);
  assert.equal(row.status, "pending");
  assert.equal(row.lease_token, null);
  assert.equal(row.attempts, 1, "attempts KHÔNG đổi (INV-LEASE-01)");
});

test("telegram_action_receipts: lease CHƯA hết hạn -> không bị đụng", async () => {
  const { id } = await seedActionReceipt(false);
  const client = await pool.connect();
  try {
    await reclaimExpiredLeases(client, actionConfig);
  } finally {
    client.release();
  }
  const row = await fetchActionReceipt(id);
  assert.equal(row.status, "processing");
});

// --- quyền của role worker thật -------------------------------------------------

test("dưới role hnca_worker_user thật: cả bốn job reclaim chạy trọn (payment_provider_events: SELECT/UPDATE chỉ theo cột)", async (t) => {
  const workerUrl = process.env.TEST_HNCA_WORKER_USER_URL;
  if (!workerUrl) {
    t.skip("không có TEST_HNCA_WORKER_USER_URL");
    return;
  }
  const workerPool = new Pool({ connectionString: workerUrl });
  try {
    const outboxId = await seedOutbox(true);
    const deliveryId = await seedNotificationDelivery(true);
    const paymentId = await seedPaymentEvent(true);
    const { id: actionId } = await seedActionReceipt(true);
    const stillLeased = await seedPaymentEvent(false);

    for (const config of [outboxConfig, deliveryConfig, paymentConfig, actionConfig]) {
      const client = await workerPool.connect();
      try {
        await reclaimExpiredLeases(client, config);
      } finally {
        client.release();
      }
    }

    assert.equal((await fetchOutbox(outboxId)).status, "pending");
    assert.equal((await fetchDelivery(deliveryId)).status, "pending");
    const payment = await fetchPaymentEvent(paymentId);
    assert.equal(payment.processing_status, "received");
    assert.equal(payment.lease_token, null);
    assert.equal(payment.attempts, 1, "attempts KHÔNG đổi (INV-LEASE-01)");
    assert.equal((await fetchPaymentEvent(stillLeased)).processing_status, "processing", "lease còn hiệu lực -> không bị đụng");
    assert.equal((await fetchActionReceipt(actionId)).status, "pending");
  } finally {
    await workerPool.end();
  }
});

test("dưới role hnca_worker_user thật: worker không đọc/sửa cột ngoài tập của payment_provider_events", async (t) => {
  const workerUrl = process.env.TEST_HNCA_WORKER_USER_URL;
  if (!workerUrl) {
    t.skip("không có TEST_HNCA_WORKER_USER_URL");
    return;
  }
  const workerPool = new Pool({ connectionString: workerUrl });
  try {
    for (const sql of [
      `SELECT raw_body FROM dang_ky.payment_provider_events LIMIT 1`,
      `SELECT payload_json FROM dang_ky.payment_provider_events LIMIT 1`,
      `UPDATE dang_ky.payment_provider_events SET attempts = 0 WHERE id = -1`,
      `UPDATE dang_ky.payment_provider_events SET raw_body = '' WHERE id = -1`,
    ]) {
      await assert.rejects(() => workerPool.query(sql), (err: { code?: string }) => err.code === "42501", sql);
    }
  } finally {
    await workerPool.end();
  }
});
