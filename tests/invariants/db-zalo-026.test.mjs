import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-zalo-026.test.mjs requires DATABASE_URL for the migrated test database.");
assertNotProductionDatabase(DATABASE_URL, "db-zalo-026.test.mjs");

const MIGRATION_SQL = readFileSync(new URL("../../db/migrations/026_zalo_staff_groups.sql", import.meta.url), "utf8");
const MIGRATION_014_SQL = readFileSync(new URL("../../db/migrations/014_zalo_inbox_least_privilege.sql", import.meta.url), "utf8");
// Migration cũ chạy lại ở đây bỏ CHECK và hàm quét của 035; chạy lại 035 sau mỗi test để DB test về schema mới nhất.
const MIGRATION_035_SQL = readFileSync(new URL("../../db/migrations/035_assistant_turns_giang_vien.sql", import.meta.url), "utf8");
const PRIVILEGES = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"];

async function withClient(fn) {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  try {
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

async function expectCode(promise, code) {
  await assert.rejects(promise, (error) => error?.code === code);
}

async function privilegeMatrix(client, role, object) {
  const { rows } = await client.query(
    "SELECT privilege, has_table_privilege($1, 'he_thong.' || $2, privilege) AS granted FROM unnest($3::text[]) AS privilege",
    [role, object, PRIVILEGES],
  );
  return Object.fromEntries(rows.map((row) => [row.privilege, row.granted]));
}

async function createUser(client, label = "Zalo 026") {
  const { rows } = await client.query(
    "INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id",
    [`zalo-026-${randomUUID()}@example.test`, label],
  );
  return rows[0].id;
}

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

test("migration 026: assistant_turns accepts only a complete noi_bo stream and the purge removes stale internal streams", async () => {
  await withClient(async (client) => {
    await client.query(MIGRATION_SQL);
    const staleChat = `zalo-026-stale-${randomUUID()}`;
    const freshChat = `zalo-026-fresh-${randomUUID()}`;
    const insert = (chatId, ageMonths) => client.query(
      `INSERT INTO he_thong.assistant_turns (pham_vi, zalo_chat_id, phien_id, vai, kenh, noi_dung, created_at)
       VALUES ('noi_bo', $1, $2, 'be_thong', 'zalo_staff_group', 'noi dung', now() - make_interval(months => $3))`,
      [chatId, randomUUID(), ageMonths],
    );
    try {
      await insert(staleChat, 13);
      await insert(freshChat, 1);
      await expectCode(
        client.query(
          `INSERT INTO he_thong.assistant_turns (pham_vi, phien_id, vai, kenh, noi_dung)
           VALUES ('noi_bo', $1, 'be_thong', 'zalo_staff_group', 'missing chat')`,
          [randomUUID()],
        ),
        "23514",
      );
      await expectCode(
        client.query(
          `INSERT INTO he_thong.assistant_turns (pham_vi, cohort_id, zalo_chat_id, phien_id, vai, kenh, noi_dung)
           VALUES ('noi_bo', 1, $1, $2, 'be_thong', 'zalo_staff_group', 'mixed scope')`,
          [`zalo-026-invalid-${randomUUID()}`, randomUUID()],
        ),
        "23514",
      );
      await client.query("SET ROLE hnca_worker_user");
      await client.query("SELECT he_thong.xoa_lich_su_tro_ly_qua_han()");
      await client.query("RESET ROLE");
      const { rows } = await client.query(
        "SELECT zalo_chat_id FROM he_thong.assistant_turns WHERE zalo_chat_id = ANY($1) ORDER BY zalo_chat_id",
        [[staleChat, freshChat]],
      );
      assert.deepEqual(rows.map((row) => row.zalo_chat_id), [freshChat]);
    } finally {
      await client.query("DELETE FROM he_thong.assistant_turns WHERE zalo_chat_id = ANY($1)", [[staleChat, freshChat]]);
    }
  });
});

test("migration 026: active and removed staff-group rows require a complete removal state", async () => {
  await withClient(async (client) => {
    await client.query(MIGRATION_SQL);
    const creator = await createUser(client);
    const remover = await createUser(client);
    const chatId = `zalo-026-group-${randomUUID()}`;
    try {
      await client.query("INSERT INTO he_thong.zalo_staff_groups (zalo_chat_id, created_by) VALUES ($1, $2)", [chatId, creator]);
      await client.query(
        "UPDATE he_thong.zalo_staff_groups SET removed_at = now(), removed_by = $2 WHERE zalo_chat_id = $1",
        [chatId, remover],
      );
      await expectCode(
        client.query("UPDATE he_thong.zalo_staff_groups SET removed_at = NULL WHERE zalo_chat_id = $1", [chatId]),
        "23514",
      );
      await client.query(
        "UPDATE he_thong.zalo_staff_groups SET removed_at = NULL, removed_by = NULL WHERE zalo_chat_id = $1",
        [chatId],
      );
    } finally {
      await client.query("DELETE FROM he_thong.zalo_staff_groups WHERE zalo_chat_id = $1", [chatId]);
      await client.query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1)", [[creator, remover]]);
    }
  });
});

test("migration 026: API can SELECT only the seen-groups view, never the inbox table, after broad re-grants", async () => {
  await withClient(async (client) => {
    await withZalobotRole(client, async () => {
      await client.query(MIGRATION_SQL);
      const chatId = `zalo-026-seen-${randomUUID()}`;
      const creator = await createUser(client);
      try {
        for (const role of ["hnca_api_user", "hnca_worker_user", "hnca_zalobot_user"]) {
          await client.query(`GRANT ALL ON he_thong.zalo_staff_groups, he_thong.v_zalo_seen_groups, he_thong.zalo_inbox_events TO ${role}`);
        }
        await client.query(MIGRATION_SQL);

        for (const [name, minutesAgo] of [["Anh Một", 4], ["Chị Hai", 3], ["Anh Ba", 2], ["Chị Bốn", 1]]) {
          await client.query(
            `INSERT INTO he_thong.zalo_inbox_events
              (chat_id, message_id, chat_type, from_display_name, text, raw_payload, received_at)
             VALUES ($1, $2, 'GROUP', $3, 'hello', '{}'::jsonb, now() - make_interval(mins => $4))`,
            [chatId, `zalo-026-message-${randomUUID()}`, name, minutesAgo],
          );
        }

        await client.query("SET ROLE hnca_api_user");
        const { rows } = await client.query(
          "SELECT chat_id, recent_sender_names FROM he_thong.v_zalo_seen_groups WHERE chat_id = $1",
          [chatId],
        );
        assert.deepEqual(rows, [{ chat_id: chatId, recent_sender_names: ["Chị Bốn", "Anh Ba", "Chị Hai"] }]);
        await expectCode(client.query("SELECT 1 FROM he_thong.zalo_inbox_events LIMIT 1"), "42501");
        await client.query("RESET ROLE");

        assert.deepEqual(await privilegeMatrix(client, "hnca_api_user", "zalo_inbox_events"), Object.fromEntries(PRIVILEGES.map((p) => [p, false])));
        assert.deepEqual(await privilegeMatrix(client, "hnca_api_user", "zalo_staff_groups"), { SELECT: true, INSERT: true, UPDATE: true, DELETE: false, TRUNCATE: false, REFERENCES: false, TRIGGER: false });
        assert.deepEqual(await privilegeMatrix(client, "hnca_api_user", "v_zalo_seen_groups"), { SELECT: true, INSERT: false, UPDATE: false, DELETE: false, TRUNCATE: false, REFERENCES: false, TRIGGER: false });
        for (const role of ["hnca_worker_user", "hnca_zalobot_user"]) {
          for (const object of ["zalo_staff_groups", "v_zalo_seen_groups"]) {
            assert.deepEqual(await privilegeMatrix(client, role, object), Object.fromEntries(PRIVILEGES.map((p) => [p, false])), `${role} must hold no privileges on ${object}`);
          }
        }
      } finally {
        await client.query("RESET ROLE");
        await client.query("DELETE FROM he_thong.zalo_inbox_events WHERE chat_id = $1", [chatId]);
        await client.query("DELETE FROM he_thong.nguoi_dung WHERE id = $1", [creator]);
        await client.query(MIGRATION_014_SQL);
        await client.query(MIGRATION_SQL);
      }
    });
  });
});

test("migration 026: re-applying preserves exactly one scope and channel CHECK for assistant_turns", async () => {
  await withClient(async (client) => {
    await client.query(MIGRATION_SQL);
    const { rows } = await client.query(
      `SELECT conname, pg_get_constraintdef(oid) AS definition
       FROM pg_constraint
       WHERE conrelid = 'he_thong.assistant_turns'::regclass
         AND conname IN ('assistant_turns_pham_vi_check', 'assistant_turns_kenh_check')
       ORDER BY conname`,
    );
    assert.equal(rows.length, 2);
    assert.match(rows[0].definition + rows[1].definition, /noi_bo/);
    assert.match(rows[0].definition + rows[1].definition, /zalo_staff_group/);
  });
});
