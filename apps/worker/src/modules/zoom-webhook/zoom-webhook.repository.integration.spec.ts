import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import "dotenv/config";
import { Pool, type PoolClient } from "pg";
import type { Logger } from "pino";
import { ZOOM_WEBHOOK_JOB, type ZoomWebhookJobConfig } from "../../config/constants.js";
import { processDueZoomEvents, purgeZoomEvents, startZoomWebhookCron } from "./zoom-webhook.cron.js";
import { closeLatestOpenInterval, countFailingEvents, insertWebhookInterval } from "./zoom-webhook.repository.js";

const connectionString = process.env.DATABASE_URL ?? "";
if (!/\/[^/?]*test[^/?]*(?:\?|$)/i.test(connectionString)) throw new Error("zoom-webhook integration requires DATABASE_URL for a test database");
const pool = new Pool({ connectionString });

/** Lô lớn để các event tồn từ lần chạy khác trên cùng DB không đẩy event của test ra khỏi lô. */
const config: ZoomWebhookJobConfig = { ...ZOOM_WEBHOOK_JOB, batchSize: 500, purgeBatchSize: 2 };
const silentLogger = { info: () => undefined, error: () => undefined, warn: () => undefined } as unknown as Logger;

const marker = `zw_${randomUUID().slice(0, 8)}`;
let seq = 0;
const nextId = (label: string): string => `${marker}-${label}-${++seq}`;

interface Fixture {
  courseId: string;
  versionId: string;
  cohortId: string;
  plainCohortId: string;
  userIds: string[];
  enrollmentA: string;
  enrollmentB: string;
  sessionId: string;
  meetingId: string;
  plainSessionId: string;
  plainMeetingId: string;
}

let fx: Fixture;
const videoIds: string[] = [];

before(async () => {
  const course = await pool.query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Zoom webhook') RETURNING id", [`${marker}-course`]);
  const version = await pool.query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $2) RETURNING id", [course.rows[0]!.id, `${marker}-v1`]);
  const lesson = await pool.query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 1, 'Buổi 1') RETURNING id", [version.rows[0]!.id]);
  const lesson2 = await pool.query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 2, 'Buổi 2') RETURNING id", [version.rows[0]!.id]);
  const cohort = await pool.query<{ id: string }>("INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, zoom_auto) VALUES ($1, $2, $3, 'ZW', '2035-10-01', TRUE) RETURNING id", [course.rows[0]!.id, version.rows[0]!.id, `${marker}-C`]);
  const plainCohort = await pool.query<{ id: string }>("INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, 'ZW plain', '2035-10-01') RETURNING id", [course.rows[0]!.id, version.rows[0]!.id, `${marker}-P`]);
  const meetingId = `9${Math.floor(Math.random() * 1e9)}`;
  const plainMeetingId = `8${Math.floor(Math.random() * 1e9)}`;
  const session = await pool.query<{ id: string }>("INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid, meeting_id) VALUES ($1, $2, '2035-10-08T12:00:00Z', 120, $3, $4) RETURNING id", [cohort.rows[0]!.id, lesson.rows[0]!.id, `${marker}-s1@test.invalid`, meetingId]);
  const plainSession = await pool.query<{ id: string }>("INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid, meeting_id) VALUES ($1, $2, '2035-10-08T12:00:00Z', 120, $3, $4) RETURNING id", [plainCohort.rows[0]!.id, lesson2.rows[0]!.id, `${marker}-s2@test.invalid`, plainMeetingId]);
  const userA = await pool.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Nguyễn Thị Lan') RETURNING id", [`${marker}.a@example.invalid`]);
  const userB = await pool.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Trần Văn Minh') RETURNING id", [`${marker}.b@example.invalid`]);
  const enrollmentA = await pool.query<{ id: string }>("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, 'active', now()) RETURNING id", [userA.rows[0]!.id, cohort.rows[0]!.id]);
  const enrollmentB = await pool.query<{ id: string }>("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, 'active', now()) RETURNING id", [userB.rows[0]!.id, cohort.rows[0]!.id]);
  await pool.query("INSERT INTO lop_hoc.zoom_registrants (cohort_session_id, enrollment_id, registrant_id, join_url, status) VALUES ($1, $2, $3, 'https://zoom.invalid/j/masked', 'created')", [session.rows[0]!.id, enrollmentA.rows[0]!.id, `${marker}-reg-a`]);
  fx = {
    courseId: course.rows[0]!.id,
    versionId: version.rows[0]!.id,
    cohortId: cohort.rows[0]!.id,
    plainCohortId: plainCohort.rows[0]!.id,
    userIds: [userA.rows[0]!.id, userB.rows[0]!.id],
    enrollmentA: enrollmentA.rows[0]!.id,
    enrollmentB: enrollmentB.rows[0]!.id,
    sessionId: session.rows[0]!.id,
    meetingId,
    plainSessionId: plainSession.rows[0]!.id,
    plainMeetingId,
  };
});

after(async () => {
  const sessions = [fx.sessionId, fx.plainSessionId];
  await pool.query("DELETE FROM lop_hoc.zoom_webhook_events WHERE payload::text LIKE $1", [`%${marker}%`]);
  await pool.query("DELETE FROM lop_hoc.zoom_participant_intervals WHERE cohort_session_id = ANY($1::bigint[])", [sessions]);
  await pool.query("DELETE FROM lop_hoc.zoom_recording_files WHERE cohort_session_id = ANY($1::bigint[])", [sessions]);
  await pool.query("DELETE FROM lop_hoc.zoom_recording_rieng WHERE cohort_session_id = ANY($1::bigint[])", [sessions]);
  await pool.query("DELETE FROM lop_hoc.bai_viet_video WHERE bai_viet_id = ANY($1::bigint[])", [videoIds]);
  await pool.query("DELETE FROM lop_hoc.bai_viet WHERE id = ANY($1::bigint[])", [videoIds]);
  await pool.query("DELETE FROM lop_hoc.zoom_registrants WHERE cohort_session_id = ANY($1::bigint[])", [sessions]);
  await pool.query("DELETE FROM lop_hoc.cohort_sessions WHERE id = ANY($1::bigint[])", [sessions]);
  await pool.query("DELETE FROM lop_hoc.enrollments WHERE cohort_id = ANY($1::bigint[])", [[fx.cohortId, fx.plainCohortId]]);
  await pool.query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])", [fx.userIds]);
  await pool.query("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [[fx.cohortId, fx.plainCohortId]]);
  await pool.query("DELETE FROM lop_hoc.lessons WHERE curriculum_version_id = $1", [fx.versionId]);
  await pool.query("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [fx.versionId]);
  await pool.query("DELETE FROM lop_hoc.courses WHERE id = $1", [fx.courseId]);
  await pool.end();
});

