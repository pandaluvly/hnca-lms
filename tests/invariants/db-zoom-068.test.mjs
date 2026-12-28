// =============================================================================
// L3 — migration 068: job đối soát điểm danh Zoom.
//
// Canh: năm cột mới của `cohort_sessions` (kiểu, NULL được/default), hai CHECK mới (đòi đúng mã 23514), migration chạy lại được,
// quyền của hnca_worker_user trên năm bảng mà job chạm KHỚP giữa migration và `db/grants/hnca_worker_user.sql` (hai nơi nói
// cùng một điều) và đo được trên DB thật: theo CỘT ở `attendance_records` / `lesson_progress`, không DELETE ở hai bảng đó;
// DELETE khoảng có mặt chỉ ở worker, không ở API.
//
// DB của CI `GRANT ALL` cho worker rồi mới áp lại 068 (REVOKE ALL mức bảng + GRANT theo cột), nên phép đọc quyền worker sau bước
// đó phản ánh đúng migration; phép đối chiếu nội dung migration/grants canh được ở mọi DB.
// =============================================================================
import assert from "node:assert/strict";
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

if (!DATABASE_URL) throw new Error("db-zoom-068.test.mjs cần DATABASE_URL của DB test đã chạy migration.");
assertNotProductionDatabase(DATABASE_URL, "db-zoom-068.test.mjs");

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const MIGRATION = join(ROOT, "db/migrations/068_zoom_diem_danh.sql");
const GRANTS = join(ROOT, "db/grants/hnca_worker_user.sql");
const SESSIONS = "lop_hoc.cohort_sessions";
const ATTENDANCE = "lop_hoc.attendance_records";
const PROGRESS = "lop_hoc.lesson_progress";
const INTERVALS = "lop_hoc.zoom_participant_intervals";

const NEW_COLUMNS = {
  attendance_sync_attempts: { type: "integer", nullable: "NO", hasDefault: true },
  attendance_sync_next_at: { type: "timestamp with time zone", nullable: "YES", hasDefault: false },
  attendance_sync_first_failed_at: { type: "timestamp with time zone", nullable: "YES", hasDefault: false },
  attendance_sync_last_error_code: { type: "text", nullable: "YES", hasDefault: false },
  attendance_alerted_at: { type: "timestamp with time zone", nullable: "YES", hasDefault: false },
};

/** Quyền worker mà 068 cấp, bảng → quyền → danh sách cột (đã sắp) hoặc `"*"` (mức bảng). */
const EXPECTED = new Map([
  [ATTENDANCE, new Map([
    ["SELECT", ["attendance_minutes", "cohort_session_id", "enrollment_id", "source", "status"]],
    ["INSERT", ["attendance_minutes", "cohort_session_id", "enrollment_id", "source", "status"]],
    ["UPDATE", ["attendance_minutes", "status", "updated_at"]],
  ])],
  [PROGRESS, new Map([
    ["SELECT", ["completed_at", "enrollment_id", "id", "lesson_id", "status", "video_percent"]],
    ["INSERT", ["enrollment_id", "lesson_id"]],
    ["UPDATE", ["completed_at", "last_accessed_at", "status"]],
  ])],
]);

/** Cột `cohort_sessions` mà 068 cấp thêm cho worker. */
const SESSION_COLUMNS_GRANTED_BY_068 = {
  SELECT: ["attendance_alerted_at", "attendance_sync_attempts", "attendance_sync_first_failed_at", "attendance_sync_next_at"],
  UPDATE: [
    "attendance_alerted_at", "attendance_finalized_at", "attendance_sync_attempts", "attendance_sync_first_failed_at",
    "attendance_sync_last_error_code", "attendance_sync_next_at",
  ],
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
  const marker = `l3-068-${Math.random().toString(36).slice(2, 10)}`;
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
  return { sessionId: session.id };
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

/** bảng → quyền → cột đã sắp hoặc `"*"`, từ mọi câu `GRANT … TO hnca_worker_user` (bỏ comment) của `sql`, chỉ các bảng trong `tables`. */
function workerGrants(sql, tables) {
  const body = sql.replace(/--.*$/gm, "");
  const result = new Map();
  for (const m of body.matchAll(/GRANT\s+([A-Z,\s]+?)\s*(?:\(([^)]*)\)\s*)?ON\s+(lop_hoc\.\w+)\s+TO\s+hnca_worker_user\s*;/gi)) {
    if (!tables.includes(m[3])) continue;
    const columns = m[2] === undefined ? "*" : m[2].split(",").map((c) => c.trim()).filter(Boolean);
    const perTable = result.get(m[3]) ?? new Map();
    for (const privilege of m[1].split(",").map((p) => p.trim().toUpperCase()).filter(Boolean)) {
      const previous = perTable.get(privilege);
      perTable.set(privilege, columns === "*" || previous === "*" ? "*" : [...new Set([...(previous ?? []), ...columns])].sort());
    }
    result.set(m[3], perTable);
  }
  return result;
}

