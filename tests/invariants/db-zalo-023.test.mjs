import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-zalo-023.test.mjs requires DATABASE_URL for the migrated test database.");
assertNotProductionDatabase(DATABASE_URL, "db-zalo-023.test.mjs");

test("migration 023 exposes only the latest non-bot private display name to hnca_api_user", async () => {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  const prefix = `zalo-023-${randomUUID()}`;
  const zaloUserId = `${prefix}-user`;
  try {
    await client.query(
      `INSERT INTO he_thong.zalo_inbox_events
        (chat_id, message_id, chat_type, from_id, from_display_name, text, is_bot, received_at, raw_payload)
       VALUES
        ($1, $2, 'PRIVATE', $3, 'Tên cũ', 'noi dung bi khoa', false, now() - interval '2 minutes', '{}'::jsonb),
        ($1, $4, 'PRIVATE', $3, 'Tên mới', 'noi dung bi khoa', false, now() - interval '1 minute', '{}'::jsonb),
        ($5, $6, 'GROUP', $3, 'Tên nhóm', 'noi dung bi khoa', false, now(), '{}'::jsonb),
        ($1, $7, 'PRIVATE', $8, 'Tên bot', 'noi dung bi khoa', true, now(), '{}'::jsonb)`,
      [`${prefix}-private`, `${prefix}-old`, zaloUserId, `${prefix}-new`, `${prefix}-group`, `${prefix}-group-message`, `${prefix}-bot-message`, `${prefix}-bot`],
    );

    await client.query("SET ROLE hnca_api_user");
    const viewRows = await client.query("SELECT * FROM he_thong.zalo_display_names WHERE zalo_user_id = $1", [zaloUserId]);
    assert.deepEqual(viewRows.rows, [{ zalo_user_id: zaloUserId, display_name: "Tên mới" }]);
    assert.deepEqual(Object.keys(viewRows.rows[0]), ["zalo_user_id", "display_name"]);
    const botRows = await client.query("SELECT * FROM he_thong.zalo_display_names WHERE zalo_user_id = $1", [`${prefix}-bot`]);
    assert.deepEqual(botRows.rows, []);
    await assert.rejects(
      client.query("SELECT text FROM he_thong.zalo_display_names"),
      (error) => error?.code === "42703",
    );
    await assert.rejects(
      client.query("SELECT text FROM he_thong.zalo_inbox_events LIMIT 1"),
      (error) => error?.code === "42501",
    );
  } finally {
    await client.query("RESET ROLE").catch(() => undefined);
    try {
      await client.query("DELETE FROM he_thong.zalo_inbox_events WHERE chat_id LIKE $1", [`${prefix}%`]);
    } finally {
      await releaseGrantLock(client);
      await client.end();
    }
  }
});
