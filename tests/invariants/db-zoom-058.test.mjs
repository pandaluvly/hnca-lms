// L3 — migration 058 (Zoom bước 1): ràng buộc và quyền của bảng/cột mới, chạy trên Postgres thật.
// Mỗi ca ghi một dòng vi phạm và đòi đúng mã lỗi Postgres (23514 CHECK, 23505 UNIQUE, 23503 FK,
// 23502 NOT NULL, 42501 thiếu quyền), kèm một dòng hợp lệ đi qua. Cấu trúc đọc từ DB đã chạy
// migration (runner `db/run-migrations.mjs`); chỉ ca idempotent và ca quyền mới áp lại thân migration.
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

if (!DATABASE_URL) throw new Error("db-zoom-058.test.mjs cần DATABASE_URL của DB test.");
if (!API_USER_URL) throw new Error("db-zoom-058.test.mjs cần TEST_HNCA_API_USER_URL (kết nối bằng hnca_api_user).");
assertNotProductionDatabase(DATABASE_URL, "db-zoom-058.test.mjs");
assertNotProductionDatabase(API_USER_URL, "db-zoom-058.test.mjs (TEST_HNCA_API_USER_URL)");

const MIGRATION_BODY = readFileSync(new URL("../../db/migrations/058_zoom_buoc_1.sql", import.meta.url), "utf8")
  .replace(/^BEGIN;$/m, "")
  .replace(/^COMMIT;$/m, "");

const NEW_TABLES = [
  "zoom_registrants",
  "zoom_webhook_events",
  "zoom_participant_intervals",
  "zoom_recording_files",
  "video_watch_ranges",
  "session_video_chapters",
];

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

/** Dựng 1 lớp + 1 buổi + 2 học viên ghi danh, đủ mọi CHECK hiện có; huỷ khi transaction ROLLBACK. */
async function seed(client) {
  const marker = `l3-058-${randomUUID()}`;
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
    "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, $4, CURRENT_DATE) RETURNING id, zoom_auto",
    [course.id, version.id, `${marker}-cohort`, marker],
  );
  const { rows: [session] } = await client.query(
    "INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, calendar_event_uid) VALUES ($1, $2, now(), $3) RETURNING id",
    [cohort.id, lesson.id, `${marker}-session`],
  );
  const users = [];
  const enrollments = [];
  for (const label of ["a", "b"]) {
    const { rows: [user] } = await client.query(
      "INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id",
      [`${marker}-${label}@example.test`, `${marker}-${label}`],
    );
    const { rows: [enrollment] } = await client.query(
      "INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, 'active', now()) RETURNING id",
      [user.id, cohort.id],
    );
    users.push(user.id);
    enrollments.push(enrollment.id);
  }
  return { marker, cohortId: cohort.id, sessionId: session.id, users, enrollments };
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

/** Câu `sql` phải chạy được; trả về rows. */
async function expectOk(client, sql, params) {
  const result = await client.query(sql, params);
  return result.rows;
}

async function constraintNames(client) {
  const { rows } = await client.query(
    `SELECT conrelid::regclass::text AS tbl, conname
       FROM pg_constraint
      WHERE conrelid = ANY(ARRAY['lop_hoc.cohort_sessions'::regclass, 'lop_hoc.cohorts'::regclass]
                           || (SELECT array_agg(('lop_hoc.' || t)::regclass) FROM unnest($1::text[]) t))
      ORDER BY 1, 2`,
    [NEW_TABLES],
  );
  return rows.map((row) => `${row.tbl}.${row.conname}`);
}

test("058: áp thân migration thêm hai lần liên tiếp không lỗi và không đổi tập ràng buộc", async () => {
  await withSuperuser(async (client) => {
    const before = await constraintNames(client);
    await client.query(MIGRATION_BODY);
    await client.query(MIGRATION_BODY);
    assert.deepEqual(await constraintNames(client), before);
    for (const table of NEW_TABLES) {
      const { rows } = await client.query("SELECT to_regclass($1) AS oid", [`lop_hoc.${table}`]);
      assert.ok(rows[0].oid, `thiếu bảng lop_hoc.${table}`);
    }
  }, { lock: true });
});

