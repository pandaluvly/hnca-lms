// L3 — migration 052: bảng `he_thong.be_thong_tat_hoi_da_bao`. Áp lại được; CHECK kênh chặn ở tầng
// DB; `hnca_api_user` dưới role thật đọc/ghi/giành chỗ được nhưng không DELETE được; worker và zalo-bot
// không đọc được bảng.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-be-thong-tat-hoi-052.test.mjs cần DATABASE_URL của DB test đã chạy migration.");
assertNotProductionDatabase(DATABASE_URL, "db-be-thong-tat-hoi-052.test.mjs");

const MIGRATION_FILE = readFileSync(
  new URL("../../db/migrations/052_be_thong_tat_hoi_da_bao.sql", import.meta.url),
  "utf8",
);
const MIGRATION_BODY = MIGRATION_FILE.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");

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

async function ensureRole(client, name) {
  const { rows } = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [name]);
  if (rows.length === 0) await client.query(`CREATE ROLE ${name}`);
}

async function expectDenied(client, sql, params = []) {
  await client.query("SAVEPOINT s");
  await assert.rejects(client.query(sql, params), (err) => err.code === "42501");
  await client.query("ROLLBACK TO SAVEPOINT s");
}

test("migration 052: dựng từ đầu và áp lại không lỗi; CHECK kênh chặn kênh lạ (23514)", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    await client.query("DROP TABLE IF EXISTS he_thong.be_thong_tat_hoi_da_bao");
    await client.query(MIGRATION_BODY);
    await client.query(MIGRATION_BODY);
    await client.query("INSERT INTO he_thong.be_thong_tat_hoi_da_bao (kenh, khoa, bao_luc) VALUES ('zalo_1_1', 'l3-052', now())");
    await client.query("SAVEPOINT s");
    await assert.rejects(
      client.query("INSERT INTO he_thong.be_thong_tat_hoi_da_bao (kenh, khoa, bao_luc) VALUES ('web', 'l3-052', now())"),
      (err) => err.code === "23514",
    );
    await client.query("ROLLBACK TO SAVEPOINT s");
    await assert.rejects(
      client.query("INSERT INTO he_thong.be_thong_tat_hoi_da_bao (kenh, khoa, bao_luc) VALUES ('zalo_1_1', 'l3-052', now())"),
      (err) => err.code === "23505",
    );
    await client.query("ROLLBACK");
  });
});

test("migration 052: hnca_api_user SELECT/INSERT/UPDATE được, DELETE bị từ chối; worker và zalo-bot không đọc được", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    for (const role of ["hnca_api_user", "hnca_worker_user", "hnca_zalobot_user"]) await ensureRole(client, role);
    await client.query(MIGRATION_BODY);

    await client.query("SET LOCAL ROLE hnca_api_user");
    const { rows } = await client.query(
      `INSERT INTO he_thong.be_thong_tat_hoi_da_bao (kenh, khoa, bao_luc) VALUES ('zalo_nhom', 'l3-052-chat', now())
       ON CONFLICT (kenh, khoa) DO UPDATE SET bao_luc = EXCLUDED.bao_luc RETURNING 1 AS ok`,
    );
    assert.deepEqual(rows, [{ ok: 1 }]);
    await expectDenied(client, "DELETE FROM he_thong.be_thong_tat_hoi_da_bao WHERE khoa = 'l3-052-chat'");
    await client.query("RESET ROLE");

    for (const role of ["hnca_worker_user", "hnca_zalobot_user"]) {
      await client.query(`SET LOCAL ROLE ${role}`);
      await expectDenied(client, "SELECT 1 FROM he_thong.be_thong_tat_hoi_da_bao");
      await expectDenied(client, "INSERT INTO he_thong.be_thong_tat_hoi_da_bao (kenh, khoa, bao_luc) VALUES ('zalo_1_1', 'x', now())");
      await client.query("RESET ROLE");
    }
    await client.query("ROLLBACK");
  });
});
