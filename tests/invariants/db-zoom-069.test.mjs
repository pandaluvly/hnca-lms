// L3 — migration 069 (registrant Zoom của trợ giảng/kỹ thuật viên): ràng buộc và quyền của lop_hoc.zoom_staff_registrants,
// chạy trên Postgres thật. Mỗi ca ghi một dòng vi phạm và đòi đúng mã lỗi Postgres (23514 CHECK, 23505 UNIQUE,
// 23503 FK, 42501 thiếu quyền), kèm một dòng hợp lệ đi qua.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
const API_USER_URL = process.env.TEST_HNCA_API_USER_URL;
const WORKER_USER_URL = process.env.TEST_HNCA_WORKER_USER_URL;

if (!DATABASE_URL) throw new Error("db-zoom-069.test.mjs cần DATABASE_URL của DB test.");
if (!API_USER_URL) throw new Error("db-zoom-069.test.mjs cần TEST_HNCA_API_USER_URL (kết nối bằng hnca_api_user).");
if (!WORKER_USER_URL) throw new Error("db-zoom-069.test.mjs cần TEST_HNCA_WORKER_USER_URL (kết nối bằng hnca_worker_user).");
assertNotProductionDatabase(DATABASE_URL, "db-zoom-069.test.mjs");
assertNotProductionDatabase(API_USER_URL, "db-zoom-069.test.mjs (TEST_HNCA_API_USER_URL)");
assertNotProductionDatabase(WORKER_USER_URL, "db-zoom-069.test.mjs (TEST_HNCA_WORKER_USER_URL)");

const MIGRATION_BODY = readFileSync(new URL("../../db/migrations/069_zoom_staff_registrants.sql", import.meta.url), "utf8")
  .replace(/^BEGIN;$/m, "")
  .replace(/^COMMIT;$/m, "");
const WORKER_GRANTS_SQL = readFileSync(new URL("../../db/grants/hnca_worker_user.sql", import.meta.url), "utf8");

const TABLE = "lop_hoc.zoom_staff_registrants";
const SEQUENCE = "lop_hoc.zoom_staff_registrants_id_seq";

async function withClient(url, fn, { lock = false } = {}) {
  const client = new Client({ connectionString: url });
  await client.connect();
  if (lock) await acquireGrantLock(client);
  try {
    await client.query("BEGIN");
    return await fn(client);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    if (lock) await releaseGrantLock(client);
    await client.end();
  }
}
const withSuperuser = (fn, opts) => withClient(DATABASE_URL, fn, opts);

/** Dựng 1 lớp + 1 buổi + 1 người dùng, đủ mọi CHECK hiện có; huỷ khi transaction ROLLBACK. */
async function seed(client) {
  const marker = `l3-069-${randomUUID()}`;
  const { rows: [course] } = await client.query("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id", [`${marker}-course`, marker]);
  const { rows: [version] } = await client.query(
    "INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title, status) VALUES ($1, $2, $3, 'draft') RETURNING id",
    [course.id, `${marker}-version`, marker],
  );
  const { rows: [lesson] } = await client.query("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 1, $2) RETURNING id", [version.id, marker]);
  const { rows: [cohort] } = await client.query(
    "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, $4, CURRENT_DATE) RETURNING id",
    [course.id, version.id, `${marker}-cohort`, marker],
  );
  const { rows: [session] } = await client.query(
    "INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, calendar_event_uid) VALUES ($1, $2, now(), $3) RETURNING id",
    [cohort.id, lesson.id, `${marker}-session`],
  );
  const { rows: [user] } = await client.query("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id", [`${marker}@example.test`, marker]);
  const { rows: [user2] } = await client.query("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id", [`${marker}-2@example.test`, marker]);
  return { sessionId: session.id, userId: user.id, userId2: user2.id };
}

async function expectReject(client, sql, params, code, constraint) {
  await client.query("SAVEPOINT expect_reject");
  await assert.rejects(client.query(sql, params), (err) => {
    assert.equal(err.code, code, `mã lỗi ${err.code} (${err.message})`);
    if (constraint) assert.equal(err.constraint, constraint);
    return true;
  });
  await client.query("ROLLBACK TO SAVEPOINT expect_reject");
}