test("068: năm cột mới của cohort_sessions đúng kiểu, NULL được/default như khai", async () => {
  const { rows } = await withClient((c) =>
    c.query(
      `SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
        WHERE table_schema = 'lop_hoc' AND table_name = 'cohort_sessions' AND column_name = ANY($1::text[]) ORDER BY column_name`,
      [Object.keys(NEW_COLUMNS)],
    ),
  );
  assert.deepEqual(
    rows.map((r) => [r.column_name, r.data_type, r.is_nullable, r.column_default !== null]),
    Object.entries(NEW_COLUMNS).sort(([a], [b]) => a.localeCompare(b)).map(([name, c]) => [name, c.type, c.nullable, c.hasDefault]),
  );
});

test("068: áp lại migration hai lần liên tiếp không lỗi, không đổi tập cột và ràng buộc", async () => {
  const sql = readFileSync(MIGRATION, "utf8");
  await withClient(async (c) => {
    const snapshot = async () =>
      (
        await c.query(
          `SELECT (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'lop_hoc' AND table_name = 'cohort_sessions') AS cols,
                  (SELECT string_agg(conname, ',' ORDER BY conname) FROM pg_constraint WHERE conrelid = 'lop_hoc.cohort_sessions'::regclass) AS cons`,
        )
      ).rows[0];
    const before = await snapshot();
    await c.query(sql);
    await c.query(sql);
    assert.deepEqual(await snapshot(), before);
  }, { lock: true });
});

test("068: attendance_sync_attempts âm và mã lỗi sai dạng bị CHECK từ chối (23514); 0 và mã đúng dạng đi qua", async () => {
  await withClient(async (c) => {
    const { sessionId } = await seedSession(c);
    await expectReject(c, "UPDATE lop_hoc.cohort_sessions SET attendance_sync_attempts = -1 WHERE id = $1", [sessionId], "23514", "chk_cohort_sessions_attendance_sync_attempts");
    for (const bad of ["có dấu cách", "a".repeat(65), ""]) {
      await expectReject(c, "UPDATE lop_hoc.cohort_sessions SET attendance_sync_last_error_code = $2 WHERE id = $1", [sessionId, bad], "23514", "chk_cohort_sessions_attendance_sync_error_code");
    }
    await c.query("UPDATE lop_hoc.cohort_sessions SET attendance_sync_attempts = 0, attendance_sync_last_error_code = 'transient:http_500' WHERE id = $1", [sessionId]);
    await c.query("UPDATE lop_hoc.cohort_sessions SET attendance_sync_last_error_code = NULL WHERE id = $1", [sessionId]);
  });
});

