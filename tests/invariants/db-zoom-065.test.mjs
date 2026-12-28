// L3 — migration 065 (hàng đợi chuyển chữ tiếng lớp): ràng buộc và quyền của lop_hoc.zoom_transcript_jobs,
// chạy trên Postgres thật. Mỗi ca ghi một dòng vi phạm và đòi đúng mã lỗi Postgres (23514 CHECK, 23505 UNIQUE,
// 23503 FK, 23502 NOT NULL, 42501 thiếu quyền), kèm một dòng hợp lệ đi qua. Chỉ ca idempotent và ca quyền mới áp lại
// thân migration.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { assertNotProductionDatabase } from "./lib/assert-test-database.mjs";
import { acquireGrantLock, releaseGrantLock } from "./lib/db-grant-lock.mjs";

const { Client } = pg;
const DATABASE_URL = process.env.DATABASE_URL;
const API_USER_URL = process.env.TEST_HNCA_API_USER_URL;
const WORKER_USER_URL = process.env.TEST_HNCA_WORKER_USER_URL;

if (!DATABASE_URL) throw new Error("db-zoom-065.test.mjs cần DATABASE_URL của DB test.");
if (!API_USER_URL) throw new Error("db-zoom-065.test.mjs cần TEST_HNCA_API_USER_URL (kết nối bằng hnca_api_user).");
if (!WORKER_USER_URL) throw new Error("db-zoom-065.test.mjs cần TEST_HNCA_WORKER_USER_URL (kết nối bằng hnca_worker_user).");
assertNotProductionDatabase(DATABASE_URL, "db-zoom-065.test.mjs");
assertNotProductionDatabase(API_USER_URL, "db-zoom-065.test.mjs (TEST_HNCA_API_USER_URL)");
assertNotProductionDatabase(WORKER_USER_URL, "db-zoom-065.test.mjs (TEST_HNCA_WORKER_USER_URL)");

const MIGRATION_BODY = readFileSync(new URL("../../db/migrations/065_zoom_transcript_jobs.sql", import.meta.url), "utf8")
  .replace(/^BEGIN;$/m, "")
  .replace(/^COMMIT;$/m, "");

const TABLE = "lop_hoc.zoom_transcript_jobs";
const SEQUENCE = "lop_hoc.zoom_transcript_jobs_id_seq";

