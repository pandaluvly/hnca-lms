// L3 — migration 044: `he_thong.audit_logs.kenh` (`.ai/DR-programs-va-mcp.md` D6).
// Cột nullable, CHECK nhận năm kênh của 044 (tập hiện hành ở migration 074); dòng cũ giữ NULL (bảng chỉ ghi thêm, không backfill); quyền
// UPDATE/DELETE/TRUNCATE của role ứng dụng không đổi so với migration 010.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-audit-kenh-044.test.mjs cần DATABASE_URL của DB test đã chạy migration.");
assertNotProductionDatabase(DATABASE_URL, "db-audit-kenh-044.test.mjs");

const MIGRATION_SQL = readFileSync(new URL("../../db/migrations/044_audit_logs_kenh.sql", import.meta.url), "utf8");
// Thân migration không kèm BEGIN/COMMIT của file, để chạy được bên trong transaction của test.
const MIGRATION_BODY = MIGRATION_SQL.replace(/^\s*BEGIN;\s*$/m, "").replace(/^\s*COMMIT;\s*$/m, "");
const KENH = ["web", "bot", "zalo", "mcp", "worker"];
const AUDIT_TYPES_SRC = readFileSync(
  new URL("../../apps/api/src/modules/audit/audit.types.ts", import.meta.url),
  "utf8",
);

async function withClient(fn) {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  try {
    return await fn(client);
  } finally {
    await releaseGrantLock(client);
    await client.end();
  }
}

async function insertAudit(client, kenh) {
  const { rows } = await client.query(
    `INSERT INTO he_thong.audit_logs (actor_id, action, resource_type, resource_id, kenh)
     VALUES (NULL, 'l3.audit_kenh_044', 'cohort', 0, $1) RETURNING id, kenh`,
    [kenh],
  );
  return rows[0];
}

test("migration 044: áp lại được; kenh TEXT nullable", async () => {
  await withClient(async (client) => {
    await client.query(MIGRATION_SQL);
    await client.query(MIGRATION_SQL);
    const { rows } = await client.query(
      `SELECT is_nullable, column_default, data_type FROM information_schema.columns
        WHERE table_schema = 'he_thong' AND table_name = 'audit_logs' AND column_name = 'kenh'`,
    );
    assert.equal(rows.length, 1, "thiếu cột he_thong.audit_logs.kenh");
    assert.deepEqual(rows[0], { is_nullable: "YES", column_default: null, data_type: "text" });
  });
});

test("migration 044: CHECK nhận NULL và năm kênh, từ chối kênh lạ", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    try {
      assert.equal((await insertAudit(client, null)).kenh, null);
      for (const kenh of KENH) {
        assert.equal((await insertAudit(client, kenh)).kenh, kenh);
      }
      for (const kenh of ["sms", "WEB", ""]) {
        await client.query("SAVEPOINT kenh_la");
        await assert.rejects(insertAudit(client, kenh), (err) => err.code === "23514", `kenh='${kenh}' phải bị CHECK từ chối`);
        await client.query("ROLLBACK TO SAVEPOINT kenh_la");
      }
    } finally {
      await client.query("ROLLBACK");
    }
  });
});

test("migration 044: chạy lại trên bảng có dòng cũ thì dòng đó vẫn NULL", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    try {
      const { rows } = await client.query(
        `INSERT INTO he_thong.audit_logs (actor_id, action, resource_type, resource_id)
         VALUES (NULL, 'l3.audit_kenh_044', 'cohort', 0) RETURNING id`,
      );
      const id = rows[0].id;
      await client.query(MIGRATION_BODY);
      const after = await client.query("SELECT kenh FROM he_thong.audit_logs WHERE id = $1", [id]);
      assert.equal(after.rows[0].kenh, null, "migration 044 không được backfill kenh của dòng cũ");
    } finally {
      await client.query("ROLLBACK");
    }
  });
});

test("migration 044: quyền ghi audit_logs của role ứng dụng không đổi", async () => {
  await withClient(async (client) => {
    await client.query(MIGRATION_SQL);
    const expected = {
      hnca_api_user: { INSERT: true, UPDATE: false, DELETE: false, TRUNCATE: false },
      hnca_worker_user: { INSERT: false, UPDATE: false, DELETE: false, TRUNCATE: false },
    };
    for (const [role, privileges] of Object.entries(expected)) {
      const exists = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role]);
      assert.equal(exists.rowCount, 1, `DB test thiếu role ${role} — chạy db/grants trước`);
      for (const [privilege, allowed] of Object.entries(privileges)) {
        const { rows } = await client.query(
          "SELECT has_table_privilege($1, 'he_thong.audit_logs', $2) AS ok",
          [role, privilege],
        );
        assert.equal(rows[0].ok, allowed, `${role} ${privilege} on he_thong.audit_logs`);
      }
    }
    const triggers = await client.query(
      `SELECT tgname, tgenabled FROM pg_trigger
        WHERE tgrelid = 'he_thong.audit_logs'::regclass AND NOT tgisinternal ORDER BY tgname`,
    );
    assert.deepEqual(triggers.rows, [
      { tgname: "trg_audit_logs_immutable_row", tgenabled: "A" },
      { tgname: "trg_audit_logs_immutable_truncate", tgenabled: "A" },
    ]);
  });
});

test("AUDIT_CHANNELS của API trùng đúng tập kênh trong CHECK hiện hành (044 chạy lại giữ CHECK của 074)", async () => {
  const decl = AUDIT_TYPES_SRC.match(/export const AUDIT_CHANNELS = \[([^\]]*)\] as const;/);
  assert.ok(decl, "không tìm thấy khai báo AUDIT_CHANNELS trong audit.types.ts");
  const apiChannels = [...decl[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort();

  await withClient(async (client) => {
    await client.query(MIGRATION_SQL);
    const { rows } = await client.query(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conrelid = 'he_thong.audit_logs'::regclass AND conname = 'audit_logs_kenh_check'`,
    );
    assert.equal(rows.length, 1, "thiếu constraint audit_logs_kenh_check");
    const dbChannels = [...rows[0].def.matchAll(/'([^']+)'::text/g)].map((m) => m[1]).sort();
    assert.ok(dbChannels.length > 0, `không đọc được tập kênh từ: ${rows[0].def}`);
    assert.deepEqual(apiChannels, dbChannels);
  });
});
