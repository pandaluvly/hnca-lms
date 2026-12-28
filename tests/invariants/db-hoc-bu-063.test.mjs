import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-hoc-bu-063.test.mjs cần DATABASE_URL của DB test.");
assertNotProductionDatabase(DATABASE_URL, "db-hoc-bu-063.test.mjs");

const MIGRATION_BODY = readFileSync(
  new URL("../../db/migrations/063_hoc_bu.sql", import.meta.url),
  "utf8",
).replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");

async function withClient(fn) {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  try {
    return await fn(client);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await client.query("RESET ROLE").catch(() => undefined);
    await releaseGrantLock(client);
    await client.end();
  }
}

async function ensureRole(client, name) {
  const role = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [name]);
  if (role.rowCount === 0) await client.query(`CREATE ROLE ${name}`);
}

/** Một khoá, hai lớp: lớp gốc có hai buổi và một học viên, lớp sau có một buổi. */
async function seed(client, label) {
  const suffix = `063-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const course = await client.query(
    "INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Migration 063') RETURNING id",
    [`${suffix}-course`],
  );
  const version = await client.query(
    "INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'Migration 063') RETURNING id",
    [course.rows[0].id, suffix],
  );
  const lessons = [];
  for (const order of [1, 2]) {
    lessons.push((await client.query(
      "INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, $3) RETURNING id",
      [version.rows[0].id, order, `Bài ${order}`],
    )).rows[0].id);
  }
  const cohorts = [];
  for (const code of ["goc", "sau"]) {
    cohorts.push((await client.query(
      "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, 'Migration 063', CURRENT_DATE) RETURNING id",
      [course.rows[0].id, version.rows[0].id, `${suffix}-${code}`],
    )).rows[0].id);
  }
  const session = async (cohortId, lessonId, tag) => (await client.query(
    "INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, calendar_event_uid) VALUES ($1, $2, now() + interval '1 day', $3) RETURNING id",
    [cohortId, lessonId, `${suffix}-${tag}`],
  )).rows[0].id;
  const gocA = await session(cohorts[0], lessons[0], "a");
  const gocB = await session(cohorts[0], lessons[1], "b");
  const bu = await session(cohorts[1], lessons[0], "bu");
  const user = await client.query(
    "INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Học viên 063') RETURNING id",
    [`${suffix}@example.test`],
  );
  const enrollment = await client.query(
    "INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, 'active', now()) RETURNING id",
    [user.rows[0].id, cohorts[0]],
  );
  return { enrollmentId: enrollment.rows[0].id, userId: user.rows[0].id, gocA, gocB, bu };
}

const INSERT_SQL = `
  INSERT INTO lop_hoc.hoc_bu (enrollment_id, buoi_goc_id, buoi_bu_id, trang_thai, xep_by, huy_by, huy_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`;

function insertHocBu(client, s, overrides = {}) {
  const { goc = s.gocA, bu = s.bu, trangThai = "da_xep", huyBy = null, huyAt = null, enrollmentId = s.enrollmentId } = overrides;
  return client.query(INSERT_SQL, [enrollmentId, goc, bu, trangThai, s.userId, huyBy, huyAt]);
}

async function expectRejected(client, name, run, code) {
  await client.query(`SAVEPOINT ${name}`);
  await assert.rejects(run(), (error) => error.code === code, `${name} phải bị DB từ chối với ${code}`);
  await client.query(`ROLLBACK TO SAVEPOINT ${name}`);
}

test("migration 063: áp lại được và không thay đổi dữ liệu đã có", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    await client.query(MIGRATION_BODY);
    const s = await seed(client, "idem");
    const { rows } = await insertHocBu(client, s);
    await client.query(MIGRATION_BODY);
    const after = await client.query("SELECT id, trang_thai FROM lop_hoc.hoc_bu WHERE enrollment_id = $1", [s.enrollmentId]);
    assert.deepEqual(after.rows, [{ id: rows[0].id, trang_thai: "da_xep" }]);
    await client.query("ROLLBACK");
  });
});

test("migration 063: CHECK từ chối hai buổi trùng nhau, trạng thái lạ và cột huỷ không khớp trạng thái", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    await client.query(MIGRATION_BODY);
    const s = await seed(client, "check");
    await expectRejected(client, "cung_buoi", () => insertHocBu(client, s, { bu: s.gocA }), "23514");
    await expectRejected(client, "trang_thai_la", () => insertHocBu(client, s, { trangThai: "xong" }), "23514");
    await expectRejected(client, "da_xep_co_huy_by", () => insertHocBu(client, s, { huyBy: s.userId, huyAt: new Date() }), "23514");
    await expectRejected(client, "da_huy_thieu_huy", () => insertHocBu(client, s, { trangThai: "da_huy" }), "23514");
    await expectRejected(client, "da_huy_thieu_huy_at", () => insertHocBu(client, s, { trangThai: "da_huy", huyBy: s.userId }), "23514");
    const huy = await insertHocBu(client, s, { trangThai: "da_huy", huyBy: s.userId, huyAt: new Date() });
    assert.equal(huy.rowCount, 1);
    await client.query("ROLLBACK");
  });
});

test("migration 063: khoá ngoại chặn ghi danh/buổi không tồn tại", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    await client.query(MIGRATION_BODY);
    const s = await seed(client, "fk");
    await expectRejected(client, "ghi_danh_la", () => insertHocBu(client, s, { enrollmentId: "999999999" }), "23503");
    await expectRejected(client, "buoi_goc_la", () => insertHocBu(client, s, { goc: "999999999" }), "23503");
    await expectRejected(client, "buoi_bu_la", () => insertHocBu(client, s, { bu: "999999999" }), "23503");
    await client.query("ROLLBACK");
  });
});

test("migration 063: chỉ một dòng da_xep cho mỗi (ghi danh, buổi vắng); huỷ rồi xếp lại được và lịch sử da_huy giữ nguyên", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    await client.query(MIGRATION_BODY);
    const s = await seed(client, "uniq");
    const first = await insertHocBu(client, s);
    await expectRejected(client, "xep_hai_lan", () => insertHocBu(client, s), "23505");
    const other = await insertHocBu(client, s, { goc: s.gocB });
    assert.equal(other.rowCount, 1);

    await client.query(
      "UPDATE lop_hoc.hoc_bu SET trang_thai = 'da_huy', huy_by = $2, huy_at = now() WHERE id = $1",
      [first.rows[0].id, s.userId],
    );
    const again = await insertHocBu(client, s);
    assert.equal(again.rowCount, 1);
    await client.query(
      "UPDATE lop_hoc.hoc_bu SET trang_thai = 'da_huy', huy_by = $2, huy_at = now() WHERE id = $1",
      [again.rows[0].id, s.userId],
    );
    const history = await client.query(
      "SELECT count(*)::int AS n FROM lop_hoc.hoc_bu WHERE enrollment_id = $1 AND buoi_goc_id = $2 AND trang_thai = 'da_huy'",
      [s.enrollmentId, s.gocA],
    );
    assert.equal(history.rows[0].n, 2);
    await client.query("ROLLBACK");
  });
});

test("migration 063: api SELECT/INSERT/UPDATE không DELETE/TRUNCATE; worker chỉ SELECT; zalo-bot chỉ ba cột", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    await ensureRole(client, "hnca_api_user");
    await ensureRole(client, "hnca_worker_user");
    await ensureRole(client, "hnca_zalobot_user");
    await client.query(MIGRATION_BODY);
    const s = await seed(client, "grant");
    const seeded = await insertHocBu(client, s, { goc: s.gocB });

    await client.query("SET LOCAL ROLE hnca_api_user");
    const inserted = await insertHocBu(client, s);
    assert.equal(inserted.rowCount, 1);
    const read = await client.query("SELECT id FROM lop_hoc.hoc_bu WHERE id = $1", [seeded.rows[0].id]);
    assert.equal(read.rowCount, 1);
    const updated = await client.query(
      "UPDATE lop_hoc.hoc_bu SET trang_thai = 'da_huy', huy_by = $2, huy_at = now() WHERE id = $1",
      [inserted.rows[0].id, s.userId],
    );
    assert.equal(updated.rowCount, 1);
    await expectRejected(client, "api_delete", () => client.query("DELETE FROM lop_hoc.hoc_bu"), "42501");
    await expectRejected(client, "api_truncate", () => client.query("TRUNCATE lop_hoc.hoc_bu"), "42501");
    await client.query("RESET ROLE");

    await client.query("SET LOCAL ROLE hnca_worker_user");
    assert.equal((await client.query("SELECT id, trang_thai FROM lop_hoc.hoc_bu WHERE id = $1", [seeded.rows[0].id])).rowCount, 1);
    await expectRejected(client, "worker_insert", () => insertHocBu(client, s, { goc: s.gocA, bu: s.bu }), "42501");
    await expectRejected(client, "worker_update", () => client.query("UPDATE lop_hoc.hoc_bu SET trang_thai = 'da_xep'"), "42501");
    await expectRejected(client, "worker_delete", () => client.query("DELETE FROM lop_hoc.hoc_bu"), "42501");
    await client.query("RESET ROLE");

    await client.query("SET LOCAL ROLE hnca_zalobot_user");
    assert.equal(
      (await client.query("SELECT enrollment_id, buoi_bu_id, trang_thai FROM lop_hoc.hoc_bu WHERE enrollment_id = $1", [s.enrollmentId])).rowCount,
      2,
    );
    await expectRejected(client, "zalobot_cot_khac", () => client.query("SELECT xep_by FROM lop_hoc.hoc_bu"), "42501");
    await expectRejected(client, "zalobot_ghi", () => client.query("UPDATE lop_hoc.hoc_bu SET trang_thai = 'da_xep'"), "42501");
    await client.query("RESET ROLE");
    await client.query("ROLLBACK");
  });
});

test("migration 063: trạng thái THẬT của DB (không transaction) — api không DELETE/TRUNCATE, worker chỉ SELECT dù đã GRANT rộng", async () => {
  await withClient(async (client) => {
    const roles = await client.query("SELECT rolname FROM pg_roles WHERE rolname = ANY($1::text[])", [["hnca_api_user", "hnca_worker_user"]]);
    const present = new Set(roles.rows.map((row) => row.rolname));
    const can = async (role, privilege) =>
      (await client.query("SELECT has_table_privilege($1, 'lop_hoc.hoc_bu', $2) AS ok", [role, privilege])).rows[0].ok;
    if (present.has("hnca_api_user")) {
      assert.deepEqual(
        [await can("hnca_api_user", "SELECT"), await can("hnca_api_user", "INSERT"), await can("hnca_api_user", "UPDATE")],
        [true, true, true],
      );
      assert.deepEqual(
        [await can("hnca_api_user", "DELETE"), await can("hnca_api_user", "TRUNCATE")],
        [false, false],
        "hnca_api_user không được DELETE/TRUNCATE hoc_bu",
      );
    }
    const publicTable = [];
    for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"]) {
      if ((await client.query("SELECT has_table_privilege('public', 'lop_hoc.hoc_bu', $1) AS ok", [privilege])).rows[0].ok) publicTable.push(privilege);
    }
    assert.deepEqual(publicTable, [], "PUBLIC không có quyền nào trên hoc_bu");
    const publicSeq = [];
    for (const privilege of ["USAGE", "SELECT", "UPDATE"]) {
      if ((await client.query("SELECT has_sequence_privilege('public', 'lop_hoc.hoc_bu_id_seq', $1) AS ok", [privilege])).rows[0].ok) publicSeq.push(privilege);
    }
    assert.deepEqual(publicSeq, [], "PUBLIC không có quyền nào trên hoc_bu_id_seq");
    const canSeq = async (role, privilege) =>
      (await client.query("SELECT has_sequence_privilege($1, 'lop_hoc.hoc_bu_id_seq', $2) AS ok", [role, privilege])).rows[0].ok;
    if (present.has("hnca_api_user")) {
      assert.deepEqual(
        [await canSeq("hnca_api_user", "USAGE"), await canSeq("hnca_api_user", "SELECT"), await canSeq("hnca_api_user", "UPDATE")],
        [true, true, false],
        "hnca_api_user chỉ USAGE, SELECT trên hoc_bu_id_seq (không UPDATE/setval)",
      );
    }
    for (const role of ["hnca_worker_user", "hnca_zalobot_user"]) {
      if (!(await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role])).rowCount) continue;
      const extra = [];
      for (const privilege of ["USAGE", "SELECT", "UPDATE"]) {
        if (await canSeq(role, privilege)) extra.push(privilege);
      }
      assert.deepEqual(extra, [], `${role} không có quyền nào trên hoc_bu_id_seq; thiếu bước re-apply 063 sau GRANT ALL ON ALL SEQUENCES?`);
    }
    if (present.has("hnca_worker_user")) {
      assert.equal(await can("hnca_worker_user", "SELECT"), true);
      const extra = [];
      for (const privilege of ["INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"]) {
        if (await can("hnca_worker_user", privilege)) extra.push(privilege);
      }
      assert.deepEqual(extra, [], "hnca_worker_user chỉ được SELECT hoc_bu; thiếu bước re-apply 063 sau GRANT rộng?");
    }
  });
});