async function withClient(url, fn, { lock = false } = {}) {
  const client = new Client({ connectionString: url });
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

const withSuperuser = (fn, opts) => withClient(DATABASE_URL, fn, opts);

/** Dựng 1 lớp + 1 buổi, đủ mọi CHECK hiện có; huỷ khi transaction ROLLBACK. */
async function seedSession(client) {
  const marker = `l3-065-${randomUUID()}`;
  const { rows: [course] } = await client.query(
    "INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id",
    [`${marker}-course`, marker],
  );
  const { rows: [version] } = await client.query(
    "INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title, status) VALUES ($1, $2, $3, 'draft') RETURNING id",
    [course.id, `${marker}-version`, marker],
  );
  const { rows: [lesson] } = await client.query(
    "INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 1, $2) RETURNING id",
    [version.id, marker],
  );
  const { rows: [cohort] } = await client.query(
    "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, $4, CURRENT_DATE) RETURNING id",
    [course.id, version.id, `${marker}-cohort`, marker],
  );
  const { rows: [session] } = await client.query(
    "INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, calendar_event_uid) VALUES ($1, $2, now(), $3) RETURNING id",
    [cohort.id, lesson.id, `${marker}-session`],
  );
  return { sessionId: session.id };
}

/** Câu `sql` phải bị Postgres từ chối bằng đúng `code` (và đúng `constraint` nếu nêu); transaction vẫn dùng tiếp được. */
async function expectReject(client, sql, params, code, constraint) {
  await client.query("SAVEPOINT expect_reject");
  await assert.rejects(client.query(sql, params), (err) => {
    assert.equal(err.code, code, `mã lỗi ${err.code} (${err.message})`);
    if (constraint) assert.equal(err.constraint, constraint);
    return true;
  });
  await client.query("ROLLBACK TO SAVEPOINT expect_reject");
}

const INSERT = `INSERT INTO ${TABLE}
  (cohort_session_id, meeting_uuid, status, attempts, lease_until, lease_token, last_error_code,
   vtt_r2_key_openai, vtt_r2_key_gemini, stats, started_at, finished_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12)`;
const MINUTE = 60_000;
/** Mặc định hợp lệ cho từng trạng thái: giờ bắt đầu/kết thúc đúng như API ghi; `over` ghi đè từng trường. */
const row = (sessionId, over = {}) => {
  const status = over.status ?? "queued";
  const base = {
    uuid: "u1", status, attempts: 0, lease: null, token: null, error: null, openai: null, gemini: null, stats: "{}",
    started: status === "queued" ? null : new Date(Date.now() - 10 * MINUTE),
    finished: status === "done" || status === "failed" ? new Date(Date.now() - 5 * MINUTE) : null,
  };
  const v = { ...base, ...over };
  return [sessionId, v.uuid, v.status, v.attempts, v.lease, v.token, v.error, v.openai, v.gemini, v.stats, v.started, v.finished];
};

test("065: áp thân migration thêm hai lần liên tiếp không lỗi và không đổi tập ràng buộc", async () => {
  await withSuperuser(async (client) => {
    const names = async () => {
      const { rows } = await client.query(
        "SELECT conname FROM pg_constraint WHERE conrelid = $1::regclass ORDER BY conname",
        [TABLE],
      );
      return rows.map((r) => r.conname);
    };
    const before = await names();
    await client.query(MIGRATION_BODY);
    await client.query(MIGRATION_BODY);
    assert.deepEqual(await names(), before);
    assert.ok(before.includes("uq_zoom_transcript_jobs_session_uuid"));
  }, { lock: true });
});

test("065: trạng thái, số lần thử, running phải có lease, done phải có VTT, stats là object, mã lỗi ngắn", async () => {
  await withSuperuser(async (client) => {
    const { sessionId } = await seedSession(client);
    const token = randomUUID();

    await expectReject(client, INSERT, row(sessionId, { status: "bogus" }), "23514", "chk_zoom_transcript_jobs_status");
    await expectReject(client, INSERT, row(sessionId, { attempts: -1 }), "23514", "chk_zoom_transcript_jobs_attempts");
    await expectReject(client, INSERT, row(sessionId, { status: "running" }), "23514", "chk_zoom_transcript_jobs_running_has_lease");
    await expectReject(client, INSERT, row(sessionId, { status: "running", lease: new Date(Date.now() + 60_000) }), "23514", "chk_zoom_transcript_jobs_running_has_lease");
    await expectReject(client, INSERT, row(sessionId, { status: "running", token }), "23514", "chk_zoom_transcript_jobs_running_has_lease");
    await expectReject(client, INSERT, row(sessionId, { status: "done" }), "23514", "chk_zoom_transcript_jobs_done_has_vtt");
    await expectReject(client, INSERT, row(sessionId, { stats: "[1]" }), "23514", "chk_zoom_transcript_jobs_stats_object");
    await expectReject(client, INSERT, row(sessionId, { status: "failed", attempts: 1, error: "lỗi: chữ tự do của bên ngoài" }), "23514", "chk_zoom_transcript_jobs_error_code");
    await expectReject(client, INSERT, row("999999999"), "23503");
    await expectReject(client, INSERT, [sessionId, null, "queued", 0, null, null, null, null, null, "{}", null, null], "23502");

    await client.query(INSERT, row(sessionId, { uuid: "u-queued" }));
    await client.query(INSERT, row(sessionId, { uuid: "u-running", status: "running", lease: new Date(Date.now() + 60_000), token }));
    await client.query(INSERT, row(sessionId, { uuid: "u-done-openai", status: "done", openai: "k/transcript.openai.vtt", stats: '{"words": 12}' }));
    await client.query(INSERT, row(sessionId, { uuid: "u-done-gemini", status: "done", gemini: "k/transcript.gemini.vtt" }));
    await client.query(INSERT, row(sessionId, { uuid: "u-failed", status: "failed", attempts: 3, error: "cloud_http_429" }));
  });
});

test("065: stats chỉ chứa số đếm — chữ, mảng lồng, null, boolean đều bị CHECK chặn; số nguyên và số thực đi qua", async () => {
  await withSuperuser(async (client) => {
    const { sessionId } = await seedSession(client);
    const stats = "chk_zoom_transcript_jobs_stats_numbers";
    await expectReject(client, INSERT, row(sessionId, { stats: '{"x": "chữ lớp học"}' }), "23514", stats);
    await expectReject(client, INSERT, row(sessionId, { stats: '{"words": 12, "text": "xin chào"}' }), "23514", stats);
    await expectReject(client, INSERT, row(sessionId, { stats: '{"nested": {"a": 1}}' }), "23514", stats);
    await expectReject(client, INSERT, row(sessionId, { stats: '{"list": [1, 2]}' }), "23514", stats);
    await expectReject(client, INSERT, row(sessionId, { stats: '{"flag": true}' }), "23514", stats);
    await expectReject(client, INSERT, row(sessionId, { stats: '{"gap": null}' }), "23514", stats);
    await client.query(INSERT, row(sessionId, { uuid: "u-nums", stats: '{"words": 12, "ratio": 0.25, "neg": -1}' }));
    await client.query(INSERT, row(sessionId, { uuid: "u-empty", stats: "{}" }));
    // Cập nhật sau khi có dòng cũng bị chặn (đường `markDone` của API là UPDATE).
    await expectReject(client, `UPDATE ${TABLE} SET stats = '{"x": "chữ"}'::jsonb WHERE meeting_uuid = 'u-empty'`, [], "23514", stats);
  });
});

test("065: mốc giờ — done/failed phải có finished_at, mọi trạng thái trừ queued phải có started_at, finished_at không trước started_at, created_at/updated_at NOT NULL", async () => {
  await withSuperuser(async (client) => {
    const { sessionId } = await seedSession(client);
    const token = randomUUID();
    const lease = new Date(Date.now() + MINUTE);
    const finished = "chk_zoom_transcript_jobs_finished_has_time";
    const started = "chk_zoom_transcript_jobs_started_has_time";
    const order = "chk_zoom_transcript_jobs_time_order";

    await expectReject(client, INSERT, row(sessionId, { status: "done", openai: "k/a.vtt", finished: null }), "23514", finished);
    await expectReject(client, INSERT, row(sessionId, { status: "failed", attempts: 1, finished: null }), "23514", finished);
    await expectReject(client, INSERT, row(sessionId, { status: "running", lease, token, started: null }), "23514", started);
    await expectReject(client, INSERT, row(sessionId, { status: "failed", attempts: 1, started: null }), "23514", started);
    await expectReject(client, INSERT, row(sessionId, { status: "done", openai: "k/a.vtt", started: null }), "23514", started);
    await expectReject(
      client,
      INSERT,
      row(sessionId, { status: "failed", attempts: 1, started: new Date(Date.now() - MINUTE), finished: new Date(Date.now() - 2 * MINUTE) }),
      "23514",
      order,
    );
    await client.query(INSERT, row(sessionId, { uuid: "u-order-eq", status: "failed", attempts: 1, started: new Date(Date.now() - MINUTE), finished: new Date(Date.now() - MINUTE) }));
    await client.query(INSERT, row(sessionId, { uuid: "u-running-ok", status: "running", lease, token }));
    await client.query(INSERT, row(sessionId, { uuid: "u-queued-ok" }));

    // Cập nhật làm mất mốc giờ cũng bị chặn.
    await expectReject(client, `UPDATE ${TABLE} SET started_at = NULL WHERE meeting_uuid = 'u-running-ok'`, [], "23514", started);
    await expectReject(client, `UPDATE ${TABLE} SET finished_at = NULL WHERE meeting_uuid = 'u-order-eq'`, [], "23514", finished);

    await expectReject(client, `UPDATE ${TABLE} SET created_at = NULL WHERE meeting_uuid = 'u-queued-ok'`, [], "23502");
    await expectReject(client, `UPDATE ${TABLE} SET updated_at = NULL WHERE meeting_uuid = 'u-queued-ok'`, [], "23502");
    const { rows } = await client.query(
      `SELECT is_nullable FROM information_schema.columns
        WHERE table_schema = 'lop_hoc' AND table_name = 'zoom_transcript_jobs' AND column_name IN ('created_at', 'updated_at')`,
    );
    assert.deepEqual(rows, [{ is_nullable: "NO" }, { is_nullable: "NO" }]);
  });
});

test("065: UNIQUE (buổi, lượt họp) — chèn trùng bị 23505, ON CONFLICT DO NOTHING ghi đúng một dòng", async () => {
  await withSuperuser(async (client) => {
    const { sessionId } = await seedSession(client);
    await client.query(INSERT, row(sessionId));
    await expectReject(client, INSERT, row(sessionId), "23505", "uq_zoom_transcript_jobs_session_uuid");

    const upsert = `INSERT INTO ${TABLE} (cohort_session_id, meeting_uuid) VALUES ($1, 'u1') ON CONFLICT DO NOTHING`;
    const again = await client.query(upsert, [sessionId]);
    assert.equal(again.rowCount, 0);
    const other = await client.query(`INSERT INTO ${TABLE} (cohort_session_id, meeting_uuid) VALUES ($1, 'u2') ON CONFLICT DO NOTHING`, [sessionId]);
    assert.equal(other.rowCount, 1);
    const { rows } = await client.query(`SELECT status, attempts, stats FROM ${TABLE} WHERE cohort_session_id = $1 AND meeting_uuid = 'u2'`, [sessionId]);
    assert.deepEqual(rows, [{ status: "queued", attempts: 0, stats: {} }]);
  });
});

test("065: hnca_api_user (kết nối thật) SELECT/INSERT/UPDATE được; DELETE và TRUNCATE bị 42501", async () => {
  await withClient(API_USER_URL, async (client) => {
    const { rows: [who] } = await client.query("SELECT current_user AS u");
    assert.equal(who.u, "hnca_api_user");
    const { sessionId } = await seedSession(client);
    await client.query(INSERT, row(sessionId));
    const { rows } = await client.query(`SELECT 1 FROM ${TABLE}`);
    assert.ok(rows.length >= 1);
    const updated = await client.query(`UPDATE ${TABLE} SET attempts = attempts + 1`);
    assert.ok(updated.rowCount >= 1);
    await expectReject(client, `DELETE FROM ${TABLE} WHERE false`, [], "42501");
    await expectReject(client, `TRUNCATE ${TABLE}`, [], "42501");
  });
});

test("065: hnca_worker_user (kết nối thật) không đọc, không ghi được bảng", async () => {
  await withClient(WORKER_USER_URL, async (client) => {
    const { rows: [who] } = await client.query("SELECT current_user AS u");
    assert.equal(who.u, "hnca_worker_user");
    await expectReject(client, `SELECT 1 FROM ${TABLE}`, [], "42501");
    await expectReject(client, `INSERT INTO ${TABLE} (cohort_session_id, meeting_uuid) VALUES (1, 'x')`, [], "42501");
    await expectReject(client, `UPDATE ${TABLE} SET attempts = 0`, [], "42501");
  }, { lock: true });
});

test("065: chính migration cấp quyền cho hnca_api_user, thu quyền worker, không cấp cho PUBLIC", async () => {
  await withSuperuser(async (client) => {
    const privileges = async (role) => {
      const { rows } = await client.query(
        `SELECT p AS privilege, has_table_privilege($1, $2, p) AS granted
           FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p`,
        [role, TABLE],
      );
      return Object.fromEntries(rows.map((r) => [r.privilege, r.granted]));
    };

    // Dựng lại đúng tình trạng CI/prod trước khi áp: API bị gỡ sạch, worker bị grant rộng.
    await client.query(`REVOKE ALL ON ${TABLE} FROM hnca_api_user`);
    await client.query(`REVOKE ALL ON SEQUENCE ${SEQUENCE} FROM hnca_api_user`);
    await client.query(`GRANT ALL ON ${TABLE} TO hnca_worker_user`);
    await client.query(`GRANT ALL ON SEQUENCE ${SEQUENCE} TO hnca_worker_user`);
    assert.ok(Object.values(await privileges("hnca_api_user")).every((v) => v === false), "REVOKE chưa gỡ hết quyền API");
    assert.equal((await privileges("hnca_worker_user")).SELECT, true);

    await client.query(MIGRATION_BODY);

    assert.deepEqual(await privileges("hnca_api_user"), {
      SELECT: true, INSERT: true, UPDATE: true, DELETE: false, TRUNCATE: false, REFERENCES: false, TRIGGER: false,
    });
    assert.ok(Object.values(await privileges("hnca_worker_user")).every((v) => v === false), "worker còn quyền trên bảng");
    const { rows: [seq] } = await client.query(
      `SELECT has_sequence_privilege('hnca_api_user', $1, 'USAGE') AS usage,
              has_sequence_privilege('hnca_api_user', $1, 'SELECT') AS sel,
              has_sequence_privilege('hnca_worker_user', $1, 'USAGE') AS worker_usage`,
      [SEQUENCE],
    );
    assert.deepEqual(seq, { usage: true, sel: true, worker_usage: false });
    const { rows: publicGrants } = await client.query(
      `SELECT c.relname FROM pg_class c, aclexplode(c.relacl) a WHERE c.oid = $1::regclass AND a.grantee = 0`,
      [TABLE],
    );
    assert.deepEqual(publicGrants, []);
  }, { lock: true });
});

const WORKER_GRANTS_SQL = readFileSync(new URL("../../db/grants/hnca_worker_user.sql", import.meta.url), "utf8");

test("065: chạy NGUYÊN db/grants/hnca_worker_user.sql sau GRANT rộng (như CI) vẫn không cho worker quyền nào trên bảng và sequence", async () => {
  await withSuperuser(async (client) => {
    await client.query(`GRANT ALL ON ${TABLE} TO hnca_worker_user`);
    await client.query(`GRANT ALL ON SEQUENCE ${SEQUENCE} TO hnca_worker_user`);
    const held = async () => {
      const { rows } = await client.query(
        `SELECT p AS privilege FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p
          WHERE has_table_privilege('hnca_worker_user', $1, p)`,
        [TABLE],
      );
      return rows.map((r) => r.privilege);
    };
    assert.ok((await held()).includes("SELECT"), "tiền điều kiện: worker phải đang có quyền rộng trước khi áp file grant");

    await client.query(WORKER_GRANTS_SQL);

    assert.deepEqual(await held(), [], "file grant canonical phải thu hết quyền của worker trên bảng");
    const { rows: [seq] } = await client.query(
      `SELECT has_sequence_privilege('hnca_worker_user', $1, 'USAGE') AS usage, has_sequence_privilege('hnca_worker_user', $1, 'SELECT') AS sel`,
      [SEQUENCE],
    );
    assert.deepEqual(seq, { usage: false, sel: false });
  }, { lock: true });
});
