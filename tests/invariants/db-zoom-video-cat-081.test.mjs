// =============================================================================
// L3 — migration 081: cắt đầu/cuối video buổi học trước khi mở cho học viên (`.ai/DR-cat-dau-cuoi-video-buoi-hoc.md`).
//
// Canh điều Panda chốt 15/12/2026: đoạn nói chuyện riêng trước/sau giờ học không tới tay học viên; lỗi ở đâu cũng giữ video.
//   1. DB: không đường nào tới `cho_cat`/`dang_cat`/`da_mo`/`loi_cat` mà không có người duyệt hoặc cờ tự động; `da_mo` phải có
//      `mo_luc`; bản cắt không nằm trong `rieng/`.
//   2. Áp lại migration (replay không ledger) KHÔNG điền `bo_qua` cho buổi mới — nếu điền, buổi vừa chép xong sẽ lộ ra.
//   3. Quyền: worker không có cột người duyệt; API chỉ UPDATE cột duyệt; bot Zalo chỉ SELECT bảng cắt; không role nào DELETE.
//   4. Mã: câu SQL phục vụ học viên (bản ghi, phụ đề, trạng thái cho Bé Thông) đều đọc `zoom_video_cat`.
// DB của CI `GRANT ALL` rồi mới áp lại 081, nên phép đọc quyền áp lại migration trong cùng transaction (rollback) trước khi đo.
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

if (!DATABASE_URL) throw new Error("db-zoom-video-cat-081.test.mjs cần DATABASE_URL của DB test đã chạy migration.");
assertNotProductionDatabase(DATABASE_URL, "db-zoom-video-cat-081.test.mjs");

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const MIGRATION_SQL = readFileSync(join(ROOT, "db/migrations/081_zoom_video_cat.sql"), "utf8");
const MIGRATION_BODY = MIGRATION_SQL.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");
const CAT = "lop_hoc.zoom_video_cat";
const CAT_FILE = "lop_hoc.zoom_video_cat_file";
const TIN = "he_thong.zalo_video_cat_tin";

