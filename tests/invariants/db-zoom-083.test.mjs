// =============================================================================
// L3 — migration 083: file riêng của bài video Tài liệu + nhịp quét lại danh sách file Zoom (`.ai/DC-zoom-tu-luu-chat-tom-tat.md`).
//
//   1. DB: mỗi dòng `zoom_recording_rieng` và `zoom_recording_quet` thuộc ĐÚNG MỘT trong buổi học / bài video — cả hai NULL và cả
//      hai có đều bị từ chối (23514). Khoá `zoom-recordings/thu-vien/<băm>/rieng/…` qua CHECK `r2_key` của 080; khoá thư viện
//      ngoài `rieng/` vẫn bị chặn. Dòng quét đang mở có `quet_tiep_luc`, dòng đã xong có `xong_luc` + `ket_thuc`.
//   2. Áp lại 083 (và 080 sau 083) không lỗi, không đổi tập cột/ràng buộc, không trả lại NOT NULL của `cohort_session_id`.
//   3. Quyền `zoom_recording_quet`: worker SELECT/INSERT + UPDATE đúng các cột nhịp quét, không DELETE/TRUNCATE; API, bot Zalo,
//      ingestion không có quyền nào. Worker không UPDATE được `bai_viet_id` của dòng riêng.
// DB của CI `GRANT ALL` rồi mới áp lại 083, nên phép đọc quyền áp lại migration trong cùng transaction (rollback) trước khi đo.
// =============================================================================
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { DELETE_ALLOWLIST } from "./lib/db-delete-allowlists.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-zoom-083.test.mjs cần DATABASE_URL của DB test đã chạy migration.");
assertNotProductionDatabase(DATABASE_URL, "db-zoom-083.test.mjs");

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const body = (file) => readFileSync(join(ROOT, "db/migrations", file), "utf8").replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");
const MIGRATION_SQL = readFileSync(join(ROOT, "db/migrations/083_zoom_quet_file_rieng.sql"), "utf8");
const MIGRATION_BODY = body("083_zoom_quet_file_rieng.sql");
const MIGRATION_080_BODY = body("080_zoom_recording_rieng.sql");
const GRANTS = readFileSync(join(ROOT, "db/grants/hnca_worker_user.sql"), "utf8");
const QUET = "lop_hoc.zoom_recording_quet";
const RIENG = "lop_hoc.zoom_recording_rieng";

const WORKER_QUET_UPDATE_COLUMNS = ["ket_thuc", "lan_quet", "last_error_code", "loi_lien_tiep", "quet_luc", "quet_tiep_luc", "updated_at", "xong_luc"];

