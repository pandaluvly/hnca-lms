import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-programs-037.test.mjs requires DATABASE_URL for a migrated test database.");
assertNotProductionDatabase(DATABASE_URL, "db-programs-037.test.mjs");

const MIGRATION_SQL = readFileSync(new URL("../../db/migrations/037_programs.sql", import.meta.url), "utf8");
const MIGRATION_BODY = MIGRATION_SQL.replace(/^\s*(BEGIN|COMMIT);\s*$/gim, "");
assert.doesNotMatch(MIGRATION_BODY, /^\s*(BEGIN|COMMIT);\s*$/im);

const SNAPSHOT_MIGRATION_SQL = readFileSync(
  new URL("../../db/migrations/039_curriculum_snapshot_access.sql", import.meta.url),
  "utf8",
);
const SNAPSHOT_MIGRATION_BODY = SNAPSHOT_MIGRATION_SQL.replace(/^\s*(BEGIN|COMMIT);\s*$/gim, "");
assert.doesNotMatch(SNAPSHOT_MIGRATION_BODY, /^\s*(BEGIN|COMMIT);\s*$/im);

async function withMigrationSandbox(fn) {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  await client.query("BEGIN");
  try {
    await client.query("ALTER TABLE lop_hoc.courses DROP COLUMN IF EXISTS program_id");
    await client.query("ALTER TABLE lop_hoc.courses DROP COLUMN IF EXISTS sort_order");
    await client.query("DROP TABLE IF EXISTS lop_hoc.programs");
    return await fn(client);
  } finally {
    await client.query("ROLLBACK");
    await releaseGrantLock(client);
    await client.end();
  }
}

async function insertCourse(client, title, published) {
  const { rows } = await client.query(
    "INSERT INTO lop_hoc.courses (slug, title, is_published) VALUES ($1, $2, $3) RETURNING id",
    [`t037-${randomUUID()}`, title, published],
  );
  return rows[0].id;
}

test("migration 037: seeds HNCA and attaches every current course, including unpublished", async () => {
  await withMigrationSandbox(async (client) => {
    const publishedId = await insertCourse(client, "Published fixture", true);
    const unpublishedId = await insertCourse(client, "Unpublished fixture", false);

    await client.query(MIGRATION_BODY);

    const { rows: programs } = await client.query(
      "SELECT id, title FROM lop_hoc.programs WHERE slug = 'hung-nghiep-cung-ai'",
    );
    assert.deepEqual(programs.map((program) => program.title), ["Hưng nghiệp cùng AI"]);

    const { rows: courses } = await client.query(
      "SELECT id, program_id, sort_order FROM lop_hoc.courses WHERE id = ANY($1::bigint[]) ORDER BY id",
      [[publishedId, unpublishedId]],
    );
    assert.equal(courses.length, 2);
    assert.ok(courses.every((course) => course.program_id === programs[0].id));
    assert.ok(courses.every((course) => course.sort_order === 0));
  });
});

test("migration 037: foreign key rejects an unknown program", async () => {
  await withMigrationSandbox(async (client) => {
    await client.query(MIGRATION_BODY);
    await assert.rejects(
      client.query(
        "INSERT INTO lop_hoc.courses (slug, title, program_id) VALUES ($1, 'Unknown program', -1)",
        [`t037-fk-${randomUUID()}`],
      ),
      { code: "23503" },
    );
  });
});

test("migration 037: grants hnca_api_user program reads and writes when the role exists", async () => {
  await withMigrationSandbox(async (client) => {
    await client.query(MIGRATION_BODY);
    const { rows } = await client.query(
      "SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user') AS exists",
    );
    if (!rows[0].exists) return;
    const { rows: privileges } = await client.query(
      "SELECT has_table_privilege('hnca_api_user', 'lop_hoc.programs', 'SELECT') AS select_ok, has_table_privilege('hnca_api_user', 'lop_hoc.programs', 'INSERT') AS insert_ok, has_table_privilege('hnca_api_user', 'lop_hoc.programs', 'UPDATE') AS update_ok, has_table_privilege('hnca_api_user', 'lop_hoc.programs', 'DELETE') AS delete_ok",
    );
    assert.deepEqual(privileges[0], { select_ok: true, insert_ok: true, update_ok: true, delete_ok: false });
  });
});

