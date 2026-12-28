import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error("db-assistant-turns-028.test.mjs requires DATABASE_URL.");
assertNotProductionDatabase(DATABASE_URL, "db-assistant-turns-028.test.mjs");

function transactionBody(sql) {
  return sql.replace(/^\s*BEGIN;\s*/u, "").replace(/\s*COMMIT;\s*$/u, "");
}

const MIGRATION_026 = transactionBody(readFileSync(new URL("../../db/migrations/026_zalo_staff_groups.sql", import.meta.url), "utf8"));
const MIGRATION_028 = transactionBody(readFileSync(new URL("../../db/migrations/028_assistant_group_asker_streams.sql", import.meta.url), "utf8"));
const MIGRATION_029 = transactionBody(readFileSync(new URL("../../db/migrations/029_assistant_turn_attachments.sql", import.meta.url), "utf8"));

async function withClient(fn) {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  try {
    await client.query("BEGIN");
    return await fn(client);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await client.query("RESET ROLE").catch(() => undefined);
    await releaseGrantLock(client);
    await client.end();
  }
}

async function resetToLegacy028Schema(client) {
  await client.query("DROP FUNCTION IF EXISTS he_thong.liet_ke_tep_tro_ly_qua_han()");
  await client.query("DROP FUNCTION IF EXISTS he_thong.xoa_danh_dau_tep_tro_ly(TEXT[])");
  await client.query("DROP FUNCTION IF EXISTS he_thong.liet_ke_tep_tro_ly_cho_xoa()");
  await client.query("DROP FUNCTION IF EXISTS he_thong.chuyen_tep_tro_ly_qua_han_vao_hang_cho()");
  await client.query("DROP FUNCTION IF EXISTS he_thong.xoa_tep_tro_ly_cho_xoa(TEXT[])");
  await client.query("DROP TABLE IF EXISTS he_thong.tep_tro_ly_cho_xoa");
  await client.query("ALTER TABLE he_thong.assistant_turns DROP CONSTRAINT IF EXISTS assistant_turns_tep_all_or_none_check");
  await client.query("ALTER TABLE he_thong.assistant_turns DROP CONSTRAINT IF EXISTS assistant_turns_tep_mime_check");
  await client.query("ALTER TABLE he_thong.assistant_turns DROP CONSTRAINT IF EXISTS assistant_turns_tep_ten_check");
  await client.query("ALTER TABLE he_thong.assistant_turns DROP CONSTRAINT IF EXISTS assistant_turns_tep_hoc_vien_check");
  await client.query("ALTER TABLE he_thong.assistant_turns DROP CONSTRAINT IF EXISTS assistant_turns_noi_dung_check");
  await client.query("ALTER TABLE he_thong.assistant_turns DROP COLUMN IF EXISTS tep_key, DROP COLUMN IF EXISTS tep_mime, DROP COLUMN IF EXISTS tep_ten");
  await client.query("ALTER TABLE he_thong.assistant_turns DROP CONSTRAINT IF EXISTS assistant_turns_rieng_check");
  await client.query("ALTER TABLE he_thong.assistant_turns DROP CONSTRAINT IF EXISTS assistant_turns_nhom_check");
  await client.query("ALTER TABLE he_thong.assistant_turns DROP CONSTRAINT IF EXISTS assistant_turns_noi_bo_check");
  await client.query("DROP INDEX IF EXISTS he_thong.idx_assistant_turns_nhom_nguoi_hoi");
  await client.query("DROP INDEX IF EXISTS he_thong.idx_assistant_turns_noi_bo_nguoi_hoi");
  await client.query("ALTER TABLE he_thong.assistant_turns DROP COLUMN IF EXISTS nguoi_hoi_id");
  await client.query(MIGRATION_026);
}

async function assertConcurrentObserverSeesMigration029Schema() {
  const observer = new Client({ connectionString: DATABASE_URL });
  await observer.connect();
  try {
    const { rows } = await observer.query(
      `SELECT
        EXISTS (
          SELECT 1
          FROM pg_attribute AS a
          WHERE a.attrelid = 'he_thong.assistant_turns'::regclass
            AND a.attname IN ('tep_key', 'tep_mime', 'tep_ten')
            AND NOT a.attisdropped
          GROUP BY a.attrelid
          HAVING count(*) = 3
        ) AS has_attachment_columns,
        EXISTS (
          SELECT 1
          FROM pg_class AS c
          JOIN pg_namespace AS n ON n.oid = c.relnamespace
          WHERE n.nspname = 'he_thong'
            AND c.relname = 'tep_tro_ly_cho_xoa'
            AND c.relkind = 'r'
        ) AS has_outbox`,
    );
    assert.deepEqual(rows[0], { has_attachment_columns: true, has_outbox: true });
  } finally {
    await observer.end();
  }
}

