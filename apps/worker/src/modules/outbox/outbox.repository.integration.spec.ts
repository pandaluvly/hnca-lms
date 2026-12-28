// Test tích hợp THẬT — cần Postgres sống (DB `hnca_test`, xem
// `docs/spec/10. SPEC-testing.md §5`). Chạy qua `pnpm test:integration`.
//
// PLAN-worker-phase2.md §0.1/§0.5 — `claim()` giờ lọc theo
// `Object.keys(OUTBOX_HANDLER_REGISTRY)` (không phải allowlist n8n cũ);
// `recordEffectResult` KHÔNG còn ghi dedupe ở nhánh ok=true (mỗi handler tự
// ghi dedupe riêng qua `insertConsumerProcessedEvent`, test riêng bên dưới).
// Mọi row seed gắn `correlation_id = TEST_MARKER` (UUID riêng của lần chạy) —
// cleanup xoá theo đúng field này.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import "dotenv/config";
import { Pool } from "pg";
import { CONSUMER_NAME } from "../../config/constants.js";
import * as outboxRepository from "./outbox.repository.js";
import type { OutboxClaimedItem } from "./outbox.types.js";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

const TEST_MARKER = `outbox_repo_test.${randomUUID()}`;
const NOT_ELIGIBLE_EVENT_TYPE = "event.khong_ton_tai_trong_registry"; // KHÔNG có trong OUTBOX_HANDLER_REGISTRY — test filter allowlist.
const ELIGIBLE_EVENT_TYPE = "order.paid"; // n8n-only, có trong registry.
const FANOUT_ONLY_EVENT_TYPE = "escalation.answered"; // MỚI ở Phase 2 — notification_fanout-only, KHÔNG có trong N8N_ELIGIBLE_EVENT_TYPES cũ (N6).

interface SeedOptions {
  eventType: string;
  maxAttempts?: number;
  status?: "pending" | "processing";
  leaseToken?: string;
  attempts?: number;
}