async function withSnapshotMigrationSandbox(fn) {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  await client.query("BEGIN");
  try {
    await client.query("DROP TRIGGER IF EXISTS lessons_reject_published_curriculum_write ON lop_hoc.lessons");
    await client.query("DROP TRIGGER IF EXISTS assignments_reject_published_curriculum_write ON lop_hoc.assignments");
    await client.query("DROP TRIGGER IF EXISTS lesson_resources_reject_published_curriculum_write ON lop_hoc.lesson_resources");
    await client.query("DROP TABLE IF EXISTS lop_hoc.cohort_curriculum_access");
    await client.query("DROP FUNCTION IF EXISTS lop_hoc.validate_cohort_curriculum_access()");
    await client.query("DROP FUNCTION IF EXISTS lop_hoc.reject_published_curriculum_write()");
    await client.query(SNAPSHOT_MIGRATION_BODY);
    return await fn(client);
  } finally {
    await client.query("ROLLBACK");
    await releaseGrantLock(client);
    await client.end();
  }
}

async function createSnapshotFixture(client, label, status = "draft", includeAssignment = false, includeResource = false) {
  const suffix = randomUUID();
  const { rows: [course] } = await client.query(
    "INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id",
    [`t039-${suffix}`, `Course ${label}`],
  );
  const { rows: [version] } = await client.query(
    "INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $3) RETURNING id",
    [course.id, `v-${suffix}`, `Version ${label}`],
  );
  const { rows: [lesson] } = await client.query(
    "INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 1, $2) RETURNING id",
    [version.id, `Lesson ${label}`],
  );
  let assignmentId;
  if (includeAssignment) {
    const { rows: [assignment] } = await client.query(
      "INSERT INTO lop_hoc.assignments (lesson_id, title, prompt_markdown) VALUES ($1, $2, 'x') RETURNING id",
      [lesson.id, `Assignment ${label}`],
    );
    assignmentId = assignment.id;
  }
  let resourceId;
  if (includeResource) {
    const { rows: [resource] } = await client.query(
      "INSERT INTO lop_hoc.lesson_resources (lesson_id, title, resource_type, external_url) VALUES ($1, $2, 'external_link', 'https://example.test') RETURNING id",
      [lesson.id, `Resource ${label}`],
    );
    resourceId = resource.id;
  }
  const { rows: [actor] } = await client.query(
    "INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id",
    [`t039-${suffix}@example.test`, `Actor ${label}`],
  );
  if (status !== "draft") {
    await client.query("UPDATE lop_hoc.curriculum_versions SET status = $1 WHERE id = $2", [status, version.id]);
  }
  return { courseId: course.id, versionId: version.id, lessonId: lesson.id, assignmentId, resourceId, actorId: actor.id };
}

async function assertRejectedWrite(client, query, values) {
  await client.query("SAVEPOINT rejected_write");
  try {
    let error;
    try {
      await client.query(query, values);
      assert.fail("Expected database write to be rejected");
    } catch (caught) {
      error = caught;
    }
    assert.equal(error.code, "P0001");
    assert.match(error.message, /is immutable while|is not a published version|is not newer than the pinned version/);
  } finally {
    await client.query("ROLLBACK TO SAVEPOINT rejected_write");
    await client.query("RELEASE SAVEPOINT rejected_write");
  }
}

test("migration 039: published and archived curriculum rows reject direct INSERT and UPDATE while drafts remain writable", async () => {
  await withSnapshotMigrationSandbox(async (client) => {
    const draft = await createSnapshotFixture(client, "draft");
    const published = await createSnapshotFixture(client, "published", "published", true, true);
    const archived = await createSnapshotFixture(client, "archived", "archived", true, true);

    await client.query("UPDATE lop_hoc.lessons SET title = 'Draft remains editable' WHERE id = $1", [draft.lessonId]);
    await client.query("INSERT INTO lop_hoc.assignments (lesson_id, title, prompt_markdown) VALUES ($1, 'Draft assignment', 'x')", [draft.lessonId]);

    await assertRejectedWrite(client, "UPDATE lop_hoc.lessons SET title = 'Mutated' WHERE id = $1", [published.lessonId]);
    await client.query("UPDATE lop_hoc.lessons SET order_index = 2 WHERE id = $1", [draft.lessonId]);
    await assertRejectedWrite(
      client,
      "UPDATE lop_hoc.lessons SET curriculum_version_id = $1 WHERE id = $2",
      [draft.versionId, published.lessonId],
    );
    await assertRejectedWrite(client, "INSERT INTO lop_hoc.assignments (lesson_id, title, prompt_markdown) VALUES ($1, 'Blocked', 'x')", [published.lessonId]);
    await assertRejectedWrite(client, "UPDATE lop_hoc.assignments SET title = 'Mutated' WHERE id = $1", [published.assignmentId]);
    await assertRejectedWrite(client, "UPDATE lop_hoc.assignments SET title = 'Mutated' WHERE id = $1", [archived.assignmentId]);
    await assertRejectedWrite(client, "INSERT INTO lop_hoc.lesson_resources (lesson_id, title, resource_type, external_url) VALUES ($1, 'Blocked', 'external_link', 'https://example.test')", [archived.lessonId]);
    await assertRejectedWrite(client, "UPDATE lop_hoc.lesson_resources SET title = 'Mutated' WHERE id = $1", [published.resourceId]);
    await assertRejectedWrite(client, "UPDATE lop_hoc.lesson_resources SET title = 'Mutated' WHERE id = $1", [archived.resourceId]);
  });
});

