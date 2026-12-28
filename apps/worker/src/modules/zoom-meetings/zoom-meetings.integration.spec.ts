// Job đồng bộ meeting Zoom — DB thật (truy vấn chọn buổi + ghi kết quả) và `ZoomClient` THẬT với `fetch` giả.
// Mọi test dùng chung một DB nên chạy tuần tự trong một file: `findDueZoomSessions` quét toàn bảng, hai file
// cùng seed buổi tới hạn sẽ đụng nhau.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import "dotenv/config";
import { ZoomClient } from "@hnca/zoom-client";
import { Pool } from "pg";
import type { Logger } from "pino";
import { ZOOM_MEETING_SYNC_JOB, ZOOM_MEETING_SYNC_RETRY } from "../../config/constants.js";
import { withTransaction } from "../../db/tx.js";
import {
  findDueZoomSessions,
  recordMeetingCreated,
  recordMeetingUpdated,
  recordSyncFailure,
} from "./zoom-meetings.repository.js";
import type { CronHandle } from "../reconciliation/lease-reclaim.cron.js";
import { startZoomMeetingSync, startZoomMeetingSyncCron } from "./zoom-meetings.cron.js";
import { syncDueZoomMeetings } from "./zoom-meetings.service.js";

const connectionString = process.env.DATABASE_URL ?? "";
if (!/\/[^/?]*test[^/?]*(?:\?|$)/i.test(connectionString)) throw new Error("zoom meetings integration requires DATABASE_URL for a test database");
const pool = new Pool({ connectionString });

after(async () => {
  await pool.end();
});

const FUTURE = (days: number, hhmm = "02:00") => new Date(`2031-06-${String(10 + days).padStart(2, "0")}T${hhmm}:00.000Z`);

function silentLogger(sink: { warns: unknown[][]; errors: unknown[][]; infos: unknown[][] } = { warns: [], errors: [], infos: [] }): Logger {
  return {
    info: (...args: unknown[]) => void sink.infos.push(args),
    warn: (...args: unknown[]) => void sink.warns.push(args),
    error: (...args: unknown[]) => void sink.errors.push(args),
    debug: () => undefined,
  } as unknown as Logger;
}

interface SessionSpec {
  key: string;
  startsAt: Date;
  minutes?: number;
  status?: string;
  lead?: boolean;
  assistantOnly?: boolean;
  meetingId?: string;
  syncedSequence?: number;
  calendarSequence?: number;
  nextAt?: Date;
}

interface Seeded {
  marker: string;
  cohortId: string;
  sessions: Record<string, string>;
}

