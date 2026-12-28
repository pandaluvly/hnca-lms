import assert from "node:assert/strict";
import { test } from "node:test";
import type { PoolClient } from "pg";
import { LeaseLostError, assertLeaseHeld, renewLease } from "./lease.js";

function fakeClient(queryImpl: (sql: string, params?: unknown[]) => unknown) {
  return {
    query: async (sql: string, params?: unknown[]) => queryImpl(sql, params),
  } as unknown as PoolClient;
}

// --- renewLease ----------------------------------------------------------

test("WRK-CLAIM-04 (renew): rowCount=1 -> không throw, gia hạn thành công", async () => {
  const client = fakeClient(() => ({ rowCount: 1, rows: [] }));
  await assert.doesNotReject(renewLease(client, "outbox_events", 42, "lease-abc", 60));
});

test("WRK-CLAIM-04 (mất lease giữa chừng renew): rowCount=0 -> throw LeaseLostError, không ghi gì thêm", async () => {
  const client = fakeClient(() => ({ rowCount: 0, rows: [] }));
  await assert.rejects(renewLease(client, "outbox_events", 42, "lease-abc", 60), (err: unknown) => {
    assert.ok(err instanceof LeaseLostError);
    assert.ok(err.message.includes("outbox_events#42"));
    return true;
  });
});

// --- assertLeaseHeld -------------------------------------------------------

test("WRK-CLAIM-03 (fence primitive): status=processing khớp lease_token -> true", async () => {
  const client = fakeClient(() => ({ rows: [{ status: "processing", lease_token: "lease-abc" }] }));
  const held = await assertLeaseHeld(client, "outbox_events", 1, "lease-abc");
  assert.equal(held, true);
});

test("WRK-CLAIM-03 (fence primitive): lease_token khác -> false (đã bị reclaim)", async () => {
  const client = fakeClient(() => ({ rows: [{ status: "processing", lease_token: "someone-else-token" }] }));
  const held = await assertLeaseHeld(client, "outbox_events", 1, "lease-abc");
  assert.equal(held, false);
});

test("WRK-CLAIM-03 (fence primitive): status khác processing -> false", async () => {
  const client = fakeClient(() => ({ rows: [{ status: "published", lease_token: "lease-abc" }] }));
  const held = await assertLeaseHeld(client, "outbox_events", 1, "lease-abc");
  assert.equal(held, false);
});

test("WRK-CLAIM-03 (fence primitive): không có row (id không tồn tại) -> false", async () => {
  const client = fakeClient(() => ({ rows: [] }));
  const held = await assertLeaseHeld(client, "outbox_events", 999, "lease-abc");
  assert.equal(held, false);
});

// --- schema tường minh (dang_ky.payment_provider_events, §3.2) -------------
// Trước fix (review code thật): helper hard-code "he_thong." nên KHÔNG dùng
// được cho bảng này. Test bên dưới chứng minh SQL đi đúng schema khi truyền
// tham số `schema` thay vì mặc định.

test("renewLease: schema='dang_ky' -> SQL UPDATE đúng dang_ky.payment_provider_events, không phải he_thong.*", async () => {
  let seenSql = "";
  const client = fakeClient((sql) => {
    seenSql = sql;
    return { rowCount: 1, rows: [] };
  });
  await renewLease(client, "payment_provider_events", 7, "lease-xyz", 60, "dang_ky");
  assert.ok(seenSql.includes("dang_ky.payment_provider_events"));
  assert.ok(!seenSql.includes("he_thong.payment_provider_events"));
});

test("assertLeaseHeld: schema='dang_ky' -> SQL SELECT đúng dang_ky.payment_provider_events", async () => {
  let seenSql = "";
  const client = fakeClient((sql) => {
    seenSql = sql;
    return { rows: [{ status: "processing", lease_token: "lease-xyz" }] };
  });
  const held = await assertLeaseHeld(client, "payment_provider_events", 7, "lease-xyz", "dang_ky");
  assert.equal(held, true);
  assert.ok(seenSql.includes("dang_ky.payment_provider_events"));
});

test("renewLease: mặc định (không truyền schema) vẫn dùng he_thong -> tương thích ngược", async () => {
  let seenSql = "";
  const client = fakeClient((sql) => {
    seenSql = sql;
    return { rowCount: 1, rows: [] };
  });
  await renewLease(client, "outbox_events", 1, "lease-abc", 60);
  assert.ok(seenSql.includes("he_thong.outbox_events"));
});

// --- statusColumn tường minh (dang_ky.payment_provider_events, "Sửa luôn đi
// e" — fix `assertLeaseHeld` hard-code cột `status`, xem KNOWN_ISSUES.md) ----
// `payment_provider_events` không có cột `status`, chỉ có `processing_status`.
// Test dưới đây chứng minh SQL đi đúng cột khi truyền `statusColumn`, và mặc
// định (không truyền) vẫn dùng "status" -> tương thích ngược 100% với các
// call site hiện có (renewLease không đổi, không có test riêng cho nó ở đây).

test("assertLeaseHeld: statusColumn='processing_status' -> SQL SELECT đúng cột, không phải 'status'", async () => {
  let seenSql = "";
  const client = fakeClient((sql) => {
    seenSql = sql;
    return { rows: [{ status: "processing", lease_token: "lease-xyz" }] };
  });
  const held = await assertLeaseHeld(client, "payment_provider_events", 7, "lease-xyz", "dang_ky", "processing_status");
  assert.equal(held, true);
  assert.ok(seenSql.includes("processing_status AS status"));
  assert.ok(!seenSql.includes("SELECT status,"));
});

test("assertLeaseHeld: mặc định (không truyền statusColumn) vẫn dùng 'status' -> tương thích ngược", async () => {
  let seenSql = "";
  const client = fakeClient((sql) => {
    seenSql = sql;
    return { rows: [{ status: "processing", lease_token: "lease-abc" }] };
  });
  const held = await assertLeaseHeld(client, "outbox_events", 1, "lease-abc");
  assert.equal(held, true);
  assert.ok(seenSql.includes("status AS status"));
});
