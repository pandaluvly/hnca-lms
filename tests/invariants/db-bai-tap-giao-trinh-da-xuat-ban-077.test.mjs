// L3 — migration 077: thêm bài tập vào bài học của giáo trình đã xuất bản. Chạy trên Postgres thật, áp 077 hai lần
// trong một transaction rồi rollback. Chỉ INSERT `assignments` vào version `published` được mở; mọi ghi khác vẫn bị chặn.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error("db-bai-tap-giao-trinh-da-xuat-ban-077.test.mjs cần DATABASE_URL của DB test.");
assertNotProductionDatabase(DATABASE_URL, "db-bai-tap-giao-trinh-da-xuat-ban-077.test.mjs");

const M077 = readFileSync(
  new URL("../../db/migrations/077_them_bai_tap_giao_trinh_da_xuat_ban.sql", import.meta.url),
  "utf8",
).replace(/^\s*(BEGIN|COMMIT);\s*$/gim, "");
assert.doesNotMatch(M077, /^\s*(BEGIN|COMMIT);\s*$/im);

async function withTx(fn) {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  try {
    await client.query("BEGIN");
    await client.query(M077);
    await client.query(M077);
    await fn(client);
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    await releaseGrantLock(client);
    await client.end();
  }
}

// Bài học được tạo khi version còn `draft`, rồi mới chuyển sang trạng thái cần thử, đúng thứ tự trên PROD.
async function fixture(client, status, { withAssignment = false } = {}) {
  const suffix = randomUUID();
  const { rows: [course] } = await client.query(
    "INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Khoá 077') RETURNING id",
    [`t077-${suffix}`],
  );
  const { rows: [version] } = await client.query(
    "INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'Giáo trình 077') RETURNING id",
    [course.id, `v-${suffix}`],
  );
  const { rows: [lesson] } = await client.query(
    "INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 1, 'Buổi 1') RETURNING id",
    [version.id],
  );
  let assignmentId = null;
  if (withAssignment) {
    const { rows: [a] } = await client.query(
      "INSERT INTO lop_hoc.assignments (lesson_id, title, prompt_markdown) VALUES ($1, 'Bài cũ', 'x') RETURNING id",
      [lesson.id],
    );
    assignmentId = a.id;
  }
  if (status !== "draft") {
    await client.query("UPDATE lop_hoc.curriculum_versions SET status = $1 WHERE id = $2", [status, version.id]);
  }
  return { versionId: version.id, lessonId: lesson.id, assignmentId };
}

async function assertImmutable(client, sql, values) {
  await client.query("SAVEPOINT ghi_bi_chan");
  try {
    await assert.rejects(client.query(sql, values), (err) => {
      assert.equal(err.code, "P0001");
      assert.match(err.message, /is immutable while (published|archived)/);
      return true;
    });
  } finally {
    await client.query("ROLLBACK TO SAVEPOINT ghi_bi_chan");
    await client.query("RELEASE SAVEPOINT ghi_bi_chan");
  }
}

const INSERT_ASSIGNMENT =
  "INSERT INTO lop_hoc.assignments (lesson_id, title, prompt_markdown) VALUES ($1, 'Bài tập về nhà', 'x') RETURNING id";

test("migration 077: thêm bài tập vào bài học chưa có bài tập của version published thì được", async () => {
  await withTx(async (client) => {
    const published = await fixture(client, "published");
    const { rows } = await client.query(INSERT_ASSIGNMENT, [published.lessonId]);
    assert.equal(rows.length, 1);
  });
});

test("migration 077: bài tập đã có trên version published vẫn không sửa được, kể cả bài vừa thêm", async () => {
  await withTx(async (client) => {
    const published = await fixture(client, "published", { withAssignment: true });
    await assertImmutable(client, "UPDATE lop_hoc.assignments SET title = 'Sửa' WHERE id = $1", [published.assignmentId]);

    const fresh = await fixture(client, "published");
    const { rows: [added] } = await client.query(INSERT_ASSIGNMENT, [fresh.lessonId]);
    await assertImmutable(client, "UPDATE lop_hoc.assignments SET prompt_markdown = 'y' WHERE id = $1", [added.id]);

    const draft = await fixture(client, "draft");
    await assertImmutable(client, "UPDATE lop_hoc.assignments SET lesson_id = $1 WHERE id = $2", [draft.lessonId, added.id]);
  });
});

test("migration 077: bài học published đã có bài tập thì thêm bài thứ hai vỡ UNIQUE, không phải được mở", async () => {
  await withTx(async (client) => {
    const published = await fixture(client, "published", { withAssignment: true });
    await assert.rejects(client.query(INSERT_ASSIGNMENT, [published.lessonId]), { code: "23505" });
  });
});

test("migration 077: version archived, bài học và tài liệu của version published vẫn bị chặn", async () => {
  await withTx(async (client) => {
    const archived = await fixture(client, "archived");
    await assertImmutable(client, INSERT_ASSIGNMENT, [archived.lessonId]);

    const published = await fixture(client, "published");
    await assertImmutable(
      client,
      "INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 2, 'Buổi thêm')",
      [published.versionId],
    );
    await assertImmutable(client, "UPDATE lop_hoc.lessons SET title = 'Sửa' WHERE id = $1", [published.lessonId]);
    await assertImmutable(
      client,
      "INSERT INTO lop_hoc.lesson_resources (lesson_id, title, resource_type, external_url) VALUES ($1, 'Tài liệu', 'external_link', 'https://example.test')",
      [published.lessonId],
    );
  });
});

test("migration 077: version draft vẫn ghi tự do", async () => {
  await withTx(async (client) => {
    const draft = await fixture(client, "draft");
    const { rows: [added] } = await client.query(INSERT_ASSIGNMENT, [draft.lessonId]);
    await client.query("UPDATE lop_hoc.assignments SET title = 'Sửa' WHERE id = $1", [added.id]);
    await client.query("UPDATE lop_hoc.lessons SET title = 'Sửa' WHERE id = $1", [draft.lessonId]);
  });
});
