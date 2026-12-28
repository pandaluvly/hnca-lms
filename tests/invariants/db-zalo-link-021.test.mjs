import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) {
  throw new Error("db-zalo-link-021.test.mjs cần DATABASE_URL trỏ tới DB test đã chạy migration 021.");
}
assertNotProductionDatabase(DATABASE_URL, "db-zalo-link-021.test.mjs");

function marker() {
  return `zalo-021-${randomUUID()}`;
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

async function createUser(client, prefix) {
  const { rows } = await client.query(
    `INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Zalo 021 Test') RETURNING id`,
    [`${prefix}-${randomUUID()}@example.invalid`],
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

test("uq_zalo_links_active_user_id — một học viên chỉ có một Zalo hoạt động, kể cả hai transaction đồng thời", async () => {
  const prefix = marker();
  const setup = new Client({ connectionString: DATABASE_URL });
  const first = new Client({ connectionString: DATABASE_URL });
  const second = new Client({ connectionString: DATABASE_URL });
  await setup.connect();
  await acquireGrantLock(setup);
  await first.connect();
  await second.connect();
  const ids = [];
  try {
    ids.push(await createUser(setup, prefix));
    const userId = ids[0];
    await first.query("BEGIN");
    await second.query("BEGIN");
    await first.query(
      "INSERT INTO he_thong.zalo_links (user_id, zalo_user_id, linked_via) VALUES ($1, $2, 'auto_phone')",
      [userId, `${prefix}-zalo-a`],
    );
    const secondInsert = second.query(
      "INSERT INTO he_thong.zalo_links (user_id, zalo_user_id, linked_via) VALUES ($1, $2, 'auto_phone')",
      [userId, `${prefix}-zalo-b`],
    );
    const secondViolation = expectUniqueViolation(secondInsert);
    await first.query("COMMIT");
    await secondViolation;
    await second.query("ROLLBACK");
    const { rows } = await setup.query(
      "SELECT count(*)::int AS count FROM he_thong.zalo_links WHERE user_id = $1 AND unlinked_at IS NULL",
      [userId],
    );
    assert.equal(rows[0].count, 1);
  } finally {
    await Promise.allSettled([first.query("ROLLBACK"), second.query("ROLLBACK")]);
    await removeUsers(setup, ids);
    await releaseGrantLock(setup);
    await Promise.all([setup.end(), first.end(), second.end()]);
  }
});

test("gỡ mềm liên kết cho phép user_id được ghép lại (021 không chặn liên kết KẾ TIẾP, chỉ chặn liên kết ĐANG hoạt động trùng)", async () => {
  await withClient(async (client) => {
    const prefix = marker();
    const ids = [await createUser(client, prefix)];
    try {
      const userId = ids[0];
      await client.query(
        "INSERT INTO he_thong.zalo_links (user_id, zalo_user_id, linked_via) VALUES ($1, $2, 'auto_phone')",
        [userId, `${prefix}-zalo-a`],
      );
      await client.query(
        "UPDATE he_thong.zalo_links SET unlinked_at = now() WHERE user_id = $1 AND zalo_user_id = $2",
        [userId, `${prefix}-zalo-a`],
      );
      await client.query(
        "INSERT INTO he_thong.zalo_links (user_id, zalo_user_id, linked_via) VALUES ($1, $2, 'auto_phone')",
        [userId, `${prefix}-zalo-b`],
      );
      const { rows } = await client.query(
        "SELECT count(*)::int AS count FROM he_thong.zalo_links WHERE user_id = $1 AND unlinked_at IS NULL",
        [userId],
      );
      assert.equal(rows[0].count, 1);
    } finally {
      await removeUsers(client, ids);
    }
  });
});

test("uq_zalo_link_requests_pending_zalo_user_id — một zalo_user_id chỉ có một request pending", async () => {
  await withClient(async (client) => {
    const zaloUserId = `${marker()}-zalo`;
    try {
      await client.query(
        "INSERT INTO he_thong.zalo_link_requests (zalo_user_id, sdt_khai, status) VALUES ($1, '0912345678', 'pending')",
        [zaloUserId],
      );
      await expectUniqueViolation(
        client.query(
          "INSERT INTO he_thong.zalo_link_requests (zalo_user_id, sdt_khai, status) VALUES ($1, '0987654321', 'pending')",
          [zaloUserId],
        ),
      );
    } finally {
      await client.query("DELETE FROM he_thong.zalo_link_requests WHERE zalo_user_id = $1", [zaloUserId]);
    }
  });
});

test("request pending đã resolved (approved/rejected) không chặn request pending MỚI cho cùng zalo_user_id", async () => {
  await withClient(async (client) => {
    const zaloUserId = `${marker()}-zalo`;
    try {
      await client.query(
        "INSERT INTO he_thong.zalo_link_requests (zalo_user_id, sdt_khai, status) VALUES ($1, '0912345678', 'rejected')",
        [zaloUserId],
      );
      await client.query(
        "INSERT INTO he_thong.zalo_link_requests (zalo_user_id, sdt_khai, status) VALUES ($1, '0987654321', 'pending')",
        [zaloUserId],
      );
      const { rows } = await client.query(
        "SELECT count(*)::int AS count FROM he_thong.zalo_link_requests WHERE zalo_user_id = $1",
        [zaloUserId],
      );
      assert.equal(rows[0].count, 2);
    } finally {
      await client.query("DELETE FROM he_thong.zalo_link_requests WHERE zalo_user_id = $1", [zaloUserId]);
    }
  });
});
