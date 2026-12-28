// L3 — migration 060 (trạng thái đồng bộ meeting Zoom): cột, giá trị mặc định và CHECK trên Postgres thật.
// Ca idempotent áp lại thân migration trong transaction rollback (lấy khoá trên `cohort_sessions`) nên
// file nằm trong ISOLATED của `scripts/run-l3-invariants.sh`.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-zoom-060.test.mjs cần DATABASE_URL của DB test.");
assertNotProductionDatabase(DATABASE_URL, "db-zoom-060.test.mjs");

const MIGRATION_BODY = readFileSync(new URL("../../db/migrations/060_zoom_meeting_sync.sql", import.meta.url), "utf8")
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

async function seedSession(client) {
  const marker = `l3-060-${randomUUID()}`;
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
  return session.id;
}

async function expectReject(client, sql, params, constraint) {
  await client.query("SAVEPOINT expect_reject");
  await assert.rejects(client.query(sql, params), (err) => {
    assert.equal(err.code, "23514", `mã lỗi ${err.code} (${err.message})`);
    assert.equal(err.constraint, constraint);
    return true;
  });
  await client.query("ROLLBACK TO SAVEPOINT expect_reject");
}

test("060: áp thân migration thêm hai lần liên tiếp không lỗi và không đổi tập ràng buộc", async () => {
  await withSuperuser(async (client) => {
    const names = async () =>
      (await client.query("SELECT conname FROM pg_constraint WHERE conrelid = 'lop_hoc.cohort_sessions'::regclass ORDER BY 1")).rows.map((r) => r.conname);
    const before = await names();
    await client.query(MIGRATION_BODY);
    await client.query(MIGRATION_BODY);
    assert.deepEqual(await names(), before);
    for (const name of [
      "chk_cohort_sessions_zoom_sync_attempts",
      "chk_cohort_sessions_zoom_synced_sequence",
      "chk_cohort_sessions_zoom_sync_error_code",
    ]) {
      assert.ok(before.includes(name), `thiếu ràng buộc ${name}`);
    }
  }, { lock: true });
});

test("060: buổi tạo theo kiểu cũ có cột đồng bộ ở trạng thái 'chưa đồng bộ'", async () => {
  await withSuperuser(async (client) => {
    const id = await seedSession(client);
    const { rows: [row] } = await client.query(
      "SELECT zoom_synced_sequence, zoom_sync_attempts, zoom_sync_next_at, zoom_sync_last_error_code FROM lop_hoc.cohort_sessions WHERE id = $1",
      [id],
    );
    assert.deepEqual(row, { zoom_synced_sequence: null, zoom_sync_attempts: 0, zoom_sync_next_at: null, zoom_sync_last_error_code: null });
  });
});

test("060: CHECK số lần lỗi, chuỗi calendar đã đồng bộ và định dạng mã lỗi", async () => {
  await withSuperuser(async (client) => {
    const id = await seedSession(client);
    await expectReject(client, "UPDATE lop_hoc.cohort_sessions SET zoom_sync_attempts = -1 WHERE id = $1", [id], "chk_cohort_sessions_zoom_sync_attempts");
    await expectReject(
      client,
      "UPDATE lop_hoc.cohort_sessions SET zoom_synced_sequence = 0 WHERE id = $1",
      [id],
      "chk_cohort_sessions_zoom_synced_sequence",
    );
    await expectReject(
      client,
      "UPDATE lop_hoc.cohort_sessions SET meeting_id = '81234567890', zoom_synced_sequence = -1 WHERE id = $1",
      [id],
      "chk_cohort_sessions_zoom_synced_sequence",
    );
    for (const bad of ["", "Zoom nói: lỗi", "x".repeat(65)]) {
      await expectReject(
        client,
        "UPDATE lop_hoc.cohort_sessions SET zoom_sync_last_error_code = $2 WHERE id = $1",
        [id, bad],
        "chk_cohort_sessions_zoom_sync_error_code",
      );
    }
    const { rowCount } = await client.query(
      `UPDATE lop_hoc.cohort_sessions
          SET meeting_id = '81234567890', zoom_synced_sequence = 0, zoom_sync_attempts = 3,
              zoom_sync_next_at = now(), zoom_sync_last_error_code = 'transient:http_503'
        WHERE id = $1`,
      [id],
    );
    assert.equal(rowCount, 1);
  });
});
