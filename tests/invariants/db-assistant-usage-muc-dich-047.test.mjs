// L3 — migration 047: `he_thong.assistant_usage.muc_dich` (`.ai/DC-ai-ho-tro-kiem-bai.md` §7).
// Cột NOT NULL DEFAULT 'hoi_dap', CHECK chỉ nhận 'hoi_dap' | 'doc_bai'; dòng có sẵn nhận 'hoi_dap';
// câu INSERT không ghi cột (đường ghi của Bé Thông trước 047) vẫn chạy; quyền của hnca_api_user không đổi.
// Khoá: CHECK thêm NOT VALID rồi VALIDATE ở transaction riêng, mỗi transaction có lock_timeout; chạy
// lại không drop/add constraint.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-assistant-usage-muc-dich-047.test.mjs cần DATABASE_URL của DB test đã chạy migration.");
assertNotProductionDatabase(DATABASE_URL, "db-assistant-usage-muc-dich-047.test.mjs");

const MIGRATION_SQL = readFileSync(new URL("../../db/migrations/047_assistant_usage_muc_dich.sql", import.meta.url), "utf8");
const USAGE_REPOSITORY_SRC = readFileSync(
  new URL("../../apps/api/src/modules/assistant/assistant-usage.repository.ts", import.meta.url),
  "utf8",
);
// Thân migration không kèm BEGIN/COMMIT nào của file (file có hai transaction), để chạy được bên
// trong transaction của test mà không commit nó giữa chừng.
const MIGRATION_BODY = MIGRATION_SQL.replace(/^\s*BEGIN;\s*$/gm, "").replace(/^\s*COMMIT;\s*$/gm, "");
const CONSTRAINT_ROW = `SELECT oid, convalidated FROM pg_constraint
  WHERE conrelid = 'he_thong.assistant_usage'::regclass AND conname = 'chk_assistant_usage_muc_dich'`;

async function withClient(fn) {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  try {
    return await fn(client);
  } finally {
    await client.query("RESET ROLE").catch(() => undefined);
    await releaseGrantLock(client);
    await client.end();
  }
}

async function seedUser(client) {
  const { rows } = await client.query(
    "INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'L3 047') RETURNING id",
    [`l3-047-${Date.now()}-${Math.random().toString(36).slice(2)}@test.local`],
  );
  return rows[0].id;
}

/** Đúng dạng câu INSERT của đường ghi trước 047: không nhắc tới `muc_dich`. */
async function insertLegacy(client, userId) {
  const { rows } = await client.query(
    `INSERT INTO he_thong.assistant_usage
       (user_id, usage_day, steps, input_tokens, output_tokens, cost_usd_micros, outcome)
     VALUES ($1, DATE '2026-10-04', 0, 0, 0, 0, 'ok') RETURNING id, muc_dich`,
    [userId],
  );
  return rows[0];
}

async function insertWith(client, userId, mucDich) {
  const { rows } = await client.query(
    `INSERT INTO he_thong.assistant_usage
       (user_id, usage_day, steps, input_tokens, output_tokens, cost_usd_micros, outcome, muc_dich)
     VALUES ($1, DATE '2026-10-04', 0, 0, 0, 0, 'ok', $2) RETURNING muc_dich`,
    [userId, mucDich],
  );
  return rows[0];
}

test("migration 047: áp lại được; muc_dich TEXT NOT NULL DEFAULT 'hoi_dap'", async () => {
  await withClient(async (client) => {
    await client.query(MIGRATION_SQL);
    await client.query(MIGRATION_SQL);
    const { rows } = await client.query(
      `SELECT is_nullable, column_default, data_type FROM information_schema.columns
        WHERE table_schema = 'he_thong' AND table_name = 'assistant_usage' AND column_name = 'muc_dich'`,
    );
    assert.equal(rows.length, 1, "thiếu cột he_thong.assistant_usage.muc_dich");
    assert.deepEqual(rows[0], { is_nullable: "NO", column_default: "'hoi_dap'::text", data_type: "text" });
  });
});

