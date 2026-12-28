// L3 — migration 053: một vai trò và một người chỉ xuất hiện một lần trong một buổi;
// vai trò lớp và buổi bị chặn ở tầng PostgreSQL, không phụ thuộc vào API.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-session-staff-053.test.mjs cần DATABASE_URL của DB test đã chạy migration.");
assertNotProductionDatabase(DATABASE_URL, "db-session-staff-053.test.mjs");

const MIGRATION_FILE = readFileSync(
  new URL("../../db/migrations/053_session_staff.sql", import.meta.url),
  "utf8",
);
const MIGRATION_BODY = MIGRATION_FILE.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");

async function withClient(fn) {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  try {
    return await fn(client);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await releaseGrantLock(client);
    await client.end();
  }
}

async function createFixture(client) {
  const marker = `l3-053-${randomUUID()}`;
  const { rows: [course] } = await client.query(
    "INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id",
    [`${marker}-course`, marker],
  );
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
  const users = [];
  for (const suffix of ["lead", "assistant", "technician", "assigner", "unknown"]) {
    const { rows: [user] } = await client.query(
      "INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id",
      [`${marker}-${suffix}@example.test`, `${marker}-${suffix}`],
    );
    users.push(user.id);
  }
  return {
    courseId: course.id,
    curriculumVersionId: version.id,
    lessonId: lesson.id,
    cohortId: cohort.id,
    sessionId: session.id,
    leadId: users[0],
    assistantId: users[1],
    technicianId: users[2],
    assignerId: users[3],
    unknownId: users[4],
  };
}

async function cleanupFixture(client, fixture) {
  await client.query("BEGIN");
  try {
    await client.query("DELETE FROM lop_hoc.session_staff WHERE cohort_session_id = $1", [fixture.sessionId]);
    await client.query("DELETE FROM lop_hoc.trainer_assignments WHERE cohort_id = $1", [fixture.cohortId]);
    await client.query("DELETE FROM lop_hoc.cohort_sessions WHERE id = $1", [fixture.sessionId]);
    await client.query("DELETE FROM lop_hoc.cohorts WHERE id = $1", [fixture.cohortId]);
    await client.query("DELETE FROM lop_hoc.lessons WHERE id = $1", [fixture.lessonId]);
    await client.query("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [fixture.curriculumVersionId]);
    await client.query("DELETE FROM lop_hoc.courses WHERE id = $1", [fixture.courseId]);
    await client.query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1)", [[fixture.leadId, fixture.assistantId, fixture.technicianId, fixture.assignerId, fixture.unknownId]]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

function insertSessionStaff(client, { sessionId, userId, role, assignerId }) {
  return client.query(
    `INSERT INTO lop_hoc.session_staff (cohort_session_id, user_id, role, assigned_by)
     VALUES ($1, $2, $3, $4)`,
    [sessionId, userId, role, assignerId],
  );
}

test("migration 053: áp lại an toàn", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    await client.query("DROP TABLE IF EXISTS lop_hoc.session_staff");
    await client.query("ALTER TABLE lop_hoc.cohorts DROP COLUMN IF EXISTS default_lead_id, DROP COLUMN IF EXISTS default_assistant_id, DROP COLUMN IF EXISTS default_technician_id");
    await client.query("ALTER TABLE lop_hoc.trainer_assignments DROP CONSTRAINT IF EXISTS chk_trainer_assignments_role");
    await client.query(MIGRATION_BODY);
    await client.query(MIGRATION_BODY);
  });
});

