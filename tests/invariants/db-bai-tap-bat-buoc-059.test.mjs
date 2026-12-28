import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-bai-tap-bat-buoc-059.test.mjs cần DATABASE_URL của DB test.");
assertNotProductionDatabase(DATABASE_URL, "db-bai-tap-bat-buoc-059.test.mjs");

const MIGRATION_BODY = readFileSync(
  new URL("../../db/migrations/059_bai_tap_bat_buoc.sql", import.meta.url),
  "utf8",
).replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");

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

async function seedSession(client, label) {
  const suffix = `059-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const course = await client.query(
    "INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Migration 059') RETURNING id",
    [`${suffix}-course`],
  );
  const version = await client.query(
    "INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'Migration 059') RETURNING id",
    [course.rows[0].id, suffix],
  );
  const lesson = await client.query(
    "INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 1, 'Bài 1') RETURNING id",
    [version.rows[0].id],
  );
  const cohort = await client.query(
    "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, 'Migration 059', CURRENT_DATE) RETURNING id",
    [course.rows[0].id, version.rows[0].id, suffix],
  );
  const session = await client.query(
    "INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, calendar_event_uid) VALUES ($1, $2, now() + interval '1 day', $3) RETURNING id",
    [cohort.rows[0].id, lesson.rows[0].id, `${suffix}@test`],
  );
  return session.rows[0].id;
}

test("migration 059: buổi mới mặc định bắt buộc và áp lại không đổi giá trị đã đặt", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    await client.query(MIGRATION_BODY);
    const sessionId = await seedSession(client, "idem");
    const first = await client.query("SELECT bai_tap_bat_buoc FROM lop_hoc.cohort_sessions WHERE id = $1", [sessionId]);
    assert.equal(first.rows[0].bai_tap_bat_buoc, true);
    await client.query("UPDATE lop_hoc.cohort_sessions SET bai_tap_bat_buoc = false WHERE id = $1", [sessionId]);
    await client.query(MIGRATION_BODY);
    const after = await client.query("SELECT bai_tap_bat_buoc FROM lop_hoc.cohort_sessions WHERE id = $1", [sessionId]);
    assert.equal(after.rows[0].bai_tap_bat_buoc, false);
    await client.query("ROLLBACK");
  });
});

test("migration 059: trạng thái THẬT của DB — cột NOT NULL, mặc định true", async () => {
  await withClient(async (client) => {
    const { rows } = await client.query(
      `SELECT column_default, is_nullable, data_type FROM information_schema.columns
       WHERE table_schema = 'lop_hoc' AND table_name = 'cohort_sessions' AND column_name = 'bai_tap_bat_buoc'`,
    );
    assert.deepEqual(rows, [{ column_default: "true", is_nullable: "NO", data_type: "boolean" }]);
  });
});

test("migration 059: cột NOT NULL, không nhận NULL", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    await client.query(MIGRATION_BODY);
    const sessionId = await seedSession(client, "notnull");
    await client.query("SAVEPOINT sp");
    await assert.rejects(
      () => client.query("UPDATE lop_hoc.cohort_sessions SET bai_tap_bat_buoc = NULL WHERE id = $1", [sessionId]),
      (error) => error.code === "23502",
    );
    await client.query("ROLLBACK TO SAVEPOINT sp");
    await client.query("ROLLBACK");
  });
});

test("migration 059: áp migration xong hnca_api_user vẫn sửa được cột này và không mất quyền nào trên bảng", async () => {
  await withClient(async (client) => {
    const role = await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user'");
    if (role.rowCount === 0) return;
    await client.query("BEGIN");
    await client.query("GRANT SELECT, INSERT, UPDATE ON lop_hoc.cohort_sessions TO hnca_api_user");
    await client.query(MIGRATION_BODY);
    const can = async (privilege) =>
      (await client.query("SELECT has_table_privilege('hnca_api_user', 'lop_hoc.cohort_sessions', $1) AS ok", [privilege])).rows[0].ok;
    assert.deepEqual([await can("SELECT"), await can("INSERT"), await can("UPDATE")], [true, true, true]);
    assert.equal(
      (await client.query("SELECT has_column_privilege('hnca_api_user', 'lop_hoc.cohort_sessions', 'bai_tap_bat_buoc', 'UPDATE') AS ok")).rows[0].ok,
      true,
    );
    await client.query("ROLLBACK");
  });
});
