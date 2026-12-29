import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

// Migration 084: Better Auth không ghi `issuer` và tìm tài khoản theo ("providerId", "accountId"). Cột phải nhận NULL,
// cặp khoá phải duy nhất, và chạy lại 013 rồi 084 trên bảng có dữ liệu phải giữ đúng trạng thái đó.

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-auth-account-084.test.mjs requires DATABASE_URL for a migrated test database.");
assertNotProductionDatabase(DATABASE_URL, "db-auth-account-084.test.mjs");

const migrationBody = (file) => {
  const body = readFileSync(new URL(`../../db/migrations/${file}`, import.meta.url), "utf8").replace(
    /^\s*(BEGIN|COMMIT);\s*$/gim,
    "",
  );
  assert.doesNotMatch(body, /^\s*(BEGIN|COMMIT);\s*$/im);
  return body;
};
const SQL_013 = migrationBody("013_better_auth.sql");
const SQL_084 = migrationBody("084_auth_account_issuer.sql");

async function inRollback(fn) {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    await acquireGrantLock(client);
    await client.query("BEGIN");
    await fn(client);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await releaseGrantLock(client);
    await client.end();
  }
}

async function seedUser(client, id) {
  await client.query(
    `INSERT INTO auth."user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'Test 084', $1 || '@hnca.test', true, now(), now())`,
    [id],
  );
}

const insertAccount = (client, { id, providerId = "google", accountId, issuer, userId }) =>
  issuer === undefined
    ? client.query(
        `INSERT INTO auth."account" ("id", "providerId", "accountId", "userId", "updatedAt") VALUES ($1, $2, $3, $4, now())`,
        [id, providerId, accountId, userId],
      )
    : client.query(
        `INSERT INTO auth."account" ("id", "providerId", "accountId", "userId", "updatedAt", "issuer")
         VALUES ($1, $2, $3, $4, now(), $5)`,
        [id, providerId, accountId, userId, issuer],
      );

async function assertShape(client) {
  const { rows: columns } = await client.query(
    `SELECT is_nullable FROM information_schema.columns
      WHERE table_schema = 'auth' AND table_name = 'account' AND column_name = 'issuer'`,
  );
  assert.deepEqual(columns, [{ is_nullable: "YES" }]);
  const { rows: uniques } = await client.query(
    `SELECT indexname FROM pg_indexes
      WHERE schemaname = 'auth' AND tablename = 'account' AND indexdef LIKE 'CREATE UNIQUE%' ORDER BY indexname`,
  );
  assert.deepEqual(uniques.map((row) => row.indexname), ["account_pkey", "account_providerId_accountId_uq"]);
}

test("migration 084: DB đã migrate có issuer nhận NULL và đúng một unique theo (providerId, accountId)", async () => {
  await inRollback(assertShape);
});

test("migration 084: dòng không có issuer ghi được, trùng (providerId, accountId) bị từ chối", async () => {
  await inRollback(async (client) => {
    await seedUser(client, "t084-a");
    await insertAccount(client, { id: "t084-1", accountId: "t084-sub", userId: "t084-a" });
    await insertAccount(client, { id: "t084-2", providerId: "khac", accountId: "t084-sub", userId: "t084-a" });
    await assert.rejects(
      insertAccount(client, {
        id: "t084-3",
        accountId: "t084-sub",
        issuer: "https://accounts.google.com",
        userId: "t084-a",
      }),
      (error) => error.code === "23505" && error.constraint === "account_providerId_accountId_uq",
    );
  });
});

test("migration 084: chạy lại 013 rồi 084 khi bảng có cả dòng cũ (có issuer) lẫn dòng mới (NULL)", async () => {
  await inRollback(async (client) => {
    await seedUser(client, "t084-b");
    await insertAccount(client, {
      id: "t084-4",
      accountId: "t084-cu",
      issuer: "https://accounts.google.com",
      userId: "t084-b",
    });
    await insertAccount(client, { id: "t084-5", accountId: "t084-moi", userId: "t084-b" });
    for (let lan = 0; lan < 2; lan += 1) {
      await client.query(SQL_013);
      await client.query(SQL_084);
      await assertShape(client);
    }
    const { rows } = await client.query(
      `SELECT "id", "issuer" FROM auth."account" WHERE "userId" = 't084-b' ORDER BY "id"`,
    );
    assert.deepEqual(rows, [
      { id: "t084-4", issuer: "https://accounts.google.com" },
      { id: "t084-5", issuer: null },
    ]);
  });
});

test("migration 084: bảng đang có cặp (providerId, accountId) trùng thì migration dừng", async () => {
  await inRollback(async (client) => {
    await client.query(`DROP INDEX auth."account_providerId_accountId_uq"`);
    await seedUser(client, "t084-c");
    await insertAccount(client, { id: "t084-6", accountId: "t084-trung", issuer: "a", userId: "t084-c" });
    await insertAccount(client, { id: "t084-7", accountId: "t084-trung", issuer: "b", userId: "t084-c" });
    await assert.rejects(client.query(SQL_084), (error) => error.code === "23505");
  });
});
