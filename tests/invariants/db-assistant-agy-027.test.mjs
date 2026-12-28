import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-assistant-agy-027.test.mjs requires DATABASE_URL for the migrated test database.");
assertNotProductionDatabase(DATABASE_URL, "db-assistant-agy-027.test.mjs");

const MIGRATION_SQL = readFileSync(new URL("../../db/migrations/027_assistant_agy_daily.sql", import.meta.url), "utf8");
const PRIVILEGES = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"];
const NO_PRIVILEGES = Object.fromEntries(PRIVILEGES.map((privilege) => [privilege, false]));

async function withClient(fn) {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  try {
    return await fn(client);
  } finally {
    await client.query("RESET ROLE").catch(() => undefined);
    await releaseGrantLock(client);
    await client.end();
  }
}

async function privilegeMatrix(client, role) {
  const { rows } = await client.query(
    "SELECT privilege, has_table_privilege($1, 'he_thong.assistant_agy_daily', privilege) AS granted FROM unnest($2::text[]) AS privilege",
    [role, PRIVILEGES],
  );
  return Object.fromEntries(rows.map((row) => [row.privilege, row.granted]));
}

test("migration 027: re-applying after broad grants leaves the full least-privilege matrix and no DELETE", async () => {
  await withClient(async (client) => {
    await client.query(MIGRATION_SQL);
    for (const role of ["hnca_api_user", "hnca_worker_user"]) {
      await client.query(`GRANT ALL ON he_thong.assistant_agy_daily TO ${role}`);
    }
    await client.query(MIGRATION_SQL);

    assert.deepEqual(await privilegeMatrix(client, "hnca_api_user"), {
      SELECT: true,
      INSERT: true,
      UPDATE: true,
      DELETE: false,
      TRUNCATE: false,
      REFERENCES: false,
      TRIGGER: false,
    });
    assert.deepEqual(await privilegeMatrix(client, "hnca_worker_user"), NO_PRIVILEGES);
  });
});
