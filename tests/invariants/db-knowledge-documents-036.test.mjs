// L3 — migration 036: phạm vi `global` của `lop_hoc.knowledge_documents` (`.ai/DC-tai-lieu-kien-thuc-chung.md`).
//
// Trên DB test thật, sau khi áp lại 036 (idempotent):
//  - dòng global null/null đi qua CHECK (dừng ở khoá ngoại `uploaded_by` = 23503);
//  - global kèm course_id hoặc cohort_id bị `chk_kd_scope` chặn (23514);
//  - scope lạ vẫn bị chặn; nhánh course/cohort của 031 không đổi.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-knowledge-documents-036.test.mjs cần DATABASE_URL của DB test đã chạy migration.");
assertNotProductionDatabase(DATABASE_URL, "db-knowledge-documents-036.test.mjs");

const MIGRATION_SQL = readFileSync(new URL("../../db/migrations/036_knowledge_documents_global.sql", import.meta.url), "utf8");

async function insertErrorCode(client, { scope, courseId, cohortId }) {
  await client.query("SAVEPOINT kd_case");
  try {
    await client.query(
      `INSERT INTO lop_hoc.knowledge_documents (scope, course_id, cohort_id, title, storage_key, mime_type, file_size_bytes, uploaded_by)
       VALUES ($1, $2, $3, 'Sổ tay', 'kd/test.pdf', 'application/pdf', 1024, -1)`,
      [scope, courseId, cohortId],
    );
    return null;
  } catch (err) {
    return err.code;
  } finally {
    await client.query("ROLLBACK TO SAVEPOINT kd_case");
  }
}

test("migration 036: áp lại được; CHECK phạm vi có nhánh global, course/cohort như cũ", async () => {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  try {
    await client.query(MIGRATION_SQL);
    await client.query(MIGRATION_SQL);
    await client.query("BEGIN");
    try {
      const cases = [
        { name: "global hợp lệ (null/null)", row: { scope: "global", courseId: null, cohortId: null }, expected: "23503" },
        { name: "global kèm course_id", row: { scope: "global", courseId: -1, cohortId: null }, expected: "23514" },
        { name: "global kèm cohort_id", row: { scope: "global", courseId: null, cohortId: -1 }, expected: "23514" },
        { name: "global kèm cả hai", row: { scope: "global", courseId: -1, cohortId: -1 }, expected: "23514" },
        { name: "scope lạ", row: { scope: "toan_cuc", courseId: null, cohortId: null }, expected: "23514" },
        { name: "course thiếu course_id", row: { scope: "course", courseId: null, cohortId: null }, expected: "23514" },
        { name: "cohort thiếu cohort_id", row: { scope: "cohort", courseId: null, cohortId: null }, expected: "23514" },
        { name: "course hợp lệ", row: { scope: "course", courseId: -1, cohortId: null }, expected: "23503" },
        { name: "cohort hợp lệ", row: { scope: "cohort", courseId: null, cohortId: -1 }, expected: "23503" },
      ];
      for (const c of cases) assert.equal(await insertErrorCode(client, c.row), c.expected, c.name);
    } finally {
      await client.query("ROLLBACK");
    }
    const { rows } = await client.query(
      "SELECT 1 FROM pg_indexes WHERE schemaname = 'lop_hoc' AND indexname = 'idx_knowledge_documents_global'",
    );
    assert.equal(rows.length, 1, "thiếu index một phần cho tài liệu global");
  } finally {
    await releaseGrantLock(client);
    await client.end();
  }
});
