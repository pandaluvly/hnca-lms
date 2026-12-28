import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-zalo-024.test.mjs requires DATABASE_URL for the migrated test database.");
assertNotProductionDatabase(DATABASE_URL, "db-zalo-024.test.mjs");

const MIGRATION_SQL = readFileSync(new URL("../../db/migrations/024_zalo_t3b.sql", import.meta.url), "utf8");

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

async function expectCode(promise, code) {
  await assert.rejects(promise, (error) => error?.code === code);
}

test("migration 024: danh_xung accepts anh/chi/NULL and rejects anything else", async () => {
  await withClient(async (client) => {
    const email = `zalo-024-${randomUUID()}@example.test`;
    const { rows } = await client.query(
      "INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Zalo 024') RETURNING id",
      [email],
    );
    const id = rows[0].id;
    try {
      for (const value of ["anh", "chi", null]) {
        await client.query("UPDATE he_thong.nguoi_dung SET danh_xung = $2 WHERE id = $1", [id, value]);
      }
      for (const value of ["Anh", "chị", "", "em"]) {
        await expectCode(
          client.query("UPDATE he_thong.nguoi_dung SET danh_xung = $2 WHERE id = $1", [id, value]),
          "23514",
        );
      }
    } finally {
      await client.query("DELETE FROM he_thong.nguoi_dung WHERE id = $1", [id]);
    }
  });
});

test("migration 024: loai accepts 'typing' and still rejects an unknown value", async () => {
  await withClient(async (client) => {
    const chat = `zalo-024-${randomUUID()}`;
    try {
      await client.query(
        "INSERT INTO he_thong.zalo_outbound_messages (thang, chat_id, loai) VALUES ('2026-09', $1, 'typing')",
        [chat],
      );
      await expectCode(
        client.query(
          "INSERT INTO he_thong.zalo_outbound_messages (thang, chat_id, loai) VALUES ('2026-09', $1, 'bogus')",
          [chat],
        ),
        "23514",
      );
    } finally {
      await client.query("DELETE FROM he_thong.zalo_outbound_messages WHERE chat_id = $1", [chat]);
    }
  });
});

test("migration 024: re-applying leaves exactly one loai CHECK that lists typing", async () => {
  await withClient(async (client) => {
    await client.query(MIGRATION_SQL);
    const { rows } = await client.query(
      `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conrelid = 'he_thong.zalo_outbound_messages'::regclass AND contype = 'c'
          AND pg_get_constraintdef(oid) LIKE '%loai%'`,
    );
    assert.equal(rows.length, 1);
    assert.match(rows[0].def, /typing/);
  });
});

test("migration 024: hnca_worker_user cannot read the four Zalo objects, even after a broad re-grant", async () => {
  await withClient(async (client) => {
    // Reproduce the default-privileges/CI over-grant, then let the migration take it back.
    await client.query(
      `GRANT SELECT ON he_thong.zalo_display_names, he_thong.zalo_group_cohorts,
         he_thong.zalo_outbound_messages, he_thong.zalo_link_phone_attempts TO hnca_worker_user`,
    );
    await client.query(MIGRATION_SQL);
    // Without schema USAGE every SELECT fails at the schema level and the denial checks prove nothing.
    const usage = await client.query("SELECT has_schema_privilege('hnca_worker_user', 'he_thong', 'USAGE') AS usage");
    assert.equal(usage.rows[0].usage, true, "hnca_worker_user must hold USAGE on schema he_thong for this test to be meaningful");
    await client.query("SET ROLE hnca_worker_user");
    for (const object of ["zalo_display_names", "zalo_group_cohorts", "zalo_outbound_messages", "zalo_link_phone_attempts"]) {
      await expectCode(client.query(`SELECT 1 FROM he_thong.${object} LIMIT 1`), "42501");
    }
  });
});

test("migration 024: hnca_api_user can INSERT and SELECT an attempt but not UPDATE or DELETE it", async () => {
  await withClient(async (client) => {
    const zaloUserId = `zalo-024-${randomUUID()}`;
    await client.query(
      "GRANT SELECT, INSERT, UPDATE, DELETE ON he_thong.zalo_link_phone_attempts TO hnca_api_user",
    );
    await client.query(MIGRATION_SQL);
    try {
      await client.query("SET ROLE hnca_api_user");
      await client.query("INSERT INTO he_thong.zalo_link_phone_attempts (zalo_user_id) VALUES ($1)", [zaloUserId]);
      const { rows } = await client.query(
        "SELECT count(*)::int AS n FROM he_thong.zalo_link_phone_attempts WHERE zalo_user_id = $1",
        [zaloUserId],
      );
      assert.equal(rows[0].n, 1);
      await expectCode(
        client.query("UPDATE he_thong.zalo_link_phone_attempts SET zalo_user_id = 'x' WHERE zalo_user_id = $1", [zaloUserId]),
        "42501",
      );
      await expectCode(
        client.query("DELETE FROM he_thong.zalo_link_phone_attempts WHERE zalo_user_id = $1", [zaloUserId]),
        "42501",
      );
    } finally {
      await client.query("RESET ROLE");
      await client.query("DELETE FROM he_thong.zalo_link_phone_attempts WHERE zalo_user_id = $1", [zaloUserId]);
    }
  });
});
