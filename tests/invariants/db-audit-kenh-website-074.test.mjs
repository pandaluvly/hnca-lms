// L3 — migration 074: kênh `website` của `he_thong.audit_logs.kenh`.
// CHECK nhận sáu kênh; chạy lại migration 044 sau 074 (như `db/run-migrations.mjs` chạy lại mọi file) không
// thu hẹp CHECK, kể cả khi bảng đã có dòng `kenh = 'website'`.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-audit-kenh-website-074.test.mjs cần DATABASE_URL của DB test đã chạy migration.");
assertNotProductionDatabase(DATABASE_URL, "db-audit-kenh-website-074.test.mjs");

const stripTx = (sql) => sql.replace(/^\s*BEGIN;\s*$/m, "").replace(/^\s*COMMIT;\s*$/m, "");
const SQL_044 = readFileSync(new URL("../../db/migrations/044_audit_logs_kenh.sql", import.meta.url), "utf8");
const SQL_074 = readFileSync(new URL("../../db/migrations/074_audit_logs_kenh_website.sql", import.meta.url), "utf8");
const KENH = ["web", "bot", "zalo", "mcp", "worker", "website"];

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
     VALUES (NULL, 'l3.audit_kenh_074', 'cohort', 0, $1) RETURNING kenh`,
    [kenh],
  );
  return rows[0].kenh;
}

async function checkRejects(client, kenh) {
  await client.query("SAVEPOINT kenh_la");
  await assert.rejects(insertAudit(client, kenh), (err) => err.code === "23514", `kenh='${kenh}' phải bị CHECK từ chối`);
  await client.query("ROLLBACK TO SAVEPOINT kenh_la");
}

test("migration 074: áp lại được; CHECK nhận NULL và sáu kênh, từ chối kênh lạ", async () => {
  await withClient(async (client) => {
    await client.query(SQL_074);
    await client.query(SQL_074);
    await client.query("BEGIN");
    try {
      assert.equal(await insertAudit(client, null), null);
      for (const kenh of KENH) assert.equal(await insertAudit(client, kenh), kenh);
      for (const kenh of ["sms", "WEBSITE", "web_site", ""]) await checkRejects(client, kenh);
    } finally {
      await client.query("ROLLBACK");
    }
  });
});

test("chạy lại 044 rồi 074 trên bảng đã có dòng kenh='website': không lỗi, CHECK vẫn sáu kênh", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    try {
      assert.equal(await insertAudit(client, "website"), "website");
      await client.query(stripTx(SQL_044));
      assert.equal(await insertAudit(client, "website"), "website", "chạy lại 044 không được bỏ kênh website");
      await client.query(stripTx(SQL_074));
      assert.equal(await insertAudit(client, "website"), "website");
      await checkRejects(client, "sms");
    } finally {
      await client.query("ROLLBACK");
    }
  });
});
