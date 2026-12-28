// L3 — migration 045: xử lý đơn website `needs_review` (`.ai/DR-website-orders-needs-review.md`).
// Áp lại được; `resolved` ⇔ có người xử lý, thời điểm và ghi chú có chữ; `ly_do_review` có khi và chỉ
// khi `needs_review`/`resolved`; `ma_lop` sinh từ payload. `hnca_zalobot_user` chỉ đọc đúng các cột vòng
// báo cần (không `payload`), chỉ UPDATE `staff_notified_at`/`staff_alert_attempted_at`, không INSERT/DELETE; `hnca_api_user` giữ
// SELECT/INSERT/UPDATE, không DELETE.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-website-order-inbox-review-045.test.mjs cần DATABASE_URL của DB test đã chạy migration.");
assertNotProductionDatabase(DATABASE_URL, "db-website-order-inbox-review-045.test.mjs");

const MIGRATION_SQL = readFileSync(new URL("../../db/migrations/045_website_order_inbox_review.sql", import.meta.url), "utf8");
const TABLE = "dang_ky.website_order_inbox";
const PRIVILEGES = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"];
const INBOX_COLUMNS = [
  "id", "ma_don_hang", "payload", "payload_hash", "trang_thai", "ly_do_review", "order_id", "received_at",
  "processed_at", "ma_lop", "staff_notified_at", "resolved_at", "resolved_by", "ghi_chu_xu_ly",
  "staff_alert_attempted_at",
];
const ZALOBOT_SELECT_COLUMNS = [
  "id", "ma_don_hang", "ma_lop", "trang_thai", "ly_do_review", "staff_notified_at", "staff_alert_attempted_at",
];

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

/** CI không tạo `hnca_zalobot_user`; tạo tạm để quyền của 045 có role thật để cấp và kiểm. */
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

async function tablePrivileges(client, role, table) {
  const { rows } = await client.query(
    "SELECT privilege, has_table_privilege($1, $2, privilege) AS granted FROM unnest($3::text[]) AS privilege",
    [role, table, PRIVILEGES],
  );
  return Object.fromEntries(rows.map((row) => [row.privilege, row.granted]));
}

