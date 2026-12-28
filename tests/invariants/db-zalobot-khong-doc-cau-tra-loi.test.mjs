// =============================================================================
// L3 — INV-016: bot Zalo biết AI đã gửi khảo sát (`form_participations`) nên tuyệt đối không được có quyền gì
// trên NỘI DUNG (`form_responses`, `form_answers`). Có cả hai là ghép được tên với câu trả lời ẩn danh.
//
// Đo trên cụm giống prod (`db/prodlike/setup.sh`): quyền ở đó là cộng dồn của mọi migration và grants file.
// THROW nếu thiếu `PRODLIKE_DATABASE_URL`, không skip.
// =============================================================================
import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";

const { Client } = pg;
const PRODLIKE_DATABASE_URL = process.env.PRODLIKE_DATABASE_URL;

if (!PRODLIKE_DATABASE_URL) {
  throw new Error("db-zalobot-khong-doc-cau-tra-loi.test.mjs cần PRODLIKE_DATABASE_URL — xem .ai/RAO-CUNG.md.");
}

test("hnca_zalobot_user không có quyền nào trên form_responses / form_answers", async () => {
  const client = new Client({ connectionString: PRODLIKE_DATABASE_URL });
  await client.connect();
  try {
    // Đối chứng: cùng phép đo phải thấy quyền bot thật sự có, nếu không thì cụm chưa cấp gì và test xanh rỗng.
    const { rows: [control] } = await client.query(
      "SELECT has_any_column_privilege('hnca_zalobot_user', 'lop_hoc.form_participations', 'SELECT') AS ok",
    );
    assert.equal(control.ok, true, "bot phải đọc được form_participations (migration 079)");

    for (const table of ["lop_hoc.form_responses", "lop_hoc.form_answers"]) {
      const { rows: [held] } = await client.query(
        `SELECT has_any_column_privilege('hnca_zalobot_user', $1, 'SELECT, INSERT, UPDATE, REFERENCES') AS any_column,
                has_table_privilege('hnca_zalobot_user', $1, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS any_table`,
        [table],
      );
      assert.deepEqual(held, { any_column: false, any_table: false }, `bot không được có quyền trên ${table}`);
    }
  } finally {
    await client.end();
  }
});