test("058: lớp và buổi tạo theo kiểu cũ giữ nguyên hành vi (zoom_auto=false, cột mới NULL)", async () => {
  await withSuperuser(async (client) => {
    const { cohortId, sessionId } = await seed(client);
    const { rows: [cohort] } = await client.query("SELECT zoom_auto FROM lop_hoc.cohorts WHERE id = $1", [cohortId]);
    assert.equal(cohort.zoom_auto, false);
    const { rows: [session] } = await client.query(
      `SELECT meeting_uuid, actual_started_at, actual_ended_at, attendance_status,
              attendance_finalized_at, recording_r2_key, meeting_id, meeting_url, meeting_passcode, meeting_provider
         FROM lop_hoc.cohort_sessions WHERE id = $1`,
      [sessionId],
    );
    assert.deepEqual(session, {
      meeting_uuid: null,
      actual_started_at: null,
      actual_ended_at: null,
      attendance_status: null,
      attendance_finalized_at: null,
      recording_r2_key: null,
      meeting_id: null,
      meeting_url: null,
      meeting_passcode: null,
      meeting_provider: null,
    });
  });
});

test("058: cohort_sessions — trạng thái điểm danh, cửa sổ giờ thực và 'final' phải có giờ chốt", async () => {
  await withSuperuser(async (client) => {
    const { sessionId } = await seed(client);
    const update = (set, params = []) =>
      client.query(`UPDATE lop_hoc.cohort_sessions SET ${set} WHERE id = $1`, [sessionId, ...params]);

    await expectReject(
      client,
      "UPDATE lop_hoc.cohort_sessions SET attendance_status = 'bogus' WHERE id = $1",
      [sessionId],
      "23514",
      "chk_cohort_sessions_attendance_status",
    );
    await expectReject(
      client,
      `UPDATE lop_hoc.cohort_sessions
          SET actual_started_at = '2026-10-16 12:00+00', actual_ended_at = '2026-10-16 11:59:59+00' WHERE id = $1`,
      [sessionId],
      "23514",
      "chk_cohort_sessions_actual_window",
    );
    await expectReject(
      client,
      "UPDATE lop_hoc.cohort_sessions SET attendance_status = 'final' WHERE id = $1",
      [sessionId],
      "23514",
      "chk_cohort_sessions_final_has_finalized_at",
    );

    await update("attendance_status = 'pending'");
    await update("attendance_status = 'provisional'");
    await update("attendance_status = 'final', attendance_finalized_at = now()");
    await update("actual_started_at = '2026-10-16 12:00+00', actual_ended_at = '2026-10-16 12:00+00'");
    await update("actual_ended_at = '2026-10-16 14:00+00', meeting_uuid = 'uuid-1', recording_r2_key = 'k/1'");
    // Chỉ có giờ kết thúc, chưa có giờ bắt đầu: không đủ dữ liệu để so ⇒ cho qua.
    await update("actual_started_at = NULL, attendance_status = NULL, attendance_finalized_at = NULL");
  });
});

