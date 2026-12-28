// L3 — migration 070: câu 100 của khảo sát cuối khoá Cơ bản (v1) nói về khoá Nâng cao và mã giảm 20%,
// lựa chọn mới đứng đầu, ba lựa chọn cũ giữ nguyên chữ. Chạy trên Postgres thật, áp hai lần, rollback cuối ca.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error("db-khao-sat-nang-cao-070.test.mjs cần DATABASE_URL của DB test.");
assertNotProductionDatabase(DATABASE_URL, "db-khao-sat-nang-cao-070.test.mjs");

const strip = (sql) => sql.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");
const MIGRATION_055 = strip(readFileSync(new URL("../../db/migrations/055_cam_on_khao_sat.sql", import.meta.url), "utf8"));
const MIGRATION_070 = strip(readFileSync(new URL("../../db/migrations/070_khao_sat_khoa_nang_cao.sql", import.meta.url), "utf8"));

const OLD_OPTIONS = ["Có, vui lòng gửi thông tin về chương trình phù hợp trước", "Có, vui lòng liên hệ để trao đổi về một buổi tư vấn 1:1", "Chưa cần liên hệ lúc này"];
const NEW_OPTION = "Có, tôi muốn đăng ký khoá Nâng cao và giữ mã giảm 20% học phí";

async function rows(client) {
  const { rows } = await client.query(
    `SELECT q.order_index, q.question_type, q.label, q.is_required, q.options_json
     FROM lop_hoc.form_questions q
     JOIN lop_hoc.form_versions v ON v.id = q.form_version_id
     JOIN lop_hoc.forms f ON f.id = v.form_id
     WHERE f.code = 'khao-sat-cuoi-khoa-co-ban' AND v.version_code = 'v1'
     ORDER BY q.order_index`,
  );
  return rows;
}

test("migration 070: chỉ đổi câu 100, thêm lựa chọn Nâng cao đứng đầu, áp lại được", async () => {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  try {
    await client.query("BEGIN");
    await client.query(MIGRATION_055);
    const before = await rows(client);
    await client.query(MIGRATION_070);
    await client.query(MIGRATION_070);
    const after = await rows(client);

    assert.equal(after.length, before.length);
    for (const [i, row] of after.entries()) {
      if (row.order_index === 100) continue;
      assert.deepEqual(row, before[i], `migration 070 đổi câu ${row.order_index}`);
    }
    const q100 = after.find((row) => row.order_index === 100);
    assert.equal(q100.question_type, "single_choice");
    assert.equal(q100.is_required, false);
    assert.deepEqual(q100.options_json, [NEW_OPTION, ...OLD_OPTIONS]);
    assert.match(q100.label, /Khoá Nâng cao khai giảng ngày 19\/11\/2026/);
    assert.match(q100.label, /trước 23:59 ngày 03\/11\/2026 được giữ mã giảm 20% học phí/);
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    await releaseGrantLock(client);
    await client.end();
  }
});
