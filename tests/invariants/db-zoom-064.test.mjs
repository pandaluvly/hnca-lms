// =============================================================================
// L3 — migration 064: job chép bản ghi Zoom sang R2.
//
// Canh: năm cột mới của `zoom_recording_files` (kiểu, NULL được), hai CHECK mới (đòi đúng mã 23514),
// migration chạy lại được, quyền hnca_worker_user có UPDATE bảng này mà KHÔNG có DELETE/TRUNCATE trong
// migration lẫn file grants (hai nơi nói cùng một điều), hnca_api_user vẫn không DELETE.
// Quyền UPDATE của worker là THEO CỘT (đúng mười hai cột job chép ghi), không phải mức bảng.
//
// DB của CI `GRANT ALL` cho worker rồi mới áp lại 064 (REVOKE UPDATE mức bảng + GRANT UPDATE theo cột), nên phép đọc
// quyền worker sau bước đó phản ánh đúng migration; phép đối chiếu nội dung migration/grants canh được ở mọi DB.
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

if (!DATABASE_URL) throw new Error("db-zoom-064.test.mjs cần DATABASE_URL của DB test đã chạy migration.");
assertNotProductionDatabase(DATABASE_URL, "db-zoom-064.test.mjs");

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const MIGRATION = join(ROOT, "db/migrations/064_zoom_recording_copy.sql");
const GRANTS = join(ROOT, "db/grants/hnca_worker_user.sql");
const FILES = "lop_hoc.zoom_recording_files";

/** Cột job chép ghi (khớp từng câu UPDATE trong `zoom-recording-copy.repository.ts`). */
const WORKER_UPDATE_COLUMNS = [
  "attempts", "copied_at", "file_size", "first_failed_at", "last_error_code", "next_attempt_at",
  "r2_key", "recording_start", "recording_type", "staff_alerted_at", "status", "updated_at",
];

const NEW_COLUMNS = {
  next_attempt_at: "timestamp with time zone",
  file_size: "bigint",
  recording_type: "text",
  recording_start: "timestamp with time zone",
  staff_alerted_at: "timestamp with time zone",
};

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
  const marker = `l3-064-${randomUUID()}`;
  const { rows: [course] } = await client.query("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id", [`${marker}-c`, marker]);
  const { rows: [version] } = await client.query(
    "INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title, status) VALUES ($1, $2, $3, 'draft') RETURNING id",
    [course.id, `${marker}-v`, marker],
  );
  const { rows: [lesson] } = await client.query(
    "INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 1, $2) RETURNING id",
    [version.id, marker],
  );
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

/** Cột trong các `GRANT UPDATE (cột...) ON zoom_recording_files TO hnca_worker_user` (bỏ comment), đã sắp. */
function workerColumnGrantsOnFiles(sql) {
  const body = sql.replace(/--.*$/gm, "");
  const result = [];
  for (const m of body.matchAll(/GRANT\s+UPDATE\s*\(([^)]*)\)\s+ON\s+lop_hoc\.zoom_recording_files\s+TO\s+hnca_worker_user\s*;/gi)) {
    result.push(...m[1].split(",").map((c) => c.trim().toLowerCase()).filter(Boolean));
  }
  return [...new Set(result)].sort();
}

/** Câu lệnh GRANT mức bảng (bỏ comment) trong `sql` có đích hnca_worker_user trên bảng chép, gom quyền đã sắp. */
function workerGrantsOnFiles(sql) {
  const body = sql.replace(/--.*$/gm, "");
  const result = [];
  for (const m of body.matchAll(/GRANT\s+([A-Z,\s]+?)\s+ON\s+lop_hoc\.zoom_recording_files\s+TO\s+hnca_worker_user\s*;/gi)) {
    result.push(...m[1].split(",").map((p) => p.trim().toUpperCase()));
  }
  return [...new Set(result)].sort();
}

