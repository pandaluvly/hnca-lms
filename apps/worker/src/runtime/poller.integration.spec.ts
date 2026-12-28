// WRK-CLAIM-01 — test tích hợp THẬT, cần Postgres sống (DB `hnca_test`, xem
// `docs/spec/10. SPEC-testing.md §5`). Chạy qua `pnpm test:integration`, KHÔNG nằm
// trong `pnpm test` mặc định (xem package.json — tách 2 lệnh theo đúng
// `.ai/PLAN-worker-phase0.md` §3, tránh vỡ `pnpm test` cho ai chạy local
// không có DB).
//
// Dùng bảng thật `he_thong.outbox_events` (migration 006) CHỈ để test cơ chế
// claim generic (`SKIP LOCKED`) — KHÔNG viết handler nghiệp vụ nào cho nó,
// KHÔNG phải "mượn trước bảng của Phase 1" (xem plan §3, mục poller.ts).
//
// Yêu cầu: biến môi trường `DATABASE_URL` trỏ tới Postgres đã chạy đủ
// `db/migrations/001..008.sql`.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import "dotenv/config";
import { Pool } from "pg";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

// Đánh dấu riêng để chỉ claim/dọn đúng row của test này, không đụng data khác
// đang có sẵn trong hnca_test (vd seed của load-test RAG).
const TEST_EVENT_TYPE = `wrk_claim_01_test.${randomUUID()}`;

const CLAIM_SQL = `
  WITH claimed AS (
    SELECT id
      FROM he_thong.outbox_events
     WHERE status = 'pending'
       AND next_attempt_at <= now()
       AND event_type = $4
     ORDER BY id
     LIMIT $1
     FOR UPDATE SKIP LOCKED
  )
  UPDATE he_thong.outbox_events o
     SET status = 'processing',
         lease_token = $2,
         lease_expires_at = now() + ($3 || ' seconds')::interval
    FROM claimed c
   WHERE o.id = c.id
  RETURNING o.id
`;

async function seedPendingEvent(aggregateId: number): Promise<number> {
  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO he_thong.outbox_events (event_id, event_type, aggregate_type, aggregate_id, payload_json)
     VALUES ($1, $2, 'test_aggregate', $3, '{}'::jsonb)
     RETURNING id`,
    [randomUUID(), TEST_EVENT_TYPE, aggregateId],
  );
  return rows[0]!.id;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Mô phỏng 1 "instance" worker claim: mở transaction riêng (client riêng),
 * chạy đúng claim SQL §4.1, GIỮ transaction mở thêm 1 nhịp trước khi COMMIT —
 * bắt buộc để đảm bảo overlap THẬT với instance kia (không phụ thuộc may rủi
 * về thời điểm interleave của event loop).
 */
async function claimAsInstance(leaseToken: string, batchSize: number): Promise<number[]> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<{ id: number }>(CLAIM_SQL, [batchSize, leaseToken, 60, TEST_EVENT_TYPE]);
    await sleep(50); // giữ transaction mở — ép overlap thật với instance kia
    await client.query("COMMIT");
    return rows.map((r) => r.id);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

let seededIds: number[] = [];

before(async () => {
  seededIds = [await seedPendingEvent(1), await seedPendingEvent(2)];
});

after(async () => {
  await pool.query(`DELETE FROM he_thong.outbox_events WHERE event_type = $1`, [TEST_EVENT_TYPE]);
  await pool.end();
});

test("WRK-CLAIM-01: 2 instance claim đồng thời -> mỗi event chỉ 1 instance nhận (SKIP LOCKED), không trùng không sót", async () => {
  const [claimedByA, claimedByB] = await Promise.all([
    claimAsInstance(randomUUID(), 2),
    claimAsInstance(randomUUID(), 2),
  ]);

  const allClaimed = [...claimedByA, ...claimedByB];

  // Không event nào bị claim bởi cả 2 instance (SKIP LOCKED phải chặn double-claim).
  const intersection = claimedByA.filter((id) => claimedByB.includes(id));
  assert.deepEqual(intersection, [], "có event bị claim bởi CẢ 2 instance — SKIP LOCKED không hoạt động đúng");

  // Cả 2 event đã seed đều được claim (không sót lại 'pending' vĩnh viễn).
  assert.deepEqual(
    [...allClaimed].sort((a, b) => a - b),
    [...seededIds].sort((a, b) => a - b),
  );

  // Xác nhận trạng thái DB thật khớp: cả 2 row đã chuyển 'processing' đúng cơ chế.
  const { rows } = await pool.query<{ status: string }>(
    `SELECT status FROM he_thong.outbox_events WHERE event_type = $1`,
    [TEST_EVENT_TYPE],
  );
  assert.ok(rows.every((r) => r.status === "processing"));
});
