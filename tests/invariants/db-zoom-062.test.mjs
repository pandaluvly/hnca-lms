// =============================================================================
// L3 — migration 062: worker áp webhook Zoom.
//
// Canh: cột `next_attempt_at` (backoff), migration chạy lại được, quyền hnca_worker_user đúng danh sách
// trong migration và trong `db/grants/hnca_worker_user.sql` (hai nơi nói cùng một điều), `zoom_webhook_events`
// nằm trong DELETE_ALLOWLIST của worker và KHÔNG nằm trong của API.
//
// DB của CI `GRANT ALL` cho worker trước khi chạy L3, nên phép đọc quyền worker ở DB đó luôn đúng; phép đối
// chiếu nội dung migration/grants ở dưới là thứ canh được ở mọi DB.
// =============================================================================
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { DELETE_ALLOWLIST } from "./lib/db-delete-allowlists.mjs";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) throw new Error("db-zoom-062.test.mjs requires DATABASE_URL for a migrated test database.");
assertNotProductionDatabase(DATABASE_URL, "db-zoom-062.test.mjs");

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const MIGRATION = join(ROOT, "db/migrations/062_zoom_webhook_worker.sql");
const GRANTS = join(ROOT, "db/grants/hnca_worker_user.sql");
const EVENTS = "lop_hoc.zoom_webhook_events";
const INTERVALS = "lop_hoc.zoom_participant_intervals";
const FILES = "lop_hoc.zoom_recording_files";

async function withClient(fn) {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  await acquireGrantLock(client);
  try {
    return await fn(client);
  } finally {
    await releaseGrantLock(client);
    await client.end();
  }
}

/**
 * Câu lệnh GRANT (bỏ comment) trong `sql` có đích hnca_worker_user trên bảng Zoom, gom theo bảng → quyền → `"*"` (mức bảng)
 * hoặc danh sách cột đã sắp (mức cột).
 */
function workerGrantsByTable(sql) {
  const body = sql.replace(/--.*$/gm, "");
  const result = new Map();
  for (const m of body.matchAll(/GRANT\s+([A-Z,\s]+?)\s*(?:\(([^)]*)\)\s*)?ON\s+(lop_hoc\.zoom_\w+)\s+TO\s+hnca_worker_user\s*;/gi)) {
    const columns = m[2] === undefined ? "*" : m[2].split(",").map((c) => c.trim()).filter(Boolean).sort();
    const perTable = result.get(m[3]) ?? new Map();
    for (const privilege of m[1].split(",").map((p) => p.trim().toUpperCase()).filter(Boolean)) {
      const previous = perTable.get(privilege);
      perTable.set(privilege, columns === "*" || previous === "*" ? "*" : [...new Set([...(previous ?? []), ...columns])].sort());
    }
    result.set(m[3], perTable);
  }
  return result;
}

test("062: next_attempt_at là timestamptz NULL được, không default", async () => {
  const { rows } = await withClient((c) =>
    c.query(
      `SELECT data_type, is_nullable, column_default FROM information_schema.columns
        WHERE table_schema = 'lop_hoc' AND table_name = 'zoom_webhook_events' AND column_name = 'next_attempt_at'`,
    ),
  );
  assert.deepEqual(rows, [{ data_type: "timestamp with time zone", is_nullable: "YES", column_default: null }]);
});

test("062: áp lại migration hai lần liên tiếp không lỗi, không đổi cột", async () => {
  const sql = readFileSync(MIGRATION, "utf8");
  await withClient(async (c) => {
    await c.query(sql);
    await c.query(sql);
    const { rows } = await c.query(
      "SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = 'lop_hoc' AND table_name = 'zoom_webhook_events' AND column_name = 'next_attempt_at'",
    );
    assert.equal(rows[0].n, 1);
  });
});

test("062: hnca_worker_user có các quyền job cần (phần KHÔNG được cấp thì canh ở test nội dung migration, vì CI GRANT ALL)", async () => {
  const { rows } = await withClient((c) =>
    c.query(
      `SELECT t AS tbl, p, has_table_privilege('hnca_worker_user', t, p) AS ok
         FROM unnest(ARRAY[$1, $2]::text[]) AS t,
              unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) AS p`,
      [EVENTS, FILES],
    ),
  );
  const has = (tbl, p) => rows.find((r) => r.tbl === tbl && r.p === p).ok;
  assert.equal(has(EVENTS, "DELETE"), true, `${EVENTS} DELETE`);
  for (const p of ["SELECT", "INSERT"]) assert.equal(has(FILES, p), true, `${FILES} ${p}`);
  // `zoom_participant_intervals` và `zoom_webhook_events` cấp THEO CỘT: có quyền trên đúng các cột job dùng (mức bảng không bắt buộc).
  const { rows: eventCols } = await withClient((c) =>
    c.query(
      `SELECT p AS privilege, a.attname AS col
         FROM pg_attribute a, unnest(ARRAY['SELECT','UPDATE']) AS p
        WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
          AND has_column_privilege('hnca_worker_user', a.attrelid, a.attnum, p)`,
      [EVENTS],
    ),
  );
  const eventColumnsWith = (p) => eventCols.filter((r) => r.privilege === p).map((r) => r.col);
  for (const c of ["id", "event_type", "event_ts", "received_at", "payload", "processed_at", "process_attempts", "next_attempt_at"]) {
    assert.ok(eventColumnsWith("SELECT").includes(c), `${EVENTS}.${c} cần SELECT`);
  }
  for (const c of ["processed_at", "process_attempts", "last_error_code", "next_attempt_at"]) {
    assert.ok(eventColumnsWith("UPDATE").includes(c), `${EVENTS}.${c} cần UPDATE`);
  }
  const { rows: cols } = await withClient((c) =>
    c.query(
      `SELECT p AS privilege, a.attname AS col
         FROM pg_attribute a, unnest(ARRAY['SELECT','INSERT','UPDATE']) AS p
        WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
          AND has_column_privilege('hnca_worker_user', a.attrelid, a.attnum, p)`,
      [INTERVALS],
    ),
  );
  const columnsWith = (p) => cols.filter((r) => r.privilege === p).map((r) => r.col);
  for (const c of ["cohort_session_id", "meeting_uuid", "participant_key", "join_at", "source"]) {
    assert.ok(columnsWith("SELECT").includes(c) && columnsWith("INSERT").includes(c), `${INTERVALS}.${c} cần SELECT và INSERT`);
  }
  assert.ok(columnsWith("UPDATE").includes("leave_at"), `${INTERVALS}.leave_at cần UPDATE`);
});