test("064: năm cột mới đúng kiểu, NULL được, không default", async () => {
  const { rows } = await withClient((c) =>
    c.query(
      `SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
        WHERE table_schema = 'lop_hoc' AND table_name = 'zoom_recording_files' AND column_name = ANY($1::text[])
        ORDER BY column_name`,
      [Object.keys(NEW_COLUMNS)],
    ),
  );
  assert.deepEqual(
    rows,
    Object.entries(NEW_COLUMNS)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([column_name, data_type]) => ({ column_name, data_type, is_nullable: "YES", column_default: null })),
  );
});

test("064: áp lại migration hai lần liên tiếp không lỗi, không đổi tập cột và ràng buộc", async () => {
  const sql = readFileSync(MIGRATION, "utf8");
  await withClient(async (c) => {
    const snapshot = async () =>
      (
        await c.query(
          `SELECT (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'lop_hoc' AND table_name = 'zoom_recording_files') AS cols,
                  (SELECT string_agg(conname, ',' ORDER BY conname) FROM pg_constraint WHERE conrelid = 'lop_hoc.zoom_recording_files'::regclass) AS cons`,
        )
      ).rows[0];
    const before = await snapshot();
    await c.query(sql);
    await c.query(sql);
    assert.deepEqual(await snapshot(), before);
  }, { lock: true });
});

test("064: file_size âm bị CHECK từ chối (23514), 0 và số dương đi qua", async () => {
  await withClient(async (c) => {
    const { sessionId } = await seedSession(c);
    const insert = "INSERT INTO lop_hoc.zoom_recording_files (cohort_session_id, meeting_uuid, zoom_file_id, file_type, file_size) VALUES ($1, $2, $3, 'MP4', $4)";
    await expectReject(c, insert, [sessionId, "u-1", "f-1", -1], "23514", "chk_zoom_recording_files_file_size");
    await c.query(insert, [sessionId, "u-1", "f-2", 0]);
    await c.query(insert, [sessionId, "u-1", "f-3", 41_943_040]);
  });
});

test("064: recording_type sai dạng bị CHECK từ chối (23514), dạng Zoom đi qua", async () => {
  await withClient(async (c) => {
    const { sessionId } = await seedSession(c);
    const insert = "INSERT INTO lop_hoc.zoom_recording_files (cohort_session_id, meeting_uuid, zoom_file_id, file_type, recording_type) VALUES ($1, $2, $3, 'MP4', $4)";
    await expectReject(c, insert, [sessionId, "u-1", "f-1", "Speaker View"], "23514", "chk_zoom_recording_files_recording_type");
    await expectReject(c, insert, [sessionId, "u-1", "f-2", "a".repeat(65)], "23514", "chk_zoom_recording_files_recording_type");
    await c.query(insert, [sessionId, "u-1", "f-3", "shared_screen_with_speaker_view"]);
  });
});

test("064: hnca_worker_user có SELECT, INSERT mức bảng, KHÔNG UPDATE mức bảng; UPDATE đúng mười hai cột, không cột nào khác", async () => {
  const { rows } = await withClient((c) =>
    c.query(
      `SELECT (SELECT has_table_privilege('hnca_worker_user', $1, 'SELECT')) AS sel,
              (SELECT has_table_privilege('hnca_worker_user', $1, 'INSERT')) AS ins,
              (SELECT has_table_privilege('hnca_worker_user', $1, 'UPDATE')) AS upd_table,
              (SELECT array_agg(a.attname::text ORDER BY a.attname)
                 FROM pg_attribute a
                WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
                  AND has_column_privilege('hnca_worker_user', $1, a.attname, 'UPDATE')) AS upd_cols`,
      [FILES],
    ),
    { lock: true },
  );
  assert.equal(rows[0].sel, true, "SELECT");
  assert.equal(rows[0].ins, true, "INSERT");
  assert.equal(rows[0].upd_table, false, "UPDATE mức bảng phải bị gỡ");
  // Tập cột có quyền UPDATE phải đúng bằng danh sách job ghi — không thừa, không thiếu.
  assert.deepEqual(rows[0].upd_cols, WORKER_UPDATE_COLUMNS);
});

