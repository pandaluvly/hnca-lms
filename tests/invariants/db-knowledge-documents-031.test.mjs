// L3 — migration 031 `lop_hoc.knowledge_documents` (`.ai/DC-be-thong-tai-lieu-khoa-lop.md` §3.1, §4).
//
// Canh hai việc trên DB test thật:
//  1. Ma trận quyền sau khi áp lại migration trên nền GRANT rộng: API chỉ SELECT/INSERT/UPDATE
//     (xoá là soft delete), worker và zalo-bot không có gì.
//  2. CHECK `chk_kd_scope`: một dòng chỉ thuộc đúng một phạm vi. Dòng sai phạm vi phải bị CHECK
//     chặn (23514). Dòng đúng phạm vi đi qua CHECK và dừng ở khoá ngoại (23503) vì id không tồn
//     tại — đủ chứng minh CHECK không chặn nhầm mà không cần dựng khoá/lớp thật.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-knowledge-documents-031.test.mjs cần DATABASE_URL của DB test đã chạy migration.");
assertNotProductionDatabase(DATABASE_URL, "db-knowledge-documents-031.test.mjs");

const TABLE = "lop_hoc.knowledge_documents";
const MIGRATION_SQL = readFileSync(new URL("../../db/migrations/031_knowledge_documents.sql", import.meta.url), "utf8");
const PRIVILEGES = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"];
const NO_PRIVILEGES = Object.fromEntries(PRIVILEGES.map((privilege) => [privilege, false]));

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

async function roleExists(client, role) {
  const { rows } = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role]);
  return rows.length > 0;
}

async function privilegeMatrix(client, role) {
  const { rows } = await client.query(
    "SELECT privilege, has_table_privilege($1, $2, privilege) AS granted FROM unnest($3::text[]) AS privilege",
    [role, TABLE, PRIVILEGES],
  );
  return Object.fromEntries(rows.map((row) => [row.privilege, row.granted]));
}

test("migration 031: áp lại sau GRANT rộng vẫn ra đúng ma trận quyền, API không DELETE", async () => {
  await withClient(async (client) => {
    await client.query(MIGRATION_SQL);
    const roles = [];
    for (const role of ["hnca_api_user", "hnca_worker_user", "hnca_zalobot_user"]) {
      if (await roleExists(client, role)) roles.push(role);
    }
    assert.ok(roles.includes("hnca_api_user"), "DB test phải có hnca_api_user");
    for (const role of roles) await client.query(`GRANT ALL ON ${TABLE} TO ${role}`);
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
    for (const role of roles.filter((r) => r !== "hnca_api_user")) {
      assert.deepEqual(await privilegeMatrix(client, role), NO_PRIVILEGES, `${role} không được có quyền trên ${TABLE}`);
    }
  });
});

