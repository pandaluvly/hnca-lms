// Job đối soát điểm danh Zoom — DB thật, `ZoomClient` THẬT với `fetch` giả (đi qua phân trang và chuẩn hoá Report thật). Job chạy bằng
// role `hnca_worker_user` khi có `TEST_HNCA_WORKER_USER_URL` để quyền ghi trong test là quyền thật của production.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, describe, it } from "node:test";
import "dotenv/config";
import { ZoomClient } from "@hnca/zoom-client";
import { Pool } from "pg";
import type { Logger } from "pino";
import { ZOOM_ATTENDANCE_JOB } from "../../config/constants.js";
import { startZoomAttendanceCron } from "./zoom-attendance.cron.js";
import { upsertZoomAttendance } from "./zoom-attendance.repository.js";
import { alertProvisionalSessions, reconcileDueSessions, type ZoomAttendanceDeps } from "./zoom-attendance.service.js";

const connectionString = process.env.DATABASE_URL ?? "";
if (!/\/[^/?]*test[^/?]*(?:\?|$)/i.test(connectionString)) throw new Error("zoom-attendance integration requires DATABASE_URL for a test database");
const pool = new Pool({ connectionString });
const jobPool = new Pool({ connectionString: process.env.TEST_HNCA_WORKER_USER_URL ?? connectionString });

const MIN = 60_000;
const marker = `za_${randomUUID().slice(0, 8)}`;
let seq = 0;
const nextId = (label: string): string => `${marker}-${label}-${++seq}`;

// ---------------------------------------------------------------------------
// Zoom giả: Report participants theo uuid, qua ZoomClient thật
// ---------------------------------------------------------------------------

type ReportReply = Record<string, unknown>[] | number;

interface FakeZoom {
  reports: Map<string, ReportReply>;
  /** Mỗi lần gọi Report: uuid đã giải mã. */
  reportCalls: string[];
  fetchFn: typeof fetch;
}

function fakeZoom(): FakeZoom {
  const zoom: FakeZoom = {
    reports: new Map(),
    reportCalls: [],
    fetchFn: async (input) => {
      const url = new URL(String(input));
      if (url.hostname === "zoom.us") {
        return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), { status: 200, headers: { "content-type": "application/json" } });
      }
      const match = /\/v2\/report\/meetings\/([^/]+)\/participants$/.exec(url.pathname);
      assert.ok(match, `lời gọi Zoom ngoài dự kiến: ${url.pathname}`);
      const uuid = decodeURIComponent(match[1]!);
      zoom.reportCalls.push(uuid);
      const reply = zoom.reports.get(uuid);
      if (reply === undefined) return new Response("{}", { status: 404 });
      if (typeof reply === "number") {
        return new Response("{}", { status: reply, headers: reply === 429 ? { "retry-after": "120" } : {} });
      }
      return new Response(JSON.stringify({ next_page_token: "", participants: reply }), { status: 200, headers: { "content-type": "application/json" } });
    },
  };
  return zoom;
}

interface LogSink {
  entries: string[];
}
function sinkLogger(sink: LogSink): Logger {
  const push = (...args: unknown[]): void => void sink.entries.push(JSON.stringify(args));
  return { info: push, warn: push, error: push, debug: () => undefined } as unknown as Logger;
}

// ---------------------------------------------------------------------------
// Dữ liệu
// ---------------------------------------------------------------------------

let fx: { courseId: string; versionId: string; adminId: string; lessonOrder: number };
const cohortIds: string[] = [];
const sessionIds: string[] = [];
const userIds: string[] = [];

before(async () => {
  const course = await pool.query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Zoom điểm danh') RETURNING id", [`${marker}-course`]);
  const version = await pool.query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $2) RETURNING id", [course.rows[0]!.id, `${marker}-v1`]);
  const admin = await pool.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Admin học vụ') RETURNING id", [`${marker}.admin@example.invalid`]);
  await pool.query("INSERT INTO he_thong.user_roles (user_id, role) VALUES ($1, 'academic_admin')", [admin.rows[0]!.id]);
  userIds.push(admin.rows[0]!.id);
  fx = { courseId: course.rows[0]!.id, versionId: version.rows[0]!.id, adminId: admin.rows[0]!.id, lessonOrder: 0 };

  const foreign = await pool.query<{ n: string }>(`SELECT count(*)::text AS n FROM lop_hoc.cohort_sessions WHERE attendance_status = 'pending'`);
  assert.equal(foreign.rows[0]!.n, "0", "DB test còn buổi 'pending' của test khác — job sẽ nhận nhầm; dọn trước khi chạy");
});

// Mỗi test để buổi của nó ra khỏi hàng đợi, để test sau không bị job nhận nhầm.
afterEach(async () => {
  await pool.query("UPDATE lop_hoc.cohort_sessions SET attendance_status = NULL WHERE id = ANY($1::bigint[])", [sessionIds]);
});

after(async () => {
  await pool.query("DELETE FROM he_thong.notifications WHERE user_id = ANY($1::bigint[])", [userIds]);
  await pool.query(
    "DELETE FROM he_thong.notifications WHERE type = 'zoom.attendance_provisional' AND (data_json->>'cohort_session_id')::bigint = ANY($1::bigint[])",
    [sessionIds],
  );
  await pool.query("DELETE FROM lop_hoc.hoc_bu WHERE buoi_bu_id = ANY($1::bigint[]) OR buoi_goc_id = ANY($1::bigint[])", [sessionIds]);
  await pool.query("DELETE FROM lop_hoc.lesson_progress WHERE enrollment_id IN (SELECT id FROM lop_hoc.enrollments WHERE cohort_id = ANY($1::bigint[]) OR user_id = ANY($2::bigint[]))", [cohortIds, userIds]);
  await pool.query("DELETE FROM lop_hoc.attendance_records WHERE cohort_session_id = ANY($1::bigint[])", [sessionIds]);
  await pool.query("DELETE FROM lop_hoc.zoom_participant_intervals WHERE cohort_session_id = ANY($1::bigint[])", [sessionIds]);
  await pool.query("DELETE FROM lop_hoc.zoom_registrants WHERE cohort_session_id = ANY($1::bigint[])", [sessionIds]);
  await pool.query("DELETE FROM lop_hoc.cohort_sessions WHERE id = ANY($1::bigint[])", [sessionIds]);
  await pool.query("DELETE FROM lop_hoc.enrollments WHERE cohort_id = ANY($1::bigint[]) OR user_id = ANY($2::bigint[])", [cohortIds, userIds]);
  await pool.query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])", [userIds]);
  await pool.query("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [cohortIds]);
  await pool.query("DELETE FROM lop_hoc.lessons WHERE curriculum_version_id = $1", [fx.versionId]);
  await pool.query("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [fx.versionId]);
  await pool.query("DELETE FROM lop_hoc.courses WHERE id = $1", [fx.courseId]);
  await pool.end();
  await jobPool.end();
});

interface Learner {
  userId: string;
  enrollmentId: string;
  registrantId: string;
  name: string;
}

interface Scenario {
  cohortId: string;
  lessonId: string;
  sessionId: string;
  uuid: string;
  start: Date;
  end: Date;
  learners: Learner[];
  /** Giờ ISO của `minute` phút sau lúc phòng mở thực. */
  iso: (minute: number) => string;
}

async function addLearner(cohortId: string, sessionId: string, options: { status?: string; activatedAt?: Date | null; enrolledAt?: Date; registered?: boolean } = {}): Promise<Learner> {
  const name = `Học viên ${nextId("hv")}`;
  const user = await pool.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id", [`${nextId("u")}@example.invalid`, name]);
  userIds.push(user.rows[0]!.id);
  const status = options.status ?? "active";
  const activatedAt = options.activatedAt === undefined ? new Date(Date.now() - 7 * 86_400_000) : options.activatedAt;
  const enrollment = await pool.query<{ id: string }>(
    "INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, enrolled_at, activated_at) VALUES ($1, $2, $3, $4, $5) RETURNING id",
    [user.rows[0]!.id, cohortId, status, options.enrolledAt ?? new Date(Date.now() - 7 * 86_400_000), activatedAt],
  );
  const registrantId = `reg-${nextId("r")}`;
  if (options.registered !== false) {
    await pool.query(
      "INSERT INTO lop_hoc.zoom_registrants (cohort_session_id, enrollment_id, registrant_id, join_url, status) VALUES ($1, $2, $3, $4, 'created')",
      [sessionId, enrollment.rows[0]!.id, registrantId, `https://zoom.us/w/${registrantId}`],
    );
  }
  return { userId: user.rows[0]!.id, enrollmentId: enrollment.rows[0]!.id, registrantId, name };
}

/**
 * Một lớp live có một buổi Zoom 90 phút đã kết thúc 2,5 giờ trước, đang chờ đối soát; `learners` học viên active đã có registrant.
 * Mặc định giờ lịch trùng phòng thực. `roomMinutes` = phòng thực mở bao lâu; `schedule` = giờ học trên lịch, `startOffsetMin` tính
 * từ lúc phòng mở thực.
 */
async function scenario(
  options: {
    learners?: number;
    startedAt?: "set" | "null";
    endedMinutesAgo?: number;
    roomMinutes?: number;
    schedule?: { startOffsetMin: number; durationMinutes: number };
  } = {},
): Promise<Scenario> {
  const cohort = await pool.query<{ id: string }>(
    "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, zoom_auto) VALUES ($1, $2, $3, 'Lớp điểm danh Zoom', '2035-10-01', TRUE) RETURNING id",
    [fx.courseId, fx.versionId, nextId("C")],
  );
  cohortIds.push(cohort.rows[0]!.id);
  const lesson = await pool.query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, $3) RETURNING id", [fx.versionId, ++fx.lessonOrder, nextId("bai")]);
  const endedMinutesAgo = options.endedMinutesAgo ?? 150;
  const end = new Date(Date.now() - endedMinutesAgo * MIN);
  const roomMinutes = options.roomMinutes ?? 90;
  const start = new Date(end.getTime() - roomMinutes * MIN);
  const schedule = options.schedule ?? { startOffsetMin: 0, durationMinutes: 90 };
  const scheduledStart = new Date(start.getTime() + schedule.startOffsetMin * MIN);
  const uuid = `uuid-${nextId("m")}==`;
  const session = await pool.query<{ id: string }>(
    `INSERT INTO lop_hoc.cohort_sessions
       (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid, meeting_id, meeting_provider, status,
        meeting_uuid, actual_started_at, actual_ended_at, attendance_status)
     VALUES ($1, $2, $3, $9, $4, $5, 'zoom', 'completed', $6, $7, $8, 'pending') RETURNING id`,
    [cohort.rows[0]!.id, lesson.rows[0]!.id, scheduledStart, `${nextId("s")}@test.invalid`, `${Date.now()}${seq}`, uuid, options.startedAt === "null" ? null : start, end, schedule.durationMinutes],
  );
  sessionIds.push(session.rows[0]!.id);
  const learners: Learner[] = [];
  for (let i = 0; i < (options.learners ?? 0); i += 1) learners.push(await addLearner(cohort.rows[0]!.id, session.rows[0]!.id));
  return {
    cohortId: cohort.rows[0]!.id,
    lessonId: lesson.rows[0]!.id,
    sessionId: session.rows[0]!.id,
    uuid,
    start,
    end,
    learners,
    iso: (minute) => new Date(start.getTime() + minute * MIN).toISOString(),
  };
}

