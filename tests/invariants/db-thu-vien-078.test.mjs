import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
const API_USER_URL = process.env.TEST_HNCA_API_USER_URL;

if (!DATABASE_URL) throw new Error("db-thu-vien-078.test.mjs cần DATABASE_URL của DB test.");
if (!API_USER_URL) throw new Error("db-thu-vien-078.test.mjs cần TEST_HNCA_API_USER_URL.");
assertNotProductionDatabase(DATABASE_URL, "db-thu-vien-078.test.mjs");
assertNotProductionDatabase(API_USER_URL, "db-thu-vien-078.test.mjs (TEST_HNCA_API_USER_URL)");

const SQL_078 = readFileSync(new URL("../../db/migrations/078_bai_viet_goi_y_hoi_be_thong.sql", import.meta.url), "utf8")
  .replace(/^BEGIN;$/m, "")
  .replace(/^COMMIT;$/m, "");

async function withClient(url, fn, { lock = false } = {}) {
  const client = new Client({ connectionString: url });
  await client.connect();
  if (lock) await acquireGrantLock(client);
  try {
    await client.query("BEGIN");
    return await fn(client);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    if (lock) await releaseGrantLock(client);
    await client.end();
  }
}

async function expectReject(client, sql, params, code, constraint) {
  await client.query("SAVEPOINT expect_reject");
  await assert.rejects(client.query(sql, params), (err) => {
    assert.equal(err.code, code, `mã lỗi ${err.code} (${err.message})`);
    if (constraint) assert.equal(err.constraint, constraint);
    return true;
  });
  await client.query("ROLLBACK TO SAVEPOINT expect_reject");
}

test("078 H1: CHECK câu gợi ý chỉ nhận NULL hoặc 1–300 ký tự", async () => {
  await withClient(DATABASE_URL, async (client) => {
    await client.query(SQL_078);
    const { rows: [user] } = await client.query(
      "INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id",
      [`l3-078-${Date.now()}@example.test`, "L3 078"],
    );
    await client.query(
      "INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, goi_y_hoi_be_thong) VALUES ($1, $2, 'Tiêu đề hợp lệ', 'Nội dung', NULL)",
      [`l3-078-null-${Date.now()}`, user.id],
    );
    await expectReject(
      client,
      "INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, goi_y_hoi_be_thong) VALUES ($1, $2, 'Tiêu đề hợp lệ', 'Nội dung', '')",
      [`l3-078-empty-${Date.now()}`, user.id],
      "23514",
      "chk_bai_viet_goi_y_hoi_be_thong",
    );
    await expectReject(
      client,
      "INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, goi_y_hoi_be_thong) VALUES ($1, $2, 'Tiêu đề hợp lệ', 'Nội dung', $3)",
      [`l3-078-long-${Date.now()}`, user.id, "a".repeat(301)],
      "23514",
      "chk_bai_viet_goi_y_hoi_be_thong",
    );
  }, { lock: true });
});

test("078 H1: chữ ký cũ bốn tham số bị gỡ, role ingestion chỉ gọi được chữ ký năm tham số", async () => {
  await withClient(DATABASE_URL, async (client) => {
    // DB mới của CI không có role ingestion; tạo trong transaction, trước 078 để migration cấp quyền cho nó.
    const { rowCount } = await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'hnca_ingestion_user'");
    if (rowCount === 0) await client.query("CREATE ROLE hnca_ingestion_user");
    await client.query(SQL_078);
    await expectReject(
      client,
      "SELECT lop_hoc.thu_vien_repo_dong_bo('A1-x.md', 'Tiêu đề hợp lệ', 'x', '[]'::jsonb)",
      [],
      "42883",
    );
    await client.query("SET LOCAL ROLE hnca_ingestion_user");
    await expectReject(
      client,
      "SELECT lop_hoc.thu_vien_repo_dong_bo('A1-x.md', 'Tiêu đề hợp lệ', 'x', '[]'::jsonb, NULL)",
      [],
      "22023",
    );
    await client.query("RESET ROLE");
  }, { lock: true });

  await withClient(API_USER_URL, async (client) => {
    await expectReject(
      client,
      "SELECT lop_hoc.thu_vien_repo_dong_bo('A1-x.md', 'Tiêu đề hợp lệ', 'x', '[]'::jsonb, NULL)",
      [],
      "42501",
    );
  }, { lock: true });
});