async function seed(zoomAuto: boolean, specs: SessionSpec[]): Promise<Seeded> {
  const marker = `zm_${randomUUID().slice(0, 8)}`;
  const client = await pool.connect();
  try {
    const course = await client.query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id", [`${marker}-course`, marker]);
    const version = await client.query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $3) RETURNING id", [course.rows[0]!.id, `${marker}-v1`, marker]);
    const cohort = await client.query<{ id: string }>(
      "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, zoom_auto) VALUES ($1, $2, $3, $4, DATE '2031-06-01', $5) RETURNING id",
      [course.rows[0]!.id, version.rows[0]!.id, `${marker}-C`, `Lớp ${marker}`, zoomAuto],
    );
    const user = await client.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Giảng viên Zoom') RETURNING id", [`${marker}@example.invalid`]);
    const sessions: Record<string, string> = {};
    let order = 0;
    for (const spec of specs) {
      order += 1;
      const lesson = await client.query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, $3) RETURNING id", [version.rows[0]!.id, order, `Bài ${order}`]);
      const session = await client.query<{ id: string }>(
        `INSERT INTO lop_hoc.cohort_sessions
           (cohort_id, lesson_id, session_date, duration_minutes, status, calendar_event_uid, calendar_sequence,
            meeting_id, zoom_synced_sequence, zoom_sync_next_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
        [
          cohort.rows[0]!.id,
          lesson.rows[0]!.id,
          spec.startsAt,
          spec.minutes ?? 90,
          spec.status ?? "scheduled",
          `${marker}-${spec.key}@test.invalid`,
          spec.calendarSequence ?? 0,
          spec.meetingId ?? null,
          spec.syncedSequence ?? null,
          spec.nextAt ?? null,
        ],
      );
      sessions[spec.key] = session.rows[0]!.id;
      if (spec.lead || spec.assistantOnly) {
        await client.query(
          "INSERT INTO lop_hoc.session_staff (cohort_session_id, user_id, role, assigned_by) VALUES ($1, $2, $3, $2)",
          [session.rows[0]!.id, user.rows[0]!.id, spec.assistantOnly ? "assistant" : "lead"],
        );
      }
    }
    return { marker, cohortId: cohort.rows[0]!.id, sessions };
  } finally {
    client.release();
  }
}

async function cleanup(marker: string): Promise<void> {
  await pool.query("DELETE FROM lop_hoc.session_staff WHERE cohort_session_id IN (SELECT cs.id FROM lop_hoc.cohort_sessions cs JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id WHERE c.code = $1)", [`${marker}-C`]);
  await pool.query("DELETE FROM lop_hoc.cohort_sessions WHERE cohort_id IN (SELECT id FROM lop_hoc.cohorts WHERE code = $1)", [`${marker}-C`]);
  await pool.query("DELETE FROM lop_hoc.cohorts WHERE code = $1", [`${marker}-C`]);
  await pool.query("DELETE FROM lop_hoc.lessons WHERE curriculum_version_id IN (SELECT id FROM lop_hoc.curriculum_versions WHERE version_code = $1)", [`${marker}-v1`]);
  await pool.query("DELETE FROM lop_hoc.curriculum_versions WHERE version_code = $1", [`${marker}-v1`]);
  await pool.query("DELETE FROM lop_hoc.courses WHERE slug = $1", [`${marker}-course`]);
  await pool.query("DELETE FROM he_thong.nguoi_dung WHERE email = $1", [`${marker}@example.invalid`]);
}

async function row(sessionId: string) {
  return (
    await pool.query<{
      meeting_id: string | null;
      meeting_provider: string | null;
      meeting_url: string | null;
      zoom_synced_sequence: number | null;
      zoom_sync_attempts: number;
      zoom_sync_next_at: Date | null;
      zoom_sync_last_error_code: string | null;
    }>(
      `SELECT meeting_id, meeting_provider, meeting_url, zoom_synced_sequence, zoom_sync_attempts, zoom_sync_next_at, zoom_sync_last_error_code
         FROM lop_hoc.cohort_sessions WHERE id = $1`,
      [sessionId],
    )
  ).rows[0]!;
}

async function passcodeOf(sessionId: string): Promise<string | null> {
  return (await pool.query<{ meeting_passcode: string | null }>("SELECT meeting_passcode FROM lop_hoc.cohort_sessions WHERE id = $1", [sessionId])).rows[0]!.meeting_passcode;
}

async function dueIds(): Promise<string[]> {
  return withTransaction(pool, async (client) => (await findDueZoomSessions(client, 1000)).map((s) => s.sessionId));
}

interface FakeCall {
  method: string;
  path: string;
  authorization: string | undefined;
  body: Record<string, unknown> | undefined;
}

type ZoomHandler = (call: FakeCall, index: number) => Response | Promise<Response>;

function fakeZoom(handler: ZoomHandler) {
  const calls: FakeCall[] = [];
  const fetchFn: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const headers = (init?.headers ?? {}) as Record<string, string>;
    if (url.hostname === "zoom.us") {
      return new Response(JSON.stringify({ access_token: "tok", token_type: "bearer", expires_in: 3600 }), { status: 200 });
    }
    const call: FakeCall = {
      method: init?.method ?? "GET",
      path: url.pathname,
      authorization: headers.Authorization,
      body: typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined,
    };
    calls.push(call);
    return handler(call, calls.length - 1);
  };
  const client = new ZoomClient({ accountId: "acc", clientId: "cid", clientSecret: "secret", fetchFn });
  return { calls, client, fetchFn };
}

const jsonResponse = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

let nextMeetingId = 81_000_000_000;
const created = () => jsonResponse(201, { id: ++nextMeetingId, uuid: `uuid-${nextMeetingId}`, topic: "x", join_url: "https://zoom.us/j/1", start_url: "https://zoom.us/s/1?zak=SECRET", password: "pw-from-zoom" });
const noContent = () => new Response(null, { status: 204 });

function syncDeps(zoom: ZoomClient, extra: { pool?: Pool } = {}) {
  return {
    pool: extra.pool ?? pool,
    zoom,
    hostUserId: "host@example.invalid",
    logger: silentLogger(),
    batchSize: 50,
    retry: ZOOM_MEETING_SYNC_RETRY,
  };
}

// ── Truy vấn chọn buổi ───────────────────────────────────────────────────────────────────────────────────

test("chọn buổi: chỉ buổi lớp zoom_auto, scheduled, tương lai, có lead, tới hạn, và (chưa meeting | job đã tạo mà buổi dời)", async () => {
  const on = await seed(true, [
    { key: "can_tao", startsAt: FUTURE(0), lead: true },
    { key: "khong_lead", startsAt: FUTURE(1) },
    { key: "chi_tro_giang", startsAt: FUTURE(2), assistantOnly: true },
    { key: "da_huy", startsAt: FUTURE(3), lead: true, status: "cancelled" },
    { key: "da_xong", startsAt: FUTURE(4), lead: true, status: "completed" },
    { key: "qua_khu", startsAt: new Date("2020-01-01T02:00:00Z"), lead: true },
    { key: "meeting_nhap_tay", startsAt: FUTURE(5), lead: true, meetingId: "5551234" },
    { key: "da_dong_bo", startsAt: FUTURE(6), lead: true, meetingId: "6661234", syncedSequence: 2, calendarSequence: 2 },
    { key: "da_doi_gio", startsAt: FUTURE(7), lead: true, meetingId: "7771234", syncedSequence: 0, calendarSequence: 1 },
    { key: "cho_thu_lai", startsAt: FUTURE(8), lead: true, nextAt: new Date(Date.now() + 3_600_000) },
    { key: "het_cho", startsAt: FUTURE(9), lead: true, nextAt: new Date(Date.now() - 60_000) },
  ]);
  const off = await seed(false, [{ key: "co_tat", startsAt: FUTURE(10), lead: true }]);
  try {
    const due = new Set(await dueIds());
    const expected = ["can_tao", "da_doi_gio", "het_cho"];
    for (const [key, id] of Object.entries(on.sessions)) {
      assert.equal(due.has(id), expected.includes(key), `buổi "${key}" ${expected.includes(key) ? "phải" : "không được"} được chọn`);
    }
    assert.equal(due.has(off.sessions.co_tat!), false, "lớp tắt zoom_auto không được chọn");

    const found = await withTransaction(pool, (client) => findDueZoomSessions(client, 1000));
    const created_ = found.find((s) => s.sessionId === on.sessions.can_tao)!;
    assert.equal(created_.meetingId, null);
    assert.equal(created_.durationMinutes, 90);
    assert.equal(created_.sessionDate.toISOString(), FUTURE(0).toISOString());
    assert.equal(created_.topic, `Lớp ${on.marker} — Bài 1`);
    const moved = found.find((s) => s.sessionId === on.sessions.da_doi_gio)!;
    assert.equal(moved.meetingId, "7771234");
    assert.equal(moved.calendarSequence, 1);
  } finally {
    await cleanup(on.marker);
    await cleanup(off.marker);
  }
});

test("chọn buổi: sắp theo giờ học và tôn trọng giới hạn batch", async () => {
  const fx = await seed(true, [
    { key: "c", startsAt: FUTURE(3), lead: true },
    { key: "a", startsAt: FUTURE(1), lead: true },
    { key: "b", startsAt: FUTURE(2), lead: true },
  ]);
  try {
    const found = await withTransaction(pool, (client) => findDueZoomSessions(client, 2));
    assert.equal(found.length, 2);
    const mine = found.map((s) => s.sessionId).filter((id) => Object.values(fx.sessions).includes(id));
    assert.deepEqual(mine, [fx.sessions.a, fx.sessions.b].slice(0, mine.length));
  } finally {
    await cleanup(fx.marker);
  }
});

test("ghi kết quả: tạo xong để meeting_url NULL, provider zoom; CAS không đè meeting đã gán; cập nhật không kéo sequence lùi; lỗi tăng số lần", async () => {
  const fx = await seed(true, [
    { key: "moi", startsAt: FUTURE(0), lead: true, calendarSequence: 3 },
    { key: "co_link", startsAt: FUTURE(1), lead: true },
  ]);
  try {
    await pool.query("UPDATE lop_hoc.cohort_sessions SET meeting_url = 'https://zoom.us/j/tay', meeting_passcode = 'tay' WHERE id = $1", [fx.sessions.co_link]);
    const ok = await withTransaction(pool, (c) => recordMeetingCreated(c, { sessionId: fx.sessions.moi!, meetingId: "8100000001", syncedSequence: 3 }));
    assert.equal(ok, true);
    let r = await row(fx.sessions.moi!);
    assert.deepEqual(
      { id: r.meeting_id, provider: r.meeting_provider, url: r.meeting_url, seq: r.zoom_synced_sequence, attempts: r.zoom_sync_attempts, next: r.zoom_sync_next_at, err: r.zoom_sync_last_error_code },
      { id: "8100000001", provider: "zoom", url: null, seq: 3, attempts: 0, next: null, err: null },
    );

    const again = await withTransaction(pool, (c) => recordMeetingCreated(c, { sessionId: fx.sessions.moi!, meetingId: "8100000002", syncedSequence: 3 }));
    assert.equal(again, false, "buổi đã có meeting thì không ghi đè");
    assert.equal((await row(fx.sessions.moi!)).meeting_id, "8100000001");

    assert.equal(await withTransaction(pool, (c) => recordMeetingUpdated(c, { sessionId: fx.sessions.moi!, meetingId: "8100000001", syncedSequence: 5 })), true);
    assert.equal((await row(fx.sessions.moi!)).zoom_synced_sequence, 5);
    await withTransaction(pool, (c) => recordMeetingUpdated(c, { sessionId: fx.sessions.moi!, meetingId: "8100000001", syncedSequence: 4 }));
    assert.equal((await row(fx.sessions.moi!)).zoom_synced_sequence, 5, "nhịp chậm không kéo zoom_synced_sequence lùi");
    assert.equal(
      await withTransaction(pool, (c) => recordMeetingUpdated(c, { sessionId: fx.sessions.moi!, meetingId: "khac", syncedSequence: 9 })),
      false,
      "meeting_id lệch thì không ghi",
    );

    await withTransaction(pool, (c) => recordSyncFailure(c, { sessionId: fx.sessions.moi!, errorCode: "transient:http_503", nextAt: new Date("2031-01-01T00:00:00Z") }));
    await withTransaction(pool, (c) => recordSyncFailure(c, { sessionId: fx.sessions.moi!, errorCode: "terminal:zoom_300", nextAt: new Date("2031-01-02T00:00:00Z") }));
    r = await row(fx.sessions.moi!);
    assert.equal(r.zoom_sync_attempts, 2);
    assert.equal(r.zoom_sync_last_error_code, "terminal:zoom_300");
    assert.equal(r.zoom_sync_next_at?.toISOString(), "2031-01-02T00:00:00.000Z");

    // Buổi có link nhập tay nhưng chưa meeting_id: job thay link bằng meeting do Zoom cấp.
    await withTransaction(pool, (c) => recordMeetingCreated(c, { sessionId: fx.sessions.co_link!, meetingId: "8100000003", syncedSequence: 0 }));
    assert.equal((await row(fx.sessions.co_link!)).meeting_url, null);
  } finally {
    await cleanup(fx.marker);
  }
});

// ── Đồng bộ với ZoomClient thật + fetch giả ──────────────────────────────────────────────────────────────

test("đồng bộ: tạo meeting đúng thiết lập, ghi meeting_id; nhịp sau không gọi Zoom nữa; dời buổi ⇒ PATCH giờ mới", async () => {
  const fx = await seed(true, [{ key: "buoi", startsAt: FUTURE(0, "02:00"), minutes: 120, lead: true }]);
  try {
    const zoom = fakeZoom((call) => (call.method === "POST" ? created() : noContent()));
    const first = await syncDueZoomMeetings(syncDeps(zoom.client));
    assert.equal(first.created, 1);
    assert.equal(first.failed, 0);

    const post = zoom.calls.find((c) => c.method === "POST")!;
    assert.equal(post.path, "/v2/users/host%40example.invalid/meetings");
    assert.equal(post.authorization, "Bearer tok");
    assert.equal(post.body!.start_time, "2031-06-10T02:00:00Z");
    assert.equal(post.body!.duration, 120);
    assert.equal(post.body!.type, 2);
    assert.equal(post.body!.topic, `Lớp ${fx.marker} — Bài 1`);
    assert.equal((post.body!.settings as Record<string, unknown>).auto_recording, "cloud");

    const r = await row(fx.sessions.buoi!);
    assert.equal(r.meeting_id, String(nextMeetingId));
    assert.equal(r.meeting_provider, "zoom");
    assert.equal(r.meeting_url, null);
    assert.equal(r.zoom_synced_sequence, 0);

    const callsBefore = zoom.calls.length;
    const second = await syncDueZoomMeetings(syncDeps(zoom.client));
    assert.deepEqual([second.created, second.updated, second.failed], [0, 0, 0]);
    assert.equal(zoom.calls.length, callsBefore, "buổi đã đồng bộ không được gọi Zoom lại");

    // api dời buổi: session_date đổi + calendar_sequence tăng.
    await pool.query("UPDATE lop_hoc.cohort_sessions SET session_date = $2, calendar_sequence = calendar_sequence + 1 WHERE id = $1", [fx.sessions.buoi, FUTURE(0, "05:30")]);
    const third = await syncDueZoomMeetings(syncDeps(zoom.client));
    assert.equal(third.updated, 1);
    const patch = zoom.calls.find((c) => c.method === "PATCH")!;
    assert.equal(patch.path, `/v2/meetings/${nextMeetingId}`);
    assert.equal(patch.body!.start_time, "2031-06-10T05:30:00Z");
    assert.equal(patch.body!.duration, 120);
    assert.equal((await row(fx.sessions.buoi!)).zoom_synced_sequence, 1);
    assert.equal((await syncDueZoomMeetings(syncDeps(zoom.client))).updated, 0);
  } finally {
    await cleanup(fx.marker);
  }
});

test("dưới role hnca_worker_user thật (TEST_HNCA_WORKER_USER_URL): chọn buổi, tạo meeting, đẩy giờ dời và ghi lỗi chạy trọn trên cohort_sessions (quyền theo cột)", async () => {
  const workerUrl = process.env.TEST_HNCA_WORKER_USER_URL;
  assert.ok(workerUrl, "cần TEST_HNCA_WORKER_USER_URL (kết nối bằng hnca_worker_user)");
  const workerPool = new Pool({ connectionString: workerUrl });
  const fx = await seed(true, [
    { key: "buoi", startsAt: FUTURE(0, "02:00"), minutes: 120, lead: true },
    { key: "loi", startsAt: FUTURE(1, "02:00"), lead: true },
  ]);
  try {
    const { rows: who } = await workerPool.query<{ current_user: string }>("SELECT current_user");
    assert.equal(who[0]!.current_user, "hnca_worker_user");

    // `buoi` tạo được (POST đầu), `loi` nhận 503 (POST sau): findDueZoomSessions + recordMeetingCreated + recordSyncFailure.
    let posts = 0;
    const zoom = fakeZoom((call) => {
      if (call.method !== "POST") return noContent();
      posts += 1;
      return posts === 1 ? created() : jsonResponse(503, { code: 1234, message: "tạm lỗi" });
    });
    const first = await syncDueZoomMeetings(syncDeps(zoom.client, { pool: workerPool }));
    assert.deepEqual([first.created, first.failed], [1, 1]);
    const created1 = await row(fx.sessions.buoi!);
    assert.deepEqual([created1.meeting_provider, created1.meeting_url, created1.zoom_synced_sequence], ["zoom", null, 0]);
    assert.equal(await passcodeOf(fx.sessions.buoi!), "pw-from-zoom", "passcode Zoom trả khi tạo được ghi dưới role worker thật");
    const failed1 = await row(fx.sessions.loi!);
    assert.deepEqual([failed1.zoom_sync_attempts, failed1.zoom_sync_last_error_code], [1, "transient:zoom_1234"]);

    // api dời buổi: recordMeetingUpdated đẩy giờ mới.
    await pool.query("UPDATE lop_hoc.cohort_sessions SET session_date = $2, calendar_sequence = calendar_sequence + 1 WHERE id = $1", [fx.sessions.buoi, FUTURE(0, "05:30")]);
    const second = await syncDueZoomMeetings(syncDeps(zoom.client, { pool: workerPool }));
    assert.equal(second.updated, 1);
    assert.equal((await row(fx.sessions.buoi!)).zoom_synced_sequence, 1);
  } finally {
    await workerPool.end();
    await cleanup(fx.marker);
  }
});

test("đồng bộ: buổi thiếu lead hoặc lớp tắt cờ không gọi Zoom", async () => {
  const on = await seed(true, [{ key: "khong_lead", startsAt: FUTURE(0) }]);
  const off = await seed(false, [{ key: "co_tat", startsAt: FUTURE(1), lead: true }]);
  try {
    const zoom = fakeZoom(() => created());
    const summary = await syncDueZoomMeetings(syncDeps(zoom.client));
    assert.deepEqual([summary.created, summary.updated, summary.failed], [0, 0, 0]);
    assert.equal(zoom.calls.length, 0);
    assert.equal((await row(on.sessions.khong_lead!)).meeting_id, null);
    assert.equal((await row(off.sessions.co_tat!)).meeting_id, null);
  } finally {
    await cleanup(on.marker);
    await cleanup(off.marker);
  }
});

test("đồng bộ: 429 ⇒ ghi next_at theo Retry-After, dừng nhịp (không gọi buổi kế), buổi chưa tới hạn không bị thử lại", async () => {
  const fx = await seed(true, [
    { key: "a", startsAt: FUTURE(0), lead: true },
    { key: "b", startsAt: FUTURE(1), lead: true },
  ]);
  try {
    const zoom = fakeZoom(() => jsonResponse(429, { code: 429, message: "Chữ tự do của Zoom" }, { "Retry-After": "120" }));
    const before = Date.now();
    const summary = await syncDueZoomMeetings(syncDeps(zoom.client));
    assert.equal(summary.failed, 1);
    assert.equal(zoom.calls.length, 1, "429 dừng nhịp, không gọi buổi tiếp theo");
    assert.ok(summary.pausedUntil);
    assert.ok(summary.pausedUntil.getTime() >= before + 119_000 && summary.pausedUntil.getTime() <= Date.now() + 121_000);

    const failed = await row(fx.sessions.a!);
    assert.equal(failed.zoom_sync_attempts, 1);
    assert.equal(failed.zoom_sync_last_error_code, "rate_limited:zoom_429");
    assert.ok(failed.zoom_sync_next_at!.getTime() >= before + 119_000);
    assert.equal((await row(fx.sessions.b!)).zoom_sync_attempts, 0);
    assert.ok(!(await dueIds()).includes(fx.sessions.a!), "buổi đang chờ Retry-After không tới hạn");
  } finally {
    await cleanup(fx.marker);
  }
});

test("đồng bộ: 5xx ⇒ backoff có jitter, mã lỗi enum+số; tới hạn thì thử lại và lần sau thành công xoá dấu lỗi", async () => {
  const fx = await seed(true, [{ key: "a", startsAt: FUTURE(0), lead: true }]);
  try {
    let healthy = false;
    const zoom = fakeZoom(() => (healthy ? created() : jsonResponse(503, { code: 1234, message: "Nguyễn Văn A tự do" })));
    const before = Date.now();
    const summary = await syncDueZoomMeetings(syncDeps(zoom.client));
    assert.equal(summary.failed, 1);
    assert.equal(summary.pausedUntil, undefined);
    let r = await row(fx.sessions.a!);
    assert.equal(r.zoom_sync_attempts, 1);
    assert.equal(r.zoom_sync_last_error_code, "transient:zoom_1234");
    const wait = r.zoom_sync_next_at!.getTime() - before;
    assert.ok(wait >= 0.8 * 60_000 - 1000 && wait <= 1.2 * 60_000 + 1000, `chờ ${wait}ms phải quanh 60s ±20%`);

    const calls = zoom.calls.length;
    await syncDueZoomMeetings(syncDeps(zoom.client));
    assert.equal(zoom.calls.length, calls, "chưa tới hạn thì không gọi lại Zoom");

    healthy = true;
    await pool.query("UPDATE lop_hoc.cohort_sessions SET zoom_sync_next_at = now() - interval '1 second' WHERE id = $1", [fx.sessions.a]);
    assert.equal((await syncDueZoomMeetings(syncDeps(zoom.client))).created, 1);
    r = await row(fx.sessions.a!);
    assert.deepEqual([r.zoom_sync_attempts, r.zoom_sync_next_at, r.zoom_sync_last_error_code], [0, null, null]);
  } finally {
    await cleanup(fx.marker);
  }
});

test("đồng bộ: lỗi terminal (400) chờ trọn trần backoff và không đưa chữ của Zoom vào DB", async () => {
  const fx = await seed(true, [{ key: "a", startsAt: FUTURE(0), lead: true }]);
  try {
    const freeText = "Họ tên Trần Thị B không hợp lệ";
    const zoom = fakeZoom(() => jsonResponse(400, { code: 300, message: freeText }));
    const before = Date.now();
    await syncDueZoomMeetings(syncDeps(zoom.client));
    const r = await row(fx.sessions.a!);
    assert.equal(r.zoom_sync_last_error_code, "terminal:zoom_300");
    assert.ok(r.zoom_sync_next_at!.getTime() >= before + ZOOM_MEETING_SYNC_RETRY.maxMs - 1000);
    const dump = JSON.stringify(r);
    assert.ok(!dump.includes("Trần"), "DB không được chứa chữ tự do của Zoom");
  } finally {
    await cleanup(fx.marker);
  }
});

test("đồng bộ: buổi bị gán meeting ở nơi khác trong lúc job gọi Zoom ⇒ job xoá meeting vừa tạo, không ghi đè", async () => {
  const fx = await seed(true, [{ key: "a", startsAt: FUTURE(0), lead: true }]);
  try {
    const zoom = fakeZoom(async (call) => {
      if (call.method === "POST") {
        await pool.query("UPDATE lop_hoc.cohort_sessions SET meeting_id = 'nhap-tay' WHERE id = $1", [fx.sessions.a]);
        return created();
      }
      return noContent();
    });
    const summary = await syncDueZoomMeetings(syncDeps(zoom.client));
    assert.equal(summary.created, 0);
    assert.deepEqual(zoom.calls.map((c) => c.method), ["POST", "DELETE"]);
    assert.equal(zoom.calls[1]!.path, `/v2/meetings/${nextMeetingId}`);
    assert.equal((await row(fx.sessions.a!)).meeting_id, "nhap-tay");
  } finally {
    await cleanup(fx.marker);
  }
});

test("đồng bộ: tắt zoom_auto GIỮA lúc Zoom tạo meeting và lúc ghi ⇒ buổi không có meeting_id, một lời gọi DELETE, không ghi dấu lỗi", async () => {
  const fx = await seed(true, [{ key: "a", startsAt: FUTURE(0), lead: true }]);
  try {
    const zoom = fakeZoom(async (call) => {
      if (call.method === "POST") {
        // Admin tắt cờ bằng kết nối khác, đã commit, trước khi client trả meeting về cho job.
        await pool.query("UPDATE lop_hoc.cohorts SET zoom_auto = false WHERE id = $1", [fx.cohortId]);
        return created();
      }
      return noContent();
    });
    const summary = await syncDueZoomMeetings(syncDeps(zoom.client));
    assert.deepEqual([summary.created, summary.updated, summary.failed], [0, 0, 0]);
    assert.deepEqual(zoom.calls.map((c) => c.method), ["POST", "DELETE"]);
    assert.equal(zoom.calls[1]!.path, `/v2/meetings/${nextMeetingId}`);
    const r = await row(fx.sessions.a!);
    assert.deepEqual(
      [r.meeting_id, r.meeting_provider, r.zoom_synced_sequence, r.zoom_sync_attempts, r.zoom_sync_next_at, r.zoom_sync_last_error_code],
      [null, null, null, 0, null, null],
      "CAS không khớp ⇒ không ghi gì lên buổi",
    );
    assert.ok(!(await dueIds()).includes(fx.sessions.a!), "lớp đã tắt cờ thì không được chọn lại");
  } finally {
    await cleanup(fx.marker);
  }
});

test("đồng bộ: lần tắt zoom_auto đang dở (chưa commit, giữ khoá lớp) làm bước ghi meeting phải chờ rồi thấy cờ tắt", async () => {
  const fx = await seed(true, [{ key: "a", startsAt: FUTURE(0), lead: true }]);
  const admin = await pool.connect();
  try {
    let adminCommitted = false;
    const zoom = fakeZoom(async (call) => {
      if (call.method === "POST") {
        // Y hệt `PATCH /cohorts/:id/zoom-auto`: khoá dòng lớp, khoá advisory theo lớp, đổi cờ — chưa commit.
        await admin.query("BEGIN");
        await admin.query("SELECT id FROM lop_hoc.cohorts WHERE id = $1 FOR UPDATE", [fx.cohortId]);
        await admin.query("SELECT pg_advisory_xact_lock(hashtext('zoom_cohort'), hashtext($1::text))", [fx.cohortId]);
        await admin.query("UPDATE lop_hoc.cohorts SET zoom_auto = false WHERE id = $1", [fx.cohortId]);
        setTimeout(() => {
          adminCommitted = true;
          void admin.query("COMMIT");
        }, 400);
        return created();
      }
      return noContent();
    });
    const summary = await syncDueZoomMeetings(syncDeps(zoom.client));
    assert.equal(adminCommitted, true, "bước ghi phải đợi lần tắt cờ commit rồi mới chạy");
    assert.deepEqual([summary.created, summary.failed], [0, 0]);
    assert.deepEqual(zoom.calls.map((c) => c.method), ["POST", "DELETE"]);
    assert.equal((await row(fx.sessions.a!)).meeting_id, null);
  } finally {
    await admin.query("ROLLBACK").catch(() => undefined);
    admin.release();
    await cleanup(fx.marker);
  }
});

test("đồng bộ: buổi bị huỷ/hoàn tất giữa lúc Zoom tạo meeting ⇒ không ghi meeting_id, xoá meeting vừa tạo", async () => {
  const fx = await seed(true, [{ key: "a", startsAt: FUTURE(0), lead: true }]);
  try {
    const zoom = fakeZoom(async (call) => {
      if (call.method === "POST") {
        await pool.query("UPDATE lop_hoc.cohort_sessions SET status = 'cancelled' WHERE id = $1", [fx.sessions.a]);
        return created();
      }
      return noContent();
    });
    const summary = await syncDueZoomMeetings(syncDeps(zoom.client));
    assert.deepEqual([summary.created, summary.failed], [0, 0]);
    assert.deepEqual(zoom.calls.map((c) => c.method), ["POST", "DELETE"]);
    assert.equal((await row(fx.sessions.a!)).meeting_id, null);
  } finally {
    await cleanup(fx.marker);
  }
});

test("đồng bộ: ghi DB lỗi sau khi Zoom đã tạo ⇒ xoá meeting mồ côi, ghi mã internal:db_write, không lộ thông báo driver", async () => {
  const fx = await seed(true, [{ key: "a", startsAt: FUTURE(0), lead: true }]);
  try {
    const flakyPool = {
      connect: async () => {
        const client = await pool.connect();
        const originalQuery = client.query;
        const query = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
        (client as unknown as { query: unknown }).query = async (...args: unknown[]) => {
          if (typeof args[0] === "string" && args[0].includes("meeting_provider = 'zoom'")) throw new Error("kết nối DB bí mật vừa đứt");
          return query(...args);
        };
        const release = client.release.bind(client);
        client.release = (err?: Error | boolean) => {
          // Pool tái dùng đúng đối tượng client: trả lại nguyên trạng để test sau không dính lỗi giả.
          (client as unknown as { query: unknown }).query = originalQuery;
          client.release = release;
          release(err);
        };
        return client;
      },
    } as unknown as Pool;
    const zoom = fakeZoom((call) => (call.method === "POST" ? created() : noContent()));
    const sink = { warns: [] as unknown[][], errors: [] as unknown[][], infos: [] as unknown[][] };
    const summary = await syncDueZoomMeetings({ ...syncDeps(zoom.client, { pool: flakyPool }), logger: silentLogger(sink) });
    assert.equal(summary.failed, 1);
    assert.deepEqual(zoom.calls.map((c) => c.method), ["POST", "DELETE"]);
    const r = await row(fx.sessions.a!);
    assert.equal(r.meeting_id, null);
    assert.equal(r.zoom_sync_last_error_code, "internal:db_write");
    assert.ok(!JSON.stringify(sink).includes("bí mật"), "log không được mang thông báo của driver");
  } finally {
    await cleanup(fx.marker);
  }
});

// ── Cron: khoá advisory, Kuma, nối env ───────────────────────────────────────────────────────────────────

async function waitFor(predicate: () => boolean, ms = 8_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("hết giờ chờ điều kiện");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

test("cron: replica khác giữ advisory lock ⇒ nhịp bị bỏ lỡ im lặng, không gọi Zoom, không đẩy Kuma; nhả lock thì chạy", async () => {
  const fx = await seed(true, [{ key: "a", startsAt: FUTURE(0), lead: true }]);
  const holder = await pool.connect();
  try {
    await holder.query("SELECT pg_advisory_lock($1)", [ZOOM_MEETING_SYNC_JOB.lockId]);
    const zoom = fakeZoom(() => created());
    const pushes: Array<[string, string]> = [];
    const handle = startZoomMeetingSyncCron(
      { ...ZOOM_MEETING_SYNC_JOB, intervalMs: 150 },
      { pool, logger: silentLogger(), zoom: zoom.client, hostUserId: "host", push: async (s, m) => void pushes.push([s, m]) },
    );
    try {
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(zoom.calls.length, 0);
      assert.deepEqual(pushes, []);
      await holder.query("SELECT pg_advisory_unlock($1)", [ZOOM_MEETING_SYNC_JOB.lockId]);
      await waitFor(() => pushes.length > 0);
      assert.equal(pushes[0]![0], "up");
      assert.match(pushes[0]![1], /^created=1 updated=0 passcodes=0 failed=0$/);
      assert.equal(handle.consecutiveFailures(), 0);
    } finally {
      handle.stop();
    }
    assert.ok((await row(fx.sessions.a!)).meeting_id);
  } finally {
    await holder.query("SELECT pg_advisory_unlock_all()").catch(() => undefined);
    holder.release();
    await cleanup(fx.marker);
  }
});

test("cron: buổi lỗi ⇒ Kuma down kèm số đếm cố định; 429 ⇒ các nhịp sau tạm nghỉ, không gọi Zoom nữa", async () => {
  const fx = await seed(true, [{ key: "a", startsAt: FUTURE(0), lead: true }]);
  try {
    const zoom = fakeZoom(() => jsonResponse(429, { code: 429, message: "tự do" }, { "Retry-After": "300" }));
    const pushes: Array<[string, string]> = [];
    const handle = startZoomMeetingSyncCron(
      { ...ZOOM_MEETING_SYNC_JOB, intervalMs: 100 },
      { pool, logger: silentLogger(), zoom: zoom.client, hostUserId: "host", push: async (s, m) => void pushes.push([s, m]) },
    );
    try {
      await waitFor(() => pushes.length >= 3);
      assert.deepEqual(pushes[0], ["down", "created=0 updated=0 passcodes=0 failed=1"]);
      assert.ok(pushes.slice(1).every(([s, m]) => s === "down" && m === "rate_limited_paused"));
      assert.equal(zoom.calls.length, 1, "đang nghỉ vì 429 thì không gọi Zoom thêm");
      assert.ok(handle.consecutiveFailures() >= 1);
    } finally {
      handle.stop();
    }
  } finally {
    await cleanup(fx.marker);
  }
});

/**
 * Pool bọc để test giữ một nhịp ở `pool.connect()` (trước khi nó giữ advisory lock) cho tới khi gọi `release()`.
 * `lockResults` ghi kết quả `pg_try_advisory_lock` của lock job; `done` mở khi nhịp trả kết nối lần đầu.
 */
function gatedPool() {
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  let finished!: () => void;
  const done = new Promise<void>((resolve) => (finished = resolve));
  const lockResults: boolean[] = [];
  const gated = new Proxy(pool, {
    get(target, prop, receiver) {
      if (prop !== "connect") return Reflect.get(target, prop, receiver) as unknown;
      return async () => {
        await gate;
        const client = await target.connect();
        const originalQuery = client.query;
        const query = client.query.bind(client) as (...args: unknown[]) => Promise<{ rows: Array<{ locked?: boolean }> }>;
        (client as unknown as { query: typeof query }).query = async (...args: unknown[]) => {
          const result = await query(...args);
          if (typeof args[0] === "string" && args[0].includes("pg_try_advisory_lock") && (args[1] as unknown[] | undefined)?.[0] === ZOOM_MEETING_SYNC_JOB.lockId) lockResults.push(result.rows[0]?.locked === true);
          return result;
        };
        const release = client.release.bind(client);
        client.release = (err?: Error | boolean) => {
          // Pool tái dùng đúng đối tượng client: trả lại nguyên trạng để lần mượn sau không bị ghi nhầm.
          (client as unknown as { query: unknown }).query = originalQuery;
          client.release = release;
          release(err);
          finished();
        };
        return client;
      };
    },
  });
  return { pool: gated, release: open, done, lockResults };
}

/** Chờ tới khi không còn nhịp nào giữ advisory lock của job: mọi việc ghi/gọi Zoom của nhịp đã xong. */
async function waitLockFree(): Promise<void> {
  const client = await pool.connect();
  try {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const { rows } = await client.query<{ locked: boolean }>("SELECT pg_try_advisory_lock($1) AS locked", [ZOOM_MEETING_SYNC_JOB.lockId]);
      if (rows[0]!.locked) {
        await client.query("SELECT pg_advisory_unlock($1)", [ZOOM_MEETING_SYNC_JOB.lockId]);
        return;
      }
      if (Date.now() > deadline) throw new Error("hết giờ chờ nhịp cron nhả advisory lock");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  } finally {
    client.release();
  }
}

test("cron: stop() đến khi nhịp còn chờ kết nối ⇒ giữ được lock rồi vẫn không gọi Zoom, không ghi meeting, không đẩy Kuma; đối chứng không stop ⇒ có chạy", async () => {
  const fx = await seed(true, [{ key: "a", startsAt: FUTURE(0), lead: true }]);
  let handle: CronHandle | undefined;
  try {
    // Đối chứng: không stop ⇒ nhịp bị giữ lại rồi thả ra chắc chắn tạo meeting.
    const control = gatedPool();
    const controlZoom = fakeZoom(() => created());
    const controlPushes: Array<[string, string]> = [];
    handle = startZoomMeetingSyncCron(
      { ...ZOOM_MEETING_SYNC_JOB, intervalMs: 3_600_000 },
      { pool: control.pool, logger: silentLogger(), zoom: controlZoom.client, hostUserId: "host", push: async (s, m) => void controlPushes.push([s, m]) },
    );
    assert.equal((await row(fx.sessions.a!)).meeting_id, null, "nhịp đang bị giữ ở connect() thì chưa ghi gì");
    control.release();
    await control.done;
    await waitLockFree();
    await waitFor(() => controlPushes.length > 0);
    assert.deepEqual(control.lockResults, [true]);
    assert.ok(controlZoom.calls.length > 0, "đối chứng: nhịp không bị stop phải gọi Zoom");
    assert.ok((await row(fx.sessions.a!)).meeting_id, "đối chứng: nhịp không bị stop phải ghi meeting_id");
    handle.stop();
    await waitLockFree();
    await pool.query("UPDATE lop_hoc.cohort_sessions SET meeting_id = NULL, meeting_provider = NULL, zoom_synced_sequence = NULL, zoom_sync_next_at = NULL WHERE id = $1", [fx.sessions.a]);

    // Ca chính: stop() trong lúc nhịp còn chờ kết nối, rồi mới thả.
    const held = gatedPool();
    const zoom = fakeZoom(() => created());
    const pushes: Array<[string, string]> = [];
    handle = startZoomMeetingSyncCron(
      { ...ZOOM_MEETING_SYNC_JOB, intervalMs: 3_600_000 },
      { pool: held.pool, logger: silentLogger(), zoom: zoom.client, hostUserId: "host", push: async (s, m) => void pushes.push([s, m]) },
    );
    handle.stop();
    held.release();
    await held.done;
    await waitLockFree();
    assert.deepEqual(held.lockResults, [true], "nhịp phải thật sự giữ được lock (không phải gặp lock bận)");
    assert.equal(zoom.calls.length, 0, "đã stop ⇒ không gọi Zoom");
    assert.equal((await row(fx.sessions.a!)).meeting_id, null, "đã stop ⇒ không ghi meeting_id");
    assert.deepEqual(pushes, [], "đã stop ⇒ không đẩy Kuma");
  } finally {
    handle?.stop();
    await waitLockFree();
    await cleanup(fx.marker);
  }
});

test("nối env: thiếu bất kỳ biến Zoom nào ⇒ không chạy job, log cảnh báo một lần, không ném", () => {
  const full = { ZOOM_ACCOUNT_ID: "a", ZOOM_CLIENT_ID: "c", ZOOM_CLIENT_SECRET: "s", ZOOM_HOST_USER_ID: "h", KUMA_ZOOM_MEETINGS_PUSH_URL: undefined, CF_ACCESS_CLIENT_ID: undefined, CF_ACCESS_CLIENT_SECRET: undefined };
  for (const missing of ["ZOOM_ACCOUNT_ID", "ZOOM_CLIENT_ID", "ZOOM_CLIENT_SECRET", "ZOOM_HOST_USER_ID"] as const) {
    const sink = { warns: [] as unknown[][], errors: [] as unknown[][], infos: [] as unknown[][] };
    const handle = startZoomMeetingSync({ ...full, [missing]: undefined }, pool, silentLogger(sink));
    assert.equal(handle, undefined, `thiếu ${missing}`);
    assert.equal(sink.warns.length, 1);
    assert.match(String(sink.warns[0]![1]), /KHÔNG chạy/);
  }
});

test("nối env: đủ biến ⇒ ZoomClient dùng đúng credential từ env, job tạo meeting, cảnh báo chưa có Kuma một lần", async () => {
  const fx = await seed(true, [{ key: "a", startsAt: FUTURE(0), lead: true }]);
  try {
    const seen: Array<{ url: string; auth: string | undefined }> = [];
    const fetchFn: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      seen.push({ url: `${url.hostname}${url.pathname}${url.search}`, auth: (init?.headers as Record<string, string> | undefined)?.Authorization });
      if (url.hostname === "zoom.us") return new Response(JSON.stringify({ access_token: "tok-env", token_type: "bearer", expires_in: 3600 }), { status: 200 });
      return created();
    };
    const sink = { warns: [] as unknown[][], errors: [] as unknown[][], infos: [] as unknown[][] };
    const handle = startZoomMeetingSync(
      { ZOOM_ACCOUNT_ID: "acc-env", ZOOM_CLIENT_ID: "cid-env", ZOOM_CLIENT_SECRET: "sec-env", ZOOM_HOST_USER_ID: "host-env", KUMA_ZOOM_MEETINGS_PUSH_URL: undefined, CF_ACCESS_CLIENT_ID: undefined, CF_ACCESS_CLIENT_SECRET: undefined },
      pool,
      silentLogger(sink),
      fetchFn,
    );
    assert.ok(handle);
    try {
      await waitFor(() => seen.some((s) => s.url.startsWith("api.zoom.us")));
      await waitFor(() => sink.infos.length > 0);
    } finally {
      handle.stop();
    }
    assert.equal(seen[0]!.url, "zoom.us/oauth/token?grant_type=account_credentials&account_id=acc-env");
    assert.equal(seen[0]!.auth, `Basic ${Buffer.from("cid-env:sec-env").toString("base64")}`);
    assert.equal(seen[1]!.url, "api.zoom.us/v2/users/host-env/meetings");
    assert.equal(seen[1]!.auth, "Bearer tok-env");
    assert.equal(sink.warns.length, 1, "chưa có KUMA_ZOOM_MEETINGS_PUSH_URL ⇒ đúng một cảnh báo");
    assert.ok((await row(fx.sessions.a!)).meeting_id);
  } finally {
    await cleanup(fx.marker);
  }
});

// ── Passcode của meeting do job tạo ───────────────────────────────────────────────────────────────────────

const getMeetingBody = (id: string, password?: string) => jsonResponse(200, { id: Number(id), uuid: `uuid-${id}`, topic: "x", ...(password === undefined ? {} : { password }) });

test("passcode: tạo meeting xong ghi password Zoom trả về vào meeting_passcode, không đè passcode đã có, không lộ vào log", async () => {
  const fx = await seed(true, [{ key: "moi", startsAt: FUTURE(0), lead: true }]);
  try {
    const sink = { warns: [] as unknown[][], errors: [] as unknown[][], infos: [] as unknown[][] };
    const zoom = fakeZoom(() => created());
    const summary = await syncDueZoomMeetings({ ...syncDeps(zoom.client), logger: silentLogger(sink) });
    assert.equal(summary.created, 1);
    assert.equal(await passcodeOf(fx.sessions.moi!), "pw-from-zoom");
    assert.doesNotMatch(JSON.stringify([sink.warns, sink.errors, sink.infos]), /pw-from-zoom/);
    // Nhịp sau không gọi Zoom: đã có passcode nên không bị chọn bù.
    const callsBefore = zoom.calls.length;
    await syncDueZoomMeetings(syncDeps(zoom.client));
    assert.equal(zoom.calls.length, callsBefore);
  } finally {
    await cleanup(fx.marker);
  }
});

test("passcode: ghi passcode lỗi (vd. thiếu quyền cột) KHÔNG làm mất meeting vừa tạo; nhịp sau bù lại từ Zoom", async () => {
  const fx = await seed(true, [{ key: "moi", startsAt: FUTURE(0), lead: true }]);
  try {
    let breakPasscode = true;
    const breakingPool = {
      connect: async () => {
        const client = await pool.connect();
        const query = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
        (client as unknown as { query: unknown }).query = (...args: unknown[]) =>
          breakPasscode && /SET meeting_passcode = \$3/.test(String(typeof args[0] === "string" ? args[0] : ""))
            ? Promise.reject(new Error("permission denied for table cohort_sessions"))
            : query(...args);
        return client;
      },
    } as unknown as Pool;
    const sink = { warns: [] as unknown[][], errors: [] as unknown[][], infos: [] as unknown[][] };
    const zoom = fakeZoom((call) => (call.method === "POST" ? created() : getMeetingBody(call.path.split("/").pop()!, "pw-bu-lai")));
    const first = await syncDueZoomMeetings({ ...syncDeps(zoom.client, { pool: breakingPool }), logger: silentLogger(sink) });
    assert.equal(first.created, 1, "meeting vẫn được ghi");
    assert.ok((await row(fx.sessions.moi!)).meeting_id !== null);
    assert.equal(await passcodeOf(fx.sessions.moi!), null);
    assert.doesNotMatch(JSON.stringify(sink.warns), /permission denied|pw-from-zoom/);
    // Cùng nhịp đó bước bù passcode cũng gặp lỗi ghi: chỉ log, không cộng failed, không đụng cột backoff đồng bộ meeting.
    assert.equal(first.failed, 0);
    const afterFirst = await row(fx.sessions.moi!);
    assert.deepEqual([afterFirst.zoom_sync_attempts, afterFirst.zoom_sync_next_at, afterFirst.zoom_sync_last_error_code], [0, null, null]);
    breakPasscode = false;
    const second = await syncDueZoomMeetings(syncDeps(zoom.client));
    assert.equal(second.passcodesFilled, 1);
    assert.equal(await passcodeOf(fx.sessions.moi!), "pw-bu-lai");
  } finally {
    await cleanup(fx.marker);
  }
});

test("bù passcode: chỉ buổi do job tạo, lớp zoom_auto, scheduled, chưa diễn ra, chưa có passcode; không đè passcode nhập tay", async () => {
  const fx = await seed(true, [
    { key: "can_bu", startsAt: FUTURE(0), lead: true, meetingId: "8200000001", syncedSequence: 0 },
    { key: "tay", startsAt: FUTURE(1), lead: true, meetingId: "8200000002" },
    { key: "da_co", startsAt: FUTURE(2), lead: true, meetingId: "8200000003", syncedSequence: 0 },
    { key: "da_huy", startsAt: FUTURE(3), lead: true, meetingId: "8200000004", syncedSequence: 0, status: "cancelled" },
    { key: "da_qua", startsAt: new Date("2020-01-01T00:00:00Z"), lead: true, meetingId: "8200000005", syncedSequence: 0 },
  ]);
  const off = await seed(false, [{ key: "tat_co", startsAt: FUTURE(5), lead: true, meetingId: "8200000007", syncedSequence: 0 }]);
  try {
    await pool.query("UPDATE lop_hoc.cohort_sessions SET meeting_passcode = 'nhap-tay' WHERE id = $1", [fx.sessions.da_co]);
    const zoom = fakeZoom((call) => getMeetingBody(call.path.split("/").pop()!, "tu-zoom"));
    const summary = await syncDueZoomMeetings(syncDeps(zoom.client));
    assert.equal(summary.passcodesFilled, 1);
    assert.deepEqual(zoom.calls.map((call) => `${call.method} ${call.path}`), ["GET /v2/meetings/8200000001"]);
    assert.equal(await passcodeOf(fx.sessions.can_bu!), "tu-zoom");
    for (const key of ["tay", "da_huy", "da_qua"]) assert.equal(await passcodeOf(fx.sessions[key]!), null, key);
    assert.equal(await passcodeOf(fx.sessions.da_co!), "nhap-tay");
    assert.equal(await passcodeOf(off.sessions.tat_co!), null);
  } finally {
    await cleanup(fx.marker);
    await cleanup(off.marker);
  }
});

test("bù passcode: Zoom lỗi ⇒ chỉ log + backoff trong bộ nhớ, không cộng failed, không đụng cột backoff đồng bộ; tạo meeting cùng nhịp vẫn thành; Zoom không có passcode ⇒ không hỏi lại ở nhịp sau", async () => {
  const fx = await seed(true, [
    { key: "moi", startsAt: FUTURE(0), lead: true },
    { key: "loi", startsAt: FUTURE(1), lead: true, meetingId: "8300000001", syncedSequence: 0 },
    { key: "khong_pw", startsAt: FUTURE(2), lead: true, meetingId: "8300000002", syncedSequence: 0 },
  ]);
  try {
    const zoom = fakeZoom((call) => {
      if (call.method === "POST") return created();
      if (call.path.endsWith("/8300000001")) return jsonResponse(503, { code: 1234, message: "tạm lỗi" });
      return getMeetingBody(call.path.split("/").pop()!);
    });
    const sink = { warns: [] as unknown[][], errors: [] as unknown[][], infos: [] as unknown[][] };
    const askAgain = new Map<string, number>();
    const deps = { ...syncDeps(zoom.client), logger: silentLogger(sink), passcodeAskAgainAt: askAgain };
    const first = await syncDueZoomMeetings(deps);
    assert.equal(first.created, 1, "buổi mới vẫn được tạo");
    assert.equal(first.failed, 0, "lỗi bù passcode không cộng failed (Kuma không down)");
    assert.equal(first.pausedUntil, undefined);
    const failed = await row(fx.sessions.loi!);
    assert.deepEqual([failed.zoom_sync_attempts, failed.zoom_sync_next_at, failed.zoom_sync_last_error_code], [0, null, null], "không đụng cột backoff đồng bộ meeting");
    assert.ok(askAgain.has(fx.sessions.loi!), "backoff nằm trong bộ nhớ");
    assert.ok(sink.warns.some((args) => /bù passcode lỗi/.test(String(args[1]))), "có log cảnh báo");
    assert.equal(await passcodeOf(fx.sessions.khong_pw!), null);

    const gets = () => zoom.calls.filter((call) => call.method === "GET").length;
    const before = gets();
    await syncDueZoomMeetings(deps);
    assert.equal(gets(), before, "loi đang backoff trong bộ nhớ, khong_pw đã hỏi rồi ⇒ không gọi Zoom nữa");
  } finally {
    await cleanup(fx.marker);
  }
});

test("bù passcode lỗi KHÔNG làm trễ việc đẩy giờ của buổi bị dời sau đó", async () => {
  const fx = await seed(true, [{ key: "a", startsAt: FUTURE(0), lead: true, meetingId: "8310000001", syncedSequence: 0 }]);
  try {
    const zoom = fakeZoom((call) => (call.method === "GET" ? jsonResponse(503, { code: 1234, message: "tạm lỗi" }) : noContent()));
    const askAgain = new Map<string, number>();
    const deps = { ...syncDeps(zoom.client), passcodeAskAgainAt: askAgain };
    const first = await syncDueZoomMeetings(deps);
    assert.deepEqual([first.updated, first.failed], [0, 0]);
    assert.ok(askAgain.has(fx.sessions.a!));
    await pool.query("UPDATE lop_hoc.cohort_sessions SET session_date = $2, calendar_sequence = calendar_sequence + 1 WHERE id = $1", [fx.sessions.a, FUTURE(0, "05:30")]);
    const second = await syncDueZoomMeetings(deps);
    assert.deepEqual([second.updated, second.failed], [1, 0], "buổi dời được đẩy giờ ngay nhịp sau, không chờ backoff của bù passcode");
    assert.equal((await row(fx.sessions.a!)).zoom_synced_sequence, 1);
    assert.ok(zoom.calls.some((call) => call.method === "PATCH"));
  } finally {
    await cleanup(fx.marker);
  }
});

test("bù passcode: 429 ⇒ nghỉ bước bù (không gọi buổi kế), không đặt pausedUntil, không cộng failed, không đụng cột backoff", async () => {
  const fx = await seed(true, [
    { key: "a", startsAt: FUTURE(0), lead: true, meetingId: "8400000001", syncedSequence: 0 },
    { key: "b", startsAt: FUTURE(1), lead: true, meetingId: "8400000002", syncedSequence: 0 },
  ]);
  try {
    const zoom = fakeZoom(() => jsonResponse(429, { code: 429, message: "slow" }, { "retry-after": "120" }));
    const summary = await syncDueZoomMeetings(syncDeps(zoom.client));
    assert.equal(summary.pausedUntil, undefined);
    assert.equal(summary.failed, 0);
    assert.equal(zoom.calls.length, 1, "không gọi buổi kế sau khi bị 429");
    const r = await row(fx.sessions.a!);
    assert.deepEqual([r.zoom_sync_attempts, r.zoom_sync_next_at], [0, null]);
  } finally {
    await cleanup(fx.marker);
  }
});

test("bù passcode dưới role hnca_worker_user thật: chọn và ghi meeting_passcode chạy được với quyền theo cột", async () => {
  const workerUrl = process.env.TEST_HNCA_WORKER_USER_URL;
  assert.ok(workerUrl, "cần TEST_HNCA_WORKER_USER_URL");
  const workerPool = new Pool({ connectionString: workerUrl });
  const fx = await seed(true, [{ key: "a", startsAt: FUTURE(0), lead: true, meetingId: "8500000001", syncedSequence: 0 }]);
  try {
    const zoom = fakeZoom((call) => getMeetingBody(call.path.split("/").pop()!, "pw-worker"));
    const summary = await syncDueZoomMeetings(syncDeps(zoom.client, { pool: workerPool }));
    assert.equal(summary.passcodesFilled, 1);
    assert.equal(await passcodeOf(fx.sessions.a!), "pw-worker");
  } finally {
    await workerPool.end();
    await cleanup(fx.marker);
  }
});
