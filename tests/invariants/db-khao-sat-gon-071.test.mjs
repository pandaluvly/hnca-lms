// L3 — migration 071: khảo sát cuối khoá Cơ bản (v1) gọn theo nội dung đã dạy. Chạy trên Postgres thật,
// áp 055 → 070 → 071 hai lần trong một transaction rồi rollback; thêm ca đã có câu trả lời thì 071 phải dừng.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error("db-khao-sat-gon-071.test.mjs cần DATABASE_URL của DB test.");
assertNotProductionDatabase(DATABASE_URL, "db-khao-sat-gon-071.test.mjs");

const read = (name) => readFileSync(new URL(`../../db/migrations/${name}`, import.meta.url), "utf8").replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");
const M055 = read("055_cam_on_khao_sat.sql");
const M070 = read("070_khao_sat_khoa_nang_cao.sql");
const M071 = read("071_khao_sat_gon_theo_noi_dung_day.sql");

const VERSION_SQL = `SELECT v.id FROM lop_hoc.form_versions v JOIN lop_hoc.forms f ON f.id = v.form_id
  WHERE f.code = 'khao-sat-cuoi-khoa-co-ban' AND v.version_code = 'v1'`;

async function withTx(fn) {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  try {
    await client.query("BEGIN");
    await client.query(M055);
    await client.query(M070);
    await fn(client);
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    await releaseGrantLock(client);
    await client.end();
  }
}

test("migration 071: bỏ câu 21 và 90, lời mở đầu không còn placeholder, câu 30/60/120 theo nội dung đã dạy", async () => {
  await withTx(async (client) => {
    await client.query(M071);
    await client.query(M071);
    const { rows: [version] } = await client.query(`SELECT intro_text FROM lop_hoc.form_versions WHERE id = (${VERSION_SQL})`);
    assert.doesNotMatch(version.intro_text, /[{}]/);
    assert.match(version.intro_text, /^Đội ngũ Hưng Nghiệp Cùng AI mong nhận góp ý/);
    assert.match(version.intro_text, /trừ khi anh\/chị đồng ý cho liên hệ hoặc cho trích dẫn ở cuối form\.$/);
    const { rows } = await client.query(`SELECT order_index, label, options_json FROM lop_hoc.form_questions WHERE form_version_id = (${VERSION_SQL}) ORDER BY order_index`);
    assert.deepEqual(rows.map((r) => r.order_index), [0, 1, 20, 30, 40, 50, 60, 80, 100, 110, 120]);
    const by = Object.fromEntries(rows.map((r) => [r.order_index, r]));
    assert.equal(by[30].options_json.length, 10);
    assert.equal(by[30].options_json.at(-2), "Kết quả khác (ô nhập bắt buộc khi chọn)");
    assert.equal(by[30].options_json.at(-1), "Chưa hoàn thành kết quả nào (loại trừ các mục khác)");
    assert.ok(by[30].options_json.includes("Câu lệnh giao việc cho AI theo khung TCREI"));
    assert.ok(!by[30].options_json.some((o) => /72 giờ|trợ lý AI cho một việc lặp lại|Khung nội dung đào tạo/.test(o)));
    assert.doesNotMatch(by[60].label, /72 giờ/);
    assert.doesNotMatch(by[120].label, /câu 4|Note:/);
    assert.match(by[100].label, /giảm 20% học phí/);
  });
});

for (const order of [21, 90]) test(`migration 071: câu ${order} đã có câu trả lời thì dừng, không xoá`, async () => {
  await withTx(async (client) => {
    const { rows: [q] } = await client.query(`SELECT id FROM lop_hoc.form_questions WHERE form_version_id = (${VERSION_SQL}) AND order_index = $1`, [order]);
    const { rows: [a] } = await client.query(
      `INSERT INTO lop_hoc.form_assignments (form_version_id, target_type, target_id, response_mode, is_active)
       VALUES ((${VERSION_SQL}), 'cohort', -71, 'student_choice', true) RETURNING id`,
    );
    const { rows: [r] } = await client.query("INSERT INTO lop_hoc.form_responses (form_assignment_id, anonymous_token, submitted_at) VALUES ($1, gen_random_uuid(), now()) RETURNING id", [a.id]);
    await client.query("INSERT INTO lop_hoc.form_answers (response_id, question_id, json_value) VALUES ($1, $2, '{}'::jsonb)", [r.id, q.id]);
    await assert.rejects(client.query(M071), /071: câu 21 hoặc 90 đã có câu trả lời/);
  });
});