const INSERT = `INSERT INTO ${TABLE} (cohort_session_id, user_id, meeting_id, registrant_id, join_url) VALUES ($1, $2, $3, $4, $5)`;
const URL_OK = "https://us02web.zoom.us/w/1?tk=T";

test("069: áp thân migration hai lần liên tiếp không lỗi", async () => {
  await withSuperuser(async (client) => {
    await client.query(MIGRATION_BODY);
    await client.query(MIGRATION_BODY);
  }, { lock: true });
});

test("069: UNIQUE (buổi, người) và UNIQUE registrant_id — chèn trùng bị 23505; ON CONFLICT cập nhật đúng một dòng", async () => {
  await withSuperuser(async (client) => {
    const { sessionId, userId, userId2 } = await seed(client);
    await client.query(INSERT, [sessionId, userId, "m1", `reg-${sessionId}-a`, URL_OK]);
    await expectReject(client, INSERT, [sessionId, userId, "m1", `reg-${sessionId}-b`, URL_OK], "23505", "uq_zoom_staff_registrants_session_user");
    await expectReject(client, INSERT, [sessionId, userId2, "m1", `reg-${sessionId}-a`, URL_OK], "23505", "uq_zoom_staff_registrants_registrant_id");
    await client.query(INSERT, [sessionId, userId2, "m1", `reg-${sessionId}-c`, URL_OK]);
  });
});

test("069: meeting_id, registrant_id, join_url không được rỗng; khoá ngoại buổi và người dùng", async () => {
  await withSuperuser(async (client) => {
    const { sessionId, userId } = await seed(client);
    await expectReject(client, INSERT, [sessionId, userId, "", "r", URL_OK], "23514", "chk_zoom_staff_registrants_meeting_id");
    await expectReject(client, INSERT, [sessionId, userId, "m", "", URL_OK], "23514", "chk_zoom_staff_registrants_registrant_id");
    await expectReject(client, INSERT, [sessionId, userId, "m", "r", ""], "23514", "chk_zoom_staff_registrants_join_url");
    await expectReject(client, INSERT, [-1, userId, "m", "r", URL_OK], "23503");
    await expectReject(client, INSERT, [sessionId, -1, "m", "r", URL_OK], "23503");
  });
});

test("069: hnca_api_user (kết nối thật) SELECT/INSERT/UPDATE được; DELETE và TRUNCATE bị 42501", async () => {
  await withClient(API_USER_URL, async (client) => {
    const { rows: [who] } = await client.query("SELECT current_user AS u");
    assert.equal(who.u, "hnca_api_user");
    const { sessionId, userId } = await seed(client);
    await client.query(INSERT, [sessionId, userId, "m", `reg-${sessionId}`, URL_OK]);
    const { rows } = await client.query(`SELECT 1 FROM ${TABLE}`);
    assert.ok(rows.length >= 1);
    const updated = await client.query(`UPDATE ${TABLE} SET join_url = join_url`);
    assert.ok(updated.rowCount >= 1);
    await expectReject(client, `DELETE FROM ${TABLE} WHERE false`, [], "42501");
    await expectReject(client, `TRUNCATE ${TABLE}`, [], "42501");
    // Sequence: USAGE + SELECT (nextval, currval, đọc last_value), không UPDATE (setval).
    await client.query(`SELECT nextval('${SEQUENCE}')`);
    await client.query(`SELECT last_value FROM ${SEQUENCE}`);
    await expectReject(client, `SELECT setval('${SEQUENCE}', 1000000)`, [], "42501");
  });
});

test("069: hnca_worker_user (kết nối thật) không đọc, không ghi được bảng", async () => {
  await withClient(WORKER_USER_URL, async (client) => {
    const { rows: [who] } = await client.query("SELECT current_user AS u");
    assert.equal(who.u, "hnca_worker_user");
    await expectReject(client, `SELECT 1 FROM ${TABLE}`, [], "42501");
    await expectReject(client, INSERT, [1, 1, "m", "r", URL_OK], "42501");
    await expectReject(client, `UPDATE ${TABLE} SET join_url = join_url`, [], "42501");
    await expectReject(client, `SELECT nextval('${SEQUENCE}')`, [], "42501");
    await expectReject(client, `SELECT last_value FROM ${SEQUENCE}`, [], "42501");
  }, { lock: true });
});

