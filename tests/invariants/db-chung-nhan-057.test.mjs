import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-chung-nhan-057.test.mjs cần DATABASE_URL của DB test.");
assertNotProductionDatabase(DATABASE_URL, "db-chung-nhan-057.test.mjs");

const MIGRATION_BODY = readFileSync(
  new URL("../../db/migrations/057_chung_nhan.sql", import.meta.url),
  "utf8",
).replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");

const SIGNERS = JSON.stringify([{ ho_ten: "Nguyễn Văn A", chuc_danh: "Giảng viên" }]);

async function withClient(fn) {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  try {
    return await fn(client);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await client.query("RESET ROLE").catch(() => undefined);
    await releaseGrantLock(client);
    await client.end();
  }
}

async function ensureRole(client, name) {
  const role = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [name]);
  if (role.rowCount === 0) await client.query(`CREATE ROLE ${name}`);
}

async function seedEnrollment(client, label) {
  const suffix = `057-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const course = await client.query(
    "INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Migration 057') RETURNING id",
    [`${suffix}-course`],
  );
  const version = await client.query(
    "INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'Migration 057') RETURNING id",
    [course.rows[0].id, suffix],
  );
  const cohort = await client.query(
    "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, 'Migration 057', CURRENT_DATE) RETURNING id",
    [course.rows[0].id, version.rows[0].id, suffix],
  );
  const user = await client.query(
    "INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Học viên 057') RETURNING id",
    [`${suffix}@example.test`],
  );
  const enrollment = await client.query(
    "INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, 'active', now()) RETURNING id",
    [user.rows[0].id, cohort.rows[0].id],
  );
  return { enrollmentId: enrollment.rows[0].id, userId: user.rows[0].id };
}

const INSERT_SQL = `
  INSERT INTO lop_hoc.chung_nhan
    (enrollment_id, ma, ho_ten, ten_khoa, ten_lop, so_buoi, ngay_bat_dau, ngay_ket_thuc, ngay_cap, nguoi_ky, pdf, cap_by)
  VALUES ($1, $2, 'Nguyễn Thị Hằng', 'Khoá cơ bản', 'Lớp 057', $3, '2026-10-01', '2026-10-03', '2026-10-04', $4::jsonb, $5, $6)
  RETURNING id`;

function insertCertificate(client, { enrollmentId, userId }, overrides = {}) {
  const {
    ma = "7K2M-9QXA-4TBD",
    soBuoi = 3,
    nguoiKy = SIGNERS,
    pdf = Buffer.from("%PDF-test"),
  } = overrides;
  return client.query(INSERT_SQL, [enrollmentId, ma, soBuoi, nguoiKy, pdf, userId]);
}

async function expectRejected(client, name, run, code) {
  await client.query(`SAVEPOINT ${name}`);
  await assert.rejects(run(), (error) => error.code === code, `${name} phải bị DB từ chối với ${code}`);
  await client.query(`ROLLBACK TO SAVEPOINT ${name}`);
}

test("migration 057: áp lại được và không thay đổi dữ liệu đã có", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    await client.query(MIGRATION_BODY);
    const seeded = await seedEnrollment(client, "idem");
    await insertCertificate(client, seeded);
    await client.query(MIGRATION_BODY);
    const { rows } = await client.query(
      "SELECT ma FROM lop_hoc.chung_nhan WHERE enrollment_id = $1",
      [seeded.enrollmentId],
    );
    assert.deepEqual(rows, [{ ma: "7K2M-9QXA-4TBD" }]);
    await client.query("ROLLBACK");
  });
});

test("migration 057: CHECK từ chối mã sai dạng, thu hồi thiếu lý do, danh sách người ký rỗng và số buổi 0", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    await client.query(MIGRATION_BODY);
    const seeded = await seedEnrollment(client, "check");

    for (const [index, ma] of [
      "7k2m-9qxa-4tbd",
      "7K2M9QXA4TBD",
      "7K2M-9QXA-4TB",
      "7K2M-9QXA-4TBI",
      "7K2M-9QXA-4TBL",
      "7K2M-9QXA-4TBO",
      "7K2M-9QXA-4TBU",
    ].entries()) {
      await expectRejected(client, `ma_${index}`, () => insertCertificate(client, seeded, { ma }), "23514");
    }
    await expectRejected(client, "nguoi_ky_rong", () => insertCertificate(client, seeded, { nguoiKy: "[]" }), "23514");
    await expectRejected(client, "nguoi_ky_object", () => insertCertificate(client, seeded, { nguoiKy: "{}" }), "23514");
    await expectRejected(client, "so_buoi_0", () => insertCertificate(client, seeded, { soBuoi: 0 }), "23514");
    await expectRejected(client, "pdf_rong", () => insertCertificate(client, seeded, { pdf: Buffer.alloc(0) }), "23514");

    const { rows } = await insertCertificate(client, seeded);
    const id = rows[0].id;
    await expectRejected(
      client,
      "thu_hoi_thieu_ly_do",
      () => client.query(
        "UPDATE lop_hoc.chung_nhan SET trang_thai = 'da_thu_hoi', thu_hoi_at = now(), thu_hoi_by = $2 WHERE id = $1",
        [id, seeded.userId],
      ),
      "23514",
    );
    await expectRejected(
      client,
      "thu_hoi_ly_do_trang",
      () => client.query(
        "UPDATE lop_hoc.chung_nhan SET trang_thai = 'da_thu_hoi', thu_hoi_at = now(), thu_hoi_by = $2, ly_do_thu_hoi = '   ' WHERE id = $1",
        [id, seeded.userId],
      ),
      "23514",
    );
    await expectRejected(
      client,
      "ly_do_khi_hieu_luc",
      () => client.query("UPDATE lop_hoc.chung_nhan SET ly_do_thu_hoi = 'x' WHERE id = $1", [id]),
      "23514",
    );
    await client.query(
      "UPDATE lop_hoc.chung_nhan SET trang_thai = 'da_thu_hoi', thu_hoi_at = now(), thu_hoi_by = $2, ly_do_thu_hoi = 'Nhập nhầm' WHERE id = $1",
      [id, seeded.userId],
    );
    await client.query("ROLLBACK");
  });
});

test("migration 057: mỗi ghi danh một chứng nhận và mỗi mã một ghi danh", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    await client.query(MIGRATION_BODY);
    const first = await seedEnrollment(client, "uniq-a");
    const second = await seedEnrollment(client, "uniq-b");
    await insertCertificate(client, first);
    await expectRejected(client, "cung_ghi_danh", () => insertCertificate(client, first, { ma: "AAAA-BBBB-CCCC" }), "23505");
    await expectRejected(client, "cung_ma", () => insertCertificate(client, second), "23505");

    const conflict = await client.query(
      `${INSERT_SQL.replace("RETURNING id", "ON CONFLICT (enrollment_id) DO NOTHING RETURNING id")}`,
      [first.enrollmentId, "DDDD-EEEE-FFFF", 3, SIGNERS, Buffer.from("x"), first.userId],
    );
    assert.equal(conflict.rowCount, 0);
    await client.query("ROLLBACK");
  });
});

test("migration 057: hnca_api_user đọc/ghi/sửa được nhưng không DELETE hay TRUNCATE; hnca_worker_user chỉ đọc", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
    await ensureRole(client, "hnca_api_user");
    await ensureRole(client, "hnca_worker_user");
    await client.query(MIGRATION_BODY);
    const seeded = await seedEnrollment(client, "grant");
    const apiInserted = await seedEnrollment(client, "grant-api");
    await insertCertificate(client, seeded);

    await client.query("SET LOCAL ROLE hnca_api_user");
    const inserted = await insertCertificate(client, apiInserted, { ma: "ABCD-EFGH-JKMN" });
    assert.equal(inserted.rowCount, 1);
    const apiSeeded = await client.query("SELECT id FROM lop_hoc.chung_nhan WHERE enrollment_id = $1", [seeded.enrollmentId]);
    assert.equal(apiSeeded.rowCount, 1);
    const updated = await client.query(
      "UPDATE lop_hoc.chung_nhan SET trang_thai = 'da_thu_hoi', thu_hoi_at = now(), thu_hoi_by = $2, ly_do_thu_hoi = 'Nhập nhầm' WHERE enrollment_id = $1",
      [apiInserted.enrollmentId, apiInserted.userId],
    );
    assert.equal(updated.rowCount, 1);
    await expectRejected(client, "api_delete", () => client.query("DELETE FROM lop_hoc.chung_nhan"), "42501");
    await expectRejected(client, "api_truncate", () => client.query("TRUNCATE lop_hoc.chung_nhan"), "42501");
    await client.query("RESET ROLE");

    await client.query("SET LOCAL ROLE hnca_worker_user");
    const workerRead = await client.query("SELECT pdf FROM lop_hoc.chung_nhan WHERE enrollment_id = $1", [seeded.enrollmentId]);
    assert.equal(workerRead.rowCount, 1);
    // SELECT theo cột: dựng thư không cần người ký, ngày cấp, thông tin thu hồi, người cấp.
    for (const column of ["nguoi_ky", "ngay_cap", "thu_hoi_at", "thu_hoi_by", "ly_do_thu_hoi", "cap_by", "created_at"]) {
      await expectRejected(client, `worker_select_${column}`, () => client.query(`SELECT ${column} FROM lop_hoc.chung_nhan`), "42501");
    }
    await expectRejected(
      client,
      "worker_insert",
      () => client.query(INSERT_SQL, [seeded.enrollmentId, "GGGG-HHHH-JJJJ", 3, SIGNERS, Buffer.from("x"), seeded.userId]),
      "42501",
    );
    await expectRejected(client, "worker_update", () => client.query("UPDATE lop_hoc.chung_nhan SET so_buoi = 4"), "42501");
    await expectRejected(client, "worker_delete", () => client.query("DELETE FROM lop_hoc.chung_nhan"), "42501");
    await expectRejected(client, "worker_truncate", () => client.query("TRUNCATE lop_hoc.chung_nhan"), "42501");
    await client.query("RESET ROLE");
    await client.query("ROLLBACK");
  });
});

test("migration 057: trạng thái THẬT của DB (không transaction) — api không DELETE/TRUNCATE, worker chỉ SELECT theo cột dù đã GRANT rộng", async () => {
  await withClient(async (client) => {
    const roles = await client.query("SELECT rolname FROM pg_roles WHERE rolname = ANY($1::text[])", [["hnca_api_user", "hnca_worker_user"]]);
    const present = new Set(roles.rows.map((row) => row.rolname));
    const can = async (role, privilege) =>
      (await client.query("SELECT has_table_privilege($1, 'lop_hoc.chung_nhan', $2) AS ok", [role, privilege])).rows[0].ok;
    if (present.has("hnca_api_user")) {
      assert.deepEqual(
        [await can("hnca_api_user", "SELECT"), await can("hnca_api_user", "INSERT"), await can("hnca_api_user", "UPDATE")],
        [true, true, true],
      );
      assert.deepEqual(
        [await can("hnca_api_user", "DELETE"), await can("hnca_api_user", "TRUNCATE")],
        [false, false],
        "hnca_api_user không được DELETE/TRUNCATE chung_nhan",
      );
    }
    if (present.has("hnca_worker_user")) {
      // Worker đọc THEO CỘT (không có SELECT mức bảng): `has_table_privilege` SELECT là false, `has_column_privilege` đúng 11 cột.
      assert.equal(await can("hnca_worker_user", "SELECT"), false, "hnca_worker_user không được SELECT mức bảng chung_nhan");
      const { rows: readable } = await client.query(
        `SELECT a.attname FROM pg_attribute a
          WHERE a.attrelid = 'lop_hoc.chung_nhan'::regclass AND a.attnum > 0 AND NOT a.attisdropped
            AND has_column_privilege('hnca_worker_user', a.attrelid, a.attnum, 'SELECT')
          ORDER BY a.attname`,
      );
      assert.deepEqual(
        readable.map((row) => row.attname).sort(),
        ["id", "enrollment_id", "ma", "ho_ten", "ten_khoa", "ten_lop", "so_buoi", "ngay_bat_dau", "ngay_ket_thuc", "pdf", "trang_thai"].sort(),
        "hnca_worker_user chỉ được SELECT 11 cột dựng thư; thiếu bước re-apply 057 sau GRANT rộng?",
      );
      const extra = [];
      for (const privilege of ["INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"]) {
        if (await can("hnca_worker_user", privilege)) extra.push(privilege);
      }
      for (const privilege of ["INSERT", "UPDATE", "REFERENCES"]) {
        const { rows } = await client.query(
          "SELECT has_any_column_privilege('hnca_worker_user', 'lop_hoc.chung_nhan', $1) AS ok",
          [privilege],
        );
        if (rows[0].ok) extra.push(`${privilege} (cột)`);
      }
      assert.deepEqual(extra, [], "hnca_worker_user chỉ được SELECT chung_nhan; thiếu bước re-apply 057 sau GRANT rộng?");
    }
  });
});
