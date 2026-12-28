import assert from "node:assert/strict";
import { test } from "node:test";
import type { PoolClient } from "pg";
import { LEASE_RECLAIM_JOBS } from "../../config/constants.js";
import { reclaimExpiredLeases } from "./lease-reclaim.repository.js";

interface Call {
  sql: string;
  params?: unknown[];
}

function makeFakeClient(rows: Array<{ id: number }>) {
  const calls: Call[] = [];
  const client = {
    query: async (sql: string, params?: unknown[]) => {
      calls.push({ sql, params });
      return { rows };
    },
  } as unknown as PoolClient;
  return { client, calls };
}

for (const config of LEASE_RECLAIM_JOBS) {
  test(`reclaimExpiredLeases(${config.name}): SQL dùng đúng ${config.schema}.${config.table}/${config.statusColumn}, params [targetValue, processingValue]`, async () => {
    const { client, calls } = makeFakeClient([{ id: 1 }, { id: 2 }]);

    const count = await reclaimExpiredLeases(client, config);

    assert.equal(count, 2, "rows.length trả về đúng số row RETURNING");
    assert.equal(calls.length, 1);
    const call = calls[0]!;
    assert.ok(call.sql.includes(`UPDATE ${config.schema}.${config.table}`), "identifier schema.table đúng");
    assert.ok(call.sql.includes(`SET ${config.statusColumn} = $1`), "SET đúng cột trạng thái của bảng");
    assert.ok(call.sql.includes(`WHERE ${config.statusColumn} = $2`), "WHERE đúng cột trạng thái của bảng");
    assert.ok(call.sql.includes("lease_token = NULL"), "nhả lease_token");
    assert.ok(call.sql.includes("lease_expires_at = NULL"), "nhả lease_expires_at");
    assert.ok(!/\battempts\b/.test(call.sql), "KHÔNG đụng cột attempts (INV-LEASE-01)");
    assert.deepEqual(call.params, [config.targetValue, config.processingValue]);
  });
}

test("reclaimExpiredLeases(payment_lease_reclaim): dùng đúng processing_status/'received' — KHÔNG dùng mẫu status/'pending' chung", async () => {
  const config = LEASE_RECLAIM_JOBS.find((c) => c.name === "payment_lease_reclaim")!;
  const { client, calls } = makeFakeClient([]);

  await reclaimExpiredLeases(client, config);

  const sql = calls[0]!.sql;
  assert.ok(sql.includes("processing_status = $1"));
  assert.ok(sql.includes("processing_status = $2"));
  assert.ok(!sql.includes("SET status ="), "KHÔNG dùng cột 'status' — bảng này không có cột đó");
  assert.equal(config.targetValue, "received");
  assert.equal(config.schema, "dang_ky");
});

test("reclaimExpiredLeases: 0 row RETURNING -> trả về 0", async () => {
  const config = LEASE_RECLAIM_JOBS[0]!;
  const { client } = makeFakeClient([]);

  const count = await reclaimExpiredLeases(client, config);

  assert.equal(count, 0);
});
