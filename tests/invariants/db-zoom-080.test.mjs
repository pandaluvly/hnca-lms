// =============================================================================
// L3 — migration 080: file RIÊNG của bản ghi Zoom (`lop_hoc.zoom_recording_rieng`): tiếng từng người, timeline, chat, tóm tắt AI.
//
// Canh điều Panda dặn 09/12/2026: tiếng riêng của từng người không bao giờ tới học viên (`.ai/DC-zoom-keo-het-file-ghi-hinh.md` H2, H4).
//   1. DB: bảng chung `zoom_recording_files` từ chối khoá R2 trong `rieng/`; bảng riêng từ chối khoá ngoài `rieng/` (23514).
//   2. Quyền: worker SELECT/INSERT + UPDATE đúng các cột job ghi, không DELETE/TRUNCATE; API chỉ SELECT; bot Zalo và ingestion
//      không có quyền nào; không role nào được DELETE.
//   3. Mã: chỉ vài file khai báo được nhắc tới bảng này, và trong repository của API chỉ MỘT hàm (cổng nhân sự) đọc nó —
//      câu SQL phục vụ học viên không bao giờ đọc nó.
// DB của CI `GRANT ALL` rồi mới áp lại 080, nên phép đọc quyền áp lại migration trong cùng transaction (rollback) trước khi đo.
// =============================================================================
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { DELETE_ALLOWLIST } from "./lib/db-delete-allowlists.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-zoom-080.test.mjs cần DATABASE_URL của DB test đã chạy migration.");
assertNotProductionDatabase(DATABASE_URL, "db-zoom-080.test.mjs");

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const MIGRATION_SQL = readFileSync(join(ROOT, "db/migrations/080_zoom_recording_rieng.sql"), "utf8");
const MIGRATION_BODY = MIGRATION_SQL.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");
const GRANTS = readFileSync(join(ROOT, "db/grants/hnca_worker_user.sql"), "utf8");
const RIENG = "lop_hoc.zoom_recording_rieng";

/** Cột job ghi (khớp các câu UPDATE trong `zoom-recording-rieng.repository.ts`). */
const WORKER_UPDATE_COLUMNS = [
  "attempts", "copied_at", "file_extension", "file_size", "first_failed_at", "last_error_code", "next_attempt_at", "nhan_su_user_id",
  "r2_key", "recording_end", "recording_start", "recording_type", "staff_alerted_at", "status", "ten_hien_thi", "updated_at",
];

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

