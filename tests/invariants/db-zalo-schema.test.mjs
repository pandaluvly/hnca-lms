import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) {
  throw new Error("db-zalo-schema.test.mjs cần DATABASE_URL trỏ tới DB test đã chạy migration.");
}
assertNotProductionDatabase(DATABASE_URL, "db-zalo-schema.test.mjs");

function marker() {
  return `zalo-schema-${randomUUID()}`;
}

async function withClient(fn) {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  try {
    return await fn(client);
  } finally {
    await releaseGrantLock(client);
    await client.end();
  }
}

async function createUser(client, prefix, sdt = null) {
  const { rows } = await client.query(
    `INSERT INTO he_thong.nguoi_dung (email, ho_ten, sdt)
     VALUES ($1, 'Zalo Schema Test', $2)
     RETURNING id`,
    [`${prefix}-${randomUUID()}@example.invalid`, sdt],
  );
  return rows[0].id;
}

async function removeUsers(client, ids) {
  if (ids.length === 0) return;
  await client.query("DELETE FROM he_thong.zalo_links WHERE user_id = ANY($1::bigint[])", [ids]);
  await client.query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])", [ids]);
}

async function expectUniqueViolation(query) {
  await assert.rejects(query, (error) => error?.code === "23505");
}

test("zalo_user_id chỉ có một liên kết active, kể cả hai transaction đồng thời", async () => {
  const prefix = marker();
  const zaloUserId = `${prefix}-race`;
  const ids = [];
  const setup = new Client({ connectionString: DATABASE_URL });
  const first = new Client({ connectionString: DATABASE_URL });
  const second = new Client({ connectionString: DATABASE_URL });
  await setup.connect();
  await first.connect();
  await second.connect();
  try {
    ids.push(await createUser(setup, prefix), await createUser(setup, prefix));
    await first.query("BEGIN");
    await second.query("BEGIN");
    await first.query(
      "INSERT INTO he_thong.zalo_links (user_id, zalo_user_id, linked_via) VALUES ($1, $2, 'self_service')",
      [ids[0], zaloUserId],
    );
    const secondInsert = second.query(
      "INSERT INTO he_thong.zalo_links (user_id, zalo_user_id, linked_via) VALUES ($1, $2, 'self_service')",
      [ids[1], zaloUserId],
    );
    const secondViolation = expectUniqueViolation(secondInsert);
    await first.query("COMMIT");
    await secondViolation;
    await second.query("ROLLBACK");
    const { rows } = await setup.query(
      "SELECT count(*)::int AS count FROM he_thong.zalo_links WHERE zalo_user_id = $1 AND unlinked_at IS NULL",
      [zaloUserId],
    );
    assert.equal(rows[0].count, 1);
  } finally {
    await Promise.allSettled([first.query("ROLLBACK"), second.query("ROLLBACK")]);
    await removeUsers(setup, ids);
    await Promise.all([setup.end(), first.end(), second.end()]);
  }
});

test("gỡ mềm một liên kết cho phép cùng zalo_user_id được liên kết lại", async () => {
  await withClient(async (client) => {
    const prefix = marker();
    const ids = [];
    try {
      ids.push(await createUser(client, prefix), await createUser(client, prefix));
      await client.query(
        "INSERT INTO he_thong.zalo_links (user_id, zalo_user_id, linked_via) VALUES ($1, $2, 'self_service')",
        [ids[0], `${prefix}-relink`],
      );
      await client.query("UPDATE he_thong.zalo_links SET unlinked_at = now() WHERE zalo_user_id = $1", [
        `${prefix}-relink`,
      ]);
      await client.query(
        "INSERT INTO he_thong.zalo_links (user_id, zalo_user_id, linked_via) VALUES ($1, $2, 'staff')",
        [ids[1], `${prefix}-relink`],
      );
    } finally {
      await removeUsers(client, ids);
    }
  });
});

