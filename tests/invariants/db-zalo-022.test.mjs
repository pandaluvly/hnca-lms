import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-zalo-022.test.mjs cần DATABASE_URL trỏ tới DB test đã chạy migration 022.");
assertNotProductionDatabase(DATABASE_URL, "db-zalo-022.test.mjs");

function marker() {
  return `zalo-022-${randomUUID()}`;
}

async function withClient(fn) {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function createCohort(client, prefix) {
  const { rows: courses } = await client.query(
    "INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Zalo 022 Test') RETURNING id",
    [`${prefix}-course`],
  );
  const courseId = courses[0].id;
  const { rows: versions } = await client.query(
    "INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, 'v1', 'Zalo 022 Test') RETURNING id",
    [courseId],
  );
  const { rows: cohorts } = await client.query(
    `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date)
     VALUES ($1, $2, $3, 'Zalo 022 Test', CURRENT_DATE)
     RETURNING id`,
    [courseId, versions[0].id, `${prefix}-cohort`],
  );
  return { courseId, curriculumVersionId: versions[0].id, cohortId: cohorts[0].id };
}

async function removeCohort(client, fixture) {
  await client.query("DELETE FROM he_thong.zalo_group_cohorts WHERE cohort_id = $1", [fixture.cohortId]);
  await client.query("DELETE FROM lop_hoc.cohorts WHERE id = $1", [fixture.cohortId]);
  await client.query("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [fixture.curriculumVersionId]);
  await client.query("DELETE FROM lop_hoc.courses WHERE id = $1", [fixture.courseId]);
}

async function expectViolation(query, code) {
  await assert.rejects(query, (error) => error?.code === code);
}

test("migration 022 chặn loai/thang sai, group trùng và cohort không tồn tại", async () => {
  await withClient(async (client) => {
    const prefix = marker();
    const fixture = await createCohort(client, prefix);
    try {
      await expectViolation(
        client.query(
          "INSERT INTO he_thong.zalo_outbound_messages (thang, chat_id, loai) VALUES ('2026-13', $1, 'reply')",
          [`${prefix}-chat`],
        ),
        "23514",
      );
      await expectViolation(
        client.query(
          "INSERT INTO he_thong.zalo_outbound_messages (thang, chat_id, loai) VALUES ('2026-09', $1, 'wrong')",
          [`${prefix}-chat`],
        ),
        "23514",
      );
      await client.query(
        "INSERT INTO he_thong.zalo_group_cohorts (zalo_chat_id, cohort_id) VALUES ($1, $2)",
        [`${prefix}-group`, fixture.cohortId],
      );
      await expectViolation(
        client.query(
          "INSERT INTO he_thong.zalo_group_cohorts (zalo_chat_id, cohort_id) VALUES ($1, $2)",
          [`${prefix}-group`, fixture.cohortId],
        ),
        "23505",
      );
      await expectViolation(
        client.query(
          "INSERT INTO he_thong.zalo_group_cohorts (zalo_chat_id, cohort_id) VALUES ($1, $2)",
          [`${prefix}-unknown-cohort`, 999999999999n],
        ),
        "23503",
      );
    } finally {
      await client.query("DELETE FROM he_thong.zalo_outbound_messages WHERE chat_id = $1", [`${prefix}-chat`]);
      await removeCohort(client, fixture);
    }
  });
});
