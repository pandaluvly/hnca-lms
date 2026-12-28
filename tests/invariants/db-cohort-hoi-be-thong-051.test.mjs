// L3 — migration 051: cờ `lop_hoc.cohorts.cho_phep_hoi_be_thong` + CHECK hạn nộp ≥ giờ buổi.
// Lớp có sẵn nhận cờ TRUE; áp lại được; còn dòng vi phạm thì constraint giữ NOT VALID mà migration
// không lỗi; hết vi phạm thì VALIDATE; CHECK chặn ở tầng DB (23514); `hnca_zalobot_user` đọc được cột
// cờ dưới role thật, không đọc được cột khác của cohorts.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-cohort-hoi-be-thong-051.test.mjs cần DATABASE_URL của DB test đã chạy migration.");
assertNotProductionDatabase(DATABASE_URL, "db-cohort-hoi-be-thong-051.test.mjs");

const MIGRATION_FILE = readFileSync(
  new URL("../../db/migrations/051_cohort_hoi_be_thong_va_chk_han_nop.sql", import.meta.url),
  "utf8",
);
// Thân migration không kèm BEGIN/COMMIT, để chạy trong transaction của test rồi ROLLBACK.
const MIGRATION_BODY = MIGRATION_FILE.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");
const CONSTRAINT = "chk_cohort_sessions_deadline_after_start";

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

/** Đưa schema về trạng thái trước 051, trong transaction đang mở. */
async function undo051(client) {
  await client.query(`ALTER TABLE lop_hoc.cohort_sessions DROP CONSTRAINT IF EXISTS ${CONSTRAINT}`);
  await client.query("ALTER TABLE lop_hoc.cohorts DROP COLUMN IF EXISTS cho_phep_hoi_be_thong");
}

async function seedCohort(client) {
  const suffix = randomUUID();
  const { rows: [course] } = await client.query(
    "INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'L3 051') RETURNING id",
    [`l3-051-${suffix}`],
  );
  const { rows: [version] } = await client.query(
    "INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'v') RETURNING id",
    [course.id, `v-${suffix}`],
  );
  const { rows: [lesson] } = await client.query(
    "INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 1, 'L') RETURNING id",
    [version.id],
  );
  const { rows: [cohort] } = await client.query(
    `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date)
     VALUES ($1, $2, $3, 'L3 051', DATE '2026-10-16') RETURNING id`,
    [course.id, version.id, `L3-051-${suffix}`],
  );
  return { cohortId: cohort.id, lessonId: lesson.id };
}

async function insertSession(client, { cohortId, lessonId }, deadline) {
  return client.query(
    `INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, assignment_deadline, calendar_event_uid)
     VALUES ($1, $2, TIMESTAMPTZ '2026-10-16 19:00+07', $3, $4) RETURNING id`,
    [cohortId, lessonId, deadline, `l3-051-${randomUUID()}`],
  );
}

/** Constraint do CHÍNH thân migration vừa dựng phải từ chối ghi mới có hạn < giờ buổi. */
async function expectNewViolationRejected(client, fixture) {
  await client.query("SAVEPOINT moi");
  await assert.rejects(
    insertSession(client, fixture, "2026-10-16 18:59:59+07"),
    (err) => err.code === "23514" && err.constraint === CONSTRAINT,
  );
  await client.query("ROLLBACK TO SAVEPOINT moi");
}

async function constraintValidated(client) {
  const { rows } = await client.query(
    "SELECT convalidated FROM pg_constraint WHERE conname = $1 AND conrelid = 'lop_hoc.cohort_sessions'::regclass",
    [CONSTRAINT],
  );
  return rows.length === 0 ? null : rows[0].convalidated;
}

test("migration 051: lớp có sẵn nhận cờ TRUE; áp hai lần không lỗi; không vi phạm ⇒ constraint VALIDATED", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    await undo051(client);
    const fixture = await seedCohort(client);
    await insertSession(client, fixture, "2026-10-17 23:59+07");

    await client.query(MIGRATION_BODY);
    await client.query(MIGRATION_BODY);

    const { rows: [cohort] } = await client.query(
      "SELECT cho_phep_hoi_be_thong FROM lop_hoc.cohorts WHERE id = $1",
      [fixture.cohortId],
    );
    assert.equal(cohort.cho_phep_hoi_be_thong, true);
    const { rows: [column] } = await client.query(
      `SELECT data_type, is_nullable, column_default FROM information_schema.columns
        WHERE table_schema = 'lop_hoc' AND table_name = 'cohorts' AND column_name = 'cho_phep_hoi_be_thong'`,
    );
    assert.deepEqual(column, { data_type: "boolean", is_nullable: "NO", column_default: "true" });
    assert.equal(await constraintValidated(client), true);
    await expectNewViolationRejected(client, await seedCohort(client));
    await client.query("ROLLBACK");
  });
});

