// L3 — migration 061 (thời điểm thử lại của registrant Zoom): cột mới trên Postgres thật. Ca idempotent áp lại
// thân migration trong transaction rollback (lấy khoá trên `zoom_registrants`) nên file nằm trong ISOLATED của
// `scripts/run-l3-invariants.sh`.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-zoom-061.test.mjs cần DATABASE_URL của DB test.");
assertNotProductionDatabase(DATABASE_URL, "db-zoom-061.test.mjs");

const MIGRATION_BODY = readFileSync(new URL("../../db/migrations/061_zoom_registrants_retry.sql", import.meta.url), "utf8")
  .replace(/^BEGIN;$/m, "")
  .replace(/^COMMIT;$/m, "");

async function withSuperuser(fn, { lock = false } = {}) {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  if (lock) await acquireGrantLock(client);
  try {
    await client.query("BEGIN");
    return await fn(client);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    if (lock) await releaseGrantLock(client);
    await client.end();
  }
}

async function seedRegistrant(client) {
  const marker = `l3-061-${randomUUID()}`;
  const { rows: [course] } = await client.query("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id", [`${marker}-course`, marker]);
  const { rows: [version] } = await client.query(
    "INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title, status) VALUES ($1, $2, $3, 'draft') RETURNING id",
    [course.id, `${marker}-version`, marker],
  );
  const { rows: [lesson] } = await client.query(
    "INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 1, $2) RETURNING id",
    [version.id, marker],
  );
  const { rows: [cohort] } = await client.query(
    "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, $4, CURRENT_DATE) RETURNING id",
    [course.id, version.id, `${marker}-cohort`, marker],
  );
  const { rows: [session] } = await client.query(
    "INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, calendar_event_uid) VALUES ($1, $2, now(), $3) RETURNING id",
    [cohort.id, lesson.id, `${marker}-session`],
  );
  const { rows: [user] } = await client.query(
    "INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id",
    [`${marker}@example.invalid`, marker],
  );
  const { rows: [enrollment] } = await client.query(
    "INSERT INTO lop_hoc.enrollments (user_id, cohort_id) VALUES ($1, $2) RETURNING id",
    [user.id, cohort.id],
  );
  const { rows: [registrant] } = await client.query(
    "INSERT INTO lop_hoc.zoom_registrants (cohort_session_id, enrollment_id) VALUES ($1, $2) RETURNING id",
    [session.id, enrollment.id],
  );
  return registrant.id;
}

test("061: áp thân migration hai lần liên tiếp không lỗi, cột next_attempt_at có đúng một bản", async () => {
  await withSuperuser(async (client) => {
    await client.query(MIGRATION_BODY);
    await client.query(MIGRATION_BODY);
    const { rows } = await client.query(
      `SELECT data_type, is_nullable, column_default FROM information_schema.columns
        WHERE table_schema = 'lop_hoc' AND table_name = 'zoom_registrants' AND column_name = 'next_attempt_at'`,
    );
    assert.deepEqual(rows, [{ data_type: "timestamp with time zone", is_nullable: "YES", column_default: null }]);
  }, { lock: true });
});

test("061: dòng registrant mới chưa có backoff (next_attempt_at NULL) và ghi được mốc thử lại", async () => {
  await withSuperuser(async (client) => {
    const id = await seedRegistrant(client);
    const { rows: [fresh] } = await client.query("SELECT next_attempt_at FROM lop_hoc.zoom_registrants WHERE id = $1", [id]);
    assert.equal(fresh.next_attempt_at, null);
    await client.query("UPDATE lop_hoc.zoom_registrants SET next_attempt_at = '2031-01-01T00:00:00Z' WHERE id = $1", [id]);
    const { rows: [after] } = await client.query("SELECT next_attempt_at FROM lop_hoc.zoom_registrants WHERE id = $1", [id]);
    assert.equal(after.next_attempt_at.toISOString(), "2031-01-01T00:00:00.000Z");
  });
});