test("058: zoom_registrants — trạng thái, số lần thử, 'created' phải có id + link, UNIQUE, mã lỗi ngắn, FK", async () => {
  await withSuperuser(async (client) => {
    const { sessionId, enrollments } = await seed(client);
    const [enrA, enrB] = enrollments;
    const insert = "INSERT INTO lop_hoc.zoom_registrants (cohort_session_id, enrollment_id, registrant_id, join_url, status, attempts, last_error_code) VALUES ($1, $2, $3, $4, $5, $6, $7)";

    await expectReject(client, insert, [sessionId, enrA, null, null, "bogus", 0, null], "23514", "chk_zoom_registrants_status");
    await expectReject(client, insert, [sessionId, enrA, null, null, "pending", -1, null], "23514", "chk_zoom_registrants_attempts");
    await expectReject(client, insert, [sessionId, enrA, null, "https://z/j/1", "created", 0, null], "23514", "chk_zoom_registrants_created_has_ids");
    await expectReject(client, insert, [sessionId, enrA, "r-1", null, "created", 0, null], "23514", "chk_zoom_registrants_created_has_ids");
    await expectReject(client, insert, [sessionId, enrA, null, null, "failed", 1, "Zoom said: rate limited, try later"], "23514", "chk_zoom_registrants_error_code");
    await expectReject(client, insert, [sessionId, "999999999", null, null, "pending", 0, null], "23503");
    await expectReject(client, insert, ["999999999", enrA, null, null, "pending", 0, null], "23503");

    // Hợp lệ: pending chưa có id; created có đủ id + link; failed kèm mã lỗi ngắn.
    await expectOk(client, insert, [sessionId, enrA, null, null, "pending", 0, null]);
    await client.query("DELETE FROM lop_hoc.zoom_registrants");
    await expectOk(client, insert, [sessionId, enrA, "reg-1", "https://z/j/1?tk=a", "created", 1, null]);

    // Trùng (buổi, ghi danh) ⇒ UNIQUE.
    await expectReject(client, insert, [sessionId, enrA, null, null, "pending", 0, null], "23505", "uq_zoom_registrants_session_enrollment");
    // Trùng registrant_id ở ghi danh khác ⇒ UNIQUE một phần.
    await expectReject(client, insert, [sessionId, enrB, "reg-1", "https://z/j/2", "created", 1, null], "23505", "uq_zoom_registrants_registrant_id");
    // registrant_id NULL không đụng UNIQUE.
    await expectOk(client, insert, [sessionId, enrB, null, null, "failed", 3, "3001"]);
  });
});

test("058: zoom_webhook_events — dedupe_key duy nhất, ON CONFLICT DO NOTHING ghi một dòng, NOT NULL và mã lỗi ngắn", async () => {
  await withSuperuser(async (client) => {
    const key = `l3-058-${randomUUID()}`;
    const upsert = `INSERT INTO lop_hoc.zoom_webhook_events (dedupe_key, event_type, payload)
                    VALUES ($1, 'meeting.ended', '{"a":1}'::jsonb) ON CONFLICT (dedupe_key) DO NOTHING`;
    const first = await client.query(upsert, [key]);
    const second = await client.query(upsert, [key]);
    assert.equal(first.rowCount, 1);
    assert.equal(second.rowCount, 0);
    const { rows: [counted] } = await client.query(
      "SELECT count(*)::int AS n FROM lop_hoc.zoom_webhook_events WHERE dedupe_key = $1",
      [key],
    );
    assert.equal(counted.n, 1);

    const plain = "INSERT INTO lop_hoc.zoom_webhook_events (dedupe_key, event_type, payload, process_attempts, last_error_code) VALUES ($1, $2, $3::jsonb, $4, $5)";
    await expectReject(client, plain, [key, "meeting.ended", "{}", 0, null], "23505", "uq_zoom_webhook_events_dedupe_key");
    await expectReject(client, plain, [`${key}-x`, "meeting.ended", null, 0, null], "23502");
    await expectReject(client, plain, [`${key}-x`, "meeting.ended", "{}", -1, null], "23514", "chk_zoom_webhook_events_attempts");
    await expectReject(client, plain, [`${key}-x`, "meeting.ended", "{}", 0, "free text from zoom"], "23514", "chk_zoom_webhook_events_error_code");
    await expectReject(client, plain, ["", "meeting.ended", "{}", 0, null], "23514", "chk_zoom_webhook_events_dedupe_key");
    await expectReject(client, plain, [`${key}-x`, "", "{}", 0, null], "23514", "chk_zoom_webhook_events_event_type");

    const { rows: [row] } = await client.query(
      "SELECT received_at IS NOT NULL AS has_received_at, processed_at, process_attempts FROM lop_hoc.zoom_webhook_events WHERE dedupe_key = $1",
      [key],
    );
    assert.deepEqual(row, { has_received_at: true, processed_at: null, process_attempts: 0 });
  });
});

