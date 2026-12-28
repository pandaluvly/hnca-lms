import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-assistant-turns-035.test.mjs requires DATABASE_URL for the migrated test database.");
assertNotProductionDatabase(DATABASE_URL, "db-assistant-turns-035.test.mjs");

const MIGRATION_035_SQL = readFileSync(new URL("../../db/migrations/035_assistant_turns_giang_vien.sql", import.meta.url), "utf8");
const PURGE = "he_thong.xoa_lich_su_tro_ly_qua_han()";

async function withClient(fn) {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  try {
    await client.query(MIGRATION_035_SQL);
    return await fn(client);
  } finally {
    await client.query("RESET ROLE").catch(() => undefined);
    await releaseGrantLock(client);
    await client.end();
  }
}

async function expectCode(promise, code) {
  await assert.rejects(promise, (error) => error?.code === code);
}

async function createUser(client) {
  const { rows } = await client.query(
    "INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Assistant 035') RETURNING id",
    [`assistant-035-${randomUUID()}@example.test`],
  );
  return rows[0].id;
}

async function insertTurn(client, { phamVi, userId, kenh, agoMonths = 0, vai = "hoc_vien" }) {
  await client.query(
    `INSERT INTO he_thong.assistant_turns (pham_vi, user_id, phien_id, vai, kenh, noi_dung, created_at)
     VALUES ($1, $2, $3, $4, $5, 'noi dung', now() - make_interval(months => $6))`,
    [phamVi, userId, randomUUID(), vai, kenh, agoMonths],
  );
}

async function count(client, phamVi, userId) {
  const { rows } = await client.query(
    "SELECT count(*)::int AS n FROM he_thong.assistant_turns WHERE pham_vi = $1 AND user_id = $2",
    [phamVi, userId],
  );
  return rows[0].n;
}

test("migration 035: giang_vien chỉ nhận luồng một-người kênh web_staff, không tệp; web_staff không vào luồng khác", async () => {
  await withClient(async (client) => {
    const user = await createUser(client);
    const insert = (sql, params) => client.query(sql, params);
    try {
      await insertTurn(client, { phamVi: "giang_vien", userId: user, kenh: "web_staff" });
      await insertTurn(client, { phamVi: "giang_vien", userId: user, kenh: "web_staff", vai: "be_thong" });

      await expectCode(insertTurn(client, { phamVi: "giang_vien", userId: user, kenh: "web" }), "23514");
      await expectCode(insertTurn(client, { phamVi: "rieng", userId: user, kenh: "web_staff" }), "23514");
      await expectCode(insertTurn(client, { phamVi: "giang_vien", userId: null, kenh: "web_staff" }), "23514");
      await expectCode(insert(
        `INSERT INTO he_thong.assistant_turns (pham_vi, user_id, nguoi_hoi_id, phien_id, vai, kenh, noi_dung)
         VALUES ('giang_vien', $1, $1, $2, 'hoc_vien', 'web_staff', 'x')`,
        [user, randomUUID()],
      ), "23514");
      await expectCode(insert(
        `INSERT INTO he_thong.assistant_turns (pham_vi, user_id, zalo_chat_id, phien_id, vai, kenh, noi_dung)
         VALUES ('giang_vien', $1, 'chat-035', $2, 'hoc_vien', 'web_staff', 'x')`,
        [user, randomUUID()],
      ), "23514");
      await expectCode(insert(
        `INSERT INTO he_thong.assistant_turns (pham_vi, user_id, phien_id, vai, kenh, noi_dung, tep_key, tep_mime, tep_ten)
         VALUES ('giang_vien', $1, $2, 'hoc_vien', 'web_staff', 'x', 'tro-ly/035', 'image/png', 'a.png')`,
        [user, randomUUID()],
      ), "23514");
      await expectCode(insertTurn(client, { phamVi: "giang_vien", userId: user, kenh: "khac" }), "23514");
      assert.equal(await count(client, "giang_vien", user), 2);
    } finally {
      await client.query("DELETE FROM he_thong.assistant_turns WHERE user_id = $1", [user]);
      await client.query("DELETE FROM he_thong.nguoi_dung WHERE id = $1", [user]);
    }
  });
});

