import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-assistant-turns-025.test.mjs requires DATABASE_URL for the migrated test database.");
assertNotProductionDatabase(DATABASE_URL, "db-assistant-turns-025.test.mjs");

const MIGRATION_SQL = readFileSync(new URL("../../db/migrations/025_assistant_turns.sql", import.meta.url), "utf8");
const MIGRATION_028_SQL = readFileSync(new URL("../../db/migrations/028_assistant_group_asker_streams.sql", import.meta.url), "utf8");
// Migration cũ chạy lại ở đây bỏ CHECK và hàm quét của 035; chạy lại 035 sau mỗi test để DB test về schema mới nhất.
const MIGRATION_035_SQL = readFileSync(new URL("../../db/migrations/035_assistant_turns_giang_vien.sql", import.meta.url), "utf8");
const PURGE = "he_thong.xoa_lich_su_tro_ly_qua_han()";

async function withClient(fn) {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  try {
    await client.query(MIGRATION_028_SQL);
    return await fn(client);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await client.query("RESET ROLE").catch(() => undefined);
    try {
      await client.query(MIGRATION_035_SQL);
    } finally {
      await releaseGrantLock(client);
      await client.end();
    }
  }
}

const SEQUENCE = "he_thong.assistant_turns_id_seq";
const WORKER_GRANTS_SQL = readFileSync(new URL("../../db/grants/hnca_worker_user.sql", import.meta.url), "utf8");

/** Chạy `fn` với role `hnca_zalobot_user` tồn tại (CI không tạo nó); chỉ tạo và dọn khi vắng. */
async function withZalobotRole(client, fn) {
  const { rows } = await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user'");
  const created = rows.length === 0;
  if (created) await client.query("CREATE ROLE hnca_zalobot_user");
  try {
    return await fn();
  } finally {
    await client.query("RESET ROLE");
    if (created) {
      await client.query("DROP OWNED BY hnca_zalobot_user");
      await client.query("DROP ROLE hnca_zalobot_user");
    }
  }
}

async function tablePrivilege(client, role, privilege) {
  const { rows } = await client.query("SELECT has_table_privilege($1, 'he_thong.assistant_turns', $2) AS ok", [role, privilege]);
  return rows[0].ok;
}

async function sequencePrivilege(client, role, privilege) {
  const { rows } = await client.query("SELECT has_sequence_privilege($1, $2, $3) AS ok", [role, SEQUENCE, privilege]);
  return rows[0].ok;
}

async function expectCode(promise, code) {
  await assert.rejects(promise, (error) => error?.code === code);
}

async function createUser(client) {
  const { rows } = await client.query(
    "INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Assistant 025') RETURNING id",
    [`assistant-025-${randomUUID()}@example.test`],
  );
  return rows[0].id;
}

async function createCohort(client) {
  const prefix = `assistant-025-${randomUUID()}`;
  const { rows: courses } = await client.query(
    "INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Assistant 025') RETURNING id",
    [`${prefix}-course`],
  );
  const courseId = courses[0].id;
  const { rows: versions } = await client.query(
    "INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, 'v1', 'Assistant 025') RETURNING id",
    [courseId],
  );
  const { rows: cohorts } = await client.query(
    `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date)
     VALUES ($1, $2, $3, 'Assistant 025', CURRENT_DATE) RETURNING id`,
    [courseId, versions[0].id, `${prefix}-cohort`],
  );
  return { courseId, curriculumVersionId: versions[0].id, cohortId: cohorts[0].id };
}