test("062: hnca_api_user vẫn không DELETE/TRUNCATE bảng event thô", async () => {
  const { rows } = await withClient((c) =>
    c.query(
      `SELECT has_table_privilege('hnca_api_user', $1, 'DELETE') AS del, has_table_privilege('hnca_api_user', $1, 'TRUNCATE') AS trunc`,
      [EVENTS],
    ),
  );
  assert.deepEqual(rows[0], { del: false, trunc: false });
});

test("062: bảng event thô nằm trong DELETE_ALLOWLIST của worker, không của API", () => {
  assert.ok(DELETE_ALLOWLIST.hnca_worker_user.has(EVENTS));
  assert.ok(!DELETE_ALLOWLIST.hnca_api_user.has(EVENTS));
  // Bản ghi file chép không bao giờ bị xoá. Khoảng có mặt được job điểm danh (068) xoá khi thay bằng bản Report: canh ở db-zoom-068.
  assert.ok(!DELETE_ALLOWLIST.hnca_worker_user.has(FILES));
});

/** Bỏ phần quyền trên khoảng có mặt do migration 068 thêm: DELETE, SELECT `enrollment_id`/`assigned_by`, INSERT `leave_at`. */
function without068(privileges) {
  const added = { SELECT: ["assigned_by", "enrollment_id"], INSERT: ["leave_at"] };
  const result = new Map();
  for (const [privilege, columns] of privileges) {
    if (privilege === "DELETE") continue;
    result.set(privilege, Array.isArray(columns) ? columns.filter((c) => !(added[privilege] ?? []).includes(c)) : columns);
  }
  return result;
}

test("062: migration và file grants của worker khai cùng một bộ quyền, migration bọc guard role", () => {
  const migration = readFileSync(MIGRATION, "utf8");
  const fromMigration = workerGrantsByTable(migration);
  // File grants còn khai quyền Zoom của job khác (vd `zoom_registrants`) và quyền UPDATE `zoom_recording_files` do
  // migration 064 cấp thêm (canh ở db-zoom-064); chỉ so phần 062 phụ trách.
  const fromGrants = new Map(
    [...workerGrantsByTable(readFileSync(GRANTS, "utf8"))]
      .filter(([tbl]) => [EVENTS, INTERVALS, FILES].includes(tbl))
      .map(([tbl, privileges]) => [tbl, new Map([...privileges].filter(([p]) => tbl !== FILES || p !== "UPDATE"))])
      // Quyền thêm của job điểm danh (migration 068, canh ở db-zoom-068) không thuộc phần 062.
      .map(([tbl, privileges]) => (tbl === INTERVALS ? [tbl, without068(privileges)] : [tbl, privileges])),
  );
  assert.deepEqual(fromMigration, fromGrants);
  assert.deepEqual([...fromMigration.keys()].sort(), [EVENTS, INTERVALS, FILES].sort());
  assert.match(migration.replace(/--.*$/gm, ""), /IF EXISTS \(SELECT 1 FROM pg_roles WHERE rolname = 'hnca_worker_user'\)/);
  assert.doesNotMatch(migration.replace(/--.*$/gm, ""), /TRUNCATE/i);
  assert.ok(!fromMigration.get(EVENTS).has("INSERT"), "worker không ghi event thô — chỉ API ghi");
  // Khoảng có mặt cấp theo cột: không quyền mức bảng nào, để áp lại migration sau file grants không nới quyền.
  for (const privilege of ["SELECT", "INSERT", "UPDATE"]) {
    assert.ok(Array.isArray(fromMigration.get(INTERVALS).get(privilege)), `${INTERVALS} ${privilege} phải cấp theo cột`);
  }
  assert.deepEqual(fromMigration.get(INTERVALS).get("UPDATE"), ["leave_at"]);
  // Event thô cũng theo cột (payload có tên và IP người tham gia): SELECT/UPDATE theo danh sách, chỉ DELETE ở mức bảng.
  assert.deepEqual(
    fromMigration.get(EVENTS).get("SELECT"),
    ["event_ts", "event_type", "id", "next_attempt_at", "payload", "process_attempts", "processed_at", "received_at"],
  );
  assert.deepEqual(fromMigration.get(EVENTS).get("UPDATE"), ["last_error_code", "next_attempt_at", "process_attempts", "processed_at"]);
  assert.equal(fromMigration.get(EVENTS).get("DELETE"), "*");
});