test("zalo_link_requests chỉ nhận các trạng thái đã khai báo", async () => {
  await withClient(async (client) => {
    await assert.rejects(
      client.query(
        "INSERT INTO he_thong.zalo_link_requests (zalo_user_id, sdt_khai, status) VALUES ($1, '0912345678', 'unknown')",
        [`${marker()}-request`],
      ),
      (error) => error?.code === "23514",
    );
  });
});

test("sdt_chuan chuẩn hoá đủ dải SĐT được khai báo", async () => {
  await withClient(async (client) => {
    const prefix = marker();
    const ids = [];
    try {
      const canonicalId = await createUser(client, prefix, "0912345678");
      ids.push(canonicalId);
      for (const variant of ["+84912345678", "84912345678", "09 123 456 78", "09.123.456.78"]) {
        await expectUniqueViolation(createUser(client, prefix, variant));
      }

      const lettersId = await createUser(client, prefix, "chi co chu");
      const strippedEmptyId = await createUser(client, prefix, "---");
      const long84 = "84123456789012345678";
      const long84Id = await createUser(client, prefix, long84);
      ids.push(lettersId, strippedEmptyId, long84Id);

      const { rows } = await client.query(
        "SELECT id::text, sdt_chuan FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])",
        [ids],
      );
      const normalized = new Map(rows.map((row) => [row.id, row.sdt_chuan]));
      assert.equal(normalized.get(String(canonicalId)), "0912345678");
      assert.equal(normalized.get(String(lettersId)), null);
      assert.equal(normalized.get(String(strippedEmptyId)), null);
      assert.equal(normalized.get(String(long84Id)), long84);
    } finally {
      await removeUsers(client, ids);
    }
  });
});

test("sdt_chuan là cột sinh và hai user không có SĐT vẫn cùng tồn tại", async () => {
  await withClient(async (client) => {
    const prefix = marker();
    const ids = [];
    try {
      ids.push(await createUser(client, prefix), await createUser(client, prefix));
      await assert.rejects(
        client.query(
          `INSERT INTO he_thong.nguoi_dung (email, ho_ten, sdt, sdt_chuan)
           VALUES ($1, 'Zalo Schema Test', '0912345678', 'bypass')`,
          [`${prefix}-generated@example.invalid`],
        ),
        (error) => error?.code === "428C9",
      );
      const { rows } = await client.query(
        `SELECT is_generated, generation_expression
           FROM information_schema.columns
          WHERE table_schema = 'he_thong' AND table_name = 'nguoi_dung' AND column_name = 'sdt_chuan'`,
      );
      assert.equal(rows[0].is_generated, "ALWAYS");
      assert.match(rows[0].generation_expression, /regexp_replace/);
    } finally {
      await removeUsers(client, ids);
    }
  });
});

test("sdt_chuan unique index là bộ phận và không dùng NULLS NOT DISTINCT", async () => {
  await withClient(async (client) => {
    const { rows } = await client.query(
      "SELECT pg_get_indexdef('he_thong.uq_nguoi_dung_sdt_chuan_present'::regclass) AS ddl",
    );
    assert.match(rows[0].ddl, /WHERE \(sdt_chuan IS NOT NULL\)$/);
    assert.doesNotMatch(rows[0].ddl, /\bNULLS NOT DISTINCT\b/i);
  });
});

test("hnca_api_user chỉ có SELECT, INSERT, UPDATE trên hai bảng Zalo", async () => {
  await withClient(async (client) => {
    for (const table of ["he_thong.zalo_links", "he_thong.zalo_link_requests"]) {
      const { rows } = await client.query(
        `SELECT has_table_privilege('hnca_api_user', $1, 'SELECT') AS can_select,
                has_table_privilege('hnca_api_user', $1, 'INSERT') AS can_insert,
                has_table_privilege('hnca_api_user', $1, 'UPDATE') AS can_update,
                has_table_privilege('hnca_api_user', $1, 'DELETE') AS can_delete,
                has_table_privilege('hnca_api_user', $1, 'TRUNCATE') AS can_truncate`,
        [table],
      );
      assert.deepEqual(rows[0], {
        can_select: true,
        can_insert: true,
        can_update: true,
        can_delete: false,
        can_truncate: false,
      });
    }
  });
});