test("058: zoom_participant_intervals — unmatched hợp lệ, nguồn, rời ≥ vào, dedupe theo (uuid, key, giờ vào, nguồn), FK", async () => {
  await withSuperuser(async (client) => {
    const { sessionId, enrollments, users } = await seed(client);
    const insert = `INSERT INTO lop_hoc.zoom_participant_intervals
      (cohort_session_id, meeting_uuid, enrollment_id, registrant_id, participant_key, display_name, join_at, leave_at, source, assigned_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`;
    const base = (over = {}) => {
      const v = { enrollment: null, registrant: null, key: "p-1", name: "Khách lạ", join: "2026-10-16 12:00+00", leave: "2026-10-16 12:30+00", source: "webhook", assignedBy: null, ...over };
      return [sessionId, "uuid-1", v.enrollment, v.registrant, v.key, v.name, v.join, v.leave, v.source, v.assignedBy];
    };

    await expectReject(client, insert, base({ source: "bogus" }), "23514", "chk_zoom_participant_intervals_source");
    await expectReject(client, insert, base({ source: null }), "23502");
    await expectReject(client, insert, base({ leave: "2026-10-16 11:59:59+00" }), "23514", "chk_zoom_participant_intervals_window");
    await expectReject(client, insert, base({ enrollment: "999999999" }), "23503");
    await expectReject(client, insert, base({ assignedBy: "999999999" }), "23503");
    await expectReject(client, insert, base({ key: null }), "23502");
    await expectReject(client, insert, base({ join: null }), "23502");

    await expectOk(client, insert, base()); // unmatched: không enrollment, không registrant
    await expectOk(client, insert, base({ key: "p-2", leave: null })); // còn trong phòng
    await expectOk(client, insert, base({ key: "p-3", join: "2026-10-16 12:00+00", leave: "2026-10-16 12:00+00" }));
    await expectOk(client, insert, base({ key: "p-4", enrollment: enrollments[0], registrant: "reg-1", assignedBy: users[1] }));
    // Cùng khoá, cùng giờ vào nhưng khác nguồn ⇒ khác dòng (webhook và report là hai nguồn riêng).
    await expectOk(client, insert, base({ source: "report" }));
    // Cùng (uuid, key, giờ vào, nguồn) ⇒ UNIQUE: nạp lại không nhân đôi.
    await expectReject(client, insert, base(), "23505", "uq_zoom_participant_intervals_dedupe");
    await expectOk(client, insert, base({ join: "2026-10-16 12:40+00", leave: "2026-10-16 12:50+00" }));
  });
});

test("058: zoom_recording_files — trạng thái, 'copied' phải có r2_key, UNIQUE (uuid, file id), mã lỗi ngắn, FK", async () => {
  await withSuperuser(async (client) => {
    const { sessionId } = await seed(client);
    const insert = `INSERT INTO lop_hoc.zoom_recording_files
      (cohort_session_id, meeting_uuid, zoom_file_id, file_type, r2_key, status, attempts, last_error_code)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`;

    await expectReject(client, insert, [sessionId, "u1", "f1", "MP4", null, "bogus", 0, null], "23514", "chk_zoom_recording_files_status");
    await expectReject(client, insert, [sessionId, "u1", "f1", "MP4", null, "pending", -1, null], "23514", "chk_zoom_recording_files_attempts");
    await expectReject(client, insert, [sessionId, "u1", "f1", "MP4", null, "copied", 0, null], "23514", "chk_zoom_recording_files_copied_has_key");
    await expectReject(client, insert, [sessionId, "u1", "f1", "MP4", null, "failed", 1, "download failed: 403 Forbidden"], "23514", "chk_zoom_recording_files_error_code");
    await expectReject(client, insert, ["999999999", "u1", "f1", "MP4", null, "pending", 0, null], "23503");
    await expectReject(client, insert, [sessionId, "u1", null, "MP4", null, "pending", 0, null], "23502");
    await expectReject(client, insert, [sessionId, "u1", "f1", null, null, "pending", 0, null], "23502");

    await expectOk(client, insert, [sessionId, "u1", "f1", "MP4", null, "pending", 0, null]);
    await expectOk(client, insert, [sessionId, "u1", "f2", "TRANSCRIPT", "k/u1/f2.vtt", "copied", 1, null]);
    await expectOk(client, insert, [sessionId, "u1", "f3", "MP4", null, "failed", 2, "403"]);
    await expectReject(client, insert, [sessionId, "u1", "f1", "MP4", null, "pending", 0, null], "23505", "uq_zoom_recording_files_uuid_file");
    // Cùng file id ở lượt họp khác (uuid khác) là bản ghi khác.
    await expectOk(client, insert, [sessionId, "u2", "f1", "MP4", null, "pending", 0, null]);
  });
});