test("068: hnca_worker_user có đúng quyền THEO CỘT trên attendance_records và lesson_progress, không UPDATE/DELETE/TRUNCATE mức bảng", async () => {
  const measured = await withClient(async (c) => {
    const result = {};
    for (const table of [ATTENDANCE, PROGRESS]) {
      result[table] = {};
      for (const privilege of ["SELECT", "INSERT", "UPDATE"]) {
        const { rows } = await c.query(
          `SELECT a.attname::text AS col FROM pg_attribute a
            WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
              AND has_column_privilege('hnca_worker_user', $1::regclass, a.attname, $2)
            ORDER BY a.attname`,
          [table, privilege],
        );
        result[table][privilege] = rows.map((r) => r.col);
      }
      const { rows: [tablePrivileges] } = await c.query(
        `SELECT has_table_privilege('hnca_worker_user', $1, 'DELETE') AS del, has_table_privilege('hnca_worker_user', $1, 'TRUNCATE') AS trunc,
                has_table_privilege('hnca_worker_user', $1, 'UPDATE') AS upd, has_table_privilege('hnca_worker_user', $1, 'INSERT') AS ins`,
        [table],
      );
      result[table].table = tablePrivileges;
    }
    return result;
  }, { lock: true });
  for (const [table, privileges] of EXPECTED) {
    for (const [privilege, columns] of privileges) assert.deepEqual(measured[table][privilege], columns, `${table} ${privilege}`);
    assert.deepEqual(measured[table].table, { del: false, trunc: false, upd: false, ins: false }, `${table}: không quyền mức bảng nào`);
  }
});

test("068: worker UPDATE/INSERT cột ngoài danh sách bị permission denied (42501), cột trong danh sách đi qua", async () => {
  await withClient(async (c) => {
    const { sessionId } = await seedSession(c);
    const { rows: [user] } = await c.query("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'L3 068') RETURNING id", [`l3-068-${sessionId}@example.invalid`]);
    const { rows: [enrollment] } = await c.query(
      "INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) SELECT $1, cohort_id, 'active', now() FROM lop_hoc.cohort_sessions WHERE id = $2 RETURNING id",
      [user.id, sessionId],
    );
    await c.query("INSERT INTO lop_hoc.attendance_records (enrollment_id, cohort_session_id, status, source) VALUES ($1, $2, 'absent', 'zoom_webhook')", [enrollment.id, sessionId]);
    await c.query("SET LOCAL ROLE hnca_worker_user");
    for (const column of ["source", "enrollment_id", "cohort_session_id", "updated_by"]) {
      await expectReject(c, `UPDATE lop_hoc.attendance_records SET ${column} = ${column} WHERE cohort_session_id = $1`, [sessionId], "42501");
    }
    await expectReject(c, "INSERT INTO lop_hoc.attendance_records (enrollment_id, cohort_session_id, status, source, updated_by) VALUES ($1, $2, 'absent', 'zoom_webhook', NULL)", [enrollment.id, sessionId], "42501");
    await expectReject(c, "DELETE FROM lop_hoc.attendance_records WHERE cohort_session_id = $1", [sessionId], "42501");
    const { rowCount } = await c.query("UPDATE lop_hoc.attendance_records SET status = 'present', attendance_minutes = 60, updated_at = now() WHERE cohort_session_id = $1", [sessionId]);
    assert.equal(rowCount, 1);
    await c.query("RESET ROLE");
  }, { lock: true });
});

test("068: khoảng có mặt là bảng DUY NHẤT của hai bảng ghi mà worker được DELETE; API không DELETE/TRUNCATE khoảng", async () => {
  const { rows } = await withClient((c) =>
    c.query(
      `SELECT t AS tbl, has_table_privilege('hnca_worker_user', t, 'DELETE') AS worker_del, has_table_privilege('hnca_worker_user', t, 'TRUNCATE') AS worker_trunc,
              has_table_privilege('hnca_api_user', t, 'DELETE') AS api_del, has_table_privilege('hnca_api_user', t, 'TRUNCATE') AS api_trunc
         FROM unnest(ARRAY[$1, $2, $3]::text[]) AS t`,
      [INTERVALS, ATTENDANCE, PROGRESS],
    ),
    { lock: true },
  );
  const by = Object.fromEntries(rows.map((r) => [r.tbl, r]));
  assert.equal(by[INTERVALS].worker_del, true);
  assert.equal(by[ATTENDANCE].worker_del, false);
  assert.equal(by[PROGRESS].worker_del, false);
  for (const row of rows) assert.deepEqual([row.worker_trunc, row.api_trunc], [false, false], `${row.tbl}: TRUNCATE`);
  assert.equal(by[INTERVALS].api_del, false);
  assert.ok(DELETE_ALLOWLIST.hnca_worker_user.has(INTERVALS));
  assert.ok(!DELETE_ALLOWLIST.hnca_api_user.has(INTERVALS));
  for (const table of [ATTENDANCE, PROGRESS]) for (const role of Object.values(DELETE_ALLOWLIST)) assert.ok(!role.has(table));
});