async function seed(options: SeedOptions): Promise<{ id: number; event_id: string }> {
  const eventId = randomUUID();
  const status = options.status ?? "pending";
  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO he_thong.outbox_events
       (event_id, event_type, aggregate_type, aggregate_id, payload_json, correlation_id,
        max_attempts, status, attempts, lease_token, lease_expires_at)
     VALUES ($1, $2, 'test_aggregate', 1, '{}'::jsonb, $3,
             $4, $5, $6, $7::uuid, CASE WHEN $7::uuid IS NULL THEN NULL ELSE now() + interval '60 seconds' END)
     RETURNING id`,
    [
      eventId,
      options.eventType,
      TEST_MARKER,
      options.maxAttempts ?? 5,
      status,
      options.attempts ?? 0,
      status === "processing" ? (options.leaseToken ?? randomUUID()) : null,
    ],
  );
  return { id: rows[0]!.id, event_id: eventId };
}

async function fetchRow(id: number) {
  const { rows } = await pool.query(
    `SELECT status, attempts, max_attempts, last_error, dead_letter_metadata, lease_token, published_at, next_attempt_at
       FROM he_thong.outbox_events WHERE id = $1`,
    [id],
  );
  return rows[0];
}

function toItem(row: { id: number; event_id: string }, over: Partial<OutboxClaimedItem> = {}): OutboxClaimedItem {
  return {
    id: row.id,
    attempts: 0,
    correlation_id: TEST_MARKER,
    event_id: row.event_id,
    event_type: ELIGIBLE_EVENT_TYPE,
    aggregate_type: "test_aggregate",
    aggregate_id: "1",
    payload_json: {},
    schema_version: 1,
    occurred_at: new Date(),
    max_attempts: 5,
    ...over,
  };
}

after(async () => {
  await pool.query(`DELETE FROM he_thong.consumer_processed_events WHERE event_id IN (SELECT event_id FROM he_thong.outbox_events WHERE correlation_id = $1)`, [
    TEST_MARKER,
  ]);
  await pool.query(`DELETE FROM he_thong.outbox_events WHERE correlation_id = $1`, [TEST_MARKER]);
  await pool.end();
});

// --- claim() ------------------------------------------------------------

/**
 * Giữ khoá `FOR UPDATE` trên mọi dòng chờ không thuộc lần chạy này (transaction riêng) trong lúc `fn` chạy.
 * `claim()` dùng `SKIP LOCKED` nên chỉ thấy dòng của test: DB test chung có thể còn hàng trăm sự kiện chờ của suite khác,
 * xếp trước dòng của test trong `ORDER BY id LIMIT`, và test không được đổi trạng thái dòng của ai khác.
 */
async function withOnlyOwnRowsClaimable<T>(fn: () => Promise<T>): Promise<T> {
  const holder = await pool.connect();
  try {
    await holder.query("BEGIN");
    await holder.query(
      "SELECT id FROM he_thong.outbox_events WHERE status = 'pending' AND correlation_id IS DISTINCT FROM $1 FOR UPDATE",
      [TEST_MARKER],
    );
    return await fn();
  } finally {
    await holder.query("ROLLBACK").catch(() => {});
    holder.release();
  }
}

test("claim(): bỏ qua event_type ngoài OUTBOX_HANDLER_REGISTRY, nhận cả event n8n-only lẫn fanout-only (N6)", async () => {
  const notEligible = await seed({ eventType: NOT_ELIGIBLE_EVENT_TYPE });
  const n8nOnly = await seed({ eventType: ELIGIBLE_EVENT_TYPE });
  const fanoutOnly = await seed({ eventType: FANOUT_ONLY_EVENT_TYPE });

  const claimed = await withOnlyOwnRowsClaimable(async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const items = await outboxRepository.claim(client, 500, randomUUID(), 60);
      await client.query("COMMIT");
      return items;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  });

  const claimedIds = claimed.map((c) => c.id);
  assert.ok(claimedIds.includes(n8nOnly.id), "row event_type n8n-only phải được claim");
  assert.ok(claimedIds.includes(fanoutOnly.id), "row event_type fanout-only (escalation.answered, N6) phải được claim");
  assert.ok(!claimedIds.includes(notEligible.id), "row event_type NGOÀI registry KHÔNG được claim");

  const row = await fetchRow(notEligible.id);
  assert.equal(row.status, "pending", "row ngoài registry phải giữ nguyên 'pending'");
});

test("claim(): RETURNING đúng max_attempts từ cột DB (không phải hằng số cứng)", async () => {
  const custom = await seed({ eventType: ELIGIBLE_EVENT_TYPE, maxAttempts: 3 });

  const claimed = await withOnlyOwnRowsClaimable(async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const items = await outboxRepository.claim(client, 500, randomUUID(), 60);
      await client.query("COMMIT");
      return items;
    } finally {
      client.release();
    }
  });

  const item = claimed.find((c) => c.id === custom.id);
  assert.ok(item, "row seed phải được claim");
  assert.equal(item!.max_attempts, 3);
});

test("WRK-CLAIM-01: 2 instance claim đồng thời qua outbox.repository.claim() -> không trùng, không sót", async () => {
  const a = await seed({ eventType: ELIGIBLE_EVENT_TYPE });
  const b = await seed({ eventType: ELIGIBLE_EVENT_TYPE });

  async function claimAsInstance(): Promise<Array<number | string>> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const items = await outboxRepository.claim(client, 1, randomUUID(), 60);
      await new Promise((r) => setTimeout(r, 30)); // ép overlap thật
      await client.query("COMMIT");
      return items.map((i) => i.id);
    } finally {
      client.release();
    }
  }

  const [claimedByX, claimedByY] = await withOnlyOwnRowsClaimable(() => Promise.all([claimAsInstance(), claimAsInstance()]));
  const intersection = claimedByX.filter((id) => claimedByY.includes(id));
  assert.deepEqual(intersection, [], "SKIP LOCKED phải chặn double-claim");

  const both = [...claimedByX, ...claimedByY].sort((x, y) => Number(x) - Number(y));
  assert.deepEqual(both, [a.id, b.id].sort((x, y) => Number(x) - Number(y)), "mỗi instance giành đúng một row đã seed (batchSize=1 mỗi bên), không sót row nào");
});

// --- isAlreadyProcessed() ------------------------------------------------

test("isAlreadyProcessed(): true khi ledger đã tồn tại, false khi chưa", async () => {
  const processed = await seed({ eventType: ELIGIBLE_EVENT_TYPE });
  const notProcessed = await seed({ eventType: ELIGIBLE_EVENT_TYPE });

  await pool.query(`INSERT INTO he_thong.consumer_processed_events (consumer_name, event_id) VALUES ($1, $2)`, [
    CONSUMER_NAME.N8N_DISPATCHER,
    processed.event_id,
  ]);

  assert.equal(await outboxRepository.isAlreadyProcessed(pool, CONSUMER_NAME.N8N_DISPATCHER, processed.event_id), true);
  assert.equal(await outboxRepository.isAlreadyProcessed(pool, CONSUMER_NAME.N8N_DISPATCHER, notProcessed.event_id), false);
});

// --- insertConsumerProcessedEvent() (MỚI, Phase 2) ------------------------

test("insertConsumerProcessedEvent(): lần đầu -> true + ghi ledger thật; lần 2 CÙNG (consumer, event_id) -> false, KHÔNG nhân đôi", async () => {
  const seeded = await seed({ eventType: FANOUT_ONLY_EVENT_TYPE });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const first = await outboxRepository.insertConsumerProcessedEvent(client, CONSUMER_NAME.NOTIFICATION_FANOUT, seeded.event_id);
    await client.query("COMMIT");
    assert.equal(first, true);
  } finally {
    client.release();
  }

  const client2 = await pool.connect();
  try {
    await client2.query("BEGIN");
    const second = await outboxRepository.insertConsumerProcessedEvent(client2, CONSUMER_NAME.NOTIFICATION_FANOUT, seeded.event_id);
    await client2.query("COMMIT");
    assert.equal(second, false);
  } finally {
    client2.release();
  }

  const { rows } = await pool.query(`SELECT count(*)::int AS n FROM he_thong.consumer_processed_events WHERE consumer_name = $1 AND event_id = $2`, [
    CONSUMER_NAME.NOTIFICATION_FANOUT,
    seeded.event_id,
  ]);
  assert.equal(rows[0].n, 1, "dedupe KHÔNG bị nhân đôi");
});

test("insertConsumerProcessedEvent(): CÙNG event_id, KHÁC consumer_name -> cả 2 đều insert được (khoá UNIQUE là cặp, không phải riêng event_id)", async () => {
  const seeded = await seed({ eventType: "session.rescheduled" });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const n8n = await outboxRepository.insertConsumerProcessedEvent(client, CONSUMER_NAME.N8N_DISPATCHER, seeded.event_id);
    const fanout = await outboxRepository.insertConsumerProcessedEvent(client, CONSUMER_NAME.NOTIFICATION_FANOUT, seeded.event_id);
    await client.query("COMMIT");
    assert.equal(n8n, true);
    assert.equal(fanout, true);
  } finally {
    client.release();
  }
});

// --- recordEffectResult() nhánh ok=true — KHÔNG còn ghi dedupe (Phase 2) ---

test("recordEffectResult ok=true: CHỈ settle published — KHÔNG ghi consumer_processed_events (đổi so với Phase 1a)", async () => {
  const leaseToken = randomUUID();
  const seeded = await seed({ eventType: ELIGIBLE_EVENT_TYPE, status: "processing", leaseToken });
  const item = toItem(seeded);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await outboxRepository.recordEffectResult(item, client, leaseToken, { ok: true }, null);
    await client.query("COMMIT");
  } finally {
    client.release();
  }

  const row = await fetchRow(seeded.id);
  assert.equal(row.status, "published");
  assert.ok(row.published_at);
  assert.equal(row.lease_token, null);

  const { rows: ledgerRows } = await pool.query(`SELECT count(*)::int AS n FROM he_thong.consumer_processed_events WHERE event_id = $1`, [
    seeded.event_id,
  ]);
  assert.equal(ledgerRows[0].n, 0, "recordEffectResult KHÔNG còn ghi dedupe — đó là việc của từng handler ở outbox.poller.ts");
});

test("recordEffectResult ok=true: gọi lại lần 2 (mất fence) -> publish rowCount=0, KHÔNG throw", async () => {
  const leaseToken = randomUUID();
  const seeded = await seed({ eventType: ELIGIBLE_EVENT_TYPE, status: "processing", leaseToken });
  const item = toItem(seeded);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await outboxRepository.recordEffectResult(item, client, leaseToken, { ok: true }, null);
    await client.query("COMMIT");
  } finally {
    client.release();
  }

  const client2 = await pool.connect();
  try {
    await client2.query("BEGIN");
    await assert.doesNotReject(outboxRepository.recordEffectResult(item, client2, leaseToken, { ok: true }, null));
    await client2.query("COMMIT");
  } finally {
    client2.release();
  }

  const row = await fetchRow(seeded.id);
  assert.equal(row.status, "published", "publish idempotent — vẫn published sau lần gọi lại");
});

// --- recordEffectResult() nhánh ok=false ---------------------------------

test("recordEffectResult ok=false, chưa dead-letter: last_error = rawErrorMessage, KHÔNG đụng dedupe", async () => {
  const leaseToken = randomUUID();
  const seeded = await seed({ eventType: ELIGIBLE_EVENT_TYPE, status: "processing", leaseToken, attempts: 0 });
  const item = toItem(seeded);
  const nextAttemptAt = new Date(Date.now() + 5_000);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await outboxRepository.recordEffectResult(
      item,
      client,
      leaseToken,
      { ok: false, outcome: { attempts: 1, nextAttemptAt, deadLetter: false, metadata: null } },
      "[n8n_dispatcher] n8n trả 503: tạm thời quá tải",
    );
    await client.query("COMMIT");
  } finally {
    client.release();
  }

  const row = await fetchRow(seeded.id);
  assert.equal(row.status, "pending");
  assert.equal(row.attempts, 1);
  assert.equal(row.last_error, "[n8n_dispatcher] n8n trả 503: tạm thời quá tải");
  assert.equal(row.dead_letter_metadata, null);
  assert.equal(row.lease_token, null);
});

test("recordEffectResult ok=false, dead-letter: dead_letter_metadata đầy đủ", async () => {
  const leaseToken = randomUUID();
  const seeded = await seed({ eventType: ELIGIBLE_EVENT_TYPE, status: "processing", leaseToken, attempts: 4 });
  const item = toItem(seeded);
  const metadata = {
    failed_at: new Date().toISOString(),
    attempts: 5,
    last_error_class: "N8nHttpError",
    last_error_message: "n8n trả 400: payload sai định dạng",
    consumer_name: "outbox", // §0.1 D2 — poller đa-handler ghi POLLER_LABEL, không phải consumer thật.
    correlation_id: TEST_MARKER,
  };

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await outboxRepository.recordEffectResult(
      item,
      client,
      leaseToken,
      { ok: false, outcome: { attempts: 5, nextAttemptAt: null, deadLetter: true, metadata } },
      null,
    );
    await client.query("COMMIT");
  } finally {
    client.release();
  }

  const row = await fetchRow(seeded.id);
  assert.equal(row.status, "dead_letter");
  assert.equal(row.attempts, 5);
  assert.equal(row.last_error, metadata.last_error_message);
  assert.deepEqual(row.dead_letter_metadata, metadata);
});

// --- releaseLease() -------------------------------------------------------

test("releaseLease(): fence-safe, attempts KHÔNG đổi (INV-LEASE-01)", async () => {
  const leaseToken = randomUUID();
  const seeded = await seed({ eventType: ELIGIBLE_EVENT_TYPE, status: "processing", leaseToken, attempts: 2 });
  const item = toItem(seeded);

  const client = await pool.connect();
  try {
    await outboxRepository.releaseLease(item, client, leaseToken);
  } finally {
    client.release();
  }

  const row = await fetchRow(seeded.id);
  assert.equal(row.status, "pending");
  assert.equal(row.lease_token, null);
  assert.equal(row.attempts, 2, "attempts KHÔNG được tăng khi release chủ động (INV-LEASE-01)");
});