async function removeCohort(client, fixture) {
  await client.query("DELETE FROM lop_hoc.cohorts WHERE id = $1", [fixture.cohortId]);
  await client.query("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [fixture.curriculumVersionId]);
  await client.query("DELETE FROM lop_hoc.courses WHERE id = $1", [fixture.courseId]);
}

async function insertRieng(client, { userId, phienId = randomUUID(), vai = "hoc_vien", kenh = "web", agoMonths = 0 }) {
  await client.query(
    `INSERT INTO he_thong.assistant_turns (user_id, pham_vi, phien_id, vai, kenh, noi_dung, created_at)
     VALUES ($1, 'rieng', $2, $3, $4, 'noi dung', now() - make_interval(months => $5))`,
    [userId, phienId, vai, kenh, agoMonths],
  );
}

async function insertNhom(client, { cohortId, nguoiHoiId, agoMonths = 0 }) {
  await client.query(
    `INSERT INTO he_thong.assistant_turns (pham_vi, cohort_id, nguoi_hoi_id, phien_id, vai, kenh, noi_dung, created_at)
     VALUES ('nhom', $1, $2, $3, 'be_thong', 'zalo_group', 'noi dung', now() - make_interval(months => $4))`,
    [cohortId, nguoiHoiId, randomUUID(), agoMonths],
  );
}

async function countRieng(client, userId) {
  const { rows } = await client.query(
    "SELECT count(*)::int AS n FROM he_thong.assistant_turns WHERE pham_vi = 'rieng' AND user_id = $1",
    [userId],
  );
  return rows[0].n;
}

async function countNhom(client, cohortId) {
  const { rows } = await client.query(
    "SELECT count(*)::int AS n FROM he_thong.assistant_turns WHERE pham_vi = 'nhom' AND cohort_id = $1",
    [cohortId],
  );
  return rows[0].n;
}

test("migration 025: CHECK rejects every state the DDL forbids and accepts the valid ones", async () => {
  await withClient(async (client) => {
    const userId = await createUser(client);
    const cohort = await createCohort(client);
    const insert = (pham_vi, user_id, cohort_id, nguoi_hoi_id, vai, kenh, noi_dung) =>
      client.query(
        `INSERT INTO he_thong.assistant_turns (pham_vi, user_id, cohort_id, nguoi_hoi_id, phien_id, vai, kenh, noi_dung)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [pham_vi, user_id, cohort_id, nguoi_hoi_id, randomUUID(), vai, kenh, noi_dung],
      );
    try {
      await insert("rieng", userId, null, null, "hoc_vien", "web", "ok");
      await insert("rieng", userId, null, null, "be_thong", "zalo", "x".repeat(8000));
      await insert("nhom", userId, cohort.cohortId, userId, "hoc_vien", "zalo_group", "ok");
      await insert("nhom", null, cohort.cohortId, userId, "be_thong", "zalo_group", "ok");

      await expectCode(insert("rieng", null, null, null, "hoc_vien", "web", "ok"), "23514");
      await expectCode(insert("rieng", userId, cohort.cohortId, null, "hoc_vien", "web", "ok"), "23514");
      await expectCode(insert("rieng", userId, null, userId, "hoc_vien", "web", "ok"), "23514");
      await expectCode(insert("nhom", userId, null, userId, "hoc_vien", "zalo_group", "ok"), "23514");
      await expectCode(insert("nhom", userId, cohort.cohortId, null, "hoc_vien", "zalo_group", "ok"), "23514");
      await expectCode(insert("chung", userId, null, null, "hoc_vien", "web", "ok"), "23514");
      await expectCode(insert("rieng", userId, null, null, "bot", "web", "ok"), "23514");
      await expectCode(insert("rieng", userId, null, null, "hoc_vien", "telegram", "ok"), "23514");
      await expectCode(insert("rieng", userId, null, null, "hoc_vien", "web", ""), "23514");
      await expectCode(insert("rieng", userId, null, null, "hoc_vien", "web", "x".repeat(8001)), "23514");
    } finally {
      await client.query("DELETE FROM he_thong.assistant_turns WHERE user_id = $1 OR cohort_id = $2", [
        userId,
        cohort.cohortId,
      ]);
      await removeCohort(client, cohort);
      await client.query("DELETE FROM he_thong.nguoi_dung WHERE id = $1", [userId]);
    }
  });
});

test("migration 025: hnca_api_user can SELECT/INSERT/DELETE a turn but not UPDATE it, even after a broad re-grant", async () => {
  await withClient(async (client) => {
    const userId = await createUser(client);
    // Over-grant và migration trong MỘT transaction (COMMIT nằm ở cuối migration): file db-least-privilege
    // chạy song song không bao giờ thấy trạng thái over-grant TRIGGER/REFERENCES của hnca_api_user.
    await client.query("BEGIN");
    await client.query("GRANT ALL ON he_thong.assistant_turns TO hnca_api_user");
    await client.query(`GRANT ALL ON SEQUENCE ${SEQUENCE} TO hnca_api_user`);
    await client.query(MIGRATION_SQL);
    await client.query(MIGRATION_028_SQL);
    try {
      for (const privilege of ["UPDATE", "TRUNCATE", "REFERENCES", "TRIGGER"]) {
        assert.equal(await tablePrivilege(client, "hnca_api_user", privilege), false, `hnca_api_user must not hold ${privilege}`);
      }
      for (const privilege of ["USAGE", "SELECT", "UPDATE"]) {
        assert.equal(await sequencePrivilege(client, "hnca_api_user", privilege), false, `hnca_api_user must not hold ${privilege} on the sequence`);
      }
      await client.query("SET ROLE hnca_api_user");
      await insertRieng(client, { userId });
      assert.equal(await countRieng(client, userId), 1);
      await expectCode(
        client.query("UPDATE he_thong.assistant_turns SET noi_dung = 'sua' WHERE user_id = $1", [userId]),
        "42501",
      );
      await client.query("DELETE FROM he_thong.assistant_turns WHERE user_id = $1", [userId]);
      assert.equal(await countRieng(client, userId), 0);
    } finally {
      await client.query("RESET ROLE");
      await client.query("DELETE FROM he_thong.assistant_turns WHERE user_id = $1", [userId]);
      await client.query("DELETE FROM he_thong.nguoi_dung WHERE id = $1", [userId]);
    }
  });
});

test("migration 025: hnca_worker_user and hnca_zalobot_user hold nothing on the table or its sequence, even after a broad re-grant", async () => {
  await withClient(async (client) => {
    await withZalobotRole(client, async () => {
      const roles = ["hnca_worker_user", "hnca_zalobot_user"];
      for (const role of roles) {
        await client.query(`GRANT ALL ON he_thong.assistant_turns TO ${role}`);
        await client.query(`GRANT ALL ON SEQUENCE ${SEQUENCE} TO ${role}`);
      }
      await client.query(MIGRATION_SQL);
      await client.query(MIGRATION_028_SQL);
      // Privileges are read from the catalog: a SELECT as the role would also fail on schema USAGE
      // and prove nothing about the table.
      for (const role of roles) {
        for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"]) {
          assert.equal(await tablePrivilege(client, role, privilege), false, `${role} must not hold ${privilege} on the table`);
        }
        for (const privilege of ["USAGE", "SELECT", "UPDATE"]) {
          assert.equal(await sequencePrivilege(client, role, privilege), false, `${role} must not hold ${privilege} on the sequence`);
        }
      }
    });
  });
});

test("db/grants/hnca_worker_user.sql: chạy NGUYÊN file sau GRANT rộng vẫn không cho worker quyền nào trên bảng và sequence, và còn EXECUTE hàm quét", async () => {
  await withClient(async (client) => {
    await client.query("GRANT ALL ON he_thong.assistant_turns TO hnca_worker_user");
    await client.query(`GRANT ALL ON SEQUENCE ${SEQUENCE} TO hnca_worker_user`);
    await client.query(WORKER_GRANTS_SQL);
    for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"]) {
      assert.equal(await tablePrivilege(client, "hnca_worker_user", privilege), false, `worker must not hold ${privilege} on the table`);
    }
    for (const privilege of ["USAGE", "SELECT", "UPDATE"]) {
      assert.equal(await sequencePrivilege(client, "hnca_worker_user", privilege), false, `worker must not hold ${privilege} on the sequence`);
    }
    const { rows } = await client.query(
      "SELECT has_function_privilege('hnca_worker_user', 'he_thong.xoa_lich_su_tro_ly_qua_han()', 'EXECUTE') AS ok",
    );
    assert.equal(rows[0].ok, true);
  });
});

test("migration 025: only the worker can execute the purge function; api, zalobot and PUBLIC cannot", async () => {
  await withClient(async (client) => {
    await withZalobotRole(client, async () => {
      // Áp lại khi role zalobot đã tồn tại để các nhánh của nó chạy thật.
      await client.query(MIGRATION_SQL);
      await client.query(MIGRATION_028_SQL);
      const { rows } = await client.query(
        `SELECT has_function_privilege('hnca_worker_user', 'he_thong.xoa_lich_su_tro_ly_qua_han()', 'EXECUTE') AS worker,
                has_function_privilege('hnca_api_user', 'he_thong.xoa_lich_su_tro_ly_qua_han()', 'EXECUTE') AS api,
                has_function_privilege('hnca_zalobot_user', 'he_thong.xoa_lich_su_tro_ly_qua_han()', 'EXECUTE') AS zalobot`,
      );
      assert.deepEqual(rows[0], { worker: true, api: false, zalobot: false });
      await client.query("SET ROLE hnca_api_user");
      await expectCode(client.query(`SELECT ${PURGE}`), "42501");
    });
  });
});

test("migration 025: the purge deletes a stream only when its LAST turn is older than 12 months", async () => {
  await withClient(async (client) => {
    const stale = await createUser(client);
    const mixed = await createUser(client);
    const fresh = await createUser(client);
    const groupStaleAsker = await createUser(client);
    const groupFreshAsker = await createUser(client);
    const cohortStale = await createCohort(client);
    const cohortFresh = await createCohort(client);
    try {
      await insertRieng(client, { userId: stale, agoMonths: 13 });
      await insertRieng(client, { userId: stale, agoMonths: 14, vai: "be_thong" });
      // A stream with old turns and one recent turn is still alive: the whole stream stays.
      await insertRieng(client, { userId: mixed, agoMonths: 20 });
      await insertRieng(client, { userId: mixed, agoMonths: 1 });
      await insertRieng(client, { userId: fresh, agoMonths: 11 });
      await insertNhom(client, { cohortId: cohortStale.cohortId, nguoiHoiId: groupStaleAsker, agoMonths: 13 });
      await insertNhom(client, { cohortId: cohortFresh.cohortId, nguoiHoiId: groupFreshAsker, agoMonths: 2 });

      await client.query("SET ROLE hnca_worker_user");
      const { rows } = await client.query(`SELECT ${PURGE} AS n`);
      await client.query("RESET ROLE");

      assert.ok(Number(rows[0].n) >= 2, "purge must report at least the two stale streams it removed");
      assert.equal(await countRieng(client, stale), 0);
      assert.equal(await countRieng(client, mixed), 2);
      assert.equal(await countRieng(client, fresh), 1);
      assert.equal(await countNhom(client, cohortStale.cohortId), 0);
      assert.equal(await countNhom(client, cohortFresh.cohortId), 1);
    } finally {
      await client.query("RESET ROLE");
      await client.query("DELETE FROM he_thong.assistant_turns WHERE user_id = ANY($1) OR nguoi_hoi_id = ANY($1) OR cohort_id = ANY($2)", [
        [stale, mixed, fresh, groupStaleAsker, groupFreshAsker],
        [cohortStale.cohortId, cohortFresh.cohortId],
      ]);
      await removeCohort(client, cohortStale);
      await removeCohort(client, cohortFresh);
      await client.query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1)", [[stale, mixed, fresh, groupStaleAsker, groupFreshAsker]]);
    }
  });
});

test("migration 028: purge removes only the stale asker stream when another asker in the same group is active", async () => {
  await withClient(async (client) => {
    const staleAsker = await createUser(client);
    const activeAsker = await createUser(client);
    const cohort = await createCohort(client);
    try {
      await insertNhom(client, { cohortId: cohort.cohortId, nguoiHoiId: staleAsker, agoMonths: 13 });
      await insertNhom(client, { cohortId: cohort.cohortId, nguoiHoiId: activeAsker, agoMonths: 13 });
      await insertNhom(client, { cohortId: cohort.cohortId, nguoiHoiId: activeAsker, agoMonths: 1 });

      await client.query("SET ROLE hnca_worker_user");
      await client.query(`SELECT ${PURGE}`);
      await client.query("RESET ROLE");

      const { rows } = await client.query(
        `SELECT nguoi_hoi_id::text, count(*)::int AS n
         FROM he_thong.assistant_turns
         WHERE pham_vi = 'nhom' AND cohort_id = $1
         GROUP BY nguoi_hoi_id
         ORDER BY nguoi_hoi_id`,
        [cohort.cohortId],
      );
      assert.deepEqual(rows, [{ nguoi_hoi_id: activeAsker, n: 2 }]);
    } finally {
      await client.query("RESET ROLE");
      await client.query("DELETE FROM he_thong.assistant_turns WHERE cohort_id = $1", [cohort.cohortId]);
      await removeCohort(client, cohort);
      await client.query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1)", [[staleAsker, activeAsker]]);
    }
  });
});

test("migration 025: deleting a user removes their private turns and group questions; deleting a cohort removes its group turns", async () => {
  await withClient(async (client) => {
    const userId = await createUser(client);
    const other = await createUser(client);
    const cohort = await createCohort(client);
    try {
      await insertRieng(client, { userId });
      await client.query(
        `INSERT INTO he_thong.assistant_turns (user_id, nguoi_hoi_id, pham_vi, cohort_id, phien_id, vai, kenh, noi_dung)
         VALUES ($1, $1, 'nhom', $2, $3, 'hoc_vien', 'zalo_group', 'hoi trong nhom')`,
        [userId, cohort.cohortId, randomUUID()],
      );
      await client.query(
        `INSERT INTO he_thong.assistant_turns (user_id, nguoi_hoi_id, pham_vi, cohort_id, phien_id, vai, kenh, noi_dung)
         VALUES ($1, $1, 'nhom', $2, $3, 'hoc_vien', 'zalo_group', 'nguoi khac hoi')`,
        [other, cohort.cohortId, randomUUID()],
      );
      await client.query("DELETE FROM he_thong.nguoi_dung WHERE id = $1", [userId]);
      assert.equal(await countRieng(client, userId), 0);
      assert.equal(await countNhom(client, cohort.cohortId), 1, "only the deleted user's group question goes");

      await client.query("DELETE FROM lop_hoc.cohorts WHERE id = $1", [cohort.cohortId]);
      assert.equal(await countNhom(client, cohort.cohortId), 0);
    } finally {
      await client.query("DELETE FROM he_thong.assistant_turns WHERE user_id = ANY($1) OR nguoi_hoi_id = ANY($1)", [[userId, other]]);
      await client.query("DELETE FROM lop_hoc.cohorts WHERE id = $1", [cohort.cohortId]);
      await client.query("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [cohort.curriculumVersionId]);
      await client.query("DELETE FROM lop_hoc.courses WHERE id = $1", [cohort.courseId]);
      await client.query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1)", [[userId, other]]);
    }
  });
});
