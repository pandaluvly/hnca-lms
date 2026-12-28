// =============================================================================
// L3 — migration 043: link tải file bài nộp dùng một lần (`.ai/DR-programs-va-mcp.md` D3b).
//
// Bảng giữ băm SHA-256 của token, không giữ token; mỗi link thuộc đúng một người dùng, một bài,
// một lớp, có hạn và đánh dấu đã dùng. API chỉ SELECT/INSERT/UPDATE — không xoá được dấu vết link.
// =============================================================================
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-submission-upload-links-043.test.mjs requires DATABASE_URL for a migrated test database.");
assertNotProductionDatabase(DATABASE_URL, "db-submission-upload-links-043.test.mjs");

const TABLE = "lop_hoc.submission_upload_links";

/** Mỗi test chạy trong một transaction rollback — không để lại fixture. */
async function inRollback(fn) {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  await client.query("BEGIN");
  try {
    return await fn(client);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await releaseGrantLock(client);
    await client.end();
  }
}

async function seedAssignment(client) {
  const tag = randomUUID();
  const user = await client.query(
    "INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 't043') RETURNING id",
    [`t043-${tag}@hnca.test`],
  );
  const course = await client.query(
    "INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 't043') RETURNING id",
    [`t043-${tag}`],
  );
  const version = await client.query(
    "INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'v') RETURNING id",
    [course.rows[0].id, `t043-${tag}`],
  );
  const lesson = await client.query(
    "INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 1, 'L') RETURNING id",
    [version.rows[0].id],
  );
  const assignment = await client.query(
    "INSERT INTO lop_hoc.assignments (lesson_id, title, prompt_markdown) VALUES ($1, 'A', 'p') RETURNING id",
    [lesson.rows[0].id],
  );
  const cohort = await client.query(
    `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date)
     VALUES ($1, $2, $3, 't043', CURRENT_DATE) RETURNING id`,
    [course.rows[0].id, version.rows[0].id, `T043-${tag}`],
  );
  return { userId: user.rows[0].id, assignmentId: assignment.rows[0].id, cohortId: cohort.rows[0].id };
}

const hashOf = (token) => createHash("sha256").update(token).digest("hex");

async function insertLink(client, ids, overrides = {}) {
  const row = {
    tokenHash: hashOf(randomUUID()),
    expiresAt: "now() + interval '30 minutes'",
    ...overrides,
  };
  // SAVEPOINT: một câu lỗi không làm hỏng transaction của cả test.
  await client.query("SAVEPOINT link");
  try {
    return await client.query(
      `INSERT INTO ${TABLE} (token_hash, user_id, assignment_id, cohort_id, expires_at)
       VALUES ($1, $2, $3, $4, ${row.expiresAt}) RETURNING id`,
      [row.tokenHash, ids.userId, ids.assignmentId, ids.cohortId],
    );
  } catch (err) {
    await client.query("ROLLBACK TO SAVEPOINT link");
    throw err;
  }
}

test("043: một link hợp lệ ghi được; băm token trùng bị từ chối", async () => {
  await inRollback(async (client) => {
    const ids = await seedAssignment(client);
    const tokenHash = hashOf(randomUUID());
    await insertLink(client, ids, { tokenHash });
    await assert.rejects(insertLink(client, ids, { tokenHash }), { code: "23505" });
  });
});

test("043: token_hash phải là SHA-256 hex — token thô không lưu được", async () => {
  await inRollback(async (client) => {
    const ids = await seedAssignment(client);
    await assert.rejects(insertLink(client, ids, { tokenHash: "raw-token-value" }), { code: "23514" });
    await assert.rejects(insertLink(client, ids, { tokenHash: hashOf("x").toUpperCase() }), { code: "23514" });
  });
});

test("043: hạn dùng phải sau lúc tạo", async () => {
  await inRollback(async (client) => {
    const ids = await seedAssignment(client);
    await assert.rejects(insertLink(client, ids, { expiresAt: "now() - interval '1 second'" }), { code: "23514" });
  });
});

test("043: người dùng, bài và lớp phải tồn tại", async () => {
  await inRollback(async (client) => {
    const ids = await seedAssignment(client);
    await assert.rejects(insertLink(client, { ...ids, assignmentId: "999999999999" }), { code: "23503" });
    await assert.rejects(insertLink(client, { ...ids, cohortId: "999999999999" }), { code: "23503" });
    await assert.rejects(insertLink(client, { ...ids, userId: "999999999999" }), { code: "23503" });
  });
});

test("043: hnca_api_user có SELECT/INSERT/UPDATE, không DELETE/TRUNCATE", async () => {
  await inRollback(async (client) => {
    const { rows } = await client.query(
      `SELECT p, has_table_privilege('hnca_api_user', $1, p) AS ok
         FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) AS p`,
      [TABLE],
    );
    assert.deepEqual(
      Object.fromEntries(rows.map((r) => [r.p, r.ok])),
      { SELECT: true, INSERT: true, UPDATE: true, DELETE: false, TRUNCATE: false },
    );
  });
});