test("058: video_watch_ranges — một dòng mỗi (ghi danh, buổi), chặn khoảng âm/vô hạn, hợp khoảng không cộng trùng", async () => {
  await withSuperuser(async (client) => {
    const { sessionId, enrollments } = await seed(client);
    const [enrA, enrB] = enrollments;
    const insertWith = "INSERT INTO lop_hoc.video_watch_ranges (enrollment_id, cohort_session_id, watched) VALUES ($1, $2, $3::int4multirange)";

    await expectReject(client, insertWith, [enrA, sessionId, "{[-5,10)}"], "23514", "chk_video_watch_ranges_bounded");
    await expectReject(client, insertWith, [enrA, sessionId, "{[0,)}"], "23514", "chk_video_watch_ranges_bounded");
    await expectReject(client, insertWith, [enrA, sessionId, "{(,10)}"], "23514", "chk_video_watch_ranges_bounded");
    await expectReject(client, insertWith, ["999999999", sessionId, "{}"], "23503");
    await expectReject(client, insertWith, [enrA, "999999999", "{}"], "23503");

    const { rows: [fresh] } = await client.query(
      "INSERT INTO lop_hoc.video_watch_ranges (enrollment_id, cohort_session_id) VALUES ($1, $2) RETURNING id, watched::text AS watched",
      [enrA, sessionId],
    );
    assert.equal(fresh.watched, "{}");
    await expectReject(client, insertWith, [enrA, sessionId, "{}"], "23505", "uq_video_watch_ranges_enrollment_session");
    await expectOk(client, insertWith, [enrB, sessionId, "{[0,5)}"]);

    const total = async () => {
      const { rows: [row] } = await client.query(
        `SELECT coalesce((SELECT sum(upper(r) - lower(r)) FROM unnest(watched) r), 0)::int AS seconds
           FROM lop_hoc.video_watch_ranges WHERE id = $1`,
        [fresh.id],
      );
      return row.seconds;
    };
    const merge = (from, to) =>
      client.query(
        "UPDATE lop_hoc.video_watch_ranges SET watched = watched + int4multirange(int4range($2, $3)) WHERE id = $1",
        [fresh.id, from, to],
      );

    await merge(0, 600);
    assert.equal(await total(), 600);
    await merge(0, 600); // xem lại đúng đoạn cũ
    assert.equal(await total(), 600);
    await merge(3000, 3010); // tua tới đoạn mới
    assert.equal(await total(), 610);
    await merge(590, 620); // chồng một phần lên đoạn đã xem
    assert.equal(await total(), 630);
    await expectReject(
      client,
      "UPDATE lop_hoc.video_watch_ranges SET watched = watched + int4multirange(int4range(-10, 5)) WHERE id = $1",
      [fresh.id],
      "23514",
      "chk_video_watch_ranges_bounded",
    );
  });
});