test("migration 035: hàm quét xoá luồng giang_vien quá 12 tháng, tách khỏi luồng rieng của cùng người", async () => {
  await withClient(async (client) => {
    const staleStaff = await createUser(client);
    const freshStaff = await createUser(client);
    const mixed = await createUser(client);
    const users = [staleStaff, freshStaff, mixed];
    try {
      await insertTurn(client, { phamVi: "giang_vien", userId: staleStaff, kenh: "web_staff", agoMonths: 13 });
      await insertTurn(client, { phamVi: "giang_vien", userId: freshStaff, kenh: "web_staff", agoMonths: 20 });
      await insertTurn(client, { phamVi: "giang_vien", userId: freshStaff, kenh: "web_staff", agoMonths: 1 });
      // Cùng người: luồng rieng quá hạn, luồng giang_vien còn mới ⇒ chỉ rieng bị xoá; và ngược lại không ảnh hưởng.
      await insertTurn(client, { phamVi: "rieng", userId: mixed, kenh: "web", agoMonths: 13 });
      await insertTurn(client, { phamVi: "giang_vien", userId: mixed, kenh: "web_staff", agoMonths: 2 });

      await client.query("SET ROLE hnca_worker_user");
      const { rows } = await client.query(`SELECT ${PURGE} AS n`);
      await client.query("RESET ROLE");

      assert.ok(Number(rows[0].n) >= 2);
      assert.equal(await count(client, "giang_vien", staleStaff), 0);
      assert.equal(await count(client, "giang_vien", freshStaff), 2);
      assert.equal(await count(client, "rieng", mixed), 0);
      assert.equal(await count(client, "giang_vien", mixed), 1);
    } finally {
      await client.query("RESET ROLE");
      await client.query("DELETE FROM he_thong.assistant_turns WHERE user_id = ANY($1)", [users]);
      await client.query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1)", [users]);
    }
  });
});

test("migration 035: quyền giữ nguyên — api SELECT/INSERT/DELETE không UPDATE, chỉ worker EXECUTE hàm quét", async () => {
  await withClient(async (client) => {
    const { rows } = await client.query(
      `SELECT has_table_privilege('hnca_api_user', 'he_thong.assistant_turns', 'SELECT') AS api_select,
              has_table_privilege('hnca_api_user', 'he_thong.assistant_turns', 'INSERT') AS api_insert,
              has_table_privilege('hnca_api_user', 'he_thong.assistant_turns', 'DELETE') AS api_delete,
              has_table_privilege('hnca_api_user', 'he_thong.assistant_turns', 'UPDATE') AS api_update,
              has_table_privilege('hnca_worker_user', 'he_thong.assistant_turns', 'SELECT') AS worker_select,
              has_function_privilege('hnca_worker_user', '${PURGE}', 'EXECUTE') AS worker_exec,
              has_function_privilege('hnca_api_user', '${PURGE}', 'EXECUTE') AS api_exec`,
    );
    assert.deepEqual(rows[0], {
      api_select: true,
      api_insert: true,
      api_delete: true,
      api_update: false,
      worker_select: false,
      worker_exec: true,
      api_exec: false,
    });
  });
});

test("migration 035: chạy lại giữ đúng một bản mỗi CHECK", async () => {
  await withClient(async (client) => {
    await client.query(MIGRATION_035_SQL);
    const { rows } = await client.query(
      `SELECT conname FROM pg_constraint
       WHERE conrelid = 'he_thong.assistant_turns'::regclass
         AND conname IN ('assistant_turns_pham_vi_check', 'assistant_turns_kenh_check',
                         'assistant_turns_giang_vien_check', 'assistant_turns_giang_vien_kenh_check')
       ORDER BY conname`,
    );
    assert.deepEqual(rows.map((row) => row.conname), [
      "assistant_turns_giang_vien_check",
      "assistant_turns_giang_vien_kenh_check",
      "assistant_turns_kenh_check",
      "assistant_turns_pham_vi_check",
    ]);
  });
});
