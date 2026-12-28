import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
const ROLE = "hnca_zalobot_user";
const EXISTING_TABLES = [
  ["he_thong", "zalo_group_cohorts"],
  ["he_thong", "zalo_links"],
  ["he_thong", "nguoi_dung"],
  ["lop_hoc", "cohorts"],
  ["lop_hoc", "cohort_sessions"],
  ["lop_hoc", "enrollments"],
  ["lop_hoc", "lessons"],
];

if (!DATABASE_URL) throw new Error("db-session-reminders-054.test.mjs cần DATABASE_URL của DB test.");
assertNotProductionDatabase(DATABASE_URL, "db-session-reminders-054.test.mjs");

const migrationBody = (file) => readFileSync(new URL(file, import.meta.url), "utf8")
  .replace(/^BEGIN;$/m, "")
  .replace(/^COMMIT;$/m, "");
const MIGRATION_051 = migrationBody("../../db/migrations/051_cohort_hoi_be_thong_va_chk_han_nop.sql");
const MIGRATION_054 = migrationBody("../../db/migrations/054_session_reminders.sql");

async function withClient(fn) {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  try {
    return await fn(client);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await client.query("RESET ROLE").catch(() => undefined);
    await releaseGrantLock(client);
    await client.end();
  }
}

async function privilegeSnapshot(client) {
  const tableNames = EXISTING_TABLES.map(([schema, table]) => `${schema}.${table}`);
  const [tablePrivileges, columnPrivileges] = await Promise.all([
    client.query(
      `SELECT table_schema, table_name, privilege_type
       FROM information_schema.role_table_grants
       WHERE grantee = $1 AND (table_schema || '.' || table_name) = ANY($2::text[])
       ORDER BY table_schema, table_name, privilege_type`,
      [ROLE, tableNames],
    ),
    client.query(
      `SELECT table_schema, table_name, column_name, privilege_type
       FROM information_schema.column_privileges
       WHERE grantee = $1 AND (table_schema || '.' || table_name) = ANY($2::text[])
       ORDER BY table_schema, table_name, column_name, privilege_type`,
      [ROLE, tableNames],
    ),
  ]);
  return { tablePrivileges: tablePrivileges.rows, columnPrivileges: columnPrivileges.rows };
}

function assertNoPrivilegeRemoved(before, after) {
  for (const [kind, rows] of Object.entries(before)) {
    const afterRows = new Set(after[kind].map((row) => JSON.stringify(row)));
    for (const row of rows) {
      assert.ok(afterRows.has(JSON.stringify(row)), `${kind} bị migration 054 thu hồi: ${JSON.stringify(row)}`);
    }
  }
}

test("migration 054 chỉ bổ sung quyền reminder, không thu quyền hiện có của zalo-bot", async () => {
  await withClient(async (client) => {
    const role = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [ROLE]);
    if (role.rowCount === 0) await client.query(`CREATE ROLE ${ROLE}`);
    await client.query("BEGIN");
    // 051 là phần quyền của DB tại mốc 052: bot đã đọc được cờ này trước khi 054 chạy.
    await client.query(MIGRATION_051);
    const before = await privilegeSnapshot(client);
    assert.ok(before.columnPrivileges.some((row) => row.table_name === "cohorts" && row.column_name === "cho_phep_hoi_be_thong"));

    await client.query(MIGRATION_054);
    assertNoPrivilegeRemoved(before, await privilegeSnapshot(client));
  });
});

test("migration 054 cấp đủ cột nguồn để zalobot đọc và claim reminder", async () => {
  await withClient(async (client) => {
    const role = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [ROLE]);
    if (role.rowCount === 0) await client.query(`CREATE ROLE ${ROLE}`);
    await client.query("BEGIN");
    await client.query("REVOKE ALL ON lop_hoc.lessons, he_thong.zalo_session_reminders FROM hnca_zalobot_user");
    await client.query(MIGRATION_054);
    await client.query("SET LOCAL ROLE hnca_zalobot_user");
    await client.query("SELECT id, title FROM lop_hoc.lessons LIMIT 0");
    await client.query(
      `INSERT INTO he_thong.zalo_session_reminders (session_id, session_date_at_send, zalo_chat_id)
       SELECT id, now(), 'l3-054-claim' FROM lop_hoc.cohort_sessions LIMIT 1`,
    );
  });
});