test("058: session_video_chapters — giây ≥ 0, tên 1–200, nguồn, AI phải duyệt đủ cặp, UNIQUE (buổi, giây), FK", async () => {
  await withSuperuser(async (client) => {
    const { sessionId, users } = await seed(client);
    const [staffUser, otherUser] = users;
    const insert = `INSERT INTO lop_hoc.session_video_chapters
      (cohort_session_id, start_sec, title, source, approved_at, approved_by, created_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7)`;
    const row = (over = {}) => {
      const v = { sec: 0, title: "Mở đầu", source: "staff", at: null, by: null, createdBy: null, ...over };
      return [sessionId, v.sec, v.title, v.source, v.at, v.by, v.createdBy];
    };

    await expectReject(client, insert, row({ sec: -1 }), "23514", "chk_session_video_chapters_start");
    await expectReject(client, insert, row({ title: "" }), "23514", "chk_session_video_chapters_title");
    await expectReject(client, insert, row({ title: "x".repeat(201) }), "23514", "chk_session_video_chapters_title");
    await expectReject(client, insert, row({ source: "bogus" }), "23514", "chk_session_video_chapters_source");
    await expectReject(client, insert, row({ source: "ai", at: "2026-10-16 12:00+00" }), "23514", "chk_session_video_chapters_approval");
    await expectReject(client, insert, row({ source: "ai", by: staffUser }), "23514", "chk_session_video_chapters_approval");
    await expectReject(client, insert, row({ by: "999999999", at: "2026-10-16 12:00+00" }), "23503");
    await expectReject(client, insert, row({ createdBy: "999999999" }), "23503");

    await expectOk(client, insert, row({ sec: 0, title: "x".repeat(200) })); // staff, chưa duyệt
    await expectOk(client, insert, row({ sec: 10, createdBy: staffUser, at: "2026-10-16 12:00+00" })); // staff, chỉ có giờ duyệt
    await expectOk(client, insert, row({ sec: 20, source: "ai" })); // AI chưa duyệt: học viên chưa được thấy
    await expectOk(client, insert, row({ sec: 30, source: "ai", at: "2026-10-16 12:00+00", by: otherUser })); // AI đã duyệt
    await expectReject(client, insert, row({ sec: 20, title: "Trùng giây" }), "23505", "uq_session_video_chapters_session_start");

    const { rows } = await client.query(
      "SELECT start_sec, approved_at IS NULL AS pending FROM lop_hoc.session_video_chapters WHERE cohort_session_id = $1 AND source = 'ai' ORDER BY start_sec",
      [sessionId],
    );
    assert.deepEqual(rows, [{ start_sec: 20, pending: true }, { start_sec: 30, pending: false }]);
  });
});