test("migration 047: CHECK nhận hoi_dap/doc_bai, từ chối giá trị lạ và NULL", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    try {
      const userId = await seedUser(client);
      assert.equal((await insertWith(client, userId, "hoi_dap")).muc_dich, "hoi_dap");
      assert.equal((await insertWith(client, userId, "doc_bai")).muc_dich, "doc_bai");
      for (const mucDich of ["cham_bai", "DOC_BAI", ""]) {
        await client.query("SAVEPOINT muc_dich_la");
        await assert.rejects(insertWith(client, userId, mucDich), (err) => err.code === "23514", `muc_dich='${mucDich}' phải bị CHECK từ chối`);
        await client.query("ROLLBACK TO SAVEPOINT muc_dich_la");
      }
      await client.query("SAVEPOINT muc_dich_null");
      await assert.rejects(insertWith(client, userId, null), (err) => err.code === "23502", "muc_dich NULL phải bị NOT NULL từ chối");
      await client.query("ROLLBACK TO SAVEPOINT muc_dich_null");
    } finally {
      await client.query("ROLLBACK");
    }
  });
});

test("migration 047: dòng có sẵn trước migration nhận 'hoi_dap'", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    try {
      const userId = await seedUser(client);
      await client.query("ALTER TABLE he_thong.assistant_usage DROP COLUMN muc_dich");
      const { rows } = await client.query(
        `INSERT INTO he_thong.assistant_usage
           (user_id, usage_day, steps, input_tokens, output_tokens, cost_usd_micros, outcome)
         VALUES ($1, DATE '2026-10-04', 1, 10, 5, 70, 'ok') RETURNING id`,
        [userId],
      );
      await client.query(MIGRATION_BODY);
      const after = await client.query("SELECT muc_dich FROM he_thong.assistant_usage WHERE id = $1", [rows[0].id]);
      assert.equal(after.rows[0].muc_dich, "hoi_dap");
    } finally {
      await client.query("ROLLBACK");
    }
  });
});

test("migration 047: hnca_api_user ghi được cả hai dạng INSERT, quyền bảng không đổi", async () => {
  await withClient(async (client) => {
    await client.query(MIGRATION_SQL);
    const expected = { SELECT: true, INSERT: true, UPDATE: true, DELETE: false, TRUNCATE: false };
    for (const [privilege, allowed] of Object.entries(expected)) {
      const { rows } = await client.query(
        "SELECT has_table_privilege('hnca_api_user', 'he_thong.assistant_usage', $1) AS ok",
        [privilege],
      );
      assert.equal(rows[0].ok, allowed, `hnca_api_user ${privilege} on he_thong.assistant_usage`);
    }

    await client.query("BEGIN");
    try {
      const userId = await seedUser(client);
      await client.query("SET LOCAL ROLE hnca_api_user");
      assert.equal((await insertLegacy(client, userId)).muc_dich, "hoi_dap");
      assert.equal((await insertWith(client, userId, "doc_bai")).muc_dich, "doc_bai");
    } finally {
      await client.query("ROLLBACK");
    }
  });
});

