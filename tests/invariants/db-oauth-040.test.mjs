import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

// Migration 040 phải khớp ĐÚNG schema mà `@better-auth/oauth-provider` đòi với cấu hình thật của
// `createAuth()`: Better Auth tự so DB với schema plugin (`getMigrations`) và phải không còn gì để
// tạo hay thêm; rồi plugin chạy DCR thật trên chính DB đó.

const { Client, Pool } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-oauth-040.test.mjs requires DATABASE_URL for a migrated test database.");
assertNotProductionDatabase(DATABASE_URL, "db-oauth-040.test.mjs");

const MIGRATION_SQL = readFileSync(new URL("../../db/migrations/040_oauth_provider.sql", import.meta.url), "utf8");
const MIGRATION_BODY = MIGRATION_SQL.replace(/^\s*(BEGIN|COMMIT);\s*$/gim, "");
assert.doesNotMatch(MIGRATION_BODY, /^\s*(BEGIN|COMMIT);\s*$/im);

const OAUTH_TABLES = [
  "oauthClient",
  "oauthResource",
  "oauthClientResource",
  "oauthRefreshToken",
  "oauthAccessToken",
  "oauthConsent",
  "oauthClientAssertion",
];

const apiRequire = createRequire(new URL("../../apps/api/package.json", import.meta.url));
const importFromApi = (specifier) => import(pathToFileURL(apiRequire.resolve(specifier)).href);
// apps/api là "type": "commonjs": nạp qua API CJS của tsx để `require` nội bộ resolve được file .ts.
const { require: tsRequire } = await importFromApi("tsx/cjs/api");
const { getMigrations } = await importFromApi("better-auth/db/migration");
const authConfigUrl = new URL("../../apps/api/src/modules/auth/auth.config.ts", import.meta.url).href;
const authPoolUrl = new URL("../../apps/api/src/modules/auth/auth.pool.ts", import.meta.url).href;
const { createAuth } = tsRequire(authConfigUrl, import.meta.url);
const { createBetterAuthPool } = tsRequire(authPoolUrl, import.meta.url);

const BASE_URL = "https://oauth-040.hnca.test";

async function withAuth(fn) {
  const pool = createBetterAuthPool(DATABASE_URL);
  const auth = createAuth({
    pool,
    secret: "db-oauth-040-test-secret-not-for-production-use",
    baseUrl: BASE_URL,
    googleClientId: "db-oauth-040",
    googleClientSecret: "db-oauth-040",
  });
  try {
    return await fn(auth);
  } finally {
    await pool.end();
  }
}

test("migration 040: chạy lại lần hai không lỗi (runner replay mọi file)", async () => {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  await client.query("BEGIN");
  try {
    await client.query(MIGRATION_BODY);
    await client.query(MIGRATION_BODY);
  } finally {
    await client.query("ROLLBACK");
    await releaseGrantLock(client);
    await client.end();
  }
});

test("migration 040: Better Auth không còn bảng, cột hay index OAuth nào để tạo", async () => {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  try {
    await client.query(MIGRATION_SQL);
  } finally {
    await releaseGrantLock(client);
    await client.end();
  }

  await withAuth(async (auth) => {
    const { toBeCreated, toBeAdded, compileMigrations } = await getMigrations(auth.options);
    assert.deepEqual(toBeCreated.map((table) => table.table), []);
    assert.deepEqual(toBeAdded.map((table) => table.table), []);
    assert.doesNotMatch(await compileMigrations(), /oauth/i);
  });
});

test("migration 040: plugin chạy thật trên DB — DCR ghi client và nối sẵn với tài nguyên /mcp", async () => {
  const sql = new Pool({ connectionString: DATABASE_URL });
  const mcpResource = new URL("/mcp", BASE_URL).href;
  let clientId;
  try {
    await withAuth(async (auth) => {
      const registered = await auth.api.registerOAuthClient({
        body: {
          client_name: "db-oauth-040",
          redirect_uris: ["https://client.hnca.test/callback"],
          token_endpoint_auth_method: "none",
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
        },
      });
      clientId = registered.client_id;
      assert.equal(typeof clientId, "string");
    });

    const { rows: clients } = await sql.query(
      `SELECT "redirectUris", "tokenEndpointAuthMethod", "requirePKCE", scopes
         FROM auth."oauthClient" WHERE "clientId" = $1`,
      [clientId],
    );
    assert.equal(clients.length, 1);
    assert.deepEqual(clients[0].redirectUris, ["https://client.hnca.test/callback"]);
    assert.equal(clients[0].tokenEndpointAuthMethod, "none");
    assert.ok(Array.isArray(clients[0].scopes));

    const { rows: links } = await sql.query(
      `SELECT "resourceId" FROM auth."oauthClientResource" WHERE "clientId" = $1`,
      [clientId],
    );
    assert.deepEqual(links.map((link) => link.resourceId), [mcpResource]);
  } finally {
    if (clientId) await sql.query(`DELETE FROM auth."oauthClient" WHERE "clientId" = $1`, [clientId]);
    await sql.query(`DELETE FROM auth."oauthResource" WHERE identifier = $1`, [mcpResource]);
    await sql.end();
  }
});

test("migration 040: hnca_api_user đọc/ghi/xoá được mọi bảng OAuth", async (t) => {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  try {
    const { rows: roles } = await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'hnca_api_user'");
    if (roles.length === 0) {
      t.skip("role hnca_api_user chưa được tạo trên DB test này");
      return;
    }
    for (const table of OAUTH_TABLES) {
      for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE"]) {
        const { rows } = await client.query("SELECT has_table_privilege('hnca_api_user', $1, $2) AS ok", [
          `auth."${table}"`,
          privilege,
        ]);
        assert.equal(rows[0].ok, true, `hnca_api_user thiếu ${privilege} trên auth."${table}"`);
      }
    }
  } finally {
    await releaseGrantLock(client);
    await client.end();
  }
});
