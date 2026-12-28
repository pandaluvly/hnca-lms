// =============================================================================
// L3 — migration 046: hnca-worker dọn `lop_hoc.submission_upload_links`.
//
// Worker được SELECT theo cột (id, expires_at, used_at — không token_hash) + DELETE trên đúng bảng này (job `submission_upload_link_cleanup`), không gì
// khác; API giữ nguyên như 043 (không DELETE). Bảng phải nằm trong DELETE_ALLOWLIST của worker để
// `code-delete-allowlist.test.mjs` và quyền DB nói cùng một điều.
//
// DB của CI `GRANT ALL` cho worker trước khi chạy L3 (`.github/workflows/ci.yml`), nên ở đó phép đọc
// quyền worker luôn đúng; phép kiểm nội dung migration ở cuối file là thứ canh được ở mọi DB.
// =============================================================================
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { DELETE_ALLOWLIST } from "./lib/db-delete-allowlists.mjs";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-submission-upload-links-worker-046.test.mjs requires DATABASE_URL for a migrated test database.");
assertNotProductionDatabase(DATABASE_URL, "db-submission-upload-links-worker-046.test.mjs");

const TABLE = "lop_hoc.submission_upload_links";
const MIGRATION = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "db/migrations/046_submission_upload_links_worker_cleanup.sql",
);

async function privileges(role) {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  try {
    const { rows } = await client.query(
      `SELECT p, has_table_privilege($1, $2, p) AS ok
         FROM unnest(ARRAY['SELECT','DELETE','TRUNCATE']) AS p`,
      [role, TABLE],
    );
    return Object.fromEntries(rows.map((r) => [r.p, r.ok]));
  } finally {
    await releaseGrantLock(client);
    await client.end();
  }
}

test("046: hnca_worker_user xoá được bảng link và đọc được các cột điều kiện xoá", async () => {
  const worker = await privileges("hnca_worker_user");
  assert.equal(worker.DELETE, true);
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  try {
    for (const col of ["id", "expires_at", "used_at"]) {
      const { rows } = await client.query("SELECT has_column_privilege('hnca_worker_user', $1, $2, 'SELECT') AS ok", [TABLE, col]);
      assert.equal(rows[0].ok, true, `${TABLE}.${col} cần SELECT`);
    }
  } finally {
    await releaseGrantLock(client);
    await client.end();
  }
});

test("046: hnca_api_user vẫn không DELETE/TRUNCATE bảng link", async () => {
  const api = await privileges("hnca_api_user");
  assert.deepEqual({ DELETE: api.DELETE, TRUNCATE: api.TRUNCATE }, { DELETE: false, TRUNCATE: false });
});

test("046: bảng link nằm trong DELETE_ALLOWLIST của worker, không của API", () => {
  assert.ok(DELETE_ALLOWLIST.hnca_worker_user.has(TABLE));
  assert.ok(!DELETE_ALLOWLIST.hnca_api_user.has(TABLE));
});

test("046: migration chỉ cấp SELECT (id, expires_at, used_at), DELETE cho hnca_worker_user, bọc guard role", () => {
  const sql = readFileSync(MIGRATION, "utf8").replace(/--.*$/gm, "");
  const grants = [...sql.matchAll(/^\s*GRANT\b[^;]*;/gim)].map((m) => m[0].replace(/\s+/g, " ").trim());
  assert.deepEqual(grants, [
    `GRANT SELECT (id, expires_at, used_at) ON ${TABLE} TO hnca_worker_user;`,
    `GRANT DELETE ON ${TABLE} TO hnca_worker_user;`,
  ]);
  assert.match(sql, /IF EXISTS \(SELECT 1 FROM pg_roles WHERE rolname = 'hnca_worker_user'\)/);
});