test("migration 053: mỗi FK của nhân sự buổi và mặc định lớp chặn riêng tham chiếu lạ", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    const fixture = await createFixture(client);
    const sessionStaffCases = [
      ["cohort_session_id", () => insertSessionStaff(client, { ...fixture, sessionId: -1, userId: fixture.leadId, role: "lead" })],
      ["user_id", () => insertSessionStaff(client, { ...fixture, sessionId: fixture.sessionId, userId: -1, role: "lead" })],
      ["assigned_by", () => insertSessionStaff(client, { ...fixture, sessionId: fixture.sessionId, userId: fixture.leadId, role: "lead", assignerId: -1 })],
    ];
    for (const [name, query] of sessionStaffCases) {
      await client.query("SAVEPOINT fk_case");
      await assert.rejects(query(), (err) => err.code === "23503", name);
      await client.query("ROLLBACK TO SAVEPOINT fk_case");
    }
    for (const column of ["default_lead_id", "default_assistant_id", "default_technician_id"]) {
      await client.query("SAVEPOINT fk_case");
      await assert.rejects(
        client.query(`UPDATE lop_hoc.cohorts SET ${column} = -1 WHERE id = $1`, [fixture.cohortId]),
        (err) => err.code === "23503",
        column,
      );
      await client.query("ROLLBACK TO SAVEPOINT fk_case");
    }
  });
});

test("migration 053: hai ghi đồng thời cùng vai trò trong một buổi chỉ có một thành công", async () => {
  await withClient(async (seedClient) => {
    let fixture;
    const first = new Client({ connectionString: DATABASE_URL });
    const second = new Client({ connectionString: DATABASE_URL });
    try {
      await seedClient.query("BEGIN");
      fixture = await createFixture(seedClient);
      await seedClient.query("COMMIT");
      await Promise.all([first.connect(), second.connect()]);
      await Promise.all([first.query("BEGIN"), second.query("BEGIN")]);
      await insertSessionStaff(first, { ...fixture, userId: fixture.leadId, role: "lead" });
      const competingInsert = assert.rejects(
        insertSessionStaff(second, { ...fixture, userId: fixture.assistantId, role: "lead" }),
        (err) => err.code === "23505" && err.constraint === "uq_session_staff_session_role",
      );
      await first.query("COMMIT");
      await competingInsert;
    } finally {
      await Promise.all([first.query("ROLLBACK").catch(() => undefined), second.query("ROLLBACK").catch(() => undefined)]);
      await Promise.all([first.end(), second.end()]);
      if (fixture) await cleanupFixture(seedClient, fixture);
    }
  });
});

test("migration 053: một người không giữ hai vai trong một buổi", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    const fixture = await createFixture(client);
    await insertSessionStaff(client, { ...fixture, userId: fixture.leadId, role: "lead" });
    await assert.rejects(
      insertSessionStaff(client, { ...fixture, userId: fixture.leadId, role: "assistant" }),
      (err) => err.code === "23505" && err.constraint === "uq_session_staff_session_user",
    );
  });
});

test("migration 053: vai trò buổi lạ bị chặn", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    const fixture = await createFixture(client);
    await assert.rejects(
      insertSessionStaff(client, { ...fixture, userId: fixture.leadId, role: "host" }),
      (err) => err.code === "23514" && err.constraint === "chk_session_staff_role",
    );
  });
});

test("migration 053: bốn vai trò lớp hợp lệ; vai trò lạ bị chặn", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    const fixture = await createFixture(client);
    for (const [trainerId, role] of [
      [fixture.leadId, "lead_trainer"],
      [fixture.assignerId, "mentor"],
      [fixture.assistantId, "assistant"],
      [fixture.technicianId, "technician"],
    ]) {
      await client.query(
        "INSERT INTO lop_hoc.trainer_assignments (trainer_id, cohort_id, role) VALUES ($1, $2, $3)",
        [trainerId, fixture.cohortId, role],
      );
    }
    await assert.rejects(
      client.query(
        "INSERT INTO lop_hoc.trainer_assignments (trainer_id, cohort_id, role) VALUES ($1, $2, 'foo')",
        [fixture.unknownId, fixture.cohortId],
      ),
      (err) => err.code === "23514" && err.constraint === "chk_trainer_assignments_role",
    );
  });
});

test("migration 053: hnca_api_user được DELETE session_staff nhưng không TRUNCATE", async () => {
  await withClient(async (client) => {
    const { rows: [privileges] } = await client.query(
      `SELECT has_table_privilege('hnca_api_user', 'lop_hoc.session_staff', 'DELETE') AS can_delete,
              has_table_privilege('hnca_api_user', 'lop_hoc.session_staff', 'TRUNCATE') AS can_truncate`,
    );
    assert.deepEqual(privileges, { can_delete: true, can_truncate: false });
  });
});
