// L3 — migration 038: `lop_hoc.courses.hien_tren_danh_muc` (`.ai/DC-khoa-hoc-danh-muc.md`).
// Áp lại được; cột NOT NULL mặc định FALSE, nên course chỉ hiện trên trang Khóa học khi được bật.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-courses-catalog-flag-038.test.mjs cần DATABASE_URL của DB test đã chạy migration.");
assertNotProductionDatabase(DATABASE_URL, "db-courses-catalog-flag-038.test.mjs");

const MIGRATION_SQL = readFileSync(new URL("../../db/migrations/038_courses_catalog_flag.sql", import.meta.url), "utf8");

test("migration 038: áp lại được; hien_tren_danh_muc NOT NULL, mặc định FALSE", async () => {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  try {
    await client.query(MIGRATION_SQL);
    await client.query(MIGRATION_SQL);
    const { rows } = await client.query(
      `SELECT is_nullable, column_default, data_type FROM information_schema.columns
        WHERE table_schema = 'lop_hoc' AND table_name = 'courses' AND column_name = 'hien_tren_danh_muc'`,
    );
    assert.equal(rows.length, 1, "thiếu cột hien_tren_danh_muc");
    assert.deepEqual(rows[0], { is_nullable: "NO", column_default: "false", data_type: "boolean" });

    await client.query("BEGIN");
    try {
      const slug = `l3-038-${Date.now()}`;
      const ins = await client.query(
        "INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'L3 038') RETURNING hien_tren_danh_muc",
        [slug],
      );
      assert.equal(ins.rows[0].hien_tren_danh_muc, false, "course mới phải mặc định ẩn");
    } finally {
      await client.query("ROLLBACK");
    }
  } finally {
    await releaseGrantLock(client);
    await client.end();
  }
});