async function createUser(client, label) {
  const { rows } = await client.query(
    "INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id",
    [`assistant-028-${randomUUID()}@example.test`, label],
  );
  return rows[0].id;
}

async function createCohort(client) {
  const prefix = `assistant-028-${randomUUID()}`;
  const { rows: courses } = await client.query("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Assistant 028') RETURNING id", [`${prefix}-course`]);
  const { rows: versions } = await client.query(
    "INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, 'v1', 'Assistant 028') RETURNING id",
    [courses[0].id],
  );
  const { rows: cohorts } = await client.query(
    "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, 'Assistant 028', CURRENT_DATE) RETURNING id",
    [courses[0].id, versions[0].id, `${prefix}-cohort`],
  );
  return { courseId: courses[0].id, versionId: versions[0].id, cohortId: cohorts[0].id };
}

test("migration 028 backfills production-shaped legacy pairs, deletes unpaired group rows, and is idempotent", async () => {
  await withClient(async (client) => {
    const first = await createUser(client, "First asker");
    const second = await createUser(client, "Second asker");
    const cohort = await createCohort(client);
    const chatId = `assistant-028-${randomUUID()}`;
    const groupSession = randomUUID();
    const staffSession = randomUUID();
    try {
      await resetToLegacy028Schema(client);
      await assertConcurrentObserverSeesMigration029Schema();
      await client.query(
        `INSERT INTO he_thong.assistant_turns (user_id, pham_vi, cohort_id, phien_id, vai, kenh, noi_dung, created_at)
         VALUES ($1, 'nhom', $3, $4, 'hoc_vien', 'zalo_group', 'A hỏi', now() - interval '4 minutes'),
                (NULL, 'nhom', $3, $4, 'be_thong', 'zalo_group', 'A đáp', now() - interval '3 minutes'),
                ($2, 'nhom', $3, $4, 'hoc_vien', 'zalo_group', 'B hỏi', now() - interval '2 minutes'),
                (NULL, 'nhom', $3, $4, 'be_thong', 'zalo_group', 'B đáp', now() - interval '1 minute'),
                (NULL, 'nhom', $3, $4, 'be_thong', 'zalo_group', 'mồ côi', now())`,
        [first, second, cohort.cohortId, groupSession],
      );
      await client.query(
        `INSERT INTO he_thong.assistant_turns (user_id, pham_vi, zalo_chat_id, phien_id, vai, kenh, noi_dung, created_at)
         VALUES ($1, 'noi_bo', $2, $3, 'hoc_vien', 'zalo_staff_group', 'staff hỏi', now() - interval '1 minute'),
                (NULL, 'noi_bo', $2, $3, 'be_thong', 'zalo_staff_group', 'staff đáp', now())`,
        [first, chatId, staffSession],
      );

      await client.query(MIGRATION_028);
      const { rows } = await client.query(
        `SELECT pham_vi, vai, noi_dung, nguoi_hoi_id::text
         FROM he_thong.assistant_turns
         WHERE cohort_id = $1 OR zalo_chat_id = $2
         ORDER BY created_at, id`,
        [cohort.cohortId, chatId],
      );
      assert.deepEqual(rows, [
        { pham_vi: "nhom", vai: "hoc_vien", noi_dung: "A hỏi", nguoi_hoi_id: first },
        { pham_vi: "nhom", vai: "be_thong", noi_dung: "A đáp", nguoi_hoi_id: first },
        { pham_vi: "nhom", vai: "hoc_vien", noi_dung: "B hỏi", nguoi_hoi_id: second },
        { pham_vi: "nhom", vai: "be_thong", noi_dung: "B đáp", nguoi_hoi_id: second },
        { pham_vi: "noi_bo", vai: "hoc_vien", noi_dung: "staff hỏi", nguoi_hoi_id: first },
        { pham_vi: "noi_bo", vai: "be_thong", noi_dung: "staff đáp", nguoi_hoi_id: first },
      ]);

      await client.query(MIGRATION_028);
      const rerun = await client.query(
        "SELECT count(*)::int AS n FROM he_thong.assistant_turns WHERE cohort_id = $1 OR zalo_chat_id = $2",
        [cohort.cohortId, chatId],
      );
      assert.equal(rerun.rows[0].n, 6);
    } finally {
      await client.query("DELETE FROM he_thong.assistant_turns WHERE cohort_id = $1 OR zalo_chat_id = $2", [cohort.cohortId, chatId]);
      await client.query("DELETE FROM lop_hoc.cohorts WHERE id = $1", [cohort.cohortId]);
      await client.query("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [cohort.versionId]);
      await client.query("DELETE FROM lop_hoc.courses WHERE id = $1", [cohort.courseId]);
      await client.query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])", [[first, second]]);
      await client.query(MIGRATION_028);
      await client.query(MIGRATION_029);
    }
  });
});