test("migration 039: grants only a published version of the cohort course newer than its pin and never repoints its snapshot", async () => {
  await withSnapshotMigrationSandbox(async (client) => {
    const older = await createSnapshotFixture(client, "older", "published");
    const pinned = await createSnapshotFixture(client, "pinned", "published", true);
    const newer = await createSnapshotFixture(client, "newer", "published");
    const otherCourse = await createSnapshotFixture(client, "other", "published");
    const draft = await createSnapshotFixture(client, "draft access", "draft");
    await client.query("UPDATE lop_hoc.curriculum_versions SET course_id = $1 WHERE id = $2", [pinned.courseId, newer.versionId]);
    await client.query("UPDATE lop_hoc.curriculum_versions SET course_id = $1 WHERE id = $2", [pinned.courseId, draft.versionId]);
    await client.query("UPDATE lop_hoc.curriculum_versions SET course_id = $1 WHERE id = $2", [pinned.courseId, older.versionId]);
    const { rows: [cohort] } = await client.query(
      "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, 'Cohort', CURRENT_DATE) RETURNING id, curriculum_version_id",
      [pinned.courseId, pinned.versionId, `t039-${randomUUID()}`],
    );
    await client.query(
      "INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, calendar_event_uid) VALUES ($1, $2, CURRENT_DATE, $3)",
      [cohort.id, pinned.lessonId, `t039-${randomUUID()}`],
    );
    const { rows: [beforeGrant] } = await client.query(
      `SELECT
        (SELECT count(*)::int FROM lop_hoc.cohort_sessions WHERE cohort_id = $1) AS session_count,
        (SELECT count(*)::int FROM lop_hoc.assignments WHERE id = $2) AS assignment_count`,
      [cohort.id, pinned.assignmentId],
    );

    await client.query(
      "INSERT INTO lop_hoc.cohort_curriculum_access (cohort_id, curriculum_version_id, granted_by) VALUES ($1, $2, $3)",
      [cohort.id, newer.versionId, pinned.actorId],
    );
    const { rows: [afterGrant] } = await client.query(
      `SELECT
        (SELECT count(*)::int FROM lop_hoc.cohort_sessions WHERE cohort_id = $1) AS session_count,
        (SELECT count(*)::int FROM lop_hoc.assignments WHERE id = $2) AS assignment_count`,
      [cohort.id, pinned.assignmentId],
    );
    assert.deepEqual(afterGrant, beforeGrant);
    await assertRejectedWrite(
      client,
      "INSERT INTO lop_hoc.cohort_curriculum_access (cohort_id, curriculum_version_id, granted_by) VALUES ($1, $2, $3)",
      [cohort.id, otherCourse.versionId, pinned.actorId],
    );
    await assertRejectedWrite(
      client,
      "INSERT INTO lop_hoc.cohort_curriculum_access (cohort_id, curriculum_version_id, granted_by) VALUES ($1, $2, $3)",
      [cohort.id, draft.versionId, pinned.actorId],
    );
    for (const notNewer of [pinned.versionId, older.versionId]) {
      await assertRejectedWrite(
        client,
        "INSERT INTO lop_hoc.cohort_curriculum_access (cohort_id, curriculum_version_id, granted_by) VALUES ($1, $2, $3)",
        [cohort.id, notNewer, pinned.actorId],
      );
    }
    const { rows } = await client.query(
      "SELECT curriculum_version_id FROM lop_hoc.cohorts WHERE id = $1",
      [cohort.id],
    );
    assert.equal(rows[0].curriculum_version_id, pinned.versionId);
  });
});