async function insertErrorCode(client, { scope, courseId, cohortId }) {
  await client.query("SAVEPOINT kd_case");
  try {
    await client.query(
      `INSERT INTO ${TABLE} (scope, course_id, cohort_id, title, storage_key, mime_type, file_size_bytes, uploaded_by)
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

test("CHECK chk_kd_scope: dòng sai phạm vi bị CHECK chặn, dòng đúng phạm vi đi qua CHECK", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    try {
      const cases = [
        { name: "course kèm cohort_id", row: { scope: "course", courseId: -1, cohortId: -1 }, expected: "23514" },
        { name: "course thiếu course_id", row: { scope: "course", courseId: null, cohortId: null }, expected: "23514" },
        { name: "cohort kèm course_id", row: { scope: "cohort", courseId: -1, cohortId: -1 }, expected: "23514" },
        { name: "cohort thiếu cohort_id", row: { scope: "cohort", courseId: null, cohortId: null }, expected: "23514" },
        { name: "cohort chỉ có course_id", row: { scope: "cohort", courseId: -1, cohortId: null }, expected: "23514" },
        { name: "course hợp lệ", row: { scope: "course", courseId: -1, cohortId: null }, expected: "23503" },
        { name: "cohort hợp lệ", row: { scope: "cohort", courseId: null, cohortId: -1 }, expected: "23503" },
      ];
      for (const c of cases) {
        assert.equal(await insertErrorCode(client, c.row), c.expected, c.name);
      }
    } finally {
      await client.query("ROLLBACK");
    }
  });
});

const INGESTION_ROLE = "hnca_ingestion_user";
const INGESTION_READ_TABLES = [
  "lop_hoc.curriculum_versions",
  "lop_hoc.lessons",
  "lop_hoc.lesson_resources",
  "lop_hoc.knowledge_documents",
];

/** Role ingestion tạo tay ngoài migration; DB test chưa có thì tạo tạm rồi dọn. */
async function withIngestionRole(client, fn) {
  const created = !(await roleExists(client, INGESTION_ROLE));
  if (created) await client.query(`CREATE ROLE ${INGESTION_ROLE}`);
  try {
    return await fn();
  } finally {
    await client.query("RESET ROLE").catch(() => undefined);
    if (created) {
      await client.query(`DROP OWNED BY ${INGESTION_ROLE}`);
      await client.query(`DROP ROLE ${INGESTION_ROLE}`);
    }
  }
}

async function tablePrivileges(client, role, table) {
  const { rows } = await client.query(
    "SELECT privilege, has_table_privilege($1, $2, privilege) AS granted FROM unnest($3::text[]) AS privilege",
    [role, table, PRIVILEGES],
  );
  return Object.fromEntries(rows.map((row) => [row.privilege, row.granted]));
}

async function columnUpdate(client, role, column) {
  const { rows } = await client.query("SELECT has_column_privilege($1, $2, $3, 'UPDATE') AS co", [role, TABLE, column]);
  return rows[0].co;
}

async function errorCode(client, sql) {
  await client.query("SAVEPOINT kd_role");
  try {
    await client.query(sql);
    return null;
  } catch (err) {
    return err.code;
  } finally {
    await client.query("ROLLBACK TO SAVEPOINT kd_role");
  }
}

test("hnca_ingestion_user: chỉ SELECT 4 bảng ingestion đọc + UPDATE(ingest_status, ingested_at), kể cả sau GRANT rộng", async () => {
  await withClient(async (client) => {
    await withIngestionRole(client, async () => {
      await client.query(MIGRATION_SQL);
      for (const table of INGESTION_READ_TABLES) await client.query(`GRANT ALL ON ${table} TO ${INGESTION_ROLE}`);
      await client.query(MIGRATION_SQL);

      for (const table of INGESTION_READ_TABLES) {
        assert.deepEqual(
          await tablePrivileges(client, INGESTION_ROLE, table),
          { ...NO_PRIVILEGES, SELECT: true },
          `${INGESTION_ROLE} trên ${table}`,
        );
      }
      for (const column of ["ingest_status", "ingested_at"]) {
        assert.equal(await columnUpdate(client, INGESTION_ROLE, column), true, `UPDATE ${column}`);
      }
      for (const column of ["scope", "course_id", "cohort_id", "title", "storage_key", "deleted_at"]) {
        assert.equal(await columnUpdate(client, INGESTION_ROLE, column), false, `không được UPDATE ${column}`);
      }
      for (const table of ["lop_hoc.enrollments", "he_thong.nguoi_dung", "lop_hoc.cohorts"]) {
        assert.deepEqual(await tablePrivileges(client, INGESTION_ROLE, table), NO_PRIVILEGES, `${INGESTION_ROLE} trên ${table}`);
      }
    });
  });
});

test("hnca_ingestion_user chạy thật: đọc và ghi trạng thái nạp được, sửa phạm vi/xoá mềm/INSERT bị từ chối", async () => {
  await withClient(async (client) => {
    await withIngestionRole(client, async () => {
      await client.query(MIGRATION_SQL);
      await client.query("BEGIN");
      try {
        await client.query(`SET LOCAL ROLE ${INGESTION_ROLE}`);
        assert.equal(await errorCode(client, `SELECT id FROM ${TABLE} WHERE deleted_at IS NULL AND ingest_status <> 'ingested'`), null);
        assert.equal(await errorCode(client, "SELECT id, course_id FROM lop_hoc.curriculum_versions WHERE status = 'published'"), null);
        assert.equal(
          await errorCode(client, `UPDATE ${TABLE} SET ingest_status = 'ingested', ingested_at = now() WHERE id = -1`),
          null,
        );
        assert.equal(await errorCode(client, `UPDATE ${TABLE} SET deleted_at = now() WHERE id = -1`), "42501");
        assert.equal(await errorCode(client, `UPDATE ${TABLE} SET cohort_id = 1 WHERE id = -1`), "42501");
        assert.equal(await errorCode(client, `DELETE FROM ${TABLE} WHERE id = -1`), "42501");
        assert.equal(await errorCode(client, "SELECT id FROM lop_hoc.enrollments LIMIT 1"), "42501");
      } finally {
        await client.query("ROLLBACK");
      }
    });
  });
});
