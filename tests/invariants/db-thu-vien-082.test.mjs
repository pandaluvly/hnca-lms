// L3 — migration 082 (tách bài đội khỏi repo), trên Postgres thật.
//
// Canh (`.ai/DC-tach-bai-doi-khoi-repo.md`):
//  1. Bài mang `repo_path` ⇒ `ma_bai` = mã đầu tên tệp (N1, A8B, F10), `repo_path` về NULL; bài không có `repo_path` giữ nguyên.
//  2. CHECK `chk_bai_viet_ma_bai`: mã đúng mẫu qua, sai mẫu đỏ, NULL qua.
//  3. Áp lại 082 không đổi gì; replay 076 thật sau 082 không gắn lại `repo_path` (chốt đầu 076 H3b), vì một lần gắn lại đã
//     commit là đủ để máy nạp gỡ các bài có tệp không còn trong repo.
//
// Mọi ca chạy trong MỘT transaction rồi ROLLBACK. File nằm trong ISOLATED của `scripts/run-l3-invariants.sh`.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error("db-thu-vien-082.test.mjs cần DATABASE_URL của DB test.");
assertNotProductionDatabase(DATABASE_URL, "db-thu-vien-082.test.mjs");

const migrationBody = (name) =>
  readFileSync(new URL(`../../db/migrations/${name}`, import.meta.url), "utf8")
    .replace(/^BEGIN;$/m, "")
    .replace(/^COMMIT;$/m, "");
const SQL_076 = migrationBody("076_thu_vien_viet_bai.sql");
const SQL_082 = migrationBody("082_tach_bai_doi_khoi_repo.sql");

async function withSuperuser(fn) {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  try {
    await client.query("BEGIN");
    return await fn(client);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await releaseGrantLock(client);
    await client.end();
  }
}

async function seedUser(client) {
  const marker = `l3-082-${randomUUID().slice(0, 8)}`;
  const { rows: [u] } = await client.query("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id", [`${marker}@example.test`, marker]);
  return { marker, userId: u.id };
}

async function insertBai(client, userId, marker, extra = {}) {
  const cols = { slug: `${marker}-${randomUUID().slice(0, 8)}`, tac_gia_id: userId, tieu_de: "Tiêu đề hợp lệ", noi_dung_md: "Nội dung", ...extra };
  const keys = Object.keys(cols);
  const { rows: [r] } = await client.query(
    `INSERT INTO lop_hoc.bai_viet (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
    keys.map((k) => cols[k]),
  );
  return r.id;
}

const doc = (client, id) => client.query("SELECT repo_path, ma_bai FROM lop_hoc.bai_viet WHERE id = $1", [id]).then((r) => r.rows[0]);

test("082: bài mang repo_path ⇒ ma_bai từ tên tệp, repo_path NULL; bài người viết giữ nguyên; áp lại không đổi gì", async () => {
  await withSuperuser(async (client) => {
    const { marker, userId } = await seedUser(client);
    const n1 = await insertBai(client, userId, marker, { repo_path: `N1-${marker}.md` });
    const a8b = await insertBai(client, userId, marker, { repo_path: `A8B-${marker}.md` });
    const f10 = await insertBai(client, userId, marker, { repo_path: `F10-${marker}.md` });
    const nguoiViet = await insertBai(client, userId, marker);

    await client.query(SQL_082);
    assert.deepEqual(await doc(client, n1), { repo_path: null, ma_bai: "N1" });
    assert.deepEqual(await doc(client, a8b), { repo_path: null, ma_bai: "A8B" });
    assert.deepEqual(await doc(client, f10), { repo_path: null, ma_bai: "F10" });
    assert.deepEqual(await doc(client, nguoiViet), { repo_path: null, ma_bai: null });

    await client.query(SQL_082);
    assert.deepEqual(await doc(client, a8b), { repo_path: null, ma_bai: "A8B" });
    const { rows: [{ n }] } = await client.query("SELECT count(*)::int AS n FROM lop_hoc.bai_viet WHERE repo_path IS NOT NULL");
    assert.equal(n, 0);
  });
});

test("082: CHECK chk_bai_viet_ma_bai — mã đúng mẫu qua, sai mẫu đỏ, NULL qua", async () => {
  await withSuperuser(async (client) => {
    await client.query(SQL_082);
    const { marker, userId } = await seedUser(client);
    for (const dung of ["N1", "A8B", "G0C", "F10"]) await insertBai(client, userId, marker, { ma_bai: dung });
    await insertBai(client, userId, marker, { ma_bai: null });
    for (const sai of ["n1", "N", "1A", "N1-", "AB1", ""]) {
      await client.query("SAVEPOINT sai_ma");
      await assert.rejects(insertBai(client, userId, marker, { ma_bai: sai }), (err) => {
        assert.equal(err.code, "23514", `mã ${JSON.stringify(sai)}: ${err.message}`);
        assert.equal(err.constraint, "chk_bai_viet_ma_bai");
        return true;
      });
      await client.query("ROLLBACK TO SAVEPOINT sai_ma");
    }
  });
});

test("082 rồi replay 076 thật: bài đã tách không bị gắn lại repo_path, kể cả khi slug khớp bài đội", async () => {
  await withSuperuser(async (client) => {
    await client.query(SQL_082);
    const { marker, userId } = await seedUser(client);
    const slug = (await client.query("SELECT lop_hoc.thu_vien_repo_slug('N1-ai-tao-sinh-la-gi.md') AS s")).rows[0].s;
    const { rows: [{ n: coSan }] } = await client.query("SELECT count(*)::int AS n FROM lop_hoc.bai_viet WHERE slug = $1", [slug]);
    assert.equal(coSan, 0, "DB test đã có bài slug N1 — dùng DB trống");
    const id = await insertBai(client, userId, marker, { slug, ma_bai: "N1" });

    await client.query(SQL_076);
    assert.deepEqual(await doc(client, id), { repo_path: null, ma_bai: "N1" });
    await client.query(SQL_082);
    assert.deepEqual(await doc(client, id), { repo_path: null, ma_bai: "N1" });
  });
});
