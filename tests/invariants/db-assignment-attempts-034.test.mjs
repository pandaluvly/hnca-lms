import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-assignment-attempts-034.test.mjs requires DATABASE_URL for the migrated test database.");
assertNotProductionDatabase(DATABASE_URL, "db-assignment-attempts-034.test.mjs");

const MIGRATION_SQL = readFileSync(
  new URL("../../db/migrations/034_assignment_max_attempts_10.sql", import.meta.url),
  "utf8",
);

// Thân migration không có BEGIN/COMMIT riêng, để chạy trong transaction của test rồi ROLLBACK —
// dữ liệu mẫu không để lại trong DB test dùng chung.
const MIGRATION_BODY = MIGRATION_SQL.replace(/^\s*(BEGIN|COMMIT);\s*$/gim, "");
assert.doesNotMatch(MIGRATION_BODY, /^\s*(BEGIN|COMMIT)\b/im);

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

async function columnDefault(client) {
  const { rows } = await client.query(
    `SELECT column_default FROM information_schema.columns
      WHERE table_schema = 'lop_hoc' AND table_name = 'assignments' AND column_name = 'max_attempts'`,
  );
  return rows[0]?.column_default;
}

test("migration 034: the real file applies twice and leaves the column default at 10", async () => {
  await withClient(async (client) => {
    await client.query(MIGRATION_SQL);
    await client.query(MIGRATION_SQL);
    assert.equal(await columnDefault(client), "10");
  });
});

test("migration 034: raises assignments below 10 to 10, keeps 15, new rows default to 10, re-run is a no-op", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    try {
      // Trạng thái trước 034: default 3, có bài 3 lượt và bài 15 lượt.
      await client.query("ALTER TABLE lop_hoc.assignments ALTER COLUMN max_attempts SET DEFAULT 3");
      const slug = `t034-${randomUUID()}`;
      const {
        rows: [course],
      } = await client.query(
        "INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'T034') RETURNING id",
        [slug],
      );
      const {
        rows: [version],
      } = await client.query(
        "INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, 'v1', 'T034') RETURNING id",
        [course.id],
      );
      const lessonIds = [];
      for (const orderIndex of [1, 2, 3, 4]) {
        const { rows } = await client.query(
          "INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, 'T034') RETURNING id",
          [version.id, orderIndex],
        );
        lessonIds.push(rows[0].id);
      }
      const insertAssignment = async (lessonId, maxAttempts) => {
        const { rows } =
          maxAttempts === undefined
            ? await client.query(
                "INSERT INTO lop_hoc.assignments (lesson_id, title, prompt_markdown) VALUES ($1, 'T034', 'x') RETURNING id, max_attempts",
                [lessonId],
              )
            : await client.query(
                "INSERT INTO lop_hoc.assignments (lesson_id, title, prompt_markdown, max_attempts) VALUES ($1, 'T034', 'x', $2) RETURNING id, max_attempts",
                [lessonId, maxAttempts],
              );
        return rows[0];
      };
      const oldDefault = await insertAssignment(lessonIds[0]);
      assert.equal(oldDefault.max_attempts, 3, "fixture: trước 034 bài không khai số lượt phải là 3");
      const fifteen = await insertAssignment(lessonIds[1], 15);
      const one = await insertAssignment(lessonIds[2], 1);

      const first = await client.query(MIGRATION_BODY);

      const read = async (id) =>
        (await client.query("SELECT max_attempts FROM lop_hoc.assignments WHERE id = $1", [id])).rows[0].max_attempts;
      assert.equal(await read(oldDefault.id), 10);
      assert.equal(await read(one.id), 10);
      assert.equal(await read(fifteen.id), 15);
      assert.equal(await columnDefault(client), "10");

      const updates = (Array.isArray(first) ? first : [first]).filter((r) => r.command === "UPDATE");
      assert.equal(updates.length, 1, "migration phải có đúng một câu UPDATE");
      assert.ok(updates[0].rowCount >= 2, "UPDATE phải nâng ít nhất hai bài mẫu dưới 10 lượt");

      const fresh = await insertAssignment(lessonIds[3]);
      assert.equal(fresh.max_attempts, 10);

      const second = await client.query(MIGRATION_BODY);
      const secondUpdate = (Array.isArray(second) ? second : [second]).find((r) => r.command === "UPDATE");
      assert.equal(secondUpdate.rowCount, 0, "chạy lại không được đổi dòng nào");
      assert.equal(await read(fifteen.id), 15);
    } finally {
      await client.query("ROLLBACK");
    }
  });
});