test("migration 051: còn dòng hạn < giờ buổi ⇒ migration không lỗi, constraint giữ NOT VALID, dữ liệu không bị sửa", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    await undo051(client);
    const fixture = await seedCohort(client);
    const { rows: [bad] } = await insertSession(client, fixture, "2026-10-16 18:00+07");

    await client.query(MIGRATION_BODY);
    await client.query(MIGRATION_BODY);

    assert.equal(await constraintValidated(client), false);
    const { rows: [row] } = await client.query(
      "SELECT assignment_deadline FROM lop_hoc.cohort_sessions WHERE id = $1",
      [bad.id],
    );
    assert.equal(row.assignment_deadline.toISOString(), "2026-10-16T11:00:00.000Z");
    // NOT VALID vẫn chặn mọi ghi mới.
    await expectNewViolationRejected(client, await seedCohort(client));
    await client.query("ROLLBACK");
  });
});

test("CHECK 051 chặn ở tầng DB: INSERT/UPDATE hạn < giờ buổi ⇒ 23514; hạn = giờ buổi và NULL được nhận", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    const fixture = await seedCohort(client);
    const { rows: [session] } = await insertSession(client, fixture, "2026-10-16 19:00+07");
    await client.query("UPDATE lop_hoc.cohort_sessions SET assignment_deadline = NULL WHERE id = $1", [session.id]);

    for (const [sql, params] of [
      ["UPDATE lop_hoc.cohort_sessions SET assignment_deadline = TIMESTAMPTZ '2026-10-16 18:59:59+07' WHERE id = $1", [session.id]],
      ["UPDATE lop_hoc.cohort_sessions SET assignment_deadline = TIMESTAMPTZ '2026-10-16 19:00+07', session_date = TIMESTAMPTZ '2026-10-16 19:00:01+07' WHERE id = $1", [session.id]],
    ]) {
      await client.query("SAVEPOINT s");
      await assert.rejects(client.query(sql, params), (err) => err.code === "23514" && err.constraint === CONSTRAINT);
      await client.query("ROLLBACK TO SAVEPOINT s");
    }
    await client.query("SAVEPOINT s");
    await client.query("DELETE FROM lop_hoc.cohort_sessions WHERE id = $1", [session.id]);
    await assert.rejects(
      insertSession(client, fixture, "2026-10-16 12:00+07"),
      (err) => err.code === "23514" && err.constraint === CONSTRAINT,
    );
    await client.query("ROLLBACK");
  });
});

test("migration 051: hnca_zalobot_user dưới role thật SELECT được cho_phep_hoi_be_thong, không đọc được cột khác", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    const { rows: existing } = await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user'");
    if (existing.length === 0) await client.query("CREATE ROLE hnca_zalobot_user");
    await client.query(MIGRATION_BODY);
    const fixture = await seedCohort(client);

    await client.query("SET LOCAL ROLE hnca_zalobot_user");
    const { rows } = await client.query(
      "SELECT cho_phep_hoi_be_thong FROM lop_hoc.cohorts WHERE id = $1",
      [fixture.cohortId],
    );
    assert.deepEqual(rows, [{ cho_phep_hoi_be_thong: true }]);
    await client.query("SAVEPOINT s");
    await assert.rejects(
      client.query("SELECT title FROM lop_hoc.cohorts WHERE id = $1", [fixture.cohortId]),
      (err) => err.code === "42501",
    );
    await client.query("ROLLBACK TO SAVEPOINT s");
    await assert.rejects(
      client.query("UPDATE lop_hoc.cohorts SET cho_phep_hoi_be_thong = false WHERE id = $1", [fixture.cohortId]),
      (err) => err.code === "42501",
    );
    // Role tạo trong transaction này biến mất cùng ROLLBACK.
    await client.query("ROLLBACK");
  });
});