function reportRow(s: Scenario, who: { registrantId?: string; id?: string; name?: string }, fromMin: number, toMin: number, status = "in_meeting"): Record<string, unknown> {
  return {
    id: who.id ?? `p-${nextId("p")}`,
    user_id: `u-${nextId("x")}`,
    name: who.name ?? "Người trong phòng",
    ...(who.registrantId === undefined ? {} : { registrant_id: who.registrantId }),
    status,
    join_time: s.iso(fromMin),
    leave_time: s.iso(toMin),
  };
}

function harness(overrides: Partial<ZoomAttendanceDeps> = {}) {
  const zoom = fakeZoom();
  const logs: LogSink = { entries: [] };
  const client = new ZoomClient({ accountId: "acc", clientId: "cid", clientSecret: "secret", fetchFn: zoom.fetchFn });
  const deps: ZoomAttendanceDeps = { pool: jobPool, zoom: client, logger: sinkLogger(logs), config: ZOOM_ATTENDANCE_JOB, ...overrides };
  return { zoom, logs, deps };
}

interface RecordRow {
  enrollment_id: string;
  status: string;
  attendance_minutes: number;
  source: string;
  updated_at: Date;
}

async function recordsOf(sessionId: string): Promise<Map<string, RecordRow>> {
  const { rows } = await pool.query<RecordRow>(
    "SELECT enrollment_id::text, status, attendance_minutes, source, updated_at FROM lop_hoc.attendance_records WHERE cohort_session_id = $1",
    [sessionId],
  );
  return new Map(rows.map((row) => [row.enrollment_id, row]));
}

async function sessionRow(sessionId: string) {
  const { rows } = await pool.query<{
    attendance_status: string | null;
    attendance_finalized_at: Date | null;
    attendance_sync_attempts: number;
    attendance_sync_next_at: Date | null;
    attendance_sync_first_failed_at: Date | null;
    attendance_sync_last_error_code: string | null;
    attendance_alerted_at: Date | null;
  }>(
    `SELECT attendance_status, attendance_finalized_at, attendance_sync_attempts, attendance_sync_next_at,
            attendance_sync_first_failed_at, attendance_sync_last_error_code, attendance_alerted_at
       FROM lop_hoc.cohort_sessions WHERE id = $1`,
    [sessionId],
  );
  return rows[0]!;
}

async function intervalsOf(sessionId: string) {
  const { rows } = await pool.query<{ source: string; enrollment_id: string | null; registrant_id: string | null; participant_key: string; assigned_by: string | null }>(
    "SELECT source, enrollment_id::text, registrant_id, participant_key, assigned_by::text FROM lop_hoc.zoom_participant_intervals WHERE cohort_session_id = $1 ORDER BY id",
    [sessionId],
  );
  return rows;
}

async function insertWebhookInterval(s: Scenario, learner: Learner | null, fromMin: number, toMin: number | null, key = nextId("wk")): Promise<void> {
  await pool.query(
    `INSERT INTO lop_hoc.zoom_participant_intervals (cohort_session_id, meeting_uuid, enrollment_id, registrant_id, participant_key, join_at, leave_at, source)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'webhook')`,
    [s.sessionId, s.uuid, learner?.enrollmentId ?? null, learner?.registrantId ?? null, key, s.iso(fromMin), toMin === null ? null : s.iso(toMin)],
  );
}

/** Buổi vừa lỗi lần đầu từ rất lâu và tới hạn thử lại ngay: mô phỏng "đã quá 24 giờ". */
async function ageFailure(sessionId: string, hours: number): Promise<void> {
  await pool.query(
    "UPDATE lop_hoc.cohort_sessions SET attendance_sync_first_failed_at = now() - make_interval(hours => $2::int), attendance_sync_next_at = NULL WHERE id = $1",
    [sessionId, hours],
  );
}

async function makeDue(sessionId: string): Promise<void> {
  await pool.query("UPDATE lop_hoc.cohort_sessions SET attendance_sync_next_at = NULL WHERE id = $1", [sessionId]);
}

// ---------------------------------------------------------------------------
// Đối soát thành công
// ---------------------------------------------------------------------------

describe("đối soát theo Report", () => {
  it("present / late / absent từng học viên, khớp CHỈ bằng registrant_id; chốt final", async () => {
    const s = await scenario({ learners: 6 });
    const [full, late, short, multi, none, waiting] = s.learners as [Learner, Learner, Learner, Learner, Learner, Learner];
    const h = harness();
    h.zoom.reports.set(s.uuid, [
      reportRow(s, { registrantId: full.registrantId }, 0, 90),
      reportRow(s, { registrantId: late.registrantId }, 20, 90),
      reportRow(s, { registrantId: short.registrantId }, 0, 40),
      // Hai thiết bị chồng nhau: 0–60 và 30–90 hợp thành 90 phút.
      reportRow(s, { registrantId: multi.registrantId }, 0, 60),
      reportRow(s, { registrantId: multi.registrantId }, 30, 90),
      // Chỉ ở phòng chờ: không được cộng.
      reportRow(s, { registrantId: waiting.registrantId }, 0, 90, "in_waiting_room"),
      // Host (không registrant) và người lạ mang đúng tên học viên `none` nhưng không có registrant_id: không được khớp theo tên.
      reportRow(s, { name: "Giảng viên" }, 0, 90),
      reportRow(s, { name: none.name }, 0, 90),
      // registrant_id lạ (không thuộc buổi này).
      reportRow(s, { registrantId: "reg-khong-co-that" }, 0, 90),
    ]);

    const summary = await reconcileDueSessions(h.deps);
    assert.equal(summary.finalized, 1, h.logs.entries.join("\n"));

    const records = await recordsOf(s.sessionId);
    const pick = (l: Learner) => [records.get(l.enrollmentId)?.status, records.get(l.enrollmentId)?.attendance_minutes, records.get(l.enrollmentId)?.source];
    assert.deepEqual(pick(full), ["present", 90, "zoom_webhook"]);
    assert.deepEqual(pick(late), ["late", 70, "zoom_webhook"]);
    assert.deepEqual(pick(short), ["absent", 40, "zoom_webhook"]);
    assert.deepEqual(pick(multi), ["present", 90, "zoom_webhook"]);
    assert.deepEqual(pick(none), ["absent", 0, "zoom_webhook"]);
    assert.deepEqual(pick(waiting), ["absent", 0, "zoom_webhook"]);
    assert.equal(records.size, 6, "chỉ ghi danh của lớp mới có dòng; host và người lạ không có");

    const session = await sessionRow(s.sessionId);
    assert.equal(session.attendance_status, "final");
    assert.ok(session.attendance_finalized_at);
    assert.equal(session.attendance_sync_attempts, 0);
    assert.equal(session.attendance_sync_next_at, null);
    assert.equal(session.attendance_sync_first_failed_at, null);
    assert.equal(session.attendance_sync_last_error_code, null);

    // Khoảng: chỉ dòng in_meeting, nguồn report; người không khớp lưu với enrollment NULL.
    const intervals = await intervalsOf(s.sessionId);
    assert.ok(intervals.every((i) => i.source === "report"));
    assert.equal(intervals.length, 8, "9 dòng Report trừ 1 dòng phòng chờ");
    assert.equal(intervals.filter((i) => i.enrollment_id !== null).length, 5);
    assert.equal(intervals.filter((i) => i.enrollment_id === null).length, 3);
  });

  it("thay hẳn khoảng webhook của buổi bằng bản Report (webhook thiếu sự kiện rời không còn ảnh hưởng)", async () => {
    const s = await scenario({ learners: 1 });
    const [a] = s.learners as [Learner];
    // Webhook: vào lúc phút 0 và không bao giờ có sự kiện rời ⇒ nếu còn dùng sẽ thành 90 phút.
    await insertWebhookInterval(s, a, 0, null);
    const h = harness();
    h.zoom.reports.set(s.uuid, [reportRow(s, { registrantId: a.registrantId }, 0, 30)]);
    await reconcileDueSessions(h.deps);
    const intervals = await intervalsOf(s.sessionId);
    assert.deepEqual(intervals.map((i) => i.source), ["report"]);
    const record = (await recordsOf(s.sessionId)).get(a.enrollmentId)!;
    assert.deepEqual([record.status, record.attendance_minutes], ["absent", 30]);
  });

  it("khoảng staff đã gán tay (assigned_by) được giữ khi thay bằng Report và tính vào phút của học viên được gán", async () => {
    const s = await scenario({ learners: 1 });
    const [a] = s.learners as [Learner];
    await pool.query(
      `INSERT INTO lop_hoc.zoom_participant_intervals (cohort_session_id, meeting_uuid, enrollment_id, participant_key, join_at, leave_at, source, assigned_by)
       VALUES ($1, $2, $3, $4, $5, $6, 'webhook', $7)`,
      [s.sessionId, s.uuid, a.enrollmentId, nextId("assigned"), s.iso(0), s.iso(70), fx.adminId],
    );
    await insertWebhookInterval(s, null, 0, 10);
    const h = harness();
    h.zoom.reports.set(s.uuid, [reportRow(s, { name: "Vào bằng ID và mật mã" }, 0, 90)]);
    await reconcileDueSessions(h.deps);
    const intervals = await intervalsOf(s.sessionId);
    assert.deepEqual(intervals.map((i) => [i.source, i.assigned_by !== null]).sort(), [["report", false], ["webhook", true]]);
    const record = (await recordsOf(s.sessionId)).get(a.enrollmentId)!;
    assert.deepEqual([record.status, record.attendance_minutes], ["present", 70]);
  });

  it("buổi có hai lượt họp (hai uuid): hợp khoảng của cả hai; mỗi uuid được hỏi Report đúng một lần", async () => {
    const s = await scenario({ learners: 1 });
    const [a] = s.learners as [Learner];
    const second = `${s.uuid}-phan-2`;
    await insertWebhookInterval({ ...s, uuid: second }, null, 50, 55);
    const h = harness();
    h.zoom.reports.set(s.uuid, [reportRow(s, { registrantId: a.registrantId }, 0, 40)]);
    h.zoom.reports.set(second, [reportRow(s, { registrantId: a.registrantId }, 45, 90)]);
    await reconcileDueSessions(h.deps);
    assert.deepEqual([...h.zoom.reportCalls].sort(), [s.uuid, second].sort());
    const record = (await recordsOf(s.sessionId)).get(a.enrollmentId)!;
    assert.deepEqual([record.status, record.attendance_minutes], ["present", 85]);
  });

  it("registrant_id của buổi KHÁC không khớp ai (chỉ registrant của đúng buổi)", async () => {
    const s = await scenario({ learners: 1 });
    const other = await scenario({ learners: 1 });
    const [a] = s.learners as [Learner];
    const [foreign] = other.learners as [Learner];
    const h = harness();
    h.zoom.reports.set(s.uuid, [reportRow(s, { registrantId: foreign.registrantId }, 0, 90)]);
    h.zoom.reports.set(other.uuid, []);
    await reconcileDueSessions(h.deps);
    const intervals = await intervalsOf(s.sessionId);
    assert.deepEqual(intervals.map((i) => i.enrollment_id), [null]);
    assert.deepEqual([(await recordsOf(s.sessionId)).get(a.enrollmentId)?.status], ["absent"]);
    assert.equal((await recordsOf(s.sessionId)).get(foreign.enrollmentId), undefined);
  });

  it("không có giờ bắt đầu thực: lấy lần vào sớm nhất trong Report làm mốc bắt đầu", async () => {
    const s = await scenario({ learners: 1, startedAt: "null" });
    const [a] = s.learners as [Learner];
    const h = harness();
    // Host vào phút 0, học viên vào phút 10 và ở tới hết: 80/90 ⇒ present, vào muộn 10 phút (không quá 15).
    h.zoom.reports.set(s.uuid, [reportRow(s, { name: "Host" }, 0, 90), reportRow(s, { registrantId: a.registrantId }, 10, 90)]);
    await reconcileDueSessions(h.deps);
    assert.equal((await recordsOf(s.sessionId)).get(a.enrollmentId)?.status, "present");
    assert.equal((await sessionRow(s.sessionId)).attendance_status, "final");
  });

  it("buổi 31/10: lịch 19:30–22:30, phòng 19:19 → 01:37 (host quên đóng) ⇒ ngồi đủ 3 tiếng là present/late, không absent", async () => {
    // Phút tính từ lúc phòng mở 19:19: lịch bắt đầu phút 11, kết thúc phút 191; phòng đóng phút 378.
    const s = await scenario({ learners: 3, roomMinutes: 378, endedMinutesAgo: 30, schedule: { startOffsetMin: 11, durationMinutes: 180 } });
    const [full, late, short] = s.learners as [Learner, Learner, Learner];
    const h = harness();
    h.zoom.reports.set(s.uuid, [
      reportRow(s, { name: "Host" }, 0, 378),
      // 19:25 → 22:45: 200 phút trong phòng, 180 phút trong giờ học.
      reportRow(s, { registrantId: full.registrantId }, 6, 206),
      // 19:50 → 22:45: vào 20 phút sau giờ lịch, ở 160/180 phút.
      reportRow(s, { registrantId: late.registrantId }, 31, 206),
      // 19:25 → 21:20: 110/180 phút trong giờ học.
      reportRow(s, { registrantId: short.registrantId }, 6, 121),
    ]);
    const summary = await reconcileDueSessions(h.deps);
    assert.equal(summary.finalized, 1, h.logs.entries.join("\n"));
    const records = await recordsOf(s.sessionId);
    assert.deepEqual([records.get(full.enrollmentId)!.status, records.get(full.enrollmentId)!.attendance_minutes], ["present", 180]);
    assert.deepEqual([records.get(late.enrollmentId)!.status, records.get(late.enrollmentId)!.attendance_minutes], ["late", 160]);
    assert.deepEqual([records.get(short.enrollmentId)!.status, records.get(short.enrollmentId)!.attendance_minutes], ["absent", 110]);
  });

  it("buổi 30/10: lịch 19:30, phòng mở sớm 19:04 ⇒ vào khoảng 19:30 không bị late", async () => {
    const s = await scenario({ learners: 2, roomMinutes: 206, schedule: { startOffsetMin: 26, durationMinutes: 180 } });
    const [onTime, late] = s.learners as [Learner, Learner];
    const h = harness();
    h.zoom.reports.set(s.uuid, [
      reportRow(s, { name: "Host" }, 0, 206),
      reportRow(s, { registrantId: onTime.registrantId }, 27, 206),
      reportRow(s, { registrantId: late.registrantId }, 46, 206),
    ]);
    await reconcileDueSessions(h.deps);
    const records = await recordsOf(s.sessionId);
    assert.deepEqual([records.get(onTime.enrollmentId)!.status, records.get(onTime.enrollmentId)!.attendance_minutes], ["present", 179]);
    assert.equal(records.get(late.enrollmentId)!.status, "late");
  });

  it("chưa quá 5 phút sau khi kết thúc ⇒ chưa gọi Report; quá 5 phút ⇒ gọi", async () => {
    const early = await scenario({ learners: 1, endedMinutesAgo: 4 });
    const h1 = harness();
    h1.zoom.reports.set(early.uuid, []);
    assert.deepEqual(await reconcileDueSessions(h1.deps), { finalized: 0, provisional: 0, failed: 0, pausedUntil: undefined });
    assert.equal(h1.zoom.reportCalls.length, 0);
    assert.equal((await sessionRow(early.sessionId)).attendance_status, "pending");

    await pool.query("UPDATE lop_hoc.cohort_sessions SET actual_ended_at = now() - interval '6 minutes', actual_started_at = now() - interval '96 minutes' WHERE id = $1", [early.sessionId]);
    const h2 = harness();
    h2.zoom.reports.set(early.uuid, []);
    assert.equal((await reconcileDueSessions(h2.deps)).finalized, 1);
  });
});

