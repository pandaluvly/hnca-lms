// =============================================================================
// L3 — TEST BẤT BIẾN: migration nhắc tên role phải áp lại được, hoặc nằm trong `db/prodlike/khong-ap-lai.txt`.
//
// `db/prodlike/setup.sh` bước 4/4 áp LẠI mọi migration có nhắc `hnca_(api|worker|zalobot)_user` để siết quyền
// sau các grants file. Migration không idempotent (CREATE TABLE không IF NOT EXISTS, ADD CONSTRAINT không DROP
// trước…) làm bước đó đỏ ở CI. Danh sách `khong-ap-lai.txt` là nguồn duy nhất cho tập được bỏ qua; `setup.sh`
// và test này cùng đọc nó.
//
// Cách đo: tạo DB tạm trên cụm giống prod (`PRODLIKE_DATABASE_URL`, role `postgres`, ba role ứng dụng đã có),
// chạy toàn bộ migration một lần như `db/run-migrations.mjs`, rồi áp lại từng migration nhắc tên role:
//   - không nằm trong danh sách ⇒ lần áp lại PHẢI thành công;
//   - nằm trong danh sách ⇒ lần áp lại PHẢI thất bại (mục không còn đúng thì gỡ khỏi danh sách);
//   - mục trong danh sách phải là file có thật và có nhắc tên role.
// DB tạm bị xoá khi xong; DB `hnca_prodlike` mà các test quyền cột đo không bị chạm.
// THROW nếu thiếu `PRODLIKE_DATABASE_URL`, không skip.
// =============================================================================
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";

const { Client } = pg;

const ROLE_RE = /hnca_(api|worker|zalobot)_user/;
const ROLES = ["hnca_api_user", "hnca_worker_user", "hnca_zalobot_user"];
const MIGRATIONS_DIR = new URL("../../db/migrations/", import.meta.url);
const KHONG_AP_LAI = new URL("../../db/prodlike/khong-ap-lai.txt", import.meta.url);

/** Tên file trong danh sách: bỏ dòng trống và dòng bắt đầu bằng `#`, mỗi mục một dòng. */
function docDanhSach(text) {
  return text
    .split("\n")
    .map((d) => d.trim())
    .filter((d) => d !== "" && !d.startsWith("#"));
}

/** Đổi tên DB trong URI, giữ nguyên phần còn lại. */
function dsnDen(dsn, db) {
  const u = new URL(dsn);
  u.pathname = `/${db}`;
  return u.href;
}

const CACH_SUA = (file) =>
  `Sửa ${file} cho chạy lại được (CREATE TABLE IF NOT EXISTS, DROP CONSTRAINT IF EXISTS trước ADD CONSTRAINT…) ` +
  "— hoặc, nếu quyền của nó đã nằm trong db/grants/*.sql, thêm tên file vào db/prodlike/khong-ap-lai.txt.";

test("migration nhắc tên role áp lại được, hoặc nằm trong khong-ap-lai.txt", async (t) => {
  const prodlike = process.env.PRODLIKE_DATABASE_URL;
  if (!prodlike) {
    throw new Error(
      "db-migration-role-reapply: thiếu PRODLIKE_DATABASE_URL — dựng cụm bằng db/prodlike/setup.sh (xem .ai/RAO-CUNG.md).",
    );
  }

  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
  const sqlCua = new Map(files.map((f) => [f, readFileSync(new URL(f, MIGRATIONS_DIR), "utf8")]));
  const coRole = files.filter((f) => ROLE_RE.test(sqlCua.get(f)));
  assert.ok(coRole.length >= 10, `chỉ thấy ${coRole.length} migration nhắc tên role — mẫu tên hoặc đường dẫn sai, test sẽ xanh rỗng`);

  const khongApLai = docDanhSach(readFileSync(KHONG_AP_LAI, "utf8"));
  assert.ok(khongApLai.length >= 1, "khong-ap-lai.txt rỗng — 029 và 037 là hai ca không áp lại được đã biết");

  const loiDanhSach = [];
  for (const ten of new Set(khongApLai)) {
    if (!sqlCua.has(ten)) loiDanhSach.push(`${ten}: không có trong db/migrations/ — gỡ dòng này khỏi khong-ap-lai.txt`);
    else if (!coRole.includes(ten)) loiDanhSach.push(`${ten}: không nhắc tên role nào nên setup.sh không áp lại nó — gỡ dòng này`);
  }
  if (new Set(khongApLai).size !== khongApLai.length) loiDanhSach.push("khong-ap-lai.txt có dòng trùng");
  assert.ok(loiDanhSach.length === 0, `khong-ap-lai.txt sai:\n  ${loiDanhSach.join("\n  ")}`);

  const tenDb = `hnca_reapply_${process.pid}_${Date.now()}`;
  const admin = new Client({ connectionString: dsnDen(prodlike, "postgres") });
  await admin.connect();
  let db;
  try {
    const dangNhap = await admin.query("SELECT current_user AS u, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS su");
    assert.deepEqual(dangNhap.rows[0], { u: "postgres", su: true }, "PRODLIKE_DATABASE_URL phải là role superuser 'postgres'");
    const roleCo = (await admin.query("SELECT rolname FROM pg_roles WHERE rolname = ANY($1)", [ROLES])).rows.map((r) => r.rolname);
    assert.deepEqual(roleCo.sort(), [...ROLES].sort(), "cụm thiếu role ứng dụng — chạy db/prodlike/setup.sh trước");

    await admin.query(`CREATE DATABASE "${tenDb}"`);
    db = new Client({ connectionString: dsnDen(prodlike, tenDb) });
    await db.connect();

    for (const f of files) await db.query(sqlCua.get(f));

    const dangLoi = [];
    const khongCoLoi = [];
    for (const f of coRole) {
      // Mỗi file một kết nối, như `psql -f` ở setup.sh: file lỗi giữa BEGIN…COMMIT để lại transaction dở.
      let loi = null;
      const mot = new Client({ connectionString: dsnDen(prodlike, tenDb) });
      await mot.connect();
      try {
        await mot.query(sqlCua.get(f));
      } catch (e) {
        loi = e;
      } finally {
        await mot.end();
      }
      if (khongApLai.includes(f)) {
        if (!loi) khongCoLoi.push(f);
      } else if (loi) {
        dangLoi.push(`${f}: áp lại lần hai lỗi — ${loi.message}\n    ${CACH_SUA(f)}`);
      }
    }

    await t.test("migration nhắc tên role ngoài danh sách áp lại được", () => {
      assert.ok(dangLoi.length === 0, `\n  ${dangLoi.join("\n  ")}`);
    });
    await t.test("mục trong khong-ap-lai.txt thật sự không áp lại được", () => {
      assert.ok(
        khongCoLoi.length === 0,
        `áp lại thành công nên không còn lý do liệt kê — gỡ khỏi db/prodlike/khong-ap-lai.txt: ${khongCoLoi.join(", ")}`,
      );
    });
    console.log(`db-migration-role-reapply: ${coRole.length} migration nhắc tên role, ${khongApLai.length} nằm trong danh sách không áp lại`);
  } finally {
    await db?.end().catch(() => {});
    await admin.query(`DROP DATABASE IF EXISTS "${tenDb}" WITH (FORCE)`).catch(() => {});
    await admin.end();
  }
});