test("064: worker UPDATE cột ngoài danh sách bị permission denied (42501), cột trong danh sách đi qua", async () => {
  await withClient(async (c) => {
    const { sessionId } = await seedSession(c);
    const { rows: [file] } = await c.query(
      "INSERT INTO lop_hoc.zoom_recording_files (cohort_session_id, meeting_uuid, zoom_file_id, file_type) VALUES ($1, 'u-1', 'f-1', 'MP4') RETURNING id",
      [sessionId],
    );
    await c.query("SET LOCAL ROLE hnca_worker_user");
    const outsiders = ["meeting_uuid", "zoom_file_id", "file_type", "cohort_session_id"];
    for (const column of outsiders) {
      await expectReject(c, `UPDATE lop_hoc.zoom_recording_files SET ${column} = ${column} WHERE id = $1`, [file.id], "42501");
    }
    await expectReject(c, "UPDATE lop_hoc.zoom_recording_files SET status = 'copying', file_type = 'M4A' WHERE id = $1", [file.id], "42501");
    const { rowCount } = await c.query("UPDATE lop_hoc.zoom_recording_files SET status = 'copying', attempts = 1, updated_at = now() WHERE id = $1", [file.id]);
    assert.equal(rowCount, 1);
    await c.query("RESET ROLE");
  }, { lock: true });
});

test("064: hnca_api_user không DELETE/TRUNCATE bảng chép", async () => {
  const { rows } = await withClient((c) =>
    c.query(
      `SELECT has_table_privilege('hnca_api_user', $1, 'DELETE') AS del, has_table_privilege('hnca_api_user', $1, 'TRUNCATE') AS trunc`,
      [FILES],
    ),
  );
  assert.deepEqual(rows[0], { del: false, trunc: false });
});

test("064: bảng chép không nằm trong DELETE_ALLOWLIST của bất kỳ role nào", () => {
  for (const [role, tables] of Object.entries(DELETE_ALLOWLIST)) {
    assert.ok(!tables.has(FILES), `${role} không được DELETE ${FILES}`);
  }
});

test("064: migration và file grants của worker khai cùng quyền: INSERT mức bảng, UPDATE theo cột, REVOKE UPDATE mức bảng trước; không DELETE/TRUNCATE", () => {
  const migration = readFileSync(MIGRATION, "utf8");
  const grants = readFileSync(GRANTS, "utf8");
  const writes = (ps) => ps.filter((p) => p !== "SELECT");
  // Mức bảng chỉ còn INSERT (062/064); UPDATE đi theo cột.
  assert.deepEqual(writes(workerGrantsOnFiles(migration)), ["INSERT"]);
  assert.deepEqual(writes(workerGrantsOnFiles(grants)), ["INSERT"]);
  assert.deepEqual(workerColumnGrantsOnFiles(migration), WORKER_UPDATE_COLUMNS);
  assert.deepEqual(workerColumnGrantsOnFiles(grants), WORKER_UPDATE_COLUMNS);
  const revoke = /REVOKE\s+UPDATE\s+ON\s+lop_hoc\.zoom_recording_files\s+FROM\s+hnca_worker_user\s*;/i;
  for (const [name, sql] of [["migration", migration], ["grants", grants]]) {
    const body = sql.replace(/--.*$/gm, "");
    assert.match(body, revoke, `${name}: thiếu REVOKE UPDATE mức bảng`);
    // REVOKE đứng TRƯỚC GRANT cột: ngược thứ tự thì REVOKE mức bảng xoá luôn quyền cột vừa cấp.
    assert.ok(body.search(revoke) < body.search(/GRANT\s+UPDATE\s*\([^)]*\)\s+ON\s+lop_hoc\.zoom_recording_files/i), `${name}: REVOKE phải đứng trước GRANT UPDATE (cột)`);
  }
  const body = migration.replace(/--.*$/gm, "");
  assert.match(body, /IF EXISTS \(SELECT 1 FROM pg_roles WHERE rolname = 'hnca_worker_user'\)/);
  assert.doesNotMatch(body, /DELETE|TRUNCATE/i);
  assert.doesNotMatch(grants.replace(/--.*$/gm, ""), /(DELETE|TRUNCATE)[^;]*zoom_recording_files/i);
});