async function columnsWith(client, role, table, columns, privilege) {
  const { rows } = await client.query(
    "SELECT col FROM unnest($3::text[]) AS col WHERE has_column_privilege($1, $2, col, $4) ORDER BY col",
    [role, table, columns, privilege],
  );
  return rows.map((row) => row.col);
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

async function createUser(client) {
  const { rows } = await client.query(
    "INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'L3 045') RETURNING id",
    [`l3-045-${randomUUID()}@example.test`],
  );
  return rows[0].id;
}

const INSERT_SQL = `INSERT INTO ${TABLE}
  (ma_don_hang, payload, payload_hash, trang_thai, ly_do_review, resolved_at, resolved_by, ghi_chu_xu_ly)
  VALUES ($1, '{"ma_lop":"  K01  "}'::jsonb, 'hash', $2, $3, $4, $5, $6)`;

test("migration 045: áp lại được; cột mới đúng kiểu; ma_lop sinh từ payload và không ghi tay được", async () => {
  await withClient(async (client) => {
    await client.query(MIGRATION_SQL);
    await client.query(MIGRATION_SQL);
    const { rows } = await client.query(
      `SELECT column_name, data_type, is_nullable, is_generated FROM information_schema.columns
        WHERE table_schema = 'dang_ky' AND table_name = 'website_order_inbox' ORDER BY ordinal_position`,
    );
    assert.deepEqual(rows.map((r) => r.column_name), INBOX_COLUMNS);
    const byName = Object.fromEntries(rows.map((r) => [r.column_name, [r.data_type, r.is_nullable, r.is_generated]]));
    assert.deepEqual(byName.ma_lop, ["text", "YES", "ALWAYS"]);
    assert.deepEqual(byName.staff_notified_at, ["timestamp with time zone", "YES", "NEVER"]);
    assert.deepEqual(byName.resolved_at, ["timestamp with time zone", "YES", "NEVER"]);
    assert.deepEqual(byName.resolved_by, ["bigint", "YES", "NEVER"]);
    assert.deepEqual(byName.ghi_chu_xu_ly, ["text", "YES", "NEVER"]);
    assert.deepEqual(byName.staff_alert_attempted_at, ["timestamp with time zone", "YES", "NEVER"]);

    await client.query("BEGIN");
    try {
      const tag = `l3-045-${randomUUID()}`;
      const inserted = await client.query(`${INSERT_SQL} RETURNING ma_lop`, [tag, "received", null, null, null, null]);
      assert.equal(inserted.rows[0].ma_lop, "K01");
      const blank = await client.query(
        `INSERT INTO ${TABLE} (ma_don_hang, payload, payload_hash) VALUES ($1, '{"ma_lop":"  "}'::jsonb, 'h') RETURNING ma_lop`,
        [`${tag}-blank`],
      );
      assert.equal(blank.rows[0].ma_lop, null);
      await expectPgError(client, `UPDATE ${TABLE} SET ma_lop = 'X' WHERE ma_don_hang = $1`, [tag], "428C9");
    } finally {
      await client.query("ROLLBACK");
    }
  });
});

test("migration 045: resolved ⇔ người xử lý + thời điểm + ghi chú có chữ; lý do giữ cho needs_review và resolved", async () => {
  await withClient(async (client) => {
    await client.query(MIGRATION_SQL);
    await client.query("BEGIN");
    try {
      const resolver = await createUser(client);
      const tag = `l3-045-${randomUUID()}`;
      const now = new Date().toISOString();
      const note1000 = "x".repeat(1000);

      await client.query(INSERT_SQL, [`${tag}-ok`, "resolved", "cohort_full", now, resolver, "Đã hoàn tiền"]);
      await client.query(INSERT_SQL, [`${tag}-ok1000`, "resolved", "phone_taken", now, resolver, note1000]);
      await client.query(INSERT_SQL, [`${tag}-review`, "needs_review", "cohort_full", null, null, null]);
      await client.query(INSERT_SQL, [`${tag}-processed`, "processed", null, null, null, null]);

      const R = "website_order_inbox_resolved_check";
      await expectPgError(client, INSERT_SQL, [`${tag}-no-note`, "resolved", "cohort_full", now, resolver, null], "23514", R);
      await expectPgError(client, INSERT_SQL, [`${tag}-empty`, "resolved", "cohort_full", now, resolver, ""], "23514", R);
      await expectPgError(client, INSERT_SQL, [`${tag}-blank`, "resolved", "cohort_full", now, resolver, " \n\t "], "23514", R);
      await expectPgError(client, INSERT_SQL, [`${tag}-long`, "resolved", "cohort_full", now, resolver, `${note1000}x`], "23514", R);
      await expectPgError(client, INSERT_SQL, [`${tag}-no-by`, "resolved", "cohort_full", now, null, "ghi chú"], "23514", R);
      await expectPgError(client, INSERT_SQL, [`${tag}-no-at`, "resolved", "cohort_full", null, resolver, "ghi chú"], "23514", R);
      await expectPgError(client, INSERT_SQL, [`${tag}-nr-at`, "needs_review", "cohort_full", now, null, null], "23514", R);
      await expectPgError(client, INSERT_SQL, [`${tag}-nr-note`, "needs_review", "cohort_full", null, null, "ghi chú"], "23514", R);
      await expectPgError(client, INSERT_SQL, [`${tag}-pr-by`, "processed", null, null, resolver, null], "23514", R);
      await expectPgError(
        client,
        `UPDATE ${TABLE} SET trang_thai = 'resolved' WHERE ma_don_hang = $1`,
        [`${tag}-review`],
        "23514",
        R,
      );

      const L = "website_order_inbox_ly_do_review_check";
      await expectPgError(client, INSERT_SQL, [`${tag}-r-no-reason`, "resolved", null, now, resolver, "ghi chú"], "23514", L);
      await expectPgError(client, INSERT_SQL, [`${tag}-nr-no-reason`, "needs_review", null, null, null, null], "23514", L);
      await expectPgError(client, INSERT_SQL, [`${tag}-p-reason`, "processed", "cohort_full", null, null, null], "23514", L);

      await expectPgError(client, INSERT_SQL, [`${tag}-bad`, "cancelled", null, null, null, null], "23514", "website_order_inbox_trang_thai_check");
      await expectPgError(client, INSERT_SQL, [`${tag}-fk`, "resolved", "cohort_full", now, "-1", "ghi chú"], "23503");

      const closed = await client.query(
        `UPDATE ${TABLE} SET trang_thai = 'resolved', resolved_at = now(), resolved_by = $2, ghi_chu_xu_ly = 'Đã gọi khách'
          WHERE ma_don_hang = $1 RETURNING ly_do_review`,
        [`${tag}-review`, resolver],
      );
      assert.equal(closed.rows[0].ly_do_review, "cohort_full");
    } finally {
      await client.query("ROLLBACK");
    }
  });
});

test("migration 045: sau over-grant, hnca_zalobot_user chỉ đọc cột vòng báo, chỉ ghi staff_notified_at và staff_alert_attempted_at", async () => {
  await withClient(async (client) => {
    await withZalobotRole(client, async () => {
      await client.query(MIGRATION_SQL);
      await client.query(`GRANT ALL ON ${TABLE}, he_thong.zalo_staff_groups TO hnca_zalobot_user`);
      await client.query(MIGRATION_SQL);

      const none = Object.fromEntries(PRIVILEGES.map((p) => [p, false]));
      assert.deepEqual(await tablePrivileges(client, "hnca_zalobot_user", TABLE), none);
      assert.deepEqual(await tablePrivileges(client, "hnca_zalobot_user", "he_thong.zalo_staff_groups"), none);
      assert.deepEqual(await columnsWith(client, "hnca_zalobot_user", TABLE, INBOX_COLUMNS, "SELECT"), [...ZALOBOT_SELECT_COLUMNS].sort());
      assert.deepEqual(
        await columnsWith(client, "hnca_zalobot_user", TABLE, INBOX_COLUMNS, "UPDATE"),
        ["staff_alert_attempted_at", "staff_notified_at"],
      );
      assert.deepEqual(await columnsWith(client, "hnca_zalobot_user", TABLE, INBOX_COLUMNS, "INSERT"), []);
      assert.deepEqual(await columnsWith(client, "hnca_zalobot_user", TABLE, INBOX_COLUMNS, "REFERENCES"), []);
      const staffColumns = ["id", "zalo_chat_id", "created_at", "created_by", "removed_at", "removed_by"];
      assert.deepEqual(await columnsWith(client, "hnca_zalobot_user", "he_thong.zalo_staff_groups", staffColumns, "SELECT"), ["removed_at", "zalo_chat_id"]);
      for (const privilege of ["INSERT", "UPDATE", "REFERENCES"]) {
        assert.deepEqual(await columnsWith(client, "hnca_zalobot_user", "he_thong.zalo_staff_groups", staffColumns, privilege), []);
      }

      const tag = `l3-045-${randomUUID()}`;
      const creator = await createUser(client);
      await client.query("BEGIN");
      try {
        const { rows } = await client.query(
          `INSERT INTO ${TABLE} (ma_don_hang, payload, payload_hash, trang_thai, ly_do_review)
           VALUES ($1, '{"ma_lop":"K01","ho_ten":"Nguyễn Văn A"}'::jsonb, 'h', 'needs_review', 'cohort_full') RETURNING id`,
          [tag],
        );
        const id = rows[0].id;
        await client.query(
          "INSERT INTO he_thong.zalo_staff_groups (zalo_chat_id, created_by) VALUES ($1, $2)",
          [`${tag}-group`, creator],
        );

        await client.query("SET LOCAL ROLE hnca_zalobot_user");
        const claimed = await client.query(
          `SELECT id, ma_don_hang, ma_lop, ly_do_review FROM ${TABLE}
            WHERE trang_thai = 'needs_review' AND staff_notified_at IS NULL AND id = $1
            ORDER BY staff_alert_attempted_at NULLS FIRST, id FOR UPDATE SKIP LOCKED`,
          [id],
        );
        assert.deepEqual(claimed.rows.map((r) => [r.ma_don_hang, r.ma_lop, r.ly_do_review]), [[tag, "K01", "cohort_full"]]);
        const groups = await client.query(
          "SELECT zalo_chat_id FROM he_thong.zalo_staff_groups WHERE removed_at IS NULL AND zalo_chat_id = $1",
          [`${tag}-group`],
        );
        assert.equal(groups.rowCount, 1);
        const attempted = await client.query(`UPDATE ${TABLE} SET staff_alert_attempted_at = now() WHERE id = $1`, [id]);
        assert.equal(attempted.rowCount, 1);
        const marked = await client.query(`UPDATE ${TABLE} SET staff_notified_at = now() WHERE id = $1`, [id]);
        assert.equal(marked.rowCount, 1);

        await expectPgError(client, `SELECT payload FROM ${TABLE} WHERE id = $1`, [id], "42501");
        await expectPgError(client, `SELECT * FROM ${TABLE} WHERE id = $1`, [id], "42501");
        await expectPgError(client, `SELECT resolved_by FROM ${TABLE} WHERE id = $1`, [id], "42501");
        await expectPgError(client, `UPDATE ${TABLE} SET trang_thai = 'processed', ly_do_review = NULL WHERE id = $1`, [id], "42501");
        await expectPgError(client, `UPDATE ${TABLE} SET ly_do_review = 'cohort_full' WHERE id = $1`, [id], "42501");
        await expectPgError(client, `DELETE FROM ${TABLE} WHERE id = $1`, [id], "42501");
        await expectPgError(
          client,
          `INSERT INTO ${TABLE} (ma_don_hang, payload, payload_hash) VALUES ($1, '{}'::jsonb, 'h')`,
          [`${tag}-ins`],
          "42501",
        );
        await expectPgError(client, "SELECT created_by FROM he_thong.zalo_staff_groups LIMIT 1", [], "42501");
        await expectPgError(client, "UPDATE he_thong.zalo_staff_groups SET removed_at = now() WHERE zalo_chat_id = $1", [`${tag}-group`], "42501");
      } finally {
        await client.query("ROLLBACK");
        await client.query("DELETE FROM he_thong.nguoi_dung WHERE id = $1", [creator]);
      }
    });
  });
});

test("migration 045: hnca_api_user giữ SELECT/INSERT/UPDATE (cả cột mới), không DELETE", async () => {
  await withClient(async (client) => {
    await client.query(MIGRATION_SQL);
    assert.deepEqual(await tablePrivileges(client, "hnca_api_user", TABLE), {
      SELECT: true,
      INSERT: true,
      UPDATE: true,
      DELETE: false,
      TRUNCATE: false,
      REFERENCES: false,
      TRIGGER: false,
    });
    assert.deepEqual(await tablePrivileges(client, "public", TABLE), Object.fromEntries(PRIVILEGES.map((p) => [p, false])));

    const resolver = await createUser(client);
    await client.query("BEGIN");
    try {
      const { rows } = await client.query(
        `INSERT INTO ${TABLE} (ma_don_hang, payload, payload_hash, trang_thai, ly_do_review)
         VALUES ($1, '{}'::jsonb, 'h', 'needs_review', 'phone_taken') RETURNING id`,
        [`l3-045-api-${randomUUID()}`],
      );
      await client.query("SET LOCAL ROLE hnca_api_user");
      const updated = await client.query(
        `UPDATE ${TABLE} SET trang_thai = 'resolved', resolved_at = now(), resolved_by = $2, ghi_chu_xu_ly = 'ok',
                staff_notified_at = NULL
          WHERE id = $1 RETURNING trang_thai`,
        [rows[0].id, resolver],
      );
      assert.equal(updated.rows[0].trang_thai, "resolved");
      await expectPgError(client, `DELETE FROM ${TABLE} WHERE id = $1`, [rows[0].id], "42501");
    } finally {
      await client.query("ROLLBACK");
      await client.query("DELETE FROM he_thong.nguoi_dung WHERE id = $1", [resolver]);
    }
  });
});