async function withClient(fn, { lock = false } = {}) {
  const client = new Client({ connectionString: DATABASE_URL });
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

async function seed(client) {
  const marker = `l3-083-${randomUUID()}`;
  const { rows: [course] } = await client.query("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id", [`${marker}-c`, marker]);
  const { rows: [version] } = await client.query(
    "INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title, status) VALUES ($1, $2, $3, 'draft') RETURNING id",
    [course.id, `${marker}-v`, marker],
  );
  const { rows: [lesson] } = await client.query("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 1, $2) RETURNING id", [version.id, marker]);
  const { rows: [cohort] } = await client.query(
    "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, $4, CURRENT_DATE) RETURNING id",
    [course.id, version.id, `${marker}-k`, marker],
  );
  const { rows: [session] } = await client.query(
    "INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, calendar_event_uid) VALUES ($1, $2, now(), $3) RETURNING id",
    [cohort.id, lesson.id, `${marker}-s`],
  );
  const { rows: [user] } = await client.query("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Tác giả L3') RETURNING id", [`${marker}@example.invalid`]);
  const { rows: [bai] } = await client.query(
    "INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, loai) VALUES ($1, $2, 'Video L3', '', 'video') RETURNING id",
    [`${marker}-b`, user.id],
  );
  return { sessionId: session.id, baiId: bai.id };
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

test("083: dòng riêng thuộc đúng một trong buổi học / bài video — cả hai NULL và cả hai có đều bị từ chối; khoá thu-vien/…/rieng/ đi qua", async () => {
  await withClient(async (c) => {
    const { sessionId, baiId } = await seed(c);
    const insert = "INSERT INTO lop_hoc.zoom_recording_rieng (cohort_session_id, bai_viet_id, meeting_uuid, zoom_file_id, loai, status, r2_key, copied_at) VALUES ($1, $2, 'u-083', $3, 'summary', $4, $5, $6)";
    const KEY_TV = "zoom-recordings/thu-vien/b6b05fcbb24fce2e/rieng/summary/f-1.json";
    await expectReject(c, insert, [null, null, "f-null", "pending", null, null], "23514", "chk_zoom_recording_rieng_buoi_hoac_bai");
    await expectReject(c, insert, [sessionId, baiId, "f-both", "pending", null, null], "23514", "chk_zoom_recording_rieng_buoi_hoac_bai");
    await c.query(insert, [null, baiId, "f-1", "copied", KEY_TV, new Date()]);
    await c.query(insert, [sessionId, null, "f-2", "pending", null, null]);
    await expectReject(c, insert, [null, baiId, "f-3", "copied", "zoom-recordings/thu-vien/b6b05fcbb24fce2e/f-3.json", new Date()], "23514", "chk_zoom_recording_rieng_r2_key_trong_rieng");
    // UPDATE cũng không đưa dòng về trạng thái không chủ.
    await expectReject(c, "UPDATE lop_hoc.zoom_recording_rieng SET bai_viet_id = NULL WHERE zoom_file_id = 'f-1' AND meeting_uuid = 'u-083'", [], "23514", "chk_zoom_recording_rieng_buoi_hoac_bai");
  });
});

test("083: dòng quét thuộc đúng một chủ (cả hai NULL bị từ chối); đang mở có quet_tiep_luc, đã xong có xong_luc + ket_thuc hợp lệ", async () => {
  await withClient(async (c) => {
    const { sessionId, baiId } = await seed(c);
    const insert = "INSERT INTO lop_hoc.zoom_recording_quet (meeting_uuid, cohort_session_id, bai_viet_id, moc_ghi, quet_tiep_luc, xong_luc, ket_thuc) VALUES ($1, $2, $3, now(), $4, $5, $6)";
    const now = new Date();
    await expectReject(c, insert, ["q-null", null, null, now, null, null], "23514", "chk_zoom_recording_quet_buoi_hoac_bai");
    await expectReject(c, insert, ["q-both", sessionId, baiId, now, null, null], "23514", "chk_zoom_recording_quet_buoi_hoac_bai");
    await expectReject(c, insert, ["q-khong-hen", sessionId, null, null, null, null], "23514", "chk_zoom_recording_quet_mo_hoac_xong");
    await expectReject(c, insert, ["q-xong-thieu-ly-do", sessionId, null, null, now, null], "23514", "chk_zoom_recording_quet_mo_hoac_xong");
    await expectReject(c, insert, ["q-ca-hai", sessionId, null, now, now, "het_luot"], "23514", "chk_zoom_recording_quet_mo_hoac_xong");
    await expectReject(c, insert, ["q-ly-do-la", sessionId, null, null, now, "khac"], "23514", "chk_zoom_recording_quet_ket_thuc");
    await expectReject(c, insert, ["", sessionId, null, now, null, null], "23514", "chk_zoom_recording_quet_meeting_uuid");
    await c.query(insert, ["q-mo", sessionId, null, now, null, null]);
    await c.query(insert, ["q-xong", null, baiId, null, now, "zoom_gone"]);
    await expectReject(c, insert, ["q-mo", sessionId, null, now, null, null], "23505");
  });
});

test("083: áp lại 083 hai lần, và 080 sau 083, không lỗi, không đổi tập cột/ràng buộc; cohort_session_id vẫn NULL được", async () => {
  await withClient(async (c) => {
    const snapshot = async () =>
      (
        await c.query(
          `SELECT (SELECT string_agg(column_name || ':' || is_nullable, ',' ORDER BY column_name) FROM information_schema.columns
                    WHERE table_schema = 'lop_hoc' AND table_name = 'zoom_recording_rieng') AS cols_rieng,
                  (SELECT string_agg(column_name, ',' ORDER BY column_name) FROM information_schema.columns
                    WHERE table_schema = 'lop_hoc' AND table_name = 'zoom_recording_quet') AS cols_quet,
                  (SELECT string_agg(conname, ',' ORDER BY conname) FROM pg_constraint WHERE conrelid = $1::regclass) AS cons_rieng,
                  (SELECT string_agg(conname, ',' ORDER BY conname) FROM pg_constraint WHERE conrelid = $2::regclass) AS cons_quet`,
          [RIENG, QUET],
        )
      ).rows[0];
    const before = await snapshot();
    await c.query(MIGRATION_BODY);
    await c.query(MIGRATION_BODY);
    await c.query(MIGRATION_080_BODY);
    await c.query(MIGRATION_BODY);
    assert.deepEqual(await snapshot(), before);
    assert.match(before.cols_rieng, /cohort_session_id:YES/);
    assert.match(before.cols_rieng, /bai_viet_id:YES/);
    assert.match(before.cons_rieng, /chk_zoom_recording_rieng_buoi_hoac_bai/);
  }, { lock: true });
});

test("083: quyền bảng quét — worker SELECT/INSERT + UPDATE đúng cột nhịp quét, không DELETE/TRUNCATE; API, bot Zalo, ingestion không có gì; worker không UPDATE bai_viet_id dòng riêng", async () => {
  const { rows } = await withClient(async (c) => {
    await c.query(MIGRATION_080_BODY);
    await c.query(MIGRATION_BODY);
    return c.query(
      `SELECT r.rolname,
              has_table_privilege(r.rolname, $1, 'SELECT') AS sel, has_table_privilege(r.rolname, $1, 'INSERT') AS ins,
              has_table_privilege(r.rolname, $1, 'UPDATE') AS upd, has_table_privilege(r.rolname, $1, 'DELETE') AS del,
              has_table_privilege(r.rolname, $1, 'TRUNCATE') AS trunc, has_table_privilege(r.rolname, $1, 'REFERENCES') AS refs,
              has_table_privilege(r.rolname, $1, 'TRIGGER') AS trig,
              (SELECT array_agg(a.attname::text ORDER BY a.attname) FROM pg_attribute a
                WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
                  AND has_column_privilege(r.rolname, $1, a.attname, 'UPDATE')) AS upd_cols,
              (SELECT array_agg(a.attname::text ORDER BY a.attname) FROM pg_attribute a
                WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
                  AND has_column_privilege(r.rolname, $1, a.attname, 'SELECT')) AS sel_cols,
              has_column_privilege(r.rolname, $2, 'bai_viet_id', 'UPDATE') AS rieng_bai_upd,
              has_column_privilege(r.rolname, $2, 'cohort_session_id', 'UPDATE') AS rieng_buoi_upd
         FROM pg_roles r WHERE r.rolname IN ('hnca_api_user', 'hnca_worker_user', 'hnca_zalobot_user', 'hnca_ingestion_user') ORDER BY r.rolname`,
      [QUET, RIENG],
    );
  }, { lock: true });
  const by = Object.fromEntries(rows.map((r) => [r.rolname, r]));
  assert.ok(by.hnca_api_user && by.hnca_worker_user, "thiếu role api/worker trên DB test");
  const w = by.hnca_worker_user;
  assert.deepEqual([w.sel, w.ins, w.upd, w.del, w.trunc, w.refs, w.trig], [true, true, false, false, false, false, false], "worker: SELECT, INSERT; UPDATE chỉ theo cột");
  assert.deepEqual(w.upd_cols, WORKER_QUET_UPDATE_COLUMNS);
  assert.deepEqual([w.rieng_bai_upd, w.rieng_buoi_upd], [false, false], "worker không đổi chủ của dòng riêng");
  for (const name of ["hnca_api_user", "hnca_zalobot_user", "hnca_ingestion_user"]) {
    const r = by[name];
    if (!r) continue;
    assert.deepEqual([r.sel, r.ins, r.upd, r.del, r.trunc], [false, false, false, false, false], `${name} không có quyền nào trên bảng quét`);
    assert.equal(r.sel_cols, null, `${name} không đọc được cột nào`);
  }
});

test("083: không role nào được DELETE bảng quét (DELETE_ALLOWLIST); file grants của worker khai đúng quyền; migration không DELETE", () => {
  for (const [role, tables] of Object.entries(DELETE_ALLOWLIST)) assert.ok(!tables.has(QUET), `${role} không được DELETE ${QUET}`);
  const grants = GRANTS.replace(/--.*$/gm, "");
  assert.match(grants, /GRANT\s+SELECT,\s*INSERT\s+ON\s+lop_hoc\.zoom_recording_quet\s+TO\s+hnca_worker_user\s*;/i);
  const cols = [...grants.matchAll(/GRANT\s+UPDATE\s*\(([^)]*)\)\s+ON\s+lop_hoc\.zoom_recording_quet\s+TO\s+hnca_worker_user\s*;/gi)].flatMap((m) => m[1].split(",").map((x) => x.trim()));
  assert.deepEqual([...new Set(cols)].sort(), WORKER_QUET_UPDATE_COLUMNS);
  assert.doesNotMatch(grants, /(DELETE|TRUNCATE)[^;]*zoom_recording_quet/i);
  // `ON DELETE CASCADE` của FK nhịp quét là hành vi khoá ngoại, không phải câu xoá hay quyền xoá.
  const migration = MIGRATION_SQL.replace(/--.*$/gm, "").replace(/\bON DELETE CASCADE\b/g, "");
  assert.doesNotMatch(migration, /\bDELETE\b|TRUNCATE/i);
  assert.equal((MIGRATION_SQL.replace(/--.*$/gm, "").match(/\bON DELETE CASCADE\b/g) ?? []).length, 2, "chỉ hai FK của bảng quét cascade");
  assert.doesNotMatch(MIGRATION_SQL.replace(/--.*$/gm, ""), /zoom_recording_rieng[^;]*ON DELETE CASCADE/i, "dòng file riêng không bao giờ bị xoá theo buổi/bài");
  assert.match(migration, /REVOKE ALL ON lop_hoc\.zoom_recording_quet FROM PUBLIC/);
});
