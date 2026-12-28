import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-cohort-staff-removal-056.test.mjs cần DATABASE_URL test.");
assertNotProductionDatabase(DATABASE_URL, "db-cohort-staff-removal-056.test.mjs");

const MIGRATION_SQL = readFileSync(
  new URL("../../db/migrations/056_cohort_staff_removal_privilege.sql", import.meta.url),
  "utf8",
);

test("migration 056: hnca_api_user chỉ được DELETE trainer_assignments, không TRUNCATE", async () => {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  try {
    await client.query(MIGRATION_SQL);
    await client.query(MIGRATION_SQL);
    const { rows: [privileges] } = await client.query(
      `SELECT has_table_privilege('hnca_api_user', 'lop_hoc.trainer_assignments', 'DELETE') AS can_delete,
              has_table_privilege('hnca_api_user', 'lop_hoc.trainer_assignments', 'TRUNCATE') AS can_truncate`,
    );
    assert.deepEqual(privileges, { can_delete: true, can_truncate: false });
  } finally {
    await releaseGrantLock(client);
    await client.end();
  }
});
