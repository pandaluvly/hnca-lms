// L3 — migration 041: `dang_ky.website_order_inbox` (`.ai/DR-website-paid-orders.md`).
// Áp lại được; `ma_don_hang` duy nhất; `trang_thai` chỉ nhận 3 giá trị; `ly_do_review` có khi và chỉ
// khi `needs_review`; `order_id` phải trỏ đơn có thật; `hnca_api_user` SELECT/INSERT/UPDATE, không DELETE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-website-order-inbox-041.test.mjs cần DATABASE_URL của DB test đã chạy migration.");
assertNotProductionDatabase(DATABASE_URL, "db-website-order-inbox-041.test.mjs");

const MIGRATION_SQL = readFileSync(new URL("../../db/migrations/041_website_order_inbox.sql", import.meta.url), "utf8");
const TABLE = "dang_ky.website_order_inbox";
const PRIVILEGES = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"];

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

async function privilegeMatrix(client, role) {
  const { rows } = await client.query(
    "SELECT privilege, has_table_privilege($1, $2, privilege) AS granted FROM unnest($3::text[]) AS privilege",
    [role, TABLE, PRIVILEGES],
  );
  return Object.fromEntries(rows.map((row) => [row.privilege, row.granted]));
}

/** Chạy câu lệnh trong savepoint, đòi đúng mã lỗi Postgres (và tên constraint nếu có). */
async function expectPgError(client, sql, params, code, constraint) {
  await client.query("SAVEPOINT expect_error");
  let error;
  try {
    await client.query(sql, params);
  } catch (err) {
    error = err;
  }
  await client.query("ROLLBACK TO SAVEPOINT expect_error");
  assert.ok(error, `phải bị từ chối: ${sql} ${JSON.stringify(params)}`);
  assert.equal(error.code, code, `sai mã lỗi cho ${JSON.stringify(params)}: ${error.message}`);
  if (constraint) assert.equal(error.constraint, constraint);
}

const INSERT_SQL = `INSERT INTO ${TABLE} (ma_don_hang, payload, payload_hash, trang_thai, ly_do_review, order_id)
  VALUES ($1, '{"ma_don_hang":"x"}'::jsonb, 'hash', $2, $3, $4)`;

test("migration 041: áp lại được; 9 cột đầu (của 041) đúng tên, kiểu và thứ tự", async () => {
  await withClient(async (client) => {
    await client.query(MIGRATION_SQL);
    await client.query(MIGRATION_SQL);
    const { rows } = await client.query(
      `SELECT column_name, data_type, is_nullable, is_identity FROM information_schema.columns
        WHERE table_schema = 'dang_ky' AND table_name = 'website_order_inbox' AND ordinal_position <= 9
        ORDER BY ordinal_position`,
    );
    assert.deepEqual(
      rows.map((r) => [r.column_name, r.data_type, r.is_nullable, r.is_identity]),
      [
        ["id", "bigint", "NO", "YES"],
        ["ma_don_hang", "text", "NO", "NO"],
        ["payload", "jsonb", "NO", "NO"],
        ["payload_hash", "text", "NO", "NO"],
        ["trang_thai", "text", "NO", "NO"],
        ["ly_do_review", "text", "YES", "NO"],
        ["order_id", "bigint", "YES", "NO"],
        ["received_at", "timestamp with time zone", "NO", "NO"],
        ["processed_at", "timestamp with time zone", "YES", "NO"],
      ],
    );
  });
});

test("migration 041: ràng buộc từ chối dữ liệu sai, nhận ba trạng thái hợp lệ", async () => {
  await withClient(async (client) => {
    await client.query(MIGRATION_SQL);
    const tag = `l3-041-${Date.now()}`;
    await client.query("BEGIN");
    try {
      const ok = await client.query(
        `${INSERT_SQL} RETURNING trang_thai, received_at IS NOT NULL AS has_received_at`,
        [`${tag}-received`, "received", null, null],
      );
      assert.deepEqual(ok.rows[0], { trang_thai: "received", has_received_at: true });
      await client.query(INSERT_SQL, [`${tag}-processed`, "processed", null, null]);
      await client.query(INSERT_SQL, [`${tag}-review`, "needs_review", "cohort_full", null]);

      const macDinh = await client.query(
        `INSERT INTO ${TABLE} (ma_don_hang, payload, payload_hash) VALUES ($1, '{}'::jsonb, 'h') RETURNING trang_thai`,
        [`${tag}-default`],
      );
      assert.equal(macDinh.rows[0].trang_thai, "received");

      await expectPgError(client, INSERT_SQL, [`${tag}-received`, "received", null, null], "23505", "website_order_inbox_ma_don_hang_key");
      await expectPgError(client, INSERT_SQL, [`${tag}-bad`, "paid", null, null], "23514", "website_order_inbox_trang_thai_check");
      await expectPgError(client, INSERT_SQL, [`${tag}-nr`, "needs_review", null, null], "23514", "website_order_inbox_ly_do_review_check");
      await expectPgError(client, INSERT_SQL, [`${tag}-pr`, "processed", "cohort_full", null], "23514", "website_order_inbox_ly_do_review_check");
      await expectPgError(client, INSERT_SQL, [`${tag}-rr`, "received", "cohort_full", null], "23514", "website_order_inbox_ly_do_review_check");
      await expectPgError(
        client,
        `UPDATE ${TABLE} SET trang_thai = 'needs_review' WHERE ma_don_hang = $1`,
        [`${tag}-received`],
        "23514",
        "website_order_inbox_ly_do_review_check",
      );
      await expectPgError(client, INSERT_SQL, [`${tag}-fk`, "processed", null, "-1"], "23503");
      const insertRaw = `INSERT INTO ${TABLE} (ma_don_hang, payload, payload_hash) VALUES ($1, $2::jsonb, $3)`;
      await expectPgError(client, insertRaw, [null, "{}", "h"], "23502");
      await expectPgError(client, insertRaw, [`${tag}-null-payload`, null, "h"], "23502");
      await expectPgError(client, insertRaw, [`${tag}-null-hash`, "{}", null], "23502");
    } finally {
      await client.query("ROLLBACK");
    }
  });
});

test("migration 041: áp lại sau over-grant thì hnca_api_user chỉ còn SELECT/INSERT/UPDATE, DELETE bị từ chối", async () => {
  await withClient(async (client) => {
    await client.query(MIGRATION_SQL);
    await client.query(`GRANT ALL ON ${TABLE} TO hnca_api_user`);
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
    assert.deepEqual(await privilegeMatrix(client, "public"), Object.fromEntries(PRIVILEGES.map((p) => [p, false])));

    await client.query("BEGIN");
    try {
      await client.query("SET LOCAL ROLE hnca_api_user");
      await expectPgError(client, `DELETE FROM ${TABLE} WHERE ma_don_hang = 'l3-041-none'`, [], "42501");
    } finally {
      await client.query("ROLLBACK");
    }
  });
});