// ---------------------------------------------------------------------------
// Ai được ghi "vắng"
// ---------------------------------------------------------------------------

describe("ghi danh nào bị ghi absent", () => {
  async function scheduleMakeUp(learner: Learner, goc: Scenario, bu: Scenario, state: "da_xep" | "da_huy"): Promise<void> {
    await pool.query(
      `INSERT INTO lop_hoc.hoc_bu (enrollment_id, buoi_goc_id, buoi_bu_id, trang_thai, xep_by, huy_by, huy_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [learner.enrollmentId, goc.sessionId, bu.sessionId, state, fx.adminId, state === "da_huy" ? fx.adminId : null, state === "da_huy" ? new Date() : null],
    );
  }

  it("chỉ active/completed và đã có hiệu lực trước khi buổi kết thúc; học bù đang xếp (hoc_bu da_xep) vắng ⇒ absent, học bù đã huỷ ⇒ không có dòng", async () => {
    const s = await scenario({ learners: 1 });
    const completed = await addLearner(s.cohortId, s.sessionId, { status: "completed" });
    const suspended = await addLearner(s.cohortId, s.sessionId, { status: "suspended", registered: false });
    const withdrawn = await addLearner(s.cohortId, s.sessionId, { status: "withdrawn", registered: false });
    const pending = await addLearner(s.cohortId, s.sessionId, { status: "pending", activatedAt: null, registered: false });
    const joinedAfter = await addLearner(s.cohortId, s.sessionId, { activatedAt: new Date(s.end.getTime() + MIN), enrolledAt: new Date(s.end.getTime() + MIN), registered: false });
    // Ba học viên lớp khác: học bù đang xếp, học bù đã huỷ (nhưng vẫn còn registrant của buổi), và người không xếp học bù.
    const otherCohort = await scenario({ learners: 3 });
    const makeUp = otherCohort.learners[0]!;
    const cancelled = otherCohort.learners[1]!;
    const stranger = otherCohort.learners[2]!;
    await scheduleMakeUp(makeUp, otherCohort, s, "da_xep");
    await scheduleMakeUp(cancelled, otherCohort, s, "da_huy");
    await pool.query(
      "INSERT INTO lop_hoc.zoom_registrants (cohort_session_id, enrollment_id, registrant_id, join_url, status) VALUES ($1, $2, $3, 'https://zoom.us/w/x', 'created')",
      [s.sessionId, cancelled.enrollmentId, nextId("reg-bu-huy")],
    );

    const h = harness();
    h.zoom.reports.set(s.uuid, []);
    h.zoom.reports.set(otherCohort.uuid, []);
    await reconcileDueSessions(h.deps);
    const records = await recordsOf(s.sessionId);
    assert.deepEqual([...records.keys()].sort(), [s.learners[0]!.enrollmentId, completed.enrollmentId, makeUp.enrollmentId].sort());
    for (const excluded of [suspended, withdrawn, pending, joinedAfter, cancelled, stranger]) {
      assert.equal(records.get(excluded.enrollmentId), undefined);
    }
    assert.ok([...records.values()].every((r) => r.status === "absent" && r.attendance_minutes === 0));
    // Buổi của lớp kia vẫn chạy bình thường và ghi riêng cho lớp đó (cả ba ghi danh của lớp).
    assert.equal((await recordsOf(otherCohort.sessionId)).size, 3);
  });
});

// ---------------------------------------------------------------------------
// Quy tắc ưu tiên
// ---------------------------------------------------------------------------

describe("quy tắc ưu tiên với bản ghi có sẵn", () => {
  it("manual, csv_import, self_checkin và excused KHÔNG bị đè dù Zoom nói khác; bản ghi do Zoom ghi (tạm) bị thay", async () => {
    const s = await scenario({ learners: 6 });
    const [manualAbsent, manualPresent, qrPresent, csv, excused, earlierZoom] = s.learners as [Learner, Learner, Learner, Learner, Learner, Learner];
    const seed = async (l: Learner, status: string, source: string, minutes = 0): Promise<void> => {
      await pool.query(
        "INSERT INTO lop_hoc.attendance_records (enrollment_id, cohort_session_id, status, attendance_minutes, source, updated_by) VALUES ($1, $2, $3, $4, $5, $6)",
        [l.enrollmentId, s.sessionId, status, minutes, source, source === "zoom_webhook" ? null : fx.adminId],
      );
    };
    await seed(manualAbsent, "absent", "manual");
    await seed(manualPresent, "present", "manual", 33);
    await seed(qrPresent, "late", "self_checkin");
    await seed(csv, "absent", "csv_import");
    await seed(excused, "excused", "manual");
    await seed(earlierZoom, "absent", "zoom_webhook", 5);

    const h = harness();
    // Zoom thấy mọi người ở 100%, riêng `manualPresent` không có mặt.
    h.zoom.reports.set(
      s.uuid,
      s.learners.filter((l) => l !== manualPresent).map((l) => reportRow(s, { registrantId: l.registrantId }, 0, 90)),
    );
    await reconcileDueSessions(h.deps);

    const records = await recordsOf(s.sessionId);
    const shape = (l: Learner) => [records.get(l.enrollmentId)!.status, records.get(l.enrollmentId)!.source, records.get(l.enrollmentId)!.attendance_minutes];
    assert.deepEqual(shape(manualAbsent), ["absent", "manual", 0]);
    assert.deepEqual(shape(manualPresent), ["present", "manual", 33]);
    assert.deepEqual(shape(qrPresent), ["late", "self_checkin", 0]);
    assert.deepEqual(shape(csv), ["absent", "csv_import", 0]);
    assert.deepEqual(shape(excused), ["excused", "manual", 0]);
    assert.deepEqual(shape(earlierZoom), ["present", "zoom_webhook", 90]);
  });

  it("dòng excused mang nguồn zoom_webhook cũng không bị đè", async () => {
    const s = await scenario({ learners: 1 });
    const [a] = s.learners as [Learner];
    await pool.query("INSERT INTO lop_hoc.attendance_records (enrollment_id, cohort_session_id, status, source) VALUES ($1, $2, 'excused', 'zoom_webhook')", [a.enrollmentId, s.sessionId]);
    const h = harness();
    h.zoom.reports.set(s.uuid, [reportRow(s, { registrantId: a.registrantId }, 0, 90)]);
    await reconcileDueSessions(h.deps);
    assert.equal((await recordsOf(s.sessionId)).get(a.enrollmentId)!.status, "excused");
  });

  it("bản ghi do check-in/staff chèn vào GIỮA lúc job đang ghi (giao dịch khác chưa commit) không bị đè", async () => {
    const s = await scenario({ learners: 2 });
    const [a, b] = s.learners as [Learner, Learner];
    const staff = await pool.connect();
    const job = await jobPool.connect();
    try {
      await staff.query("BEGIN");
      await staff.query(
        "INSERT INTO lop_hoc.attendance_records (enrollment_id, cohort_session_id, status, source, updated_by) VALUES ($1, $2, 'present', 'manual', $3)",
        [a.enrollmentId, s.sessionId, fx.adminId],
      );
      await job.query("BEGIN");
      // Job ghi trong khi dòng của staff chưa commit: INSERT của job phải chờ khoá khoá duy nhất rồi bỏ qua, không đè.
      const writing = upsertZoomAttendance(job, s.sessionId, [
        { enrollmentId: a.enrollmentId, status: "absent", minutes: 0 },
        { enrollmentId: b.enrollmentId, status: "absent", minutes: 0 },
      ]);
      await new Promise((resolve) => setTimeout(resolve, 300));
      await staff.query("COMMIT");
      const result = await writing;
      await job.query("COMMIT");
      assert.deepEqual(result.written.map((w) => w.enrollmentId), [b.enrollmentId]);
      assert.equal(result.keptByPrecedence, 1);
    } finally {
      await staff.query("ROLLBACK").catch(() => undefined);
      await job.query("ROLLBACK").catch(() => undefined);
      staff.release();
      job.release();
    }
    const records = await recordsOf(s.sessionId);
    assert.deepEqual([records.get(a.enrollmentId)!.status, records.get(a.enrollmentId)!.source], ["present", "manual"]);
    assert.equal(records.get(b.enrollmentId)!.status, "absent");
  });
});

// ---------------------------------------------------------------------------
// Chạy lại
// ---------------------------------------------------------------------------

describe("chạy lại", () => {
  it("đặt buổi về pending và chạy lại cho kết quả cũ: không đổi dòng điểm danh nào (updated_at nguyên), số khoảng không nhân đôi", async () => {
    const s = await scenario({ learners: 3 });
    const h = harness();
    h.zoom.reports.set(s.uuid, [
      reportRow(s, { registrantId: s.learners[0]!.registrantId }, 0, 90),
      reportRow(s, { registrantId: s.learners[1]!.registrantId }, 30, 90),
      reportRow(s, { name: "Host" }, 0, 90),
    ]);
    await reconcileDueSessions(h.deps);
    const first = await recordsOf(s.sessionId);
    const firstIntervals = await intervalsOf(s.sessionId);
    assert.equal((await sessionRow(s.sessionId)).attendance_status, "final");

    // Đã final thì không còn được nhận nữa.
    const idle = await reconcileDueSessions(h.deps);
    assert.deepEqual(idle, { finalized: 0, provisional: 0, failed: 0, pausedUntil: undefined });

    await pool.query("UPDATE lop_hoc.cohort_sessions SET attendance_status = 'pending', attendance_finalized_at = NULL WHERE id = $1", [s.sessionId]);
    const again = await reconcileDueSessions(h.deps);
    assert.equal(again.finalized, 1);
    const second = await recordsOf(s.sessionId);
    for (const [id, row] of first) assert.deepEqual(second.get(id), row, `dòng ${id} không được đổi`);
    assert.equal((await intervalsOf(s.sessionId)).length, firstIntervals.length);
  });

  it("chạy lại sau khi Report đổi: bản ghi do Zoom ghi được cập nhật, bản ghi manual vẫn nguyên", async () => {
    const s = await scenario({ learners: 2 });
    const [a, b] = s.learners as [Learner, Learner];
    const h = harness();
    h.zoom.reports.set(s.uuid, [reportRow(s, { registrantId: a.registrantId }, 0, 30), reportRow(s, { registrantId: b.registrantId }, 0, 30)]);
    await reconcileDueSessions(h.deps);
    await pool.query("UPDATE lop_hoc.attendance_records SET status = 'present', source = 'manual', updated_by = $2 WHERE enrollment_id = $1 AND cohort_session_id = $3", [b.enrollmentId, fx.adminId, s.sessionId]);

    h.zoom.reports.set(s.uuid, [reportRow(s, { registrantId: a.registrantId }, 0, 90), reportRow(s, { registrantId: b.registrantId }, 0, 90)]);
    await pool.query("UPDATE lop_hoc.cohort_sessions SET attendance_status = 'pending', attendance_finalized_at = NULL WHERE id = $1", [s.sessionId]);
    await reconcileDueSessions(h.deps);
    const records = await recordsOf(s.sessionId);
    assert.deepEqual([records.get(a.enrollmentId)!.status, records.get(a.enrollmentId)!.attendance_minutes], ["present", 90]);
    assert.deepEqual([records.get(b.enrollmentId)!.status, records.get(b.enrollmentId)!.source], ["present", "manual"]);
  });
});

/** Câu SQL Control chạy trên prod để tính lại buổi đã chốt (`.ai/DC-zoom-t5-diem-danh.md` mục "Chạy lại"). */
const RECOMPUTE_SQL = `UPDATE lop_hoc.cohort_sessions
    SET attendance_status = 'pending', attendance_finalized_at = NULL, attendance_sync_attempts = 0,
        attendance_sync_next_at = NULL, attendance_sync_first_failed_at = NULL, attendance_sync_last_error_code = NULL,
        updated_at = now()
  WHERE id = ANY($1::bigint[]) AND attendance_status IN ('final', 'provisional')
  RETURNING id::text`;

describe("tính lại buổi đã chốt theo luật giờ lịch", () => {
  it("tính lại mà Report giờ rỗng/404: khoảng report của lần chốt trước đã thấy học viên ⇒ report_empty, không ghi vắng, không xoá khoảng", async () => {
    const s = await scenario({ learners: 1 });
    const [a] = s.learners as [Learner];
    const h = harness();
    h.zoom.reports.set(s.uuid, [reportRow(s, { registrantId: a.registrantId }, 0, 90)]);
    await reconcileDueSessions(h.deps);
    const first = await recordsOf(s.sessionId);
    assert.equal(first.get(a.enrollmentId)!.status, "present");

    h.zoom.reports.delete(s.uuid);
    assert.deepEqual((await pool.query(RECOMPUTE_SQL, [[s.sessionId]])).rows.map((r) => r.id), [s.sessionId]);
    const summary = await reconcileDueSessions(h.deps);
    assert.equal(summary.failed, 1);
    const row = await sessionRow(s.sessionId);
    assert.deepEqual([row.attendance_status, row.attendance_sync_last_error_code], ["pending", "report_empty"]);
    assert.deepEqual(await recordsOf(s.sessionId), first);
    assert.deepEqual((await intervalsOf(s.sessionId)).map((i) => [i.source, i.enrollment_id]), [["report", a.enrollmentId]]);
  });

  it("đưa buổi final về pending bằng câu SQL vận hành: Zoom ghi được tính lại, manual/self_checkin giữ, khoảng gán tay giữ, tiến độ cập nhật; chạy câu SQL lần hai không đổi gì", async () => {
    const s = await scenario({ learners: 4, roomMinutes: 378, endedMinutesAgo: 30, schedule: { startOffsetMin: 11, durationMinutes: 180 } });
    const [wrong, manual, selfCheckin, assigned] = s.learners as [Learner, Learner, Learner, Learner];
    // Trạng thái sau lần chốt cũ: khoảng Report đã nạp, khoảng staff gán tay, điểm danh Zoom ghi `absent`, hai dòng nguồn khác.
    await pool.query(
      `INSERT INTO lop_hoc.zoom_participant_intervals (cohort_session_id, meeting_uuid, enrollment_id, registrant_id, participant_key, display_name, join_at, leave_at, source, assigned_by)
       VALUES ($1, $2, NULL, NULL, 'p:p-ten-dao', 'Tên đảo thứ tự', $3, $4, 'report', NULL),
              ($1, $2, $5, NULL, 'p:p-gan-tay', 'Tên đảo thứ tự', $3, $4, 'report', $6)`,
      [s.sessionId, s.uuid, s.iso(6), s.iso(206), assigned.enrollmentId, fx.adminId],
    );
    for (const [learner, status, source] of [
      [wrong, "absent", "zoom_webhook"],
      [assigned, "absent", "zoom_webhook"],
      [manual, "excused", "manual"],
      [selfCheckin, "present", "self_checkin"],
    ] as const) {
      await pool.query(
        "INSERT INTO lop_hoc.attendance_records (enrollment_id, cohort_session_id, status, attendance_minutes, source) VALUES ($1, $2, $3, 200, $4)",
        [learner.enrollmentId, s.sessionId, status, source],
      );
    }
    await pool.query("UPDATE lop_hoc.cohort_sessions SET attendance_status = 'final', attendance_finalized_at = now() WHERE id = $1", [s.sessionId]);

    const h = harness();
    h.zoom.reports.set(s.uuid, [
      reportRow(s, { name: "Host" }, 0, 378),
      reportRow(s, { registrantId: wrong.registrantId }, 6, 206),
      reportRow(s, { registrantId: manual.registrantId }, 6, 206),
      reportRow(s, { registrantId: selfCheckin.registrantId }, 6, 30),
      // Dòng Report của người vào bằng tên đảo thứ tự: trùng khoá với khoảng gán tay ⇒ không chèn lần hai.
      { id: "p-gan-tay", name: "Tên đảo thứ tự", status: "in_meeting", join_time: s.iso(6), leave_time: s.iso(206) },
    ]);
    // Đã final thì job không nhận.
    assert.deepEqual(await reconcileDueSessions(h.deps), { finalized: 0, provisional: 0, failed: 0, pausedUntil: undefined });

    assert.deepEqual((await pool.query(RECOMPUTE_SQL, [[s.sessionId]])).rows.map((r) => r.id), [s.sessionId]);
    assert.equal((await reconcileDueSessions(h.deps)).finalized, 1, h.logs.entries.join("\n"));

    const records = await recordsOf(s.sessionId);
    assert.deepEqual([records.get(wrong.enrollmentId)!.status, records.get(wrong.enrollmentId)!.attendance_minutes], ["present", 180]);
    assert.deepEqual([records.get(assigned.enrollmentId)!.status, records.get(assigned.enrollmentId)!.attendance_minutes], ["present", 180]);
    assert.deepEqual([records.get(manual.enrollmentId)!.status, records.get(manual.enrollmentId)!.source], ["excused", "manual"]);
    assert.deepEqual(
      [records.get(selfCheckin.enrollmentId)!.status, records.get(selfCheckin.enrollmentId)!.source, records.get(selfCheckin.enrollmentId)!.attendance_minutes],
      ["present", "self_checkin", 200],
    );
    const intervals = await intervalsOf(s.sessionId);
    const kept = intervals.filter((i) => i.assigned_by !== null);
    assert.deepEqual(kept.map((i) => [i.participant_key, i.enrollment_id]), [["p:p-gan-tay", assigned.enrollmentId]]);
    assert.equal(intervals.filter((i) => i.participant_key === "p:p-gan-tay").length, 1);
    const progress = await pool.query<{ enrollment_id: string; status: string }>(
      "SELECT enrollment_id::text, status FROM lop_hoc.lesson_progress WHERE lesson_id = $1 ORDER BY enrollment_id",
      [s.lessonId],
    );
    const progressBy = new Map(progress.rows.map((r) => [r.enrollment_id, r.status]));
    assert.equal(progressBy.get(wrong.enrollmentId), "completed");
    assert.equal(progressBy.get(assigned.enrollmentId), "completed");

    const before = await recordsOf(s.sessionId);
    assert.equal((await sessionRow(s.sessionId)).attendance_status, "final");
    // Chạy lại câu SQL rồi job lần nữa: kết quả như cũ, không dòng nào đổi.
    await pool.query(RECOMPUTE_SQL, [[s.sessionId]]);
    await reconcileDueSessions(h.deps);
    const after = await recordsOf(s.sessionId);
    for (const [id, row] of before) assert.deepEqual(after.get(id), row, `dòng ${id} không được đổi`);
  });
});

// ---------------------------------------------------------------------------
// Sau thao tác sửa tay điểm danh của quản trị (API `.ai/DC-sua-tay-diem-danh.md` T1)
// ---------------------------------------------------------------------------

/**
 * Hình trạng buổi mà API để lại sau gán / bỏ gán khoảng, "Trả về theo Zoom" và "Tính lại theo Zoom": `pending`, thử lại từ đầu, tới hạn ngay,
 * chưa chốt, không còn dấu lỗi đầu. Cùng câu `UPDATE` với `AttendanceOverrideRepository.requeueSession` của API; `attendance_alerted_at` không bị đụng.
 */
async function leaveApiRequeuedState(sessionId: string): Promise<void> {
  await pool.query(
    `UPDATE lop_hoc.cohort_sessions
        SET attendance_status = 'pending', attendance_sync_attempts = 0, attendance_sync_next_at = now(),
            attendance_finalized_at = NULL, attendance_sync_first_failed_at = NULL
      WHERE id = $1`,
    [sessionId],
  );
}

/** Khoảng `report` của lần chốt trước: mỗi học viên khớp qua registrant, ở trong phòng cả buổi (phút 0–90). */
async function seedOldReportIntervals(s: Scenario, learners: readonly Learner[]): Promise<void> {
  for (const learner of learners) {
    await pool.query(
      `INSERT INTO lop_hoc.zoom_participant_intervals (cohort_session_id, meeting_uuid, enrollment_id, registrant_id, participant_key, display_name, join_at, leave_at, source, assigned_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'report', NULL)`,
      [s.sessionId, s.uuid, learner.enrollmentId, learner.registrantId, `p:${nextId("cu")}`, learner.name, s.iso(0), s.iso(90)],
    );
  }
}

describe("tính lại sau thao tác sửa tay của quản trị", () => {
  it("1. khoảng gán tay cho học viên không có registrant: Report mới có đúng dòng đó ⇒ present/late theo phút, khoảng gán tay vẫn còn, buổi final", async () => {
    const s = await scenario({ learners: 0 });
    const a = await addLearner(s.cohortId, s.sessionId, { registered: false });
    const b = await addLearner(s.cohortId, s.sessionId);
    // Lần chốt trước: Report không khớp được A (vào bằng tên khác) nên A `absent`; B khớp qua registrant.
    await pool.query(
      `INSERT INTO lop_hoc.zoom_participant_intervals (cohort_session_id, meeting_uuid, enrollment_id, registrant_id, participant_key, display_name, join_at, leave_at, source, assigned_by)
       VALUES ($1, $2, $3, NULL, 'p:p-hai-dinh-nam', 'Hải Đinh Nam', $4, $5, 'report', $6),
              ($1, $2, $7, $8, 'p:p-b', 'B', $4, $5, 'report', NULL)`,
      [s.sessionId, s.uuid, a.enrollmentId, s.iso(20), s.iso(90), fx.adminId, b.enrollmentId, b.registrantId],
    );
    for (const [learner, status, minutes] of [[a, "absent", 0], [b, "present", 70]] as const) {
      await pool.query(
        "INSERT INTO lop_hoc.attendance_records (enrollment_id, cohort_session_id, status, attendance_minutes, source) VALUES ($1, $2, $3, $4, 'zoom_webhook')",
        [learner.enrollmentId, s.sessionId, status, minutes],
      );
    }
    await pool.query(
      `UPDATE lop_hoc.cohort_sessions SET attendance_status = 'final', attendance_finalized_at = now(), attendance_alerted_at = now(),
              attendance_sync_attempts = 3, attendance_sync_first_failed_at = now() - interval '2 hours' WHERE id = $1`,
      [s.sessionId],
    );
    await leaveApiRequeuedState(s.sessionId);
    assert.deepEqual(
      (({ attendance_status, attendance_sync_attempts, attendance_finalized_at, attendance_sync_first_failed_at }) => [attendance_status, attendance_sync_attempts, attendance_finalized_at, attendance_sync_first_failed_at])(await sessionRow(s.sessionId)),
      ["pending", 0, null, null],
    );

    const h = harness();
    h.zoom.reports.set(s.uuid, [
      // Cùng participant_key và join_at với khoảng gán tay (khoá chống trùng) ⇒ Report không chèn lần hai.
      { id: "p-hai-dinh-nam", name: "Hải Đinh Nam", status: "in_meeting", join_time: s.iso(20), leave_time: s.iso(90) },
      reportRow(s, { registrantId: b.registrantId }, 20, 90),
    ]);
    const summary = await reconcileDueSessions(h.deps);
    assert.equal(summary.finalized, 1, h.logs.entries.join("\n"));

    const records = await recordsOf(s.sessionId);
    assert.deepEqual([records.get(a.enrollmentId)!.status, records.get(a.enrollmentId)!.attendance_minutes, records.get(a.enrollmentId)!.source], ["late", 70, "zoom_webhook"]);
    assert.deepEqual([records.get(b.enrollmentId)!.status, records.get(b.enrollmentId)!.attendance_minutes], ["late", 70]);
    const kept = (await intervalsOf(s.sessionId)).filter((i) => i.participant_key === "p:p-hai-dinh-nam");
    assert.deepEqual(kept.map((i) => [i.source, i.enrollment_id, i.assigned_by]), [["report", a.enrollmentId, fx.adminId]]);
    assert.equal((await sessionRow(s.sessionId)).attendance_status, "final");
  });

  it("5. buổi đã chốt final có khoảng report cũ, quản trị ghi đè manual present rồi buổi được đưa về tính lại ⇒ Report nói vắng, dòng giữ present/manual", async () => {
    const s = await scenario({ learners: 2 });
    const [a, b] = s.learners as [Learner, Learner];
    // Lần chốt trước: khoảng `report` của cả hai khớp qua registrant, A có mặt đủ giờ.
    await seedOldReportIntervals(s, [a, b]);
    for (const learner of [a, b]) {
      await pool.query(
        "INSERT INTO lop_hoc.attendance_records (enrollment_id, cohort_session_id, status, attendance_minutes, source) VALUES ($1, $2, 'present', 90, 'zoom_webhook')",
        [learner.enrollmentId, s.sessionId],
      );
    }
    await pool.query("UPDATE lop_hoc.cohort_sessions SET attendance_status = 'final', attendance_finalized_at = now() WHERE id = $1", [s.sessionId]);
    // Quản trị ghi đè A thành `manual` present (không đổi trạng thái buổi), rồi một thao tác khác (gán khoảng) đưa buổi về tính lại.
    await pool.query(
      "UPDATE lop_hoc.attendance_records SET status = 'present', source = 'manual', attendance_minutes = 12, updated_by = $3 WHERE enrollment_id = $1 AND cohort_session_id = $2",
      [a.enrollmentId, s.sessionId, fx.adminId],
    );
    await leaveApiRequeuedState(s.sessionId);

    const h = harness();
    // Report mới: A không có trong phòng, B có đủ giờ.
    h.zoom.reports.set(s.uuid, [reportRow(s, { registrantId: b.registrantId }, 0, 90)]);
    const summary = await reconcileDueSessions(h.deps);
    assert.equal(summary.finalized, 1, h.logs.entries.join("\n"));

    const records = await recordsOf(s.sessionId);
    const record = records.get(a.enrollmentId)!;
    assert.deepEqual([record.status, record.source, record.attendance_minutes], ["present", "manual", 12]);
    assert.deepEqual([records.get(b.enrollmentId)!.status, records.get(b.enrollmentId)!.source], ["present", "zoom_webhook"]);
    assert.equal((await sessionRow(s.sessionId)).attendance_status, "final");
  });

  it("6. dòng unknown/zoom_webhook (hình trạng sau 'Trả về theo Zoom' từ excused) ⇒ dòng theo kết quả Zoom", async () => {
    const s = await scenario({ learners: 1 });
    const [a] = s.learners as [Learner];
    // Quản trị từng ghi `excused` tay rồi trả về: API đặt đúng `unknown` + `zoom_webhook`, và đưa buổi về pending.
    const RETURNED_STATUS = "unknown";
    // Lần chốt trước: khoảng `report` của A đã nạp (khớp qua registrant).
    await seedOldReportIntervals(s, [a]);
    await pool.query(
      "INSERT INTO lop_hoc.attendance_records (enrollment_id, cohort_session_id, status, attendance_minutes, source, updated_by) VALUES ($1, $2, $3, 0, 'zoom_webhook', $4)",
      [a.enrollmentId, s.sessionId, RETURNED_STATUS, fx.adminId],
    );
    await pool.query("UPDATE lop_hoc.cohort_sessions SET attendance_status = 'final', attendance_finalized_at = now() WHERE id = $1", [s.sessionId]);
    await leaveApiRequeuedState(s.sessionId);

    const h = harness();
    h.zoom.reports.set(s.uuid, [reportRow(s, { registrantId: a.registrantId }, 0, 90)]);
    const summary = await reconcileDueSessions(h.deps);
    assert.equal(summary.finalized, 1, h.logs.entries.join("\n"));

    const record = (await recordsOf(s.sessionId)).get(a.enrollmentId)!;
    assert.deepEqual([record.status, record.source, record.attendance_minutes], ["present", "zoom_webhook", 90]);
    assert.equal((await sessionRow(s.sessionId)).attendance_status, "final");
  });

  it("7. 'Tính lại theo Zoom' cho dòng absent/zoom_webhook (API không ghi gì vào dòng, chỉ đưa buổi về pending) ⇒ Report mới có đủ phút thì dòng thành present, nguồn vẫn zoom_webhook, buổi final", async () => {
    const s = await scenario({ learners: 1 });
    const [a] = s.learners as [Learner];
    // Lần chốt trước: Zoom ghi A `absent`; Report mới có A đủ giờ (Zoom nạp muộn).
    await pool.query(
      "INSERT INTO lop_hoc.attendance_records (enrollment_id, cohort_session_id, status, attendance_minutes, source) VALUES ($1, $2, 'absent', 0, 'zoom_webhook')",
      [a.enrollmentId, s.sessionId],
    );
    await pool.query(
      `UPDATE lop_hoc.cohort_sessions SET attendance_status = 'final', attendance_finalized_at = now(), attendance_alerted_at = now(),
              attendance_sync_attempts = 3, attendance_sync_first_failed_at = now() - interval '2 hours' WHERE id = $1`,
      [s.sessionId],
    );
    await leaveApiRequeuedState(s.sessionId);
    const untouched = (await recordsOf(s.sessionId)).get(a.enrollmentId)!;
    assert.deepEqual([untouched.status, untouched.source], ["absent", "zoom_webhook"]);

    const h = harness();
    h.zoom.reports.set(s.uuid, [reportRow(s, { registrantId: a.registrantId }, 0, 90)]);
    const summary = await reconcileDueSessions(h.deps);
    assert.equal(summary.finalized, 1, h.logs.entries.join("\n"));

    const record = (await recordsOf(s.sessionId)).get(a.enrollmentId)!;
    assert.deepEqual([record.status, record.source, record.attendance_minutes], ["present", "zoom_webhook", 90]);
    assert.equal((await sessionRow(s.sessionId)).attendance_status, "final");
  });

  it("8. 'Tính lại theo Zoom' cho học viên chưa có dòng điểm danh ⇒ Report có học viên đó thì sinh dòng mới theo Zoom, buổi final", async () => {
    const s = await scenario({ learners: 2 });
    const [a, b] = s.learners as [Learner, Learner];
    // Lần chốt trước chỉ ghi A; B chưa có dòng nào.
    await pool.query(
      "INSERT INTO lop_hoc.attendance_records (enrollment_id, cohort_session_id, status, attendance_minutes, source) VALUES ($1, $2, 'present', 90, 'zoom_webhook')",
      [a.enrollmentId, s.sessionId],
    );
    await pool.query("UPDATE lop_hoc.cohort_sessions SET attendance_status = 'final', attendance_finalized_at = now() WHERE id = $1", [s.sessionId]);
    await leaveApiRequeuedState(s.sessionId);
    assert.equal((await recordsOf(s.sessionId)).get(b.enrollmentId), undefined);

    const h = harness();
    h.zoom.reports.set(s.uuid, [reportRow(s, { registrantId: a.registrantId }, 0, 90), reportRow(s, { registrantId: b.registrantId }, 0, 90)]);
    const summary = await reconcileDueSessions(h.deps);
    assert.equal(summary.finalized, 1, h.logs.entries.join("\n"));

    const records = await recordsOf(s.sessionId);
    assert.deepEqual([records.get(b.enrollmentId)?.status, records.get(b.enrollmentId)?.source, records.get(b.enrollmentId)?.attendance_minutes], ["present", "zoom_webhook", 90]);
    assert.deepEqual([records.get(a.enrollmentId)!.status, records.get(a.enrollmentId)!.source], ["present", "zoom_webhook"]);
    assert.equal((await sessionRow(s.sessionId)).attendance_status, "final");
  });
});

// ---------------------------------------------------------------------------
// Tiến độ bài học
// ---------------------------------------------------------------------------

describe("tiến độ bài học", () => {
  it("present/late ⇒ bài học của lớp live hoàn thành như đường check-in QR; absent ⇒ không tạo dòng tiến độ", async () => {
    const s = await scenario({ learners: 3 });
    const [present, late, absent] = s.learners as [Learner, Learner, Learner];
    const h = harness();
    h.zoom.reports.set(s.uuid, [reportRow(s, { registrantId: present.registrantId }, 0, 90), reportRow(s, { registrantId: late.registrantId }, 20, 90)]);
    await reconcileDueSessions(h.deps);
    const { rows } = await pool.query<{ enrollment_id: string; status: string; completed_at: Date | null }>(
      "SELECT enrollment_id::text, status, completed_at FROM lop_hoc.lesson_progress WHERE lesson_id = $1",
      [s.lessonId],
    );
    const byEnrollment = new Map(rows.map((r) => [r.enrollment_id, r]));
    assert.deepEqual([byEnrollment.get(present.enrollmentId)?.status, byEnrollment.get(late.enrollmentId)?.status], ["completed", "completed"]);
    assert.ok(byEnrollment.get(present.enrollmentId)?.completed_at);
    assert.equal(byEnrollment.get(absent.enrollmentId), undefined);
  });

  it("ghi danh của lớp khác (học bù) được điểm danh nhưng không tính tiến độ bài của buổi này", async () => {
    const s = await scenario({ learners: 0 });
    const home = await scenario({ learners: 1 });
    const visitor = home.learners[0]!;
    const visitorRegistrant = nextId("reg-visit");
    await pool.query(
      "INSERT INTO lop_hoc.zoom_registrants (cohort_session_id, enrollment_id, registrant_id, join_url, status) VALUES ($1, $2, $3, 'https://zoom.us/w/y', 'created')",
      [s.sessionId, visitor.enrollmentId, visitorRegistrant],
    );
    const h = harness();
    h.zoom.reports.set(s.uuid, [reportRow(s, { registrantId: visitorRegistrant }, 0, 90)]);
    h.zoom.reports.set(home.uuid, []);
    await reconcileDueSessions(h.deps);
    assert.equal((await recordsOf(s.sessionId)).get(visitor.enrollmentId)?.status, "present");
    const progress = await pool.query("SELECT 1 FROM lop_hoc.lesson_progress WHERE enrollment_id = $1 AND lesson_id = $2", [visitor.enrollmentId, s.lessonId]);
    assert.equal(progress.rowCount, 0);
  });

  it("dòng tiến độ đã completed là cố định: chạy lại với kết quả absent không hạ nó xuống", async () => {
    const s = await scenario({ learners: 1 });
    const [a] = s.learners as [Learner];
    const h = harness();
    h.zoom.reports.set(s.uuid, [reportRow(s, { registrantId: a.registrantId }, 0, 90)]);
    await reconcileDueSessions(h.deps);
    h.zoom.reports.set(s.uuid, [reportRow(s, { registrantId: a.registrantId }, 0, 10)]);
    await pool.query("UPDATE lop_hoc.cohort_sessions SET attendance_status = 'pending' WHERE id = $1", [s.sessionId]);
    await reconcileDueSessions(h.deps);
    assert.equal((await recordsOf(s.sessionId)).get(a.enrollmentId)!.status, "absent");
    const progress = await pool.query<{ status: string }>("SELECT status FROM lop_hoc.lesson_progress WHERE enrollment_id = $1 AND lesson_id = $2", [a.enrollmentId, s.lessonId]);
    assert.equal(progress.rows[0]!.status, "completed");
  });
});

// ---------------------------------------------------------------------------
// Lỗi, backoff, provisional
// ---------------------------------------------------------------------------

describe("lỗi Report và backoff", () => {
  it("Zoom 500: ghi dấu lỗi, chưa chốt, không ghi điểm danh; chưa tới giờ thử lại thì nhịp sau không gọi Zoom", async () => {
    const s = await scenario({ learners: 1 });
    const h = harness();
    h.zoom.reports.set(s.uuid, 500);
    const summary = await reconcileDueSessions(h.deps);
    assert.equal(summary.failed, 1);
    const session = await sessionRow(s.sessionId);
    assert.equal(session.attendance_status, "pending");
    assert.equal(session.attendance_sync_attempts, 1);
    assert.equal(session.attendance_sync_last_error_code, "transient:http_500");
    assert.ok(session.attendance_sync_first_failed_at);
    // Backoff lần 1: 5 phút ±20%.
    const waitMs = session.attendance_sync_next_at!.getTime() - Date.now();
    assert.ok(waitMs > 3.9 * MIN && waitMs < 6.1 * MIN, `chờ ${waitMs / MIN} phút`);
    assert.equal((await recordsOf(s.sessionId)).size, 0);

    const calls = h.zoom.reportCalls.length;
    assert.equal((await reconcileDueSessions(h.deps)).failed, 0);
    assert.equal(h.zoom.reportCalls.length, calls, "chưa tới giờ thử lại ⇒ không gọi Zoom");
  });

  it("backoff nhân đôi theo số lần lỗi, trần 1 giờ; mốc lỗi đầu giữ nguyên; thành công xoá dấu lỗi", async () => {
    const s = await scenario({ learners: 1 });
    const [a] = s.learners as [Learner];
    const h = harness();
    h.zoom.reports.set(s.uuid, 500);
    await reconcileDueSessions(h.deps);
    const first = (await sessionRow(s.sessionId)).attendance_sync_first_failed_at!;
    const waits: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      await makeDue(s.sessionId);
      await reconcileDueSessions(h.deps);
      const row = await sessionRow(s.sessionId);
      waits.push((row.attendance_sync_next_at!.getTime() - Date.now()) / MIN);
      assert.deepEqual(row.attendance_sync_first_failed_at, first);
    }
    // Lần lỗi thứ 2..7 ⇒ 10, 20, 40, 60 (trần), 60, 60 phút, mỗi giá trị ±20% jitter.
    const expected = [10, 20, 40, 60, 60, 60];
    waits.forEach((minutes, i) => {
      assert.ok(minutes >= expected[i]! * 0.78 && minutes <= expected[i]! * 1.22, `lần ${i + 2}: chờ ${minutes} phút, mong ${expected[i]}`);
    });
    assert.equal((await sessionRow(s.sessionId)).attendance_sync_attempts, 7);

    h.zoom.reports.set(s.uuid, [reportRow(s, { registrantId: a.registrantId }, 0, 90)]);
    await makeDue(s.sessionId);
    await reconcileDueSessions(h.deps);
    const done = await sessionRow(s.sessionId);
    assert.deepEqual([done.attendance_status, done.attendance_sync_attempts, done.attendance_sync_first_failed_at, done.attendance_sync_last_error_code], ["final", 0, null, null]);
  });

  it("Report rỗng nhưng webhook đã thấy học viên trong phòng ⇒ coi là chưa sẵn sàng (report_empty), không chốt 'vắng cả lớp'", async () => {
    const s = await scenario({ learners: 1 });
    const [a] = s.learners as [Learner];
    await insertWebhookInterval(s, a, 0, 90);
    const h = harness();
    h.zoom.reports.set(s.uuid, []);
    assert.equal((await reconcileDueSessions(h.deps)).failed, 1);
    assert.equal((await sessionRow(s.sessionId)).attendance_sync_last_error_code, "report_empty");
    // 404 (Zoom không có báo cáo) cũng vậy khi webhook thấy học viên.
    await makeDue(s.sessionId);
    h.zoom.reports.delete(s.uuid);
    assert.equal((await reconcileDueSessions(h.deps)).failed, 1);
    assert.equal((await sessionRow(s.sessionId)).attendance_status, "pending");
    assert.equal((await recordsOf(s.sessionId)).size, 0);
  });

  it("Report chỉ có host (không registrant_id) nhưng webhook đã thấy học viên ⇒ report_empty, không ghi absent, vẫn pending", async () => {
    const s = await scenario({ learners: 2 });
    const [a] = s.learners as [Learner, Learner];
    await insertWebhookInterval(s, a, 0, 90);
    const h = harness();
    h.zoom.reports.set(s.uuid, [reportRow(s, { name: "Host" }, 0, 90)]);
    const summary = await reconcileDueSessions(h.deps);
    assert.deepEqual([summary.finalized, summary.failed], [0, 1]);
    const row = await sessionRow(s.sessionId);
    assert.deepEqual([row.attendance_status, row.attendance_sync_last_error_code, row.attendance_sync_attempts], ["pending", "report_empty", 1]);
    assert.ok(row.attendance_sync_next_at!.getTime() > Date.now());
    assert.equal((await recordsOf(s.sessionId)).size, 0);
    assert.deepEqual((await intervalsOf(s.sessionId)).map((i) => i.source), ["webhook"], "khoảng webhook còn nguyên, chưa bị thay");
  });

  it("Report có dòng nhưng không dòng nào mang registrant_id (hoặc registrant của buổi khác) mà webhook đã thấy học viên ⇒ report_empty, không ghi absent", async () => {
    const s = await scenario({ learners: 2 });
    const other = await scenario({ learners: 1 });
    const [a] = s.learners as [Learner, Learner];
    await insertWebhookInterval(s, a, 0, 90);
    const h = harness();
    h.zoom.reports.set(s.uuid, [reportRow(s, { name: "Vào bằng ID" }, 0, 90), reportRow(s, { id: "p-2", name: "Khách" }, 5, 80)]);
    assert.equal((await reconcileDueSessions(h.deps)).failed, 1);
    assert.equal((await sessionRow(s.sessionId)).attendance_sync_last_error_code, "report_empty");
    assert.equal((await recordsOf(s.sessionId)).size, 0);

    // Có registrant_id nhưng là của buổi khác ⇒ cũng không khớp ai trong buổi này.
    await makeDue(s.sessionId);
    h.zoom.reports.set(s.uuid, [reportRow(s, { registrantId: other.learners[0]!.registrantId }, 0, 90)]);
    h.zoom.reports.set(other.uuid, []);
    assert.equal((await reconcileDueSessions(h.deps)).failed, 1);
    const row = await sessionRow(s.sessionId);
    assert.deepEqual([row.attendance_status, row.attendance_sync_last_error_code, row.attendance_sync_attempts], ["pending", "report_empty", 2]);
    assert.equal((await recordsOf(s.sessionId)).size, 0);

    // Khi Report về đủ registrant của buổi ⇒ chốt final bình thường.
    await makeDue(s.sessionId);
    h.zoom.reports.set(s.uuid, [reportRow(s, { name: "Host" }, 0, 90), reportRow(s, { registrantId: a.registrantId }, 0, 90)]);
    assert.equal((await reconcileDueSessions(h.deps)).finalized, 1);
    assert.equal((await recordsOf(s.sessionId)).get(a.enrollmentId)?.status, "present");
  });

  it("kiểm theo TỪNG lượt họp: lượt thứ hai webhook thấy học viên mà Report chỉ có host ⇒ chưa sẵn sàng; lượt không có học viên thì chỉ host là đủ", async () => {
    const s = await scenario({ learners: 2 });
    const [a, b] = s.learners as [Learner, Learner];
    const second = `${s.uuid}-phan-2`;
    const third = `${s.uuid}-phan-3`;
    await insertWebhookInterval({ ...s, uuid: second }, b, 50, 90);
    await insertWebhookInterval({ ...s, uuid: third }, null, 50, 60); // chỉ host
    const h = harness();
    h.zoom.reports.set(s.uuid, [reportRow(s, { registrantId: a.registrantId }, 0, 40)]);
    h.zoom.reports.set(second, [reportRow(s, { name: "Host" }, 50, 90)]);
    h.zoom.reports.set(third, [reportRow(s, { name: "Host" }, 50, 60)]);
    assert.equal((await reconcileDueSessions(h.deps)).failed, 1, "lượt 2 thiếu học viên webhook đã thấy");
    assert.equal((await recordsOf(s.sessionId)).size, 0);

    await makeDue(s.sessionId);
    h.zoom.reports.set(second, [reportRow(s, { name: "Host" }, 50, 90), reportRow(s, { registrantId: b.registrantId }, 50, 90)]);
    assert.equal((await reconcileDueSessions(h.deps)).finalized, 1);
    const records = await recordsOf(s.sessionId);
    assert.deepEqual([records.get(a.enrollmentId)?.status, records.get(b.enrollmentId)?.status], ["absent", "absent"]);
  });

  it("Report 404 mà webhook cũng không thấy học viên nào (chỉ host vào) ⇒ chốt final, mọi ghi danh active là absent", async () => {
    const s = await scenario({ learners: 2 });
    await insertWebhookInterval(s, null, 0, 30);
    const h = harness();
    await reconcileDueSessions(h.deps);
    assert.equal((await sessionRow(s.sessionId)).attendance_status, "final");
    assert.deepEqual([...(await recordsOf(s.sessionId)).values()].map((r) => r.status), ["absent", "absent"]);
  });

  it("thiếu giờ thực để dựng cửa sổ (không giờ bắt đầu, Report không có ai) ⇒ lỗi no_window, không ghi", async () => {
    const s = await scenario({ learners: 1, startedAt: "null" });
    const h = harness();
    h.zoom.reports.set(s.uuid, []);
    await reconcileDueSessions(h.deps);
    const row = await sessionRow(s.sessionId);
    assert.deepEqual([row.attendance_status, row.attendance_sync_last_error_code], ["pending", "no_window"]);
    assert.equal((await recordsOf(s.sessionId)).size, 0);
  });

  it("Zoom 429: nhịp dừng sớm, buổi sau không bị gọi; giờ thử lại theo Retry-After", async () => {
    const first = await scenario({ learners: 1, endedMinutesAgo: 200 });
    const second = await scenario({ learners: 1, endedMinutesAgo: 100 });
    const h = harness();
    h.zoom.reports.set(first.uuid, 429);
    h.zoom.reports.set(second.uuid, []);
    const summary = await reconcileDueSessions(h.deps);
    assert.ok(summary.pausedUntil);
    assert.deepEqual(h.zoom.reportCalls, [first.uuid]);
    assert.equal((await sessionRow(second.sessionId)).attendance_status, "pending");
    const row = await sessionRow(first.sessionId);
    assert.equal(row.attendance_sync_last_error_code, "rate_limited:http_429");
    const waitSec = (row.attendance_sync_next_at!.getTime() - Date.now()) / 1000;
    assert.ok(waitSec > 100 && waitSec < 130, `Retry-After 120s, chờ ${waitSec}s`);
  });
});

describe("hết hạn thử lại ⇒ provisional", () => {
  it("quá 24 giờ kể từ lần lỗi đầu: tính từ khoảng webhook, chốt provisional (không finalized_at), không đụng khoảng; chưa đủ 24 giờ thì vẫn thử lại", async () => {
    const s = await scenario({ learners: 4 });
    const [full, late, short, none] = s.learners as [Learner, Learner, Learner, Learner];
    await insertWebhookInterval(s, full, 0, 90);
    await insertWebhookInterval(s, late, 20, null); // chưa có sự kiện rời ⇒ tới hết buổi
    await insertWebhookInterval(s, short, 0, 40);
    await insertWebhookInterval(s, null, 0, 90); // host
    const h = harness();
    h.zoom.reports.set(s.uuid, 403);
    await reconcileDueSessions(h.deps);

    await ageFailure(s.sessionId, 23);
    assert.equal((await reconcileDueSessions(h.deps)).failed, 1, "23 giờ chưa đủ");
    assert.equal((await sessionRow(s.sessionId)).attendance_status, "pending");

    const intervalsBefore = await intervalsOf(s.sessionId);
    await ageFailure(s.sessionId, 25);
    const summary = await reconcileDueSessions(h.deps);
    assert.deepEqual([summary.provisional, summary.failed, summary.finalized], [1, 0, 0]);

    const session = await sessionRow(s.sessionId);
    assert.equal(session.attendance_status, "provisional");
    assert.equal(session.attendance_finalized_at, null);
    assert.equal(session.attendance_sync_last_error_code, "terminal:http_403", "giữ mã lỗi cuối để tra");
    assert.deepEqual([session.attendance_sync_attempts, session.attendance_sync_next_at, session.attendance_sync_first_failed_at], [0, null, null]);
    assert.deepEqual(await intervalsOf(s.sessionId), intervalsBefore, "provisional không thay khoảng");
    const records = await recordsOf(s.sessionId);
    const shape = (l: Learner) => [records.get(l.enrollmentId)?.status, records.get(l.enrollmentId)?.attendance_minutes, records.get(l.enrollmentId)?.source];
    assert.deepEqual(shape(full), ["present", 90, "zoom_webhook"]);
    assert.deepEqual(shape(late), ["late", 70, "zoom_webhook"]);
    assert.deepEqual(shape(short), ["absent", 40, "zoom_webhook"]);
    assert.deepEqual(shape(none), ["absent", 0, "zoom_webhook"]);

    // Provisional không còn được nhận lại.
    const calls = h.zoom.reportCalls.length;
    await reconcileDueSessions(h.deps);
    assert.equal(h.zoom.reportCalls.length, calls);
  });

  it("provisional tôn trọng quy tắc ưu tiên: bản ghi manual vẫn nguyên", async () => {
    const s = await scenario({ learners: 1 });
    const [a] = s.learners as [Learner];
    await pool.query("INSERT INTO lop_hoc.attendance_records (enrollment_id, cohort_session_id, status, source, updated_by) VALUES ($1, $2, 'excused', 'manual', $3)", [a.enrollmentId, s.sessionId, fx.adminId]);
    await insertWebhookInterval(s, a, 0, 90);
    const h = harness();
    h.zoom.reports.set(s.uuid, 500);
    await reconcileDueSessions(h.deps);
    await ageFailure(s.sessionId, 25);
    await reconcileDueSessions(h.deps);
    assert.deepEqual([(await sessionRow(s.sessionId)).attendance_status, (await recordsOf(s.sessionId)).get(a.enrollmentId)!.status], ["provisional", "excused"]);
  });

  it("không có khoảng nào cả ⇒ chốt provisional nhưng KHÔNG ghi điểm danh (không kết luận 'vắng' từ dữ liệu rỗng)", async () => {
    const s = await scenario({ learners: 2 });
    const h = harness();
    h.zoom.reports.set(s.uuid, 500);
    await reconcileDueSessions(h.deps);
    await ageFailure(s.sessionId, 25);
    await reconcileDueSessions(h.deps);
    assert.equal((await sessionRow(s.sessionId)).attendance_status, "provisional");
    assert.equal((await recordsOf(s.sessionId)).size, 0);
  });

  it("báo staff đúng một lần mỗi buổi provisional: chuông cho admin học vụ, chạy lại không nhân dòng; chưa có người nhận thì chưa đánh dấu đã báo", async () => {
    const s = await scenario({ learners: 1 });
    await insertWebhookInterval(s, s.learners[0]!, 0, 90);
    const h = harness();
    h.zoom.reports.set(s.uuid, 500);
    await reconcileDueSessions(h.deps);
    await ageFailure(s.sessionId, 25);
    await reconcileDueSessions(h.deps);

    // Không còn ai giữ vai nhận cảnh báo ⇒ không đánh dấu. Xoá vai TRONG một transaction rồi ROLLBACK để không đổi dữ liệu của test khác.
    const owner = await pool.connect();
    try {
      await owner.query("BEGIN");
      await owner.query("DELETE FROM he_thong.user_roles WHERE role IN ('academic_admin', 'super_admin')");
      const ownerPool = {
        connect: async () => ({
          query: (sql: string, params?: unknown[]) => (/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql) ? Promise.resolve({ rows: [] }) : owner.query(sql, params)),
          release: () => undefined,
        }),
      } as unknown as Pool;
      const nobody = await alertProvisionalSessions(ownerPool);
      assert.deepEqual([nobody.alerted, nobody.noRecipients], [0, true]);
      assert.equal((await owner.query("SELECT attendance_alerted_at FROM lop_hoc.cohort_sessions WHERE id = $1", [s.sessionId])).rows[0].attendance_alerted_at, null);
    } finally {
      await owner.query("ROLLBACK");
      owner.release();
    }

    const sent = await alertProvisionalSessions(jobPool);
    assert.deepEqual([sent.alerted, sent.noRecipients], [1, false]);
    assert.ok((await sessionRow(s.sessionId)).attendance_alerted_at);
    const again = await alertProvisionalSessions(jobPool);
    assert.equal(again.alerted, 0);
    const notes = await pool.query<{ type: string; body: string; data_json: Record<string, number> }>(
      "SELECT type, body, data_json FROM he_thong.notifications WHERE user_id = $1 AND type = 'zoom.attendance_provisional'",
      [fx.adminId],
    );
    assert.equal(notes.rowCount, 1);
    assert.equal(notes.rows[0]!.data_json.cohort_session_id, Number(s.sessionId));
    assert.match(notes.rows[0]!.body, /Lớp điểm danh Zoom/);
  });
});

// ---------------------------------------------------------------------------
// Cron + Kuma
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Một buổi hỏng không chặn hàng đợi
// ---------------------------------------------------------------------------

/** Pool bọc `jobPool`: câu SQL khớp `fails` ném lỗi (DB hỏng giữa chừng); mọi câu khác chạy thật. */
function faultyPool(fails: (sql: string, params: readonly unknown[]) => boolean): Pool {
  return {
    connect: async () => {
      const client = await jobPool.connect();
      return new Proxy(client, {
        get(target, prop) {
          if (prop === "query") {
            return (sql: unknown, params?: readonly unknown[]) =>
              typeof sql === "string" && fails(sql, params ?? []) ? Promise.reject(new Error("db hỏng giả lập")) : (target.query as (...a: unknown[]) => unknown)(sql, params);
          }
          const value = Reflect.get(target, prop) as unknown;
          return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
        },
      });
    },
  } as unknown as Pool;
}

describe("một buổi hỏng không chặn hàng đợi", () => {
  it("chốt provisional của một buổi lỗi: ghi dấu thử lại (backoff), đếm failed, buổi sau trong batch vẫn chốt", async () => {
    const broken = await scenario({ learners: 1, endedMinutesAgo: 200 });
    const healthy = await scenario({ learners: 1, endedMinutesAgo: 100 });
    const h = harness();
    h.zoom.reports.set(broken.uuid, 403);
    h.zoom.reports.set(healthy.uuid, []);
    await pool.query("UPDATE lop_hoc.cohort_sessions SET attendance_sync_next_at = now() + interval '1 day' WHERE id = $1", [healthy.sessionId]);
    await reconcileDueSessions(h.deps);
    await ageFailure(broken.sessionId, 25);
    await makeDue(healthy.sessionId);

    const failing = harness({
      pool: faultyPool((sql, params) => /attendance_status = 'provisional'/.test(sql) && params[0] === broken.sessionId),
    });
    failing.zoom.reports.set(broken.uuid, 403);
    failing.zoom.reports.set(healthy.uuid, []);
    const summary = await reconcileDueSessions(failing.deps);
    assert.deepEqual([summary.provisional, summary.failed, summary.finalized], [0, 1, 1]);

    const row = await sessionRow(broken.sessionId);
    assert.equal(row.attendance_status, "pending");
    assert.equal(row.attendance_sync_last_error_code, "internal:unknown");
    assert.equal(row.attendance_sync_attempts, 2);
    assert.ok(row.attendance_sync_next_at!.getTime() > Date.now() + 5 * MIN, "buổi hỏng được đẩy lùi, không chiếm đầu hàng đợi nhịp sau");
    assert.equal((await sessionRow(healthy.sessionId)).attendance_status, "final");

    // Nhịp sau (DB đã lành, tới hạn): buổi hỏng chốt provisional như thường.
    await makeDue(broken.sessionId);
    const next = await reconcileDueSessions(h.deps);
    assert.deepEqual([next.provisional, next.failed], [1, 0]);
  });

  it("ghi dấu thử lại cũng lỗi: log mã lỗi, không ném ra ngoài, buổi sau trong batch vẫn chạy", async () => {
    const broken = await scenario({ learners: 1, endedMinutesAgo: 200 });
    const healthy = await scenario({ learners: 1, endedMinutesAgo: 100 });
    const h = harness({
      pool: faultyPool((sql, params) => /attendance_sync_attempts = attendance_sync_attempts \+ 1/.test(sql) && params[0] === broken.sessionId),
    });
    h.zoom.reports.set(broken.uuid, 500);
    h.zoom.reports.set(healthy.uuid, []);
    const summary = await reconcileDueSessions(h.deps);
    assert.deepEqual([summary.failed, summary.finalized], [1, 1]);
    assert.equal((await sessionRow(broken.sessionId)).attendance_sync_attempts, 0, "dấu thử lại không ghi được");
    assert.equal((await sessionRow(healthy.sessionId)).attendance_status, "final");
    assert.ok(h.logs.entries.some((entry) => entry.includes("không ghi được dấu thử lại")));
    assert.ok(!h.logs.entries.some((entry) => entry.includes("db hỏng giả lập")), "log chỉ chứa mã lỗi, không chữ thô");
  });
});

describe("cron", () => {
  it("đẩy Kuma: up khi mọi thứ ổn; down khi buổi vừa chốt provisional; không log chữ tự do", async () => {
    const s = await scenario({ learners: 1 });
    await insertWebhookInterval(s, s.learners[0]!, 0, 90);
    const zoom = fakeZoom();
    zoom.reports.set(s.uuid, 500);
    const logs: LogSink = { entries: [] };
    const pushes: Array<{ status: string; msg: string }> = [];
    const client = new ZoomClient({ accountId: "acc", clientId: "cid", clientSecret: "secret", fetchFn: zoom.fetchFn });
    const done = new Promise<void>((resolve) => {
      const handle = startZoomAttendanceCron({ ...ZOOM_ATTENDANCE_JOB, intervalMs: 3_600_000 }, {
        pool: jobPool,
        logger: sinkLogger(logs),
        zoom: client,
        push: async (status, msg) => {
          pushes.push({ status, msg });
          resolve();
          handle.stop();
        },
      });
    });
    await done;
    assert.equal(pushes.length, 1);
    assert.equal(pushes[0]!.status, "up", "mới lỗi lần đầu, chưa quá 1 giờ");
    assert.match(pushes[0]!.msg, /^finalized=0 provisional=0 failed=1 retrying=1 stuck=0 degraded=0$/);

    await ageFailure(s.sessionId, 25);
    const second: Array<{ status: string; msg: string }> = [];
    await new Promise<void>((resolve) => {
      const handle = startZoomAttendanceCron({ ...ZOOM_ATTENDANCE_JOB, intervalMs: 3_600_000 }, {
        pool: jobPool,
        logger: sinkLogger(logs),
        zoom: client,
        push: async (status, msg) => {
          second.push({ status, msg });
          resolve();
          handle.stop();
        },
      });
    });
    assert.equal(second[0]!.status, "down", "buổi vừa chốt provisional");
    assert.match(second[0]!.msg, /provisional=1/);
    assert.match(second[0]!.msg, /degraded=/);
    assert.ok(logs.entries.every((entry) => !entry.includes(s.uuid)), "log không chứa uuid lượt họp");
  });

  it("buổi lỗi quá 1 giờ ⇒ Kuma down (stuck)", async () => {
    const s = await scenario({ learners: 1 });
    const zoom = fakeZoom();
    zoom.reports.set(s.uuid, 500);
    const client = new ZoomClient({ accountId: "acc", clientId: "cid", clientSecret: "secret", fetchFn: zoom.fetchFn });
    await reconcileDueSessions({ pool: jobPool, zoom: client, logger: sinkLogger({ entries: [] }), config: ZOOM_ATTENDANCE_JOB });
    await ageFailure(s.sessionId, 2);
    const pushes: Array<{ status: string; msg: string }> = [];
    await new Promise<void>((resolve) => {
      const handle = startZoomAttendanceCron({ ...ZOOM_ATTENDANCE_JOB, intervalMs: 3_600_000 }, {
        pool: jobPool,
        logger: sinkLogger({ entries: [] }),
        zoom: client,
        push: async (status, msg) => {
          pushes.push({ status, msg });
          resolve();
          handle.stop();
        },
      });
    });
    assert.equal(pushes[0]!.status, "down");
    assert.match(pushes[0]!.msg, /stuck=1/);
  });
});