test("058: hnca_api_user (kết nối thật) SELECT/INSERT/UPDATE được mọi bảng mới; DELETE và TRUNCATE bị 42501", async () => {
  await withClient(API_USER_URL, async (client) => {
    const { rows: [who] } = await client.query("SELECT current_user AS u");
    assert.equal(who.u, "hnca_api_user");
    const { sessionId, enrollments, users } = await seed(client);
    const [enrA] = enrollments;

    const inserts = {
      zoom_registrants: ["INSERT INTO lop_hoc.zoom_registrants (cohort_session_id, enrollment_id) VALUES ($1, $2)", [sessionId, enrA], "UPDATE lop_hoc.zoom_registrants SET attempts = attempts + 1"],
      zoom_webhook_events: ["INSERT INTO lop_hoc.zoom_webhook_events (dedupe_key, event_type, payload) VALUES ($1, 'meeting.ended', '{}'::jsonb)", [`l3-058-${randomUUID()}`], "UPDATE lop_hoc.zoom_webhook_events SET process_attempts = process_attempts + 1"],
      zoom_participant_intervals: ["INSERT INTO lop_hoc.zoom_participant_intervals (cohort_session_id, meeting_uuid, participant_key, join_at, source) VALUES ($1, 'u1', 'p1', now(), 'webhook')", [sessionId], "UPDATE lop_hoc.zoom_participant_intervals SET leave_at = join_at"],
      zoom_recording_files: ["INSERT INTO lop_hoc.zoom_recording_files (cohort_session_id, meeting_uuid, zoom_file_id, file_type) VALUES ($1, 'u1', 'f1', 'MP4')", [sessionId], "UPDATE lop_hoc.zoom_recording_files SET attempts = attempts + 1"],
      video_watch_ranges: ["INSERT INTO lop_hoc.video_watch_ranges (enrollment_id, cohort_session_id) VALUES ($1, $2)", [enrA, sessionId], "UPDATE lop_hoc.video_watch_ranges SET watched = watched + int4multirange(int4range(0, 30))"],
      session_video_chapters: ["INSERT INTO lop_hoc.session_video_chapters (cohort_session_id, start_sec, title, source, created_by) VALUES ($1, 0, 'Mở đầu', 'staff', $2)", [sessionId, users[0]], "UPDATE lop_hoc.session_video_chapters SET title = 'Mở đầu 2'"],
    };
    assert.deepEqual(Object.keys(inserts).sort(), [...NEW_TABLES].sort());

    for (const [table, [insertSql, params, updateSql]] of Object.entries(inserts)) {
      await expectOk(client, insertSql, params);
      const { rows: selected } = await client.query(`SELECT 1 FROM lop_hoc.${table}`);
      assert.ok(selected.length >= 1, `${table}: SELECT không thấy dòng vừa ghi`);
      const updated = await client.query(updateSql);
      assert.ok(updated.rowCount >= 1, `${table}: UPDATE không chạm dòng nào`);
      await expectReject(client, `DELETE FROM lop_hoc.${table} WHERE false`, [], "42501");
      await expectReject(client, `TRUNCATE lop_hoc.${table}`, [], "42501");
    }
  });
});

test("058: chính migration cấp quyền cho hnca_api_user (không dựa baseline CI) và không cấp cho PUBLIC", async () => {
  await withSuperuser(async (client) => {
    const tables = NEW_TABLES.map((table) => `lop_hoc.${table}`);
    const sequences = NEW_TABLES.map((table) => `lop_hoc.${table}_id_seq`);
    const privileges = async () => {
      const { rows } = await client.query(
        `SELECT t AS tbl, p AS privilege, has_table_privilege('hnca_api_user', t, p) AS granted
           FROM unnest($1::text[]) t, unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p`,
        [tables],
      );
      const out = {};
      for (const row of rows) (out[row.tbl] ??= {})[row.privilege] = row.granted;
      return out;
    };
    const sequencePrivileges = async () => {
      const { rows } = await client.query(
        `SELECT s, has_sequence_privilege('hnca_api_user', s, 'USAGE') AS usage, has_sequence_privilege('hnca_api_user', s, 'SELECT') AS sel
           FROM unnest($1::text[]) s`,
        [sequences],
      );
      return rows;
    };

    // Gỡ sạch quyền (kể cả phần baseline CI đã cấp rộng), rồi chỉ áp lại migration.
    await client.query(`REVOKE ALL ON ${tables.join(", ")} FROM hnca_api_user`);
    await client.query(`REVOKE ALL ON SEQUENCE ${sequences.join(", ")} FROM hnca_api_user`);
    for (const granted of Object.values(await privileges())) {
      assert.ok(Object.values(granted).every((value) => value === false), "REVOKE chưa gỡ hết quyền");
    }

    await client.query(MIGRATION_BODY);

    for (const [table, granted] of Object.entries(await privileges())) {
      assert.deepEqual(granted, {
        SELECT: true, INSERT: true, UPDATE: true, DELETE: false, TRUNCATE: false, REFERENCES: false, TRIGGER: false,
      }, table);
    }
    for (const row of await sequencePrivileges()) {
      assert.equal(row.usage && row.sel, true, `${row.s}: thiếu USAGE/SELECT`);
    }
    const { rows: publicGrants } = await client.query(
      `SELECT c.relname FROM pg_class c, aclexplode(c.relacl) a
        WHERE c.oid = ANY($1::text[]::regclass[]) AND a.grantee = 0`,
      [tables],
    );
    assert.deepEqual(publicGrants, []);
  }, { lock: true });
});