const WORKER_UPDATE_COLUMNS = [
  "attempts", "cau_cuoi", "cau_dau", "chac_chan_cuoi", "chac_chan_dau", "de_xuat_cuoi_giay", "de_xuat_dau_giay", "duyet_cuoi_giay",
  "duyet_dau_giay", "last_error_code", "ly_do_khong_ro", "mo_luc", "next_attempt_at", "so_doan_ghi", "staff_alerted_at",
  "thoi_luong_cuoi_giay", "thoi_luong_dau_giay", "trang_thai", "tu_dong", "updated_at",
];
const API_UPDATE_COLUMNS = [
  "attempts", "duyet_boi", "duyet_cuoi_giay", "duyet_dau_giay", "duyet_luc", "duyet_qua", "last_error_code", "next_attempt_at",
  "staff_alerted_at", "trang_thai", "tu_dong", "updated_at",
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
  const marker = `l3-081-${randomUUID()}`;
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
  const { rows: [user] } = await client.query("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Người L3') RETURNING id", [`${marker}@example.invalid`]);
  return { marker, sessionId: session.id, userId: user.id };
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

test("081: không tới được cho_cat/dang_cat/da_mo/loi_cat khi không có người duyệt lẫn cờ tự động; da_mo phải có mo_luc; tự động thì không có người duyệt", async () => {
  await withClient(async (c) => {
    const { sessionId, userId } = await seedSession(c);
    await c.query("INSERT INTO lop_hoc.zoom_video_cat (cohort_session_id, trang_thai) VALUES ($1, 'cho_duyet')", [sessionId]);
    const set = (sql) => `UPDATE lop_hoc.zoom_video_cat SET ${sql} WHERE cohort_session_id = $1`;
    for (const state of ["cho_cat", "dang_cat", "loi_cat"]) {
      await expectReject(c, set(`trang_thai = '${state}'`), [sessionId], "23514", "chk_zoom_video_cat_co_duyet");
    }
    await expectReject(c, set("trang_thai = 'da_mo', mo_luc = now()"), [sessionId], "23514", "chk_zoom_video_cat_co_duyet");
    await expectReject(c, set("duyet_boi = $2"), [sessionId, userId], "23514", "chk_zoom_video_cat_duyet_qua");
    await expectReject(c, set("duyet_boi = $2, duyet_qua = 'web'"), [sessionId, userId], "23514", "chk_zoom_video_cat_duyet_qua");
    await expectReject(c, set("duyet_qua = 'web', duyet_luc = now()"), [sessionId], "23514", "chk_zoom_video_cat_duyet_qua");
    await expectReject(c, set("tu_dong = true, duyet_boi = $2, duyet_qua = 'web', duyet_luc = now()"), [sessionId, userId], "23514", "chk_zoom_video_cat_tu_dong");
    await c.query(set("trang_thai = 'cho_cat', duyet_boi = $2, duyet_qua = 'zalo', duyet_luc = now()"), [sessionId, userId]);
    await expectReject(c, set("trang_thai = 'da_mo'"), [sessionId], "23514", "chk_zoom_video_cat_da_mo");
    await expectReject(c, set("so_doan_ghi = 1, duyet_dau_giay = 100, duyet_cuoi_giay = 50"), [sessionId], "23514", "chk_zoom_video_cat_thu_tu");
    await expectReject(c, set("ly_do_khong_ro = ARRAY['la_ma']"), [sessionId], "23514", "chk_zoom_video_cat_ly_do");
    await expectReject(c, set("cau_dau = repeat('x', 301)"), [sessionId], "23514", "chk_zoom_video_cat_cau");
    await expectReject(
      c,
      "INSERT INTO lop_hoc.zoom_video_cat (cohort_session_id, trang_thai, mo_luc) VALUES ($1, 'bo_qua', NULL)",
      [(await seedSession(c)).sessionId],
      "23514",
      "chk_zoom_video_cat_da_mo",
    );
  });
});

test("081: tin Zalo thất bại phải có lý do trong danh sách; đã gửi thì không có lý do", async () => {
  await withClient(async (c) => {
    const { sessionId, userId } = await seedSession(c);
    await c.query("INSERT INTO lop_hoc.zoom_video_cat (cohort_session_id, trang_thai) VALUES ($1, 'cho_duyet')", [sessionId]);
    const ins = "INSERT INTO he_thong.zalo_video_cat_tin (cohort_session_id, loai, zalo_chat_id, user_id, trang_thai, failure_reason, sent_at, failed_at) VALUES ($1, 'xin_duyet', $2, $3, $4, $5, $6, $7)";
    await expectReject(c, ins, [sessionId, "c1", userId, "failed", null, null, new Date()], "23514", "chk_zalo_video_cat_tin_trang_thai");
    await expectReject(c, ins, [sessionId, "c2", userId, "failed", "la", null, new Date()], "23514", "chk_zalo_video_cat_tin_trang_thai");
    await expectReject(c, ins, [sessionId, "c3", userId, "sent", "cap", new Date(), null], "23514", "chk_zalo_video_cat_tin_trang_thai");
    await c.query(ins, [sessionId, "c4", userId, "failed", "cap", null, new Date()]);
    await expectReject(c, ins, [sessionId, "c4", userId, "pending", null, null, null], "23505", "uq_zalo_video_cat_tin");
  });
});

test("081: bản cắt không được nằm trong rieng/ hay ngoài zoom-recordings/, khung phải tăng", async () => {
  await withClient(async (c) => {
    const { sessionId } = await seedSession(c);
    await c.query("INSERT INTO lop_hoc.zoom_video_cat (cohort_session_id, trang_thai, mo_luc) VALUES ($1, 'bo_qua', now())", [sessionId]);
    const { rows: [file] } = await c.query(
      "INSERT INTO lop_hoc.zoom_recording_files (cohort_session_id, meeting_uuid, zoom_file_id, file_type, status) VALUES ($1, 'u', 'f', 'MP4', 'pending') RETURNING id",
      [sessionId],
    );
    const ins = "INSERT INTO lop_hoc.zoom_video_cat_file (recording_file_id, cohort_session_id, r2_key, tu_giay, den_giay) VALUES ($1, $2, $3, $4, $5)";
    await expectReject(c, ins, [file.id, sessionId, "zoom-recordings/1/2/h/rieng/x.mp4", 1, 2], "23514", "chk_zoom_video_cat_file_r2_key");
    await expectReject(c, ins, [file.id, sessionId, "khac/1/2/h/x.mp4", 1, 2], "23514", "chk_zoom_video_cat_file_r2_key");
    await expectReject(c, ins, [file.id, sessionId, "zoom-recordings/1/2/h/x.mp4", 5, 5], "23514", "chk_zoom_video_cat_file_khung");
    await c.query(ins, [file.id, sessionId, "zoom-recordings/1/2/h/x.cat-1000-het.mp4", 1, null]);
  });
});

test("081: áp lại migration không điền bo_qua cho buổi mới có MP4 đã chép, không đổi tập cột và ràng buộc", async () => {
  await withClient(async (c) => {
    const { sessionId } = await seedSession(c);
    await c.query(
      "INSERT INTO lop_hoc.zoom_recording_files (cohort_session_id, meeting_uuid, zoom_file_id, file_type, status, r2_key, copied_at) VALUES ($1, 'u', 'f', 'MP4', 'copied', 'zoom-recordings/1/2/h/f.mp4', now())",
      [sessionId],
    );
    const snapshot = async () =>
      (
        await c.query(
          `SELECT (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'lop_hoc' AND table_name = 'zoom_video_cat') AS cols,
                  (SELECT string_agg(conname, ',' ORDER BY conname) FROM pg_constraint WHERE conrelid = 'lop_hoc.zoom_video_cat'::regclass) AS cons,
                  (SELECT count(*)::int FROM lop_hoc.zoom_video_cat) AS rows`,
        )
      ).rows[0];
    const before = await snapshot();
    await c.query(MIGRATION_BODY);
    await c.query(MIGRATION_BODY);
    assert.deepEqual(await snapshot(), before);
    const { rowCount } = await c.query("SELECT 1 FROM lop_hoc.zoom_video_cat WHERE cohort_session_id = $1", [sessionId]);
    assert.equal(rowCount, 0, "buổi mới không được điền bo_qua khi áp lại");
  }, { lock: true });
});

async function privileges(c, table) {
  return (
    await c.query(
      `SELECT r.rolname,
              has_table_privilege(r.rolname, $1, 'SELECT') AS sel, has_table_privilege(r.rolname, $1, 'INSERT') AS ins,
              has_table_privilege(r.rolname, $1, 'UPDATE') AS upd, has_table_privilege(r.rolname, $1, 'DELETE') AS del,
              has_table_privilege(r.rolname, $1, 'TRUNCATE') AS trunc,
              (SELECT array_agg(a.attname::text ORDER BY a.attname) FROM pg_attribute a
                WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
                  AND has_column_privilege(r.rolname, $1, a.attname, 'UPDATE')) AS upd_cols,
              (SELECT array_agg(a.attname::text ORDER BY a.attname) FROM pg_attribute a
                WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
                  AND has_column_privilege(r.rolname, $1, a.attname, 'SELECT')) AS sel_cols,
              (SELECT array_agg(a.attname::text ORDER BY a.attname) FROM pg_attribute a
                WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
                  AND has_column_privilege(r.rolname, $1, a.attname, 'INSERT')) AS ins_cols
         FROM pg_roles r WHERE r.rolname IN ('hnca_api_user', 'hnca_worker_user', 'hnca_zalobot_user', 'hnca_ingestion_user') ORDER BY r.rolname`,
      [table],
    )
  ).rows;
}

test("081: quyền — worker không có cột người duyệt; API chỉ UPDATE cột duyệt; bot Zalo chỉ đọc bảng cắt; ingestion không có gì; không ai DELETE", async () => {
  const result = await withClient(async (c) => {
    await c.query(MIGRATION_BODY);
    return { cat: await privileges(c, CAT), file: await privileges(c, CAT_FILE), tin: await privileges(c, TIN) };
  }, { lock: true });
  const by = (rows) => Object.fromEntries(rows.map((r) => [r.rolname, r]));
  const cat = by(result.cat);
  const file = by(result.file);
  const tin = by(result.tin);
  assert.ok(cat.hnca_api_user && cat.hnca_worker_user, "thiếu role api/worker trên DB test");

  const w = cat.hnca_worker_user;
  assert.deepEqual([w.sel, w.ins, w.upd, w.del, w.trunc], [true, false, false, false, false], "worker: SELECT; INSERT, UPDATE theo cột");
  assert.deepEqual(w.ins_cols, ["cohort_session_id"], "worker chỉ chèn cột khoá: hồ sơ mới không mang sẵn người duyệt hay cờ tự mở");
  assert.deepEqual(w.upd_cols, WORKER_UPDATE_COLUMNS);
  for (const col of ["duyet_boi", "duyet_qua", "duyet_luc"]) assert.ok(!w.upd_cols.includes(col), `worker không được ghi ${col}`);
  assert.deepEqual([file.hnca_worker_user.sel, file.hnca_worker_user.ins, file.hnca_worker_user.del], [true, true, false]);
  assert.deepEqual([tin.hnca_worker_user.sel, tin.hnca_worker_user.ins], [false, false], "worker không đụng bảng tin Zalo");

  const a = cat.hnca_api_user;
  assert.deepEqual([a.sel, a.ins, a.upd, a.del, a.trunc], [true, false, false, false, false]);
  assert.deepEqual(a.upd_cols, API_UPDATE_COLUMNS);
  assert.deepEqual([file.hnca_api_user.sel, file.hnca_api_user.ins, file.hnca_api_user.upd_cols], [true, false, null], "API chỉ đọc bản cắt");
  assert.deepEqual([tin.hnca_api_user.sel, tin.hnca_api_user.ins, tin.hnca_api_user.upd_cols], [true, false, null], "API chỉ đọc tin Zalo");

  const z = cat.hnca_zalobot_user;
  if (z) {
    assert.deepEqual([z.sel, z.ins, z.upd_cols, z.del], [true, false, null, false], "bot Zalo chỉ đọc bảng cắt");
    assert.deepEqual([file.hnca_zalobot_user.sel, file.hnca_zalobot_user.sel_cols], [false, null], "bot Zalo không đọc bản cắt");
    assert.deepEqual([tin.hnca_zalobot_user.sel, tin.hnca_zalobot_user.ins, tin.hnca_zalobot_user.del], [true, true, false]);
    assert.deepEqual(tin.hnca_zalobot_user.upd_cols, ["failed_at", "failure_reason", "sent_at", "trang_thai"]);
  }
  for (const rows of [cat, file, tin]) {
    const i = rows.hnca_ingestion_user;
    if (i) assert.deepEqual([i.sel, i.ins, i.upd, i.del, i.sel_cols], [false, false, false, false, null]);
  }
  for (const [role, tables] of Object.entries(DELETE_ALLOWLIST)) {
    for (const t of [CAT, CAT_FILE, TIN]) assert.ok(!tables.has(t), `${role} không được DELETE ${t}`);
  }
  assert.doesNotMatch(MIGRATION_SQL.replace(/--.*$/gm, ""), /\bDELETE\b|TRUNCATE/i);
});

test("081: câu SQL phục vụ học viên (bản ghi, phụ đề, trạng thái bản ghi cho Bé Thông) đều đọc zoom_video_cat", () => {
  const read = (path) => readFileSync(join(ROOT, path), "utf8");
  const methodBody = (src, name) => {
    const start = src.indexOf(`async ${name}(`);
    assert.ok(start >= 0, `không thấy hàm ${name}`);
    const next = src.indexOf("\n  async ", start + 10);
    return src.slice(start, next === -1 ? undefined : next);
  };
  assert.match(methodBody(read("apps/api/src/modules/zoom-recording/zoom-recording.repository.ts"), "findStudentRecordingRows"), /lop_hoc\.zoom_video_cat\b/);
  assert.match(methodBody(read("apps/api/src/modules/stt/transcripts.repository.ts"), "findStudentTranscriptKeys"), /lop_hoc\.zoom_video_cat\b/);
  assert.match(methodBody(read("apps/api/src/modules/cohorts/cohorts.repository.ts"), "findRecordingFilesForSessions"), /lop_hoc\.zoom_video_cat\b/);
});