/** Chạy `fn` trên một connection mang đúng quyền production của worker. */
async function asWorker<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("SET ROLE hnca_worker_user");
    return await fn(client);
  } finally {
    await client.query("RESET ROLE").catch(() => undefined);
    client.release();
  }
}

interface EventOptions {
  receivedAt?: string;
  eventTs?: number;
}

async function insertEvent(eventType: string, object: Record<string, unknown>, options: EventOptions = {}): Promise<string> {
  const eventTs = options.eventTs ?? 1_790_000_000_000 + ++seq;
  const payload = { event: eventType, event_ts: eventTs, payload: { account_id: `${marker}-acct`, object } };
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO lop_hoc.zoom_webhook_events (dedupe_key, event_type, event_ts, payload, received_at)
     VALUES ($1, $2, to_timestamp($3::double precision / 1000), $4::jsonb, COALESCE($5::timestamptz, now())) RETURNING id::text AS id`,
    [nextId(eventType), eventType, eventTs, JSON.stringify(payload), options.receivedAt ?? null],
  );
  return rows[0]!.id;
}

interface EventState {
  processed: boolean;
  attempts: number;
  errorCode: string | null;
  nextAttemptAt: Date | null;
}

async function eventState(id: string): Promise<EventState> {
  const { rows } = await pool.query<{ processed_at: Date | null; process_attempts: number; last_error_code: string | null; next_attempt_at: Date | null }>(
    "SELECT processed_at, process_attempts, last_error_code, next_attempt_at FROM lop_hoc.zoom_webhook_events WHERE id = $1::bigint",
    [id],
  );
  const row = rows[0]!;
  return { processed: row.processed_at !== null, attempts: row.process_attempts, errorCode: row.last_error_code, nextAttemptAt: row.next_attempt_at };
}

const run = () => asWorker((client) => processDueZoomEvents(client, config, silentLogger));

async function sessionRow(id: string) {
  const { rows } = await pool.query<{
    meeting_uuid: string | null;
    actual_started_at: Date | null;
    actual_ended_at: Date | null;
    attendance_status: string | null;
  }>("SELECT meeting_uuid, actual_started_at, actual_ended_at, attendance_status FROM lop_hoc.cohort_sessions WHERE id = $1::bigint", [id]);
  return rows[0]!;
}

async function intervals(meetingUuid: string) {
  const { rows } = await pool.query<{
    enrollment_id: string | null;
    registrant_id: string | null;
    participant_key: string;
    display_name: string | null;
    join_at: Date;
    leave_at: Date | null;
    source: string;
  }>(
    `SELECT enrollment_id::text AS enrollment_id, registrant_id, participant_key, display_name, join_at, leave_at, source
       FROM lop_hoc.zoom_participant_intervals WHERE meeting_uuid = $1 ORDER BY join_at, id`,
    [meetingUuid],
  );
  return rows;
}

test("meeting.started ghi uuid và giờ bắt đầu thực; lần sau không ghi đè", async () => {
  const uuid = nextId("uuid");
  const first = await insertEvent("meeting.started", { id: fx.meetingId, uuid, start_time: "2035-10-08T12:03:00Z" });
  const second = await insertEvent("meeting.started", { id: fx.meetingId, uuid: nextId("uuid-2"), start_time: "2035-10-08T12:30:00Z" });

  await run();

  assert.equal((await eventState(first)).processed, true);
  assert.equal((await eventState(second)).processed, true);
  const session = await sessionRow(fx.sessionId);
  assert.equal(session.meeting_uuid, uuid);
  assert.equal(session.actual_started_at?.toISOString(), "2035-10-08T12:03:00.000Z");
});

test("meeting.ended ghi giờ kết thúc thực và đặt attendance_status = pending nếu đang NULL", async () => {
  const uuid = nextId("uuid");
  await insertEvent("meeting.ended", { id: fx.meetingId, uuid, end_time: "2035-10-08T14:01:00Z" });

  await run();

  const session = await sessionRow(fx.sessionId);
  assert.equal(session.actual_ended_at?.toISOString(), "2035-10-08T14:01:00.000Z");
  assert.equal(session.attendance_status, "pending");
});

test("meeting.ended không đổi attendance_status đã có", async () => {
  await pool.query("UPDATE lop_hoc.cohort_sessions SET attendance_status = 'provisional' WHERE id = $1::bigint", [fx.sessionId]);
  await insertEvent("meeting.ended", { id: fx.meetingId, uuid: nextId("uuid"), end_time: "2035-10-08T14:05:00Z" });

  await run();

  const session = await sessionRow(fx.sessionId);
  assert.equal(session.attendance_status, "provisional");
  assert.equal(session.actual_ended_at?.toISOString(), "2035-10-08T14:05:00.000Z");
  await pool.query("UPDATE lop_hoc.cohort_sessions SET attendance_status = NULL, actual_ended_at = NULL WHERE id = $1::bigint", [fx.sessionId]);
});

test("participant_joined: registrant khớp ⇒ enrollment; thiếu registrant, registrant lạ, trùng tên ⇒ unmatched", async () => {
  const uuid = nextId("meet");
  const joined = (participant: Record<string, unknown>) =>
    insertEvent("meeting.participant_joined", { id: fx.meetingId, uuid, participant: { join_time: "2035-10-08T12:05:00Z", ...participant } });
  await joined({ participant_uuid: "p-matched", registrant_id: `${marker}-reg-a`, user_name: "Học viên A" });
  await joined({ participant_uuid: "p-no-registrant", user_name: "Trần Văn Minh" }); // đúng họ tên học viên B, không registrant
  await joined({ participant_uuid: "p-unknown-registrant", registrant_id: `${marker}-reg-lạ`, user_name: "Nguyễn Thị Lan" }); // đúng họ tên học viên A
  await joined({ user_id: "uid-only", user_name: "Chỉ có user_id" });

  await run();

  const rows = await intervals(uuid);
  const byKey = new Map(rows.map((row) => [row.participant_key, row]));
  assert.equal(rows.length, 4);
  assert.equal(byKey.get("p-matched")?.enrollment_id, fx.enrollmentA);
  assert.equal(byKey.get("p-matched")?.registrant_id, `${marker}-reg-a`);
  assert.equal(byKey.get("p-no-registrant")?.enrollment_id, null);
  assert.equal(byKey.get("p-no-registrant")?.display_name, "Trần Văn Minh");
  assert.equal(byKey.get("p-unknown-registrant")?.enrollment_id, null);
  assert.equal(byKey.get("uid-only")?.enrollment_id, null);
  assert.ok(rows.every((row) => row.source === "webhook" && row.leave_at === null));
});

test("participant_joined: registrant của buổi khác không khớp ghi danh của buổi này", async () => {
  const uuid = nextId("meet");
  await pool.query(
    "INSERT INTO lop_hoc.zoom_registrants (cohort_session_id, enrollment_id, registrant_id, join_url, status) VALUES ($1, $2, $3, 'https://zoom.invalid/j/masked', 'created')",
    [fx.plainSessionId, fx.enrollmentB, `${marker}-reg-other-session`],
  );
  await insertEvent("meeting.participant_joined", {
    id: fx.meetingId,
    uuid,
    participant: { participant_uuid: "p-cross", registrant_id: `${marker}-reg-other-session`, join_time: "2035-10-08T12:06:00Z" },
  });

  await run();

  assert.equal((await intervals(uuid))[0]?.enrollment_id, null);
});

test("participant_joined xử lý hai lần (hai event cùng nội dung) ⇒ một khoảng", async () => {
  const uuid = nextId("meet");
  const participant = { participant_uuid: "p-dup", join_time: "2035-10-08T12:07:00Z" };
  const first = await insertEvent("meeting.participant_joined", { id: fx.meetingId, uuid, participant });
  const second = await insertEvent("meeting.participant_joined", { id: fx.meetingId, uuid, participant });

  await run();

  assert.equal((await intervals(uuid)).length, 1);
  for (const id of [first, second]) {
    const state = await eventState(id);
    assert.deepEqual([state.processed, state.attempts, state.errorCode], [true, 0, null], "cả hai event phải xử lý xong, event thứ hai không được lỗi vì trùng khoá");
  }
});

test("participant_left đóng khoảng mở gần nhất; vào lại rồi ra lại đóng khoảng thứ hai; ra thừa ⇒ bỏ qua", async () => {
  const uuid = nextId("meet");
  const at = (time: string) => `2035-10-08T${time}Z`;
  await insertEvent("meeting.participant_joined", { id: fx.meetingId, uuid, participant: { participant_uuid: "p-flap", join_time: at("12:10:00") } }, { receivedAt: "2035-01-01T00:00:01Z" });
  await insertEvent("meeting.participant_left", { id: fx.meetingId, uuid, participant: { participant_uuid: "p-flap", leave_time: at("12:20:00") } }, { receivedAt: "2035-01-01T00:00:02Z" });
  await insertEvent("meeting.participant_joined", { id: fx.meetingId, uuid, participant: { participant_uuid: "p-flap", join_time: at("12:25:00") } }, { receivedAt: "2035-01-01T00:00:03Z" });
  await insertEvent("meeting.participant_left", { id: fx.meetingId, uuid, participant: { participant_uuid: "p-flap", leave_time: at("12:40:00") } }, { receivedAt: "2035-01-01T00:00:04Z" });
  const stray = await insertEvent("meeting.participant_left", { id: fx.meetingId, uuid, participant: { participant_uuid: "p-flap", leave_time: at("12:50:00") } }, { receivedAt: "2035-01-01T00:00:05Z" });

  await run();

  const rows = await intervals(uuid);
  assert.deepEqual(
    rows.map((row) => [row.join_at.toISOString(), row.leave_at?.toISOString()]),
    [
      ["2035-10-08T12:10:00.000Z", "2035-10-08T12:20:00.000Z"],
      ["2035-10-08T12:25:00.000Z", "2035-10-08T12:40:00.000Z"],
    ],
  );
  const state = await eventState(stray);
  assert.equal(state.processed, true);
  assert.equal(state.errorCode, null);
});

test("recording.completed: chỉ MP4, M4A, TRANSCRIPT và CC, một dòng pending mỗi file; gửi lại hai lần không nhân dòng", async () => {
  const uuid = nextId("rec");
  const object = {
    id: fx.meetingId,
    uuid,
    recording_files: [
      { id: "file-mp4", file_type: "MP4", recording_type: "shared_screen_with_speaker_view", download_url: "https://zoom.invalid/rec/download/SECRET-TOKEN" },
      { id: "file-vtt", file_type: "TRANSCRIPT", file_extension: "VTT", download_url: "https://zoom.invalid/rec/download/SECRET-TOKEN-2" },
      { id: "file-m4a", file_type: "M4A", recording_type: "audio_only" },
      { id: "file-cc", file_type: "CC", recording_type: "closed_caption", download_url: "https://zoom.invalid/rec/download/SECRET-TOKEN-3" },
      { id: "file-chat", file_type: "CHAT" },
    ],
  };
  const first = await insertEvent("recording.completed", object);
  const second = await insertEvent("recording.completed", object);

  await run();

  for (const id of [first, second]) {
    const state = await eventState(id);
    assert.deepEqual([state.processed, state.attempts, state.errorCode], [true, 0, null], "cả hai event phải xử lý xong, event thứ hai không được lỗi vì trùng khoá");
  }

  const { rows } = await pool.query<{ zoom_file_id: string; file_type: string; status: string; r2_key: string | null; cohort_session_id: string }>(
    "SELECT zoom_file_id, file_type, status, r2_key, cohort_session_id::text FROM lop_hoc.zoom_recording_files WHERE meeting_uuid = $1 ORDER BY zoom_file_id",
    [uuid],
  );
  assert.deepEqual(
    rows.map((row) => [row.zoom_file_id, row.file_type, row.status, row.r2_key, row.cohort_session_id]),
    [
      ["file-cc", "CC", "pending", null, fx.sessionId],
      ["file-m4a", "M4A", "pending", null, fx.sessionId],
      ["file-mp4", "MP4", "pending", null, fx.sessionId],
      ["file-vtt", "TRANSCRIPT", "pending", null, fx.sessionId],
    ],
  );
  const stored = await pool.query<{ n: string }>("SELECT count(*)::text AS n FROM lop_hoc.zoom_recording_files WHERE meeting_uuid = $1 AND to_jsonb(zoom_recording_files)::text ILIKE '%SECRET-TOKEN%'", [uuid]);
  assert.equal(stored.rows[0]!.n, "0");
});

test("recording.completed: TIMELINE, CHAT, SUMMARY và participant_audio_files vào bảng riêng; bảng chung không có dòng nào của chúng; gửi lại không nhân dòng", async () => {
  const uuid = nextId("riengrec");
  const object = {
    id: fx.meetingId,
    uuid,
    recording_files: [
      { id: "r-mp4", file_type: "MP4", recording_type: "shared_screen_with_speaker_view" },
      { id: "r-active", file_type: "MP4", recording_type: "active_speaker" },
      { id: "r-shared", file_type: "MP4", recording_type: "shared_screen" },
      { id: "r-m4a", file_type: "M4A", recording_type: "audio_only" },
      { id: "r-timeline", file_type: "TIMELINE", recording_type: "timeline", file_extension: "JSON", file_size: 321, recording_start: "2035-10-08T12:00:00Z", recording_end: "2035-10-08T13:00:00Z" },
      { id: "r-chat", file_type: "CHAT", recording_type: "chat_file", file_extension: "TXT" },
      { id: "r-sum", file_type: "SUMMARY", recording_type: "summary", file_extension: "JSON" },
      { id: "r-next", file_type: "SUMMARY", recording_type: "summary_next_steps", file_extension: "JSON" },
      { id: "r-csv", file_type: "CSV" },
    ],
    participant_audio_files: [
      { id: "pa-1", file_type: "M4A", file_name: "  Audio only - Giảng viên Lan  ", file_extension: "M4A", file_size: 1000, recording_start: "2035-10-08T12:01:00Z", recording_end: "2035-10-08T12:59:00Z", download_url: "https://zoom.invalid/rec/download/SECRET-PA" },
      { id: "pa-2", file_type: "M4A", file_name: "Audio only (Shared Content) - Học viên Minh" },
      { id: "pa-3", file_type: "M4A" },
    ],
  };
  const first = await insertEvent("recording.completed", object);
  const second = await insertEvent("recording.completed", object);

  await run();

  for (const id of [first, second]) {
    const state = await eventState(id);
    assert.deepEqual([state.processed, state.attempts, state.errorCode], [true, 0, null]);
  }
  const common = await pool.query<{ zoom_file_id: string; file_type: string }>(
    "SELECT zoom_file_id, file_type FROM lop_hoc.zoom_recording_files WHERE meeting_uuid = $1 ORDER BY zoom_file_id",
    [uuid],
  );
  assert.deepEqual(
    common.rows.map((row) => [row.zoom_file_id, row.file_type]),
    [["r-active", "MP4"], ["r-m4a", "M4A"], ["r-mp4", "MP4"], ["r-shared", "MP4"]],
    "bảng chung chỉ có MP4/M4A: không timeline, chat, tóm tắt, tiếng riêng",
  );
  const rieng = await pool.query<{
    zoom_file_id: string; loai: string; recording_type: string | null; ten_hien_thi: string | null; file_extension: string | null;
    file_size: string | null; status: string; r2_key: string | null; recording_start: Date | null; recording_end: Date | null;
  }>(
    `SELECT zoom_file_id, loai, recording_type, ten_hien_thi, file_extension, file_size::text, status, r2_key, recording_start, recording_end
       FROM lop_hoc.zoom_recording_rieng WHERE meeting_uuid = $1 ORDER BY zoom_file_id`,
    [uuid],
  );
  assert.deepEqual(
    rieng.rows.map((row) => [row.zoom_file_id, row.loai, row.recording_type, row.ten_hien_thi, row.file_extension, row.file_size, row.status, row.r2_key]),
    [
      ["pa-1", "tieng_rieng", null, "Giảng viên Lan", "m4a", "1000", "pending", null],
      ["pa-2", "tieng_rieng", null, "Học viên Minh", null, null, "pending", null],
      ["pa-3", "tieng_rieng", null, null, null, null, "pending", null],
      ["r-chat", "chat", "chat_file", null, "txt", null, "pending", null],
      ["r-next", "summary_buoc_tiep", "summary_next_steps", null, "json", null, "pending", null],
      ["r-sum", "summary", "summary", null, "json", null, "pending", null],
      ["r-timeline", "timeline", "timeline", null, "json", "321", "pending", null],
    ],
  );
  assert.equal(rieng.rows.find((row) => row.zoom_file_id === "r-timeline")!.recording_start?.toISOString(), "2035-10-08T12:00:00.000Z");
  assert.equal(rieng.rows.find((row) => row.zoom_file_id === "pa-1")!.recording_end?.toISOString(), "2035-10-08T12:59:00.000Z");
  const leaked = await pool.query<{ n: string }>(
    "SELECT count(*)::text AS n FROM lop_hoc.zoom_recording_rieng WHERE meeting_uuid = $1 AND to_jsonb(zoom_recording_rieng)::text ILIKE '%SECRET-PA%'",
    [uuid],
  );
  assert.equal(leaked.rows[0]!.n, "0", "URL tải không được lưu");
});

test("recording.completed: participant_audio_files sai kiểu hoặc có mục hỏng không làm hỏng việc xếp hàng MP4; chỉ có tiếng riêng vẫn là applied", async () => {
  const uuid = nextId("riengbad");
  const bad = await insertEvent("recording.completed", {
    id: fx.meetingId,
    uuid,
    recording_files: [{ id: "b-mp4", file_type: "MP4" }],
    participant_audio_files: "không phải mảng",
  });
  const mixed = await insertEvent("recording.completed", {
    id: fx.meetingId,
    uuid: `${uuid}-2`,
    recording_files: [{ id: "m-mp4", file_type: "MP4" }],
    participant_audio_files: [null, 42, { file_name: "thiếu id" }, { id: "ok-1", file_type: "M4A", file_name: "A".repeat(500), file_size: -5, file_extension: "../x" }],
  });
  const audioOnly = await insertEvent("recording.completed", { id: fx.meetingId, uuid: `${uuid}-3`, participant_audio_files: [{ id: "only-1", file_type: "M4A" }] });

  await run();

  for (const id of [bad, mixed, audioOnly]) {
    const state = await eventState(id);
    assert.deepEqual([state.processed, state.attempts, state.errorCode], [true, 0, null]);
  }
  const mp4 = await pool.query<{ n: string }>("SELECT count(*)::text AS n FROM lop_hoc.zoom_recording_files WHERE meeting_uuid = ANY($1::text[])", [[uuid, `${uuid}-2`]]);
  assert.equal(mp4.rows[0]!.n, "2");
  const rieng = await pool.query<{ zoom_file_id: string; ten_hien_thi: string | null; file_size: string | null; file_extension: string | null }>(
    "SELECT zoom_file_id, ten_hien_thi, file_size::text, file_extension FROM lop_hoc.zoom_recording_rieng WHERE meeting_uuid = ANY($1::text[]) ORDER BY zoom_file_id",
    [[uuid, `${uuid}-2`, `${uuid}-3`]],
  );
  assert.deepEqual(
    rieng.rows.map((row) => [row.zoom_file_id, row.ten_hien_thi?.length ?? null, row.file_size, row.file_extension]),
    [["ok-1", 200, null, null], ["only-1", null, null, null]],
    "tên hiển thị cắt còn 200 ký tự; kích thước âm và đuôi lạ bị bỏ",
  );
});

test("recording.completed / transcript_completed của lượt họp đã gắn bài video ⇒ xử lý xong, KHÔNG tạo dòng buổi học nào (kể cả file mới); lượt họp khác cùng meeting_id vẫn tạo", async () => {
  const videoUuid = nextId("recvid");
  const bai = await pool.query<{ id: string }>(
    "INSERT INTO lop_hoc.bai_viet (slug, tac_gia_id, tieu_de, noi_dung_md, loai) VALUES ($1, $2, 'Video đã nhập', '', 'video') RETURNING id::text",
    [`${marker.replace(/_/g, "-")}-video-${++seq}`, fx.userIds[0]],
  );
  videoIds.push(bai.rows[0]!.id);
  await pool.query("INSERT INTO lop_hoc.bai_viet_video (bai_viet_id, nguon, meeting_uuid, ngay_ghi, xu_ly) VALUES ($1, 'zoom', $2, now(), 'cho_chep')", [bai.rows[0]!.id, videoUuid]);
  const otherUuid = nextId("recother");
  const video = await insertEvent("recording.completed", { id: fx.meetingId, uuid: videoUuid, recording_files: [{ id: "v-mp4", file_type: "MP4" }, { id: "v-m4a", file_type: "M4A" }] });
  const late = await insertEvent("recording.transcript_completed", { id: fx.meetingId, uuid: videoUuid, recording_files: [{ id: "v-vtt", file_type: "TRANSCRIPT" }] });
  const other = await insertEvent("recording.completed", { id: fx.meetingId, uuid: otherUuid, recording_files: [{ id: "o-mp4", file_type: "MP4" }] });

  const result = await run();

  for (const id of [video, late, other]) assert.deepEqual([(await eventState(id)).processed, (await eventState(id)).attempts], [true, 0]);
  assert.equal(result.outcomes.video_meeting, 2);
  const rows = await pool.query<{ meeting_uuid: string; cohort_session_id: string | null }>(
    "SELECT meeting_uuid, cohort_session_id::text FROM lop_hoc.zoom_recording_files WHERE meeting_uuid = ANY($1::text[]) ORDER BY meeting_uuid, zoom_file_id",
    [[videoUuid, otherUuid]],
  );
  assert.deepEqual(rows.rows.map((r) => [r.meeting_uuid === videoUuid ? "video" : "khac", r.cohort_session_id]), [["khac", fx.sessionId]]);
});

test("recording.transcript_completed: tạo dòng TRANSCRIPT pending sau recording.completed; gửi lại hoặc trùng file đã có không nhân dòng", async () => {
  const uuid = nextId("rec-late");
  await insertEvent("recording.completed", {
    id: fx.meetingId,
    uuid,
    recording_files: [
      { id: "late-m4a", file_type: "M4A" },
      { id: "late-cc", file_type: "CC" },
    ],
  });
  const transcript = {
    id: fx.meetingId,
    uuid,
    recording_files: [
      { id: "late-vtt", file_type: "TRANSCRIPT", recording_type: "audio_transcript", download_url: "https://zoom.invalid/rec/download/SECRET-TOKEN-4" },
      { id: "late-chat", file_type: "CHAT" },
    ],
  };
  const first = await insertEvent("recording.transcript_completed", transcript);
  const resent = await insertEvent("recording.transcript_completed", transcript);

  await run();

  for (const id of [first, resent]) {
    const state = await eventState(id);
    assert.deepEqual([state.processed, state.attempts, state.errorCode], [true, 0, null]);
  }
  const { rows } = await pool.query<{ zoom_file_id: string; file_type: string; status: string; cohort_session_id: string }>(
    "SELECT zoom_file_id, file_type, status, cohort_session_id::text FROM lop_hoc.zoom_recording_files WHERE meeting_uuid = $1 ORDER BY zoom_file_id",
    [uuid],
  );
  assert.deepEqual(
    rows.map((row) => [row.zoom_file_id, row.file_type, row.status, row.cohort_session_id]),
    [
      ["late-cc", "CC", "pending", fx.sessionId],
      ["late-m4a", "M4A", "pending", fx.sessionId],
      ["late-vtt", "TRANSCRIPT", "pending", fx.sessionId],
    ],
  );
  const stored = await pool.query<{ n: string }>("SELECT count(*)::text AS n FROM lop_hoc.zoom_recording_files WHERE meeting_uuid = $1 AND to_jsonb(zoom_recording_files)::text ILIKE '%SECRET-TOKEN%'", [uuid]);
  assert.equal(stored.rows[0]!.n, "0");
});

test("recording.transcript_completed không có file cần chép (chỉ CHAT) ⇒ xử lý xong, không ghi dòng nào", async () => {
  const uuid = nextId("rec-chat");
  const id = await insertEvent("recording.transcript_completed", { id: fx.meetingId, uuid, recording_files: [{ id: "only-chat", file_type: "CHAT" }] });

  await run();

  const state = await eventState(id);
  assert.deepEqual([state.processed, state.errorCode], [true, null]);
  const { rows } = await pool.query("SELECT 1 FROM lop_hoc.zoom_recording_files WHERE meeting_uuid = $1", [uuid]);
  assert.equal(rows.length, 0);
});

test("event không thuộc buổi nào, hoặc thuộc lớp chưa bật zoom_auto ⇒ xử lý xong, không ghi gì", async () => {
  const unknown = await insertEvent("meeting.started", { id: "000000", uuid: nextId("uuid"), start_time: "2035-10-08T12:00:00Z" });
  const plain = await insertEvent("meeting.started", { id: fx.plainMeetingId, uuid: nextId("uuid"), start_time: "2035-10-08T12:00:00Z" });
  const plainJoin = await insertEvent("meeting.participant_joined", { id: fx.plainMeetingId, uuid: nextId("uuid"), participant: { participant_uuid: "p-plain", join_time: "2035-10-08T12:00:00Z" } });

  await run();

  for (const id of [unknown, plain, plainJoin]) {
    const state = await eventState(id);
    assert.equal(state.processed, true);
    assert.equal(state.errorCode, null);
  }
  const plainSession = await sessionRow(fx.plainSessionId);
  assert.equal(plainSession.meeting_uuid, null);
  assert.equal(plainSession.actual_started_at, null);
  const { rows } = await pool.query("SELECT 1 FROM lop_hoc.zoom_participant_intervals WHERE cohort_session_id = $1::bigint", [fx.plainSessionId]);
  assert.equal(rows.length, 0);
});

test("meeting_id trùng ở nhiều buổi của lớp zoom_auto ⇒ không đoán, xử lý xong không ghi gì", async () => {
  const lesson = await pool.query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 3, 'Buổi 3') RETURNING id", [fx.versionId]);
  const twin = await pool.query<{ id: string }>("INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid, meeting_id) VALUES ($1, $2, '2035-10-15T12:00:00Z', 120, $3, $4) RETURNING id", [fx.cohortId, lesson.rows[0]!.id, `${marker}-twin@test.invalid`, fx.meetingId]);
  const uuid = nextId("meet");
  const id = await insertEvent("meeting.participant_joined", { id: fx.meetingId, uuid, participant: { participant_uuid: "p-ambiguous", join_time: "2035-10-08T12:00:00Z" } });
  try {
    await run();
    assert.equal((await eventState(id)).processed, true);
    assert.equal((await intervals(uuid)).length, 0);
  } finally {
    await pool.query("DELETE FROM lop_hoc.cohort_sessions WHERE id = $1::bigint", [twin.rows[0]!.id]);
    await pool.query("DELETE FROM lop_hoc.lessons WHERE id = $1::bigint", [lesson.rows[0]!.id]);
  }
});

test("event loại khác (participant_jbh_waiting) ⇒ xử lý xong, không lỗi", async () => {
  const id = await insertEvent("meeting.participant_jbh_waiting", { id: fx.meetingId, uuid: nextId("uuid"), participant: { participant_uuid: "p-jbh" } });

  await run();

  const state = await eventState(id);
  assert.deepEqual([state.processed, state.errorCode, state.attempts], [true, null, 0]);
});

test("payload sai cấu trúc ⇒ lỗi cuối: xử lý xong kèm mã bad_payload, không thử lại", async () => {
  const noParticipant = await insertEvent("meeting.participant_joined", { id: fx.meetingId, uuid: nextId("uuid") });
  const badTime = await insertEvent("meeting.participant_joined", { id: fx.meetingId, uuid: nextId("uuid"), participant: { participant_uuid: "p-bad", join_time: "hôm qua" } });

  await run();

  for (const id of [noParticipant, badTime]) {
    const state = await eventState(id);
    assert.deepEqual([state.processed, state.errorCode, state.attempts], [true, "bad_payload", 0]);
  }
});

test("meeting.started thiếu / rỗng / sai uuid hoặc start_time ⇒ buổi không đổi, event chưa xử lý, mã invalid_payload, lần thử kế tiếp ở trần backoff", async () => {
  const startTime = "2035-10-08T12:03:00Z";
  const incomplete = [
    await insertEvent("meeting.started", { id: fx.meetingId, start_time: startTime }), // thiếu uuid
    await insertEvent("meeting.started", { id: fx.meetingId, uuid: "", start_time: startTime }), // uuid rỗng
    await insertEvent("meeting.started", { id: fx.meetingId, uuid: nextId("uuid") }), // thiếu start_time
    await insertEvent("meeting.started", { id: fx.meetingId, uuid: nextId("uuid"), start_time: "" }), // start_time rỗng
    await insertEvent("meeting.started", { id: fx.meetingId, uuid: nextId("uuid"), start_time: "hôm qua" }), // không parse được
  ];
  const before = await sessionRow(fx.sessionId);
  const startedAt = Date.now();

  const result = await run();

  assert.equal(result.failed, incomplete.length);
  assert.equal(result.outcomes.invalid_payload, incomplete.length);
  assert.deepEqual(await sessionRow(fx.sessionId), before, "buổi không bị ghi (kể cả khi event_ts có sẵn)");
  for (const id of incomplete) {
    const state = await eventState(id);
    assert.deepEqual([state.processed, state.attempts, state.errorCode], [false, 1, "invalid_payload"]);
    assert.ok(state.nextAttemptAt, "phải có next_attempt_at");
    assert.ok(state.nextAttemptAt.getTime() >= startedAt + config.retry.maxMs - 1000, "next_attempt_at ở trần backoff");
  }
  await pool.query("DELETE FROM lop_hoc.zoom_webhook_events WHERE id = ANY($1::bigint[])", [incomplete]);
});

test("meeting.ended thiếu / rỗng / sai end_time ⇒ không dùng event_ts thay thế: buổi không đổi, event chưa xử lý, mã invalid_payload", async () => {
  const incomplete = [
    await insertEvent("meeting.ended", { id: fx.meetingId, uuid: nextId("uuid") }),
    await insertEvent("meeting.ended", { id: fx.meetingId, uuid: nextId("uuid"), end_time: "" }),
    await insertEvent("meeting.ended", { id: fx.meetingId, uuid: nextId("uuid"), end_time: "hôm qua" }),
  ];
  const before = await sessionRow(fx.sessionId);

  const result = await run();

  assert.equal(result.outcomes.invalid_payload, incomplete.length);
  assert.deepEqual(await sessionRow(fx.sessionId), before);
  for (const id of incomplete) {
    const state = await eventState(id);
    assert.deepEqual([state.processed, state.attempts, state.errorCode], [false, 1, "invalid_payload"]);
  }
  await pool.query("DELETE FROM lop_hoc.zoom_webhook_events WHERE id = ANY($1::bigint[])", [incomplete]);
});

test("lỗi DB ⇒ ROLLBACK, tăng process_attempts, ghi mã lỗi và next_attempt_at; chưa tới hạn thì không thử lại, hết số lần thì dừng và đếm là stuck", async () => {
  // Giờ kết thúc sớm hơn giờ bắt đầu thực vi phạm chk_cohort_sessions_actual_window (SQLSTATE 23514).
  await pool.query("UPDATE lop_hoc.cohort_sessions SET actual_started_at = '2035-10-08T12:03:00Z', actual_ended_at = NULL WHERE id = $1::bigint", [fx.sessionId]);
  const id = await insertEvent("meeting.ended", { id: fx.meetingId, uuid: nextId("uuid"), end_time: "2035-10-08T11:00:00Z" });
  const before = Date.now();

  const first = await run();

  assert.equal(first.failed, 1);
  const afterFirst = await eventState(id);
  assert.deepEqual([afterFirst.processed, afterFirst.attempts, afterFirst.errorCode], [false, 1, "pg_23514"]);
  assert.ok(afterFirst.nextAttemptAt && afterFirst.nextAttemptAt.getTime() > before, "next_attempt_at phải nằm trong tương lai");
  assert.equal((await sessionRow(fx.sessionId)).attendance_status, null, "ROLLBACK: buổi không bị đổi");

  const second = await run();
  assert.equal(second.processed + second.failed, 0, "chưa tới hạn thử lại thì không đụng");
  assert.equal((await eventState(id)).attempts, 1);

  await pool.query("UPDATE lop_hoc.zoom_webhook_events SET next_attempt_at = now() - interval '1 second' WHERE id = $1::bigint", [id]);
  const third = await run();
  assert.equal(third.failed, 1);
  assert.equal((await eventState(id)).attempts, 2);

  await pool.query("UPDATE lop_hoc.zoom_webhook_events SET process_attempts = $2::int, next_attempt_at = NULL WHERE id = $1::bigint", [id, config.retry.maxAttempts]);
  const exhausted = await run();
  assert.equal(exhausted.processed + exhausted.failed, 0, "hết số lần thử thì dừng");
  const health = await asWorker((client) => countFailingEvents(client, config.retry.maxAttempts));
  assert.ok(health.stuck >= 1 && health.failing >= 1);

  await pool.query("DELETE FROM lop_hoc.zoom_webhook_events WHERE id = $1::bigint", [id]);
  await pool.query("UPDATE lop_hoc.cohort_sessions SET actual_started_at = NULL WHERE id = $1::bigint", [fx.sessionId]);
});

test("event xử lý theo thứ tự received_at, không theo thứ tự chèn", async () => {
  const uuid = nextId("meet");
  // Chèn `left` trước nhưng `received_at` muộn hơn `joined`.
  await insertEvent("meeting.participant_left", { id: fx.meetingId, uuid, participant: { participant_uuid: "p-order", leave_time: "2035-10-08T13:30:00Z" } }, { receivedAt: "2035-01-02T00:00:02Z" });
  await insertEvent("meeting.participant_joined", { id: fx.meetingId, uuid, participant: { participant_uuid: "p-order", join_time: "2035-10-08T13:00:00Z" } }, { receivedAt: "2035-01-02T00:00:01Z" });

  await run();

  const rows = await intervals(uuid);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.leave_at?.toISOString(), "2035-10-08T13:30:00.000Z");
});

test("dọn: dòng 91 ngày bị xoá, dòng 89 ngày còn; xoá theo lô", async () => {
  const stamp = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  const old = [
    await insertEvent("meeting.started", { id: nextId("purge-old") }, { receivedAt: stamp(91) }),
    await insertEvent("meeting.started", { id: nextId("purge-old") }, { receivedAt: stamp(120) }),
    await insertEvent("meeting.started", { id: nextId("purge-old") }, { receivedAt: stamp(200) }),
  ];
  const fresh = [
    await insertEvent("meeting.started", { id: nextId("purge-new") }, { receivedAt: stamp(89) }),
    await insertEvent("meeting.started", { id: nextId("purge-new") }, { receivedAt: stamp(1) }),
  ];

  const deleted = await asWorker((client) => purgeZoomEvents(client, config));

  assert.ok(deleted >= 3, "ba dòng quá hạn phải bị xoá (lô 2 dòng ⇒ nhiều lô)");
  const { rows } = await pool.query<{ id: string }>("SELECT id::text AS id FROM lop_hoc.zoom_webhook_events WHERE id = ANY($1::bigint[])", [[...old, ...fresh]]);
  assert.deepEqual(rows.map((row) => row.id).sort(), [...fresh].sort());
});

test("cron: một nhịp thật qua advisory lock xử lý event và đẩy Kuma up; khoá bị giữ ⇒ lỡ nhịp, không đẩy gì", async () => {
  const uuid = nextId("cron");
  const id = await insertEvent("meeting.started", { id: fx.meetingId, uuid, start_time: "2035-10-08T12:00:00Z" });
  const pushes: Array<{ status: string; msg: string }> = [];
  const holder = await pool.connect();
  try {
    await holder.query("SELECT pg_advisory_lock($1)", [config.lockId]);
    const blocked = startZoomWebhookCron({ ...config, intervalMs: 3_600_000 }, pool, silentLogger, async (status, msg) => void pushes.push({ status, msg }));
    await new Promise((resolve) => setTimeout(resolve, 400));
    blocked.stop();
    assert.equal(pushes.length, 0);
    assert.equal((await eventState(id)).processed, false);
  } finally {
    await holder.query("SELECT pg_advisory_unlock($1)", [config.lockId]);
    holder.release();
  }

  const handle = startZoomWebhookCron({ ...config, intervalMs: 3_600_000 }, pool, silentLogger, async (status, msg) => void pushes.push({ status, msg }));
  try {
    for (let i = 0; i < 50 && pushes.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
  } finally {
    handle.stop();
  }
  assert.equal((await eventState(id)).processed, true);
  assert.equal(pushes[0]?.status, "up");
  assert.match(pushes[0]?.msg ?? "", /^processed=\d+ failed=0 failing=0 stuck=0 purged=\d+$/);
  assert.equal(handle.consecutiveFailures(), 0);
});

// ── Quyền của role worker thật ───────────────────────────────────────────────────────────────────────────

test("dưới role hnca_worker_user thật (TEST_HNCA_WORKER_USER_URL): insertWebhookInterval và closeLatestOpenInterval chạy trọn trên zoom_participant_intervals (quyền theo cột)", async (t) => {
  const workerUrl = process.env.TEST_HNCA_WORKER_USER_URL;
  if (!workerUrl) {
    t.skip("không có TEST_HNCA_WORKER_USER_URL");
    return;
  }
  const workerPool = new Pool({ connectionString: workerUrl });
  const client = await workerPool.connect();
  try {
    const { rows: who } = await client.query<{ current_user: string }>("SELECT current_user");
    assert.equal(who[0]!.current_user, "hnca_worker_user");

    const uuid = nextId("meet-role");
    const input = {
      sessionId: fx.sessionId,
      meetingUuid: uuid,
      enrollmentId: fx.enrollmentA,
      registrantId: `${marker}-reg-a`,
      participantKey: "p-role",
      displayName: "Nguyễn Thị Lan",
      joinAt: new Date("2035-10-08T12:30:00Z"),
    };
    await insertWebhookInterval(client, input);
    await insertWebhookInterval(client, input); // ON CONFLICT DO NOTHING: cột đích conflict cần SELECT
    let rows = await intervals(uuid);
    assert.equal(rows.length, 1, "chèn lại cùng khoảng không nhân dòng");
    assert.deepEqual([rows[0]!.enrollment_id, rows[0]!.participant_key, rows[0]!.source, rows[0]!.leave_at], [fx.enrollmentA, "p-role", "webhook", null]);

    const leaveAt = new Date("2035-10-08T12:45:00Z");
    assert.equal(await closeLatestOpenInterval(client, { sessionId: fx.sessionId, meetingUuid: uuid, participantKey: "p-role", leaveAt }), true);
    rows = await intervals(uuid);
    assert.equal(rows[0]!.leave_at?.toISOString(), leaveAt.toISOString());
    assert.equal(await closeLatestOpenInterval(client, { sessionId: fx.sessionId, meetingUuid: uuid, participantKey: "p-role", leaveAt }), false, "không còn khoảng mở");
  } finally {
    client.release();
    await workerPool.end();
  }
});