test("068: migration và file grants của worker khai cùng quyền trên attendance_records và lesson_progress (cột, REVOKE ALL trước) và cùng cột thêm ở cohort_sessions / khoảng có mặt", () => {
  const migration = readFileSync(MIGRATION, "utf8");
  const grants = readFileSync(GRANTS, "utf8");
  const tables = [ATTENDANCE, PROGRESS];
  assert.deepEqual(workerGrants(migration, tables), EXPECTED);
  assert.deepEqual(workerGrants(grants, tables), EXPECTED);
  for (const [name, sql] of [["migration", migration], ["grants", grants]]) {
    const body = sql.replace(/--.*$/gm, "");
    for (const table of tables) {
      const revoke = new RegExp(`REVOKE\\s+ALL\\s+ON\\s+${table.replace(".", "\\.")}\\s+FROM\\s+hnca_worker_user\\s*;`, "i");
      assert.match(body, revoke, `${name}: thiếu REVOKE ALL mức bảng ${table}`);
      // REVOKE đứng TRƯỚC GRANT cột: ngược thứ tự thì REVOKE mức bảng xoá luôn quyền cột vừa cấp.
      assert.ok(body.search(revoke) < body.search(new RegExp(`GRANT\\s+SELECT\\s*\\([^)]*\\)\\s+ON\\s+${table.replace(".", "\\.")}`, "i")), `${name}: REVOKE phải đứng trước GRANT (cột) ${table}`);
    }
  }
  const sessions = workerGrants(migration, [SESSIONS]).get(SESSIONS);
  assert.deepEqual(sessions.get("SELECT"), SESSION_COLUMNS_GRANTED_BY_068.SELECT);
  assert.deepEqual(sessions.get("UPDATE"), SESSION_COLUMNS_GRANTED_BY_068.UPDATE);
  // File grants gom mọi cột (job khác cũng ghi), nhưng phải chứa ĐỦ phần của 068.
  const fromGrants = workerGrants(grants, [SESSIONS]).get(SESSIONS);
  for (const privilege of ["SELECT", "UPDATE"]) {
    for (const column of SESSION_COLUMNS_GRANTED_BY_068[privilege]) assert.ok(fromGrants.get(privilege).includes(column), `grants: thiếu ${privilege} ${SESSIONS}.${column}`);
  }
  const intervalsMigration = workerGrants(migration, [INTERVALS]).get(INTERVALS);
  assert.deepEqual(intervalsMigration.get("SELECT"), ["assigned_by", "enrollment_id"]);
  assert.deepEqual(intervalsMigration.get("INSERT"), ["leave_at"]);
  assert.equal(intervalsMigration.get("DELETE"), "*");
  const intervalsGrants = workerGrants(grants, [INTERVALS]).get(INTERVALS);
  assert.equal(intervalsGrants.get("DELETE"), "*");
  for (const column of ["assigned_by", "enrollment_id"]) assert.ok(intervalsGrants.get("SELECT").includes(column));
  assert.ok(intervalsGrants.get("INSERT").includes("leave_at"));
  assert.deepEqual(intervalsGrants.get("UPDATE"), ["leave_at"]);
  // Hai nơi cùng có quyền SELECT status của bài nộp.
  assert.deepEqual(workerGrants(migration, ["lop_hoc.assignment_submissions"]).get("lop_hoc.assignment_submissions").get("SELECT"), ["status"]);
  assert.ok(workerGrants(grants, ["lop_hoc.assignment_submissions"]).get("lop_hoc.assignment_submissions").get("SELECT").includes("status"));
  const body = migration.replace(/--.*$/gm, "");
  assert.match(body, /IF EXISTS \(SELECT 1 FROM pg_roles WHERE rolname = 'hnca_worker_user'\)/);
  assert.doesNotMatch(body, /TRUNCATE/i);
  assert.doesNotMatch(body, /DELETE\s+ON\s+lop_hoc\.(attendance_records|lesson_progress)/i);
});
