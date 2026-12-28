import assert from "node:assert/strict";
import { test } from "node:test";
import type { Pool } from "pg";
import { checkSchemaGuard, REQUIRED_COLUMNS } from "./schema-guard.js";

function fakePoolReturning(rows: { table_schema: string; table_name: string; column_name: string }[]) {
  return { query: async () => ({ rows }) } as unknown as Pool;
}

test("WRK-OPS-01: đủ mọi cột bắt buộc -> ok=true, missing rỗng", async () => {
  const rows = REQUIRED_COLUMNS.map(([table_schema, table_name, column_name]) => ({
    table_schema,
    table_name,
    column_name,
  }));
  const pool = fakePoolReturning(rows);

  const result = await checkSchemaGuard(pool);

  assert.equal(result.ok, true);
  assert.deepEqual(result.missing, []);
});

test("WRK-OPS-01: migration 048 bắt buộc cột link nhóm Zalo", () => {
  assert.ok(REQUIRED_COLUMNS.some(([schema, table, column]) => schema === "lop_hoc" && table === "cohorts" && column === "zalo_group_invite_url"));
});

test("WRK-OPS-01: thiếu cột cờ hỏi Bé Thông (051) -> ok=false, missing nêu đúng cột", async () => {
  const rows = REQUIRED_COLUMNS.filter(([, table, column]) => !(table === "cohorts" && column === "cho_phep_hoi_be_thong")).map(
    ([table_schema, table_name, column_name]) => ({ table_schema, table_name, column_name }),
  );
  const result = await checkSchemaGuard(fakePoolReturning(rows));
  assert.equal(result.ok, false);
  assert.deepEqual(result.missing, ["lop_hoc.cohorts.cho_phep_hoi_be_thong"]);
});

test("WRK-OPS-01: thiếu cột vận hành -> ok=false kèm tên chính xác cột thiếu", async () => {
  // Bỏ đúng 1 cột: he_thong.outbox_events.lease_token
  const rows = REQUIRED_COLUMNS.filter(([, table, column]) => !(table === "outbox_events" && column === "lease_token")).map(
    ([table_schema, table_name, column_name]) => ({ table_schema, table_name, column_name }),
  );
  const pool = fakePoolReturning(rows);

  const result = await checkSchemaGuard(pool);

  assert.equal(result.ok, false);
  assert.deepEqual(result.missing, ["he_thong.outbox_events.lease_token"]);
});

test("WRK-OPS-01: thiếu nhiều cột -> missing liệt đủ, đúng thứ tự khai báo", async () => {
  const pool = fakePoolReturning([]); // DB hoàn toàn trống

  const result = await checkSchemaGuard(pool);

  assert.equal(result.ok, false);
  assert.equal(result.missing.length, REQUIRED_COLUMNS.length);
});