test("069: hnca_zalobot_user không đọc, không ghi được bảng và sequence (permission denied)", async () => {
  await withSuperuser(async (client) => {
    const { rows: existing } = await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user'");
    if (existing.length === 0) await client.query("CREATE ROLE hnca_zalobot_user");
    await client.query("GRANT USAGE ON SCHEMA lop_hoc TO hnca_zalobot_user");
    // Một lần GRANT rộng sau migration không được để lại quyền cho zalobot: dựng lại tình huống đó rồi áp migration.
    await client.query(`GRANT ALL ON ${TABLE} TO hnca_zalobot_user`);
    await client.query(`GRANT ALL ON SEQUENCE ${SEQUENCE} TO hnca_zalobot_user`);
    await client.query(MIGRATION_BODY);
    await client.query("SET LOCAL ROLE hnca_zalobot_user");
    await expectReject(client, `SELECT 1 FROM ${TABLE}`, [], "42501");
    await expectReject(client, INSERT, [1, 1, "m", "r", URL_OK], "42501");
    await expectReject(client, `SELECT nextval('${SEQUENCE}')`, [], "42501");
    await client.query("RESET ROLE");
  }, { lock: true });
});

test("069: migration cấp quyền cho hnca_api_user, thu quyền worker, không cấp cho PUBLIC; file grants của worker cũng thu", async () => {
  await withSuperuser(async (client) => {
    const privileges = async (role) => {
      const { rows } = await client.query(
        `SELECT p AS privilege, has_table_privilege($1, $2, p) AS granted
           FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p`,
        [role, TABLE],
      );
      return Object.fromEntries(rows.map((r) => [r.privilege, r.granted]));
    };
    await client.query(`REVOKE ALL ON ${TABLE} FROM hnca_api_user`);
    await client.query(`GRANT ALL ON ${TABLE} TO hnca_worker_user`);
    await client.query(`GRANT ALL ON SEQUENCE ${SEQUENCE} TO hnca_worker_user`);
    await client.query(`GRANT ALL ON SEQUENCE ${SEQUENCE} TO hnca_api_user, PUBLIC`);
    assert.equal((await privileges("hnca_worker_user")).SELECT, true);

    await client.query(MIGRATION_BODY);
    assert.deepEqual(await privileges("hnca_api_user"), { SELECT: true, INSERT: true, UPDATE: true, DELETE: false, TRUNCATE: false, REFERENCES: false, TRIGGER: false });
    assert.ok(Object.values(await privileges("hnca_worker_user")).every((v) => v === false), "worker còn quyền trên bảng sau migration");
    const sequencePrivileges = async (role) => {
      const { rows } = await client.query(
        `SELECT p AS privilege, has_sequence_privilege($1, $2, p) AS granted FROM unnest(ARRAY['USAGE', 'SELECT', 'UPDATE']) p`,
        [role, SEQUENCE],
      );
      return Object.fromEntries(rows.map((r) => [r.privilege, r.granted]));
    };
    assert.deepEqual(await sequencePrivileges("hnca_api_user"), { USAGE: true, SELECT: true, UPDATE: false });
    assert.ok(Object.values(await sequencePrivileges("hnca_worker_user")).every((v) => v === false), "worker còn quyền trên sequence sau migration");
    const { rows: publicSequenceGrants } = await client.query(`SELECT c.relname FROM pg_class c, aclexplode(c.relacl) a WHERE c.oid = $1::regclass AND a.grantee = 0`, [SEQUENCE]);
    assert.deepEqual(publicSequenceGrants, []);
    const { rows: publicGrants } = await client.query(`SELECT c.relname FROM pg_class c, aclexplode(c.relacl) a WHERE c.oid = $1::regclass AND a.grantee = 0`, [TABLE]);
    assert.deepEqual(publicGrants, []);

    await client.query(`GRANT ALL ON ${TABLE} TO hnca_worker_user`);
    await client.query(WORKER_GRANTS_SQL);
    assert.ok(Object.values(await privileges("hnca_worker_user")).every((v) => v === false), "file grants của worker không thu quyền trên bảng");
  }, { lock: true });
});