async function seedSession(client) {
  const marker = `l3-080-${randomUUID()}`;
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
  return { marker, sessionId: session.id };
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

const KEY_OK = "zoom-recordings/7/9/0123456789abcdef/rieng/tieng-rieng/pa-1.m4a";
const KEY_COMMON = "zoom-recordings/7/9/0123456789abcdef/abc.mp4";

test("080: bảng chung từ chối khoá R2 trong rieng/ (23514); khoá thường, khoá thư viện video và r2_key NULL đi qua", async () => {
  await withClient(async (c) => {
    const { sessionId } = await seedSession(c);
    const insert = "INSERT INTO lop_hoc.zoom_recording_files (cohort_session_id, meeting_uuid, zoom_file_id, file_type, status, r2_key, copied_at) VALUES ($1, $2, $3, $4, $5, $6, $7)";
    await expectReject(c, insert, [sessionId, "u-1", "f-1", "M4A", "copied", KEY_OK, new Date()], "23514", "chk_zoom_recording_files_khong_rieng");
    await expectReject(c, insert, [sessionId, "u-1", "f-2", "MP4", "copied", "zoom-recordings/1/2/abc/rieng/x.mp4", new Date()], "23514", "chk_zoom_recording_files_khong_rieng");
    await c.query(insert, [sessionId, "u-1", "f-3", "MP4", "copied", KEY_COMMON, new Date()]);
    await c.query(insert, [sessionId, "u-1", "f-4", "MP4", "pending", null, null]);
    // UPDATE cũng bị chặn: không đường nào đưa khoá rieng/ vào bảng này.
    await expectReject(c, "UPDATE lop_hoc.zoom_recording_files SET r2_key = $1 WHERE zoom_file_id = 'f-3'", [KEY_OK], "23514", "chk_zoom_recording_files_khong_rieng");
  });
});

test("080: bảng riêng từ chối khoá ngoài rieng/, khoá có .., loại lạ, nhan_su_user_id ở loại không phải tiếng riêng, đuôi/tên sai dạng (23514); trùng (meeting_uuid, file) ⇒ 23505", async () => {
  await withClient(async (c) => {
    const { sessionId } = await seedSession(c);
    const { rows: [user] } = await c.query("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Người L3') RETURNING id", [`l3-080-${randomUUID()}@example.invalid`]);
    const base = "INSERT INTO lop_hoc.zoom_recording_rieng (cohort_session_id, meeting_uuid, zoom_file_id, loai, status, r2_key, copied_at, nhan_su_user_id, file_extension, ten_hien_thi, recording_type, file_size) VALUES ($1, 'u-1', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)";
    const row = (over) => {
      const v = { file: "f-ok", loai: "tieng_rieng", status: "copied", key: KEY_OK, copied: new Date(), user: null, ext: "m4a", name: "Tên", rtype: null, size: 5, ...over };
      return [sessionId, v.file, v.loai, v.status, v.key, v.copied, v.user, v.ext, v.name, v.rtype, v.size];
    };
    await c.query(base, row({}));
    await expectReject(c, base, row({ file: "f-1", key: KEY_COMMON }), "23514", "chk_zoom_recording_rieng_r2_key_trong_rieng");
    await expectReject(c, base, row({ file: "f-2", key: "zoom-recordings/7/9/abc/rieng/../x.m4a" }), "23514", "chk_zoom_recording_rieng_r2_key_trong_rieng");
    await expectReject(c, base, row({ file: "f-3", loai: "mp4" }), "23514", "chk_zoom_recording_rieng_loai");
    await expectReject(c, base, row({ file: "f-4", loai: "chat", user: user.id, key: "zoom-recordings/7/9/abc/rieng/chat/c.txt" }), "23514", "chk_zoom_recording_rieng_nhan_su_la_tieng_rieng");
    await expectReject(c, base, row({ file: "f-5", ext: "M4A" }), "23514", "chk_zoom_recording_rieng_file_extension");
    await expectReject(c, base, row({ file: "f-6", name: "x".repeat(201) }), "23514", "chk_zoom_recording_rieng_ten_hien_thi");
    await expectReject(c, base, row({ file: "f-7", name: "" }), "23514", "chk_zoom_recording_rieng_ten_hien_thi");
    await expectReject(c, base, row({ file: "f-8", rtype: "Speaker View" }), "23514", "chk_zoom_recording_rieng_recording_type");
    await expectReject(c, base, row({ file: "f-9", size: -1 }), "23514", "chk_zoom_recording_rieng_file_size");
    await expectReject(c, base, row({ file: "f-10", status: "copied", key: null, copied: null }), "23514", "chk_zoom_recording_rieng_copied_has_key");
    await expectReject(c, base, row({ file: "f-ok" }), "23505", "uq_zoom_recording_rieng_uuid_file");
    await c.query(base, row({ file: "f-11", user: user.id }));
  });
});

test("080: áp lại migration hai lần không lỗi, không đổi tập cột và ràng buộc của hai bảng", async () => {
  await withClient(async (c) => {
    const snapshot = async () =>
      (
        await c.query(
          `SELECT (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'lop_hoc' AND table_name = 'zoom_recording_rieng') AS cols,
                  (SELECT string_agg(conname, ',' ORDER BY conname) FROM pg_constraint WHERE conrelid = 'lop_hoc.zoom_recording_rieng'::regclass) AS cons_rieng,
                  (SELECT string_agg(conname, ',' ORDER BY conname) FROM pg_constraint WHERE conrelid = 'lop_hoc.zoom_recording_files'::regclass) AS cons_files`,
        )
      ).rows[0];
    const before = await snapshot();
    await c.query(MIGRATION_BODY);
    await c.query(MIGRATION_BODY);
    assert.deepEqual(await snapshot(), before);
    assert.match(before.cons_files, /chk_zoom_recording_files_khong_rieng/);
  }, { lock: true });
});

test("080: quyền — worker SELECT/INSERT mức bảng, UPDATE đúng các cột job ghi, không DELETE/TRUNCATE; API chỉ SELECT; bot Zalo và ingestion không có gì", async () => {
  const { rows } = await withClient(async (c) => {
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
                  AND has_column_privilege(r.rolname, $1, a.attname, 'SELECT')) AS sel_cols
         FROM pg_roles r WHERE r.rolname IN ('hnca_api_user', 'hnca_worker_user', 'hnca_zalobot_user', 'hnca_ingestion_user') ORDER BY r.rolname`,
      [RIENG],
    );
  }, { lock: true });
  const by = Object.fromEntries(rows.map((r) => [r.rolname, r]));
  assert.ok(by.hnca_api_user && by.hnca_worker_user, "thiếu role api/worker trên DB test");
  const noWrites = (r) => assert.deepEqual([r.ins, r.upd, r.del, r.trunc, r.refs, r.trig], [false, false, false, false, false, false], r.rolname);
  const w = by.hnca_worker_user;
  assert.deepEqual([w.sel, w.ins, w.upd, w.del, w.trunc, w.refs, w.trig], [true, true, false, false, false, false, false], "worker: SELECT, INSERT; UPDATE chỉ theo cột");
  assert.deepEqual(w.upd_cols, WORKER_UPDATE_COLUMNS);
  const a = by.hnca_api_user;
  assert.equal(a.sel, true, "API đọc để nhân sự tải");
  noWrites(a);
  assert.deepEqual(a.upd_cols, null, "API không có quyền UPDATE cột nào");
  for (const name of ["hnca_zalobot_user", "hnca_ingestion_user"]) {
    const r = by[name];
    if (!r) continue;
    assert.deepEqual([r.sel, r.ins, r.upd, r.del, r.trunc], [false, false, false, false, false], `${name} không có quyền nào`);
    assert.equal(r.sel_cols, null, `${name} không đọc được cột nào`);
  }
});

test("080: không role nào được DELETE bảng riêng (DELETE_ALLOWLIST); file grants của worker khai INSERT mức bảng + UPDATE theo cột đúng danh sách, không DELETE", () => {
  for (const [role, tables] of Object.entries(DELETE_ALLOWLIST)) assert.ok(!tables.has(RIENG), `${role} không được DELETE ${RIENG}`);
  const body = GRANTS.replace(/--.*$/gm, "");
  assert.match(body, /GRANT\s+SELECT,\s*INSERT\s+ON\s+lop_hoc\.zoom_recording_rieng\s+TO\s+hnca_worker_user\s*;/i);
  const cols = [...body.matchAll(/GRANT\s+UPDATE\s*\(([^)]*)\)\s+ON\s+lop_hoc\.zoom_recording_rieng\s+TO\s+hnca_worker_user\s*;/gi)].flatMap((m) => m[1].split(",").map((c) => c.trim()));
  assert.deepEqual([...new Set(cols)].sort(), WORKER_UPDATE_COLUMNS);
  assert.doesNotMatch(body, /(DELETE|TRUNCATE)[^;]*zoom_recording_rieng/i);
  const migration = MIGRATION_SQL.replace(/--.*$/gm, "");
  assert.doesNotMatch(migration, /\bDELETE\b|TRUNCATE/i);
  assert.match(migration, /REVOKE ALL ON lop_hoc\.zoom_recording_rieng FROM PUBLIC/);
});

// ---------------------------------------------------------------------------------------------------------------------
// Mã: chỉ vài file được nhắc tới bảng này; câu SQL phục vụ học viên không bao giờ đọc nó
// ---------------------------------------------------------------------------------------------------------------------

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (["node_modules", "dist", ".next", ".git", "coverage"].includes(name)) continue;
    const path = join(dir, name);
    const st = statSync(path);
    if (st.isDirectory()) walk(path, out);
    else if (/\.(ts|tsx|mjs|js|cjs)$/.test(name)) out.push(path);
  }
  return out;
}

/**
 * File mã được nhắc tới `zoom_recording_rieng` (kể cả trong comment): worker (xếp hàng từ webhook, quét lại danh sách Zoom, chép),
 * API (cổng nhân sự), shared (hằng số), script nhập, test.
 */
const ALLOWED = [
  /^apps\/worker\/src\/modules\/zoom-webhook\/zoom-webhook\.(repository|processor)(\.integration\.spec)?\.ts$/,
  /^packages\/shared\/src\/zoom-recording-rieng\.ts$/,
  /^apps\/worker\/src\/modules\/zoom-recording-copy\/zoom-recording-rieng(\.repository|\.integration\.spec)\.ts$/,
  /^apps\/worker\/src\/modules\/zoom-recording-copy\/zoom-recording-quet(\.service|\.integration\.spec)\.ts$/,
  /^apps\/worker\/src\/modules\/zoom-recording-copy\/zoom-recording-copy\.(repository|integration\.spec)\.ts$/,
  /^apps\/api\/src\/modules\/zoom-recording\/zoom-recording\.repository\.ts$/,
  /^apps\/api\/src\/modules\/zoom-recording\/zoom-recording\.integration\.spec\.ts$/,
  /^db\/zoom-rieng-nhap-manifest(\.test)?\.mjs$/,
];

test("080 (mã): chỉ các file đã khai mới được nhắc tới bảng zoom_recording_rieng", () => {
  const offenders = [];
  let seen = 0;
  for (const base of ["apps", "packages", "db", "scripts"]) {
    for (const file of walk(join(ROOT, base))) {
      const rel = relative(ROOT, file).split("\\").join("/");
      if (!readFileSync(file, "utf8").includes("zoom_recording_rieng")) continue;
      seen += 1;
      if (!ALLOWED.some((re) => re.test(rel))) offenders.push(rel);
    }
  }
  assert.ok(seen >= 4, `chỉ thấy ${seen} file nhắc bảng — mẫu quét sai?`);
  assert.deepEqual(offenders, [], "file ngoài danh sách đọc/ghi bảng file riêng: thêm vào ALLOWED chỉ khi đã nghĩ tới việc học viên không được thấy");
});

test("080 (mã): trong repository của API chỉ hàm findRiengRows (cổng nhân sự) đọc bảng riêng; các hàm phục vụ học viên và xem trước không", () => {
  const source = readFileSync(join(ROOT, "apps/api/src/modules/zoom-recording/zoom-recording.repository.ts"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  const methods = source.split(/\n {2}async (?=[A-Za-z]+\()/).slice(1);
  assert.ok(methods.length >= 4, "không tách được các hàm của repository");
  const readers = methods.filter((m) => m.includes("zoom_recording_rieng")).map((m) => /^([A-Za-z]+)\(/.exec(m)?.[1]);
  assert.deepEqual(readers, ["findRiengRows"]);
  for (const name of ["findStudentRecordingRows", "findStaffRecordingRows", "findDownloadRows"]) {
    const body = methods.find((m) => m.startsWith(`${name}(`));
    assert.ok(body, `thiếu hàm ${name}`);
    assert.ok(!/rieng/i.test(body), `${name} không được nhắc tới file riêng`);
  }
  const rieng = methods.find((m) => m.startsWith("findRiengRows("));
  assert.match(rieng, /trainer_assignments/, "cổng nhân sự phải nằm trong chính câu SQL");
  assert.match(rieng, /\$\{isAdmin\}::boolean/);
});