test("ASSISTANT_USAGE_MUC_DICH của API trùng đúng tập giá trị trong CHECK của migration 047", async () => {
  const decl = USAGE_REPOSITORY_SRC.match(/export const ASSISTANT_USAGE_MUC_DICH = \[([^\]]*)\] as const;/);
  assert.ok(decl, "không tìm thấy khai báo ASSISTANT_USAGE_MUC_DICH trong assistant-usage.repository.ts");
  const apiValues = [...decl[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort();

  await withClient(async (client) => {
    await client.query(MIGRATION_SQL);
    const { rows } = await client.query(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conrelid = 'he_thong.assistant_usage'::regclass AND conname = 'chk_assistant_usage_muc_dich'`,
    );
    assert.equal(rows.length, 1, "thiếu constraint chk_assistant_usage_muc_dich");
    const dbValues = [...rows[0].def.matchAll(/'([^']+)'::text/g)].map((m) => m[1]).sort();
    assert.ok(dbValues.length > 0, `không đọc được tập giá trị từ: ${rows[0].def}`);
    assert.deepEqual(apiValues, dbValues);
  });
});

/** Các transaction của file: đoạn giữa mỗi cặp BEGIN; … COMMIT; (bỏ comment). */
function transactions(sql) {
  return [...sql.replace(/--.*$/gm, "").matchAll(/^\s*BEGIN;([\s\S]*?)^\s*COMMIT;/gm)].map((m) => m[1]);
}

test("migration 047: CHECK thêm NOT VALID ở transaction đầu, VALIDATE ở transaction riêng; mỗi transaction đặt lock_timeout trước ALTER", () => {
  const txs = transactions(MIGRATION_SQL);
  assert.equal(txs.length, 2, "cần đúng hai transaction: thêm metadata, rồi VALIDATE");
  const [add, validate] = txs;
  assert.match(add, /ADD CONSTRAINT chk_assistant_usage_muc_dich\s+CHECK \(muc_dich IN \('hoi_dap', 'doc_bai'\)\) NOT VALID;/);
  assert.doesNotMatch(add, /VALIDATE CONSTRAINT|DROP CONSTRAINT/);
  assert.match(validate, /VALIDATE CONSTRAINT chk_assistant_usage_muc_dich;/);
  assert.doesNotMatch(validate, /ADD |DROP /);
  for (const tx of txs) {
    const timeout = tx.search(/SET LOCAL lock_timeout = '5s';/);
    assert.ok(timeout >= 0, "transaction thiếu SET LOCAL lock_timeout");
    assert.ok(timeout < tx.search(/ALTER TABLE/), "lock_timeout phải đặt trước ALTER TABLE");
  }
});

test("migration 047: áp trên bảng chưa có constraint ⇒ constraint đã VALIDATE; chạy lại giữ nguyên constraint (không drop/add)", async () => {
  await withClient(async (client) => {
    // Dựng lại từ đầu để đo chính lần áp này (DB test đã có constraint từ lần áp trước).
    await client.query("ALTER TABLE he_thong.assistant_usage DROP CONSTRAINT IF EXISTS chk_assistant_usage_muc_dich");
    await client.query(MIGRATION_SQL);
    const before = (await client.query(CONSTRAINT_ROW)).rows;
    assert.equal(before.length, 1);
    assert.equal(before[0].convalidated, true);
    await client.query(MIGRATION_SQL);
    const after = (await client.query(CONSTRAINT_ROW)).rows;
    assert.deepEqual(after, before, "chạy lại phải giữ đúng constraint cũ (cùng oid), không dựng lại");
  });
});

test("migration 047: bảng đang bị giữ khoá ⇒ migration báo lock_not_available sau lock_timeout, không xếp hàng vô hạn", async () => {
  await withClient(async (client) => {
    const holder = new Client({ connectionString: DATABASE_URL });
    await holder.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("LOCK TABLE he_thong.assistant_usage IN ACCESS SHARE MODE");
      // Lưới an toàn của chính test: thiếu lock_timeout thì migration bị huỷ ở 20 s (57014) ⇒ test đỏ, không treo.
      await client.query("SET statement_timeout = '20s'");
      const startedAt = Date.now();
      await assert.rejects(client.query(MIGRATION_SQL), (err) => err.code === "55P03", "phải là lock_not_available (55P03)");
      const waited = Date.now() - startedAt;
      assert.ok(waited >= 4_000 && waited < 15_000, `chờ ${waited} ms — phải xấp xỉ lock_timeout 5 s`);
    } finally {
      await holder.query("ROLLBACK").catch(() => undefined);
      await holder.end();
      await client.query("ROLLBACK").catch(() => undefined);
      await client.query("RESET statement_timeout").catch(() => undefined);
    }
  });
});
