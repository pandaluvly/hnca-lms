// Job đối soát registrant Zoom — DB thật (tập mong muốn, ghi kết quả) và `ZoomClient` THẬT với `fetch` giả.
// Mọi test dùng chung một DB nên chạy tuần tự trong một file; mỗi test seed lớp riêng (marker) và dọn sau.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import "dotenv/config";
import { ZoomClient } from "@hnca/zoom-client";
import { Pool } from "pg";
import type { Logger } from "pino";
import { ZOOM_REGISTRANT_SYNC_JOB, ZOOM_REGISTRANT_SYNC_RETRY } from "../../config/constants.js";
import { withTransaction } from "../../db/tx.js";
import type { CronHandle } from "../reconciliation/lease-reclaim.cron.js";
import { startZoomRegistrantSync, startZoomRegistrantSyncCron } from "./zoom-registrants.cron.js";
import { reconcileRegistrantRows } from "./zoom-registrants.repository.js";
import { syncZoomRegistrants } from "./zoom-registrants.service.js";

const connectionString = process.env.DATABASE_URL ?? "";
if (!/\/[^/?]*test[^/?]*(?:\?|$)/i.test(connectionString)) throw new Error("zoom registrants integration requires DATABASE_URL for a test database");
const pool = new Pool({ connectionString });

after(async () => {
  await pool.end();
});

const FUTURE = (days: number, hhmm = "02:00") => new Date(`2031-07-${String(10 + days).padStart(2, "0")}T${hhmm}:00.000Z`);
const PAST = new Date("2020-01-01T02:00:00.000Z");

/** Mọi dòng log của file này đi qua đây để test cuối kiểm không có dữ liệu cá nhân hay chữ của Zoom. */
const allLogs: unknown[][] = [];

function logger(): Logger {
  return {
    info: (...args: unknown[]) => void allLogs.push(args),
    warn: (...args: unknown[]) => void allLogs.push(args),
    error: (...args: unknown[]) => void allLogs.push(args),
    debug: () => undefined,
  } as unknown as Logger;
}

interface Fixture {
  marker: string;
  cohortId: string;
  versionId: string;
  sessions: Record<string, string>;
  learners: Learner[];
}

interface Learner {
  userId: string;
  enrollmentId: string;
  email: string;
  name: string;
}

async function seedCohort(zoomAuto: boolean): Promise<Fixture> {
  const marker = `zr_${randomUUID().slice(0, 8)}`;
  const course = await pool.query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id", [`${marker}-course`, marker]);
  const version = await pool.query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $3) RETURNING id", [course.rows[0]!.id, `${marker}-v1`, marker]);
  const cohort = await pool.query<{ id: string }>(
    "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, zoom_auto) VALUES ($1, $2, $3, $4, DATE '2031-07-01', $5) RETURNING id",
    [course.rows[0]!.id, version.rows[0]!.id, `${marker}-C`, `Lớp ${marker}`, zoomAuto],
  );
  return { marker, cohortId: cohort.rows[0]!.id, versionId: version.rows[0]!.id, sessions: {}, learners: [] };
}

interface SessionSpec {
  startsAt: Date;
  minutes?: number;
  status?: string;
  meetingId?: string | null;
  /** `null` = meeting nhập tay (job T2 không đụng). Mặc định: do job T2 tạo. */
  synced?: number | null;
}

async function addSession(fx: Fixture, key: string, spec: SessionSpec): Promise<string> {
  const order = Object.keys(fx.sessions).length + 1;
  const lesson = await pool.query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, $3) RETURNING id", [fx.versionId, order, `Bài ${order}`]);
  const meetingId = spec.meetingId === undefined ? `8${Math.floor(100_000_000 + Math.random() * 899_999_999)}` : spec.meetingId;
  const synced = spec.synced === undefined ? (meetingId === null ? null : 0) : spec.synced;
  const session = await pool.query<{ id: string }>(
    `INSERT INTO lop_hoc.cohort_sessions
       (cohort_id, lesson_id, session_date, duration_minutes, status, calendar_event_uid, meeting_id, meeting_provider, zoom_synced_sequence)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [
      fx.cohortId,
      lesson.rows[0]!.id,
      spec.startsAt,
      spec.minutes ?? 90,
      spec.status ?? "scheduled",
      `${fx.marker}-${key}@test.invalid`,
      meetingId,
      meetingId === null ? null : "zoom",
      synced,
    ],
  );
  fx.sessions[key] = session.rows[0]!.id;
  return session.rows[0]!.id;
}

async function meetingOf(fx: Fixture, key: string): Promise<string> {
  return (await pool.query<{ meeting_id: string }>("SELECT meeting_id FROM lop_hoc.cohort_sessions WHERE id = $1", [fx.sessions[key]])).rows[0]!.meeting_id;
}

async function addLearner(fx: Fixture, status = "active", name?: string): Promise<Learner> {
  const n = fx.learners.length + 1;
  const email = `${fx.marker}-${n}@example.invalid`;
  const display = name ?? `Học viên ${n} ${fx.marker}`;
  const user = await pool.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id", [email, display]);
  const enrollment = await pool.query<{ id: string }>(
    "INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, $3, now()) RETURNING id",
    [user.rows[0]!.id, fx.cohortId, status],
  );
  const learner = { userId: user.rows[0]!.id, enrollmentId: enrollment.rows[0]!.id, email, name: display };
  fx.learners.push(learner);
  return learner;
}

async function setEnrollment(learner: Learner, status: string): Promise<void> {
  await pool.query("UPDATE lop_hoc.enrollments SET status = $2 WHERE id = $1", [learner.enrollmentId, status]);
}

async function cleanup(fx: Fixture): Promise<void> {
  const sessionIds = `SELECT cs.id FROM lop_hoc.cohort_sessions cs WHERE cs.cohort_id = $1`;
  await pool.query(`DELETE FROM lop_hoc.zoom_registrants WHERE cohort_session_id IN (${sessionIds})`, [fx.cohortId]);
  await pool.query("DELETE FROM lop_hoc.enrollments WHERE cohort_id = $1", [fx.cohortId]);
  await pool.query("DELETE FROM lop_hoc.cohort_sessions WHERE cohort_id = $1", [fx.cohortId]);
  await pool.query("DELETE FROM lop_hoc.cohorts WHERE id = $1", [fx.cohortId]);
  await pool.query("DELETE FROM lop_hoc.lessons WHERE curriculum_version_id = $1", [fx.versionId]);
  await pool.query("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [fx.versionId]);
  await pool.query("DELETE FROM lop_hoc.courses WHERE slug = $1", [`${fx.marker}-course`]);
  await pool.query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])", [fx.learners.map((l) => l.userId)]);
}

interface RegRow {
  session: string;
  email: string;
  status: string;
  registrant_id: string | null;
  join_url: string | null;
  attempts: number;
  last_error_code: string | null;
  next_attempt_at: Date | null;
}

async function regs(fx: Fixture, sessionKey?: string): Promise<RegRow[]> {
  const { rows } = await pool.query<RegRow>(
    `SELECT cs.id::text AS session, u.email, r.status, r.registrant_id, r.join_url, r.attempts, r.last_error_code, r.next_attempt_at
       FROM lop_hoc.zoom_registrants r
       JOIN lop_hoc.cohort_sessions cs ON cs.id = r.cohort_session_id
       JOIN lop_hoc.enrollments e ON e.id = r.enrollment_id
       JOIN he_thong.nguoi_dung u ON u.id = e.user_id
      WHERE cs.cohort_id = $1 AND ($2::bigint IS NULL OR cs.id = $2)
      ORDER BY e.id, cs.id`,
    [fx.cohortId, sessionKey ? fx.sessions[sessionKey] : null],
  );
  return rows;
}

const statusOf = async (fx: Fixture, learner: Learner, sessionKey: string): Promise<RegRow> => {
  const row = (await regs(fx, sessionKey)).find((r) => r.email === learner.email);
  assert.ok(row, `thiếu dòng registrant của ${learner.email}`);
  return row;
};

interface FakeCall {
  method: string;
  path: string;
  meetingId: string;
  body: Record<string, unknown>;
}

/** Trả `undefined` ⇒ dùng hành vi mặc định của Zoom giả. */
type ZoomOverride = (call: FakeCall, index: number) => Response | undefined;

const jsonResponse = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** Zoom thật cấp registrant_id riêng cho từng meeting; id giả cũng phải khác nhau giữa các meeting. */
const registrantIdOf = (meetingId: string, email: string) => `reg_${meetingId}_${email.split("@")[0]}`;
const joinUrlOf = (meetingId: string, email: string) => `https://zoom.us/w/${meetingId}?tk=${encodeURIComponent(email)}`;

function fakeZoom(override: ZoomOverride = () => undefined) {
  const calls: FakeCall[] = [];
  const fetchFn: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === "zoom.us") {
      return new Response(JSON.stringify({ access_token: "tok", token_type: "bearer", expires_in: 3600 }), { status: 200 });
    }
    const call: FakeCall = {
      method: init?.method ?? "GET",
      path: url.pathname,
      meetingId: /\/meetings\/(\d+)\//.exec(url.pathname)?.[1] ?? "",
      body: typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {},
    };
    calls.push(call);
    const custom = override(call, calls.length - 1);
    if (custom) return custom;
    if (call.path.endsWith("/batch_registrants")) {
      const registrants = (call.body.registrants as Array<{ email: string }>).map((r) => ({
        email: r.email,
        registrant_id: registrantIdOf(call.meetingId, r.email),
        join_url: joinUrlOf(call.meetingId, r.email),
      }));
      return jsonResponse(201, { registrants });
    }
    if (call.path.endsWith("/registrants/status")) return new Response(null, { status: 204 });
    return jsonResponse(404, { code: 3001 });
  };
  const client = new ZoomClient({ accountId: "acc", clientId: "cid", clientSecret: "secret", fetchFn });
  return { calls, client, fetchFn, batches: () => calls.filter((c) => c.path.endsWith("/batch_registrants")), statuses: () => calls.filter((c) => c.path.endsWith("/registrants/status")) };
}

function deps(zoom: ZoomClient, extra: { maxCallsPerTick?: number; pool?: Pool } = {}) {
  return {
    pool: extra.pool ?? pool,
    zoom,
    logger: logger(),
    maxCallsPerTick: extra.maxCallsPerTick ?? 50,
    retry: ZOOM_REGISTRANT_SYNC_RETRY,
  };
}

const emailsOf = (call: FakeCall) => (call.body.registrants as Array<{ email: string }>).map((r) => r.email);

// ── Tập mong muốn ────────────────────────────────────────────────────────────────────────────────────────

test("tập mong muốn: chỉ (buổi Zoom job tạo, scheduled, chưa kết thúc) × ghi danh active của lớp bật zoom_auto", async () => {
  const on = await seedCohort(true);
  const off = await seedCohort(false);
  try {
    await addSession(on, "du_dieu_kien", { startsAt: FUTURE(0) });
    await addSession(on, "du_dieu_kien_2", { startsAt: FUTURE(1) });
    await addSession(on, "chua_co_meeting", { startsAt: FUTURE(2), meetingId: null });
    await addSession(on, "da_qua", { startsAt: PAST });
    await addSession(on, "da_huy", { startsAt: FUTURE(3), status: "cancelled" });
    await addSession(on, "da_xong", { startsAt: FUTURE(4), status: "completed" });
    await addSession(on, "meeting_nhap_tay", { startsAt: FUTURE(5), synced: null });
    await addSession(off, "co_tat", { startsAt: FUTURE(0) });

    const active = await addLearner(on, "active");
    const active2 = await addLearner(on, "active");
    await addLearner(on, "suspended");
    await addLearner(on, "refunded");
    await addLearner(on, "deferred");
    await addLearner(on, "pending");
    await addLearner(on, "withdrawn");
    await addLearner(on, "transferred");
    await addLearner(on, "completed");
    await addLearner(off, "active");

    const counts = await withTransaction(pool, (client) => reconcileRegistrantRows(client));
    assert.ok(counts.seeded >= 4);

    const rows = await regs(on);
    const pairs = rows.map((r) => `${r.session}:${r.email}`).sort();
    const expected = [on.sessions.du_dieu_kien!, on.sessions.du_dieu_kien_2!]
      .flatMap((session) => [active, active2].map((l) => `${session}:${l.email}`))
      .sort();
    assert.deepEqual(pairs, expected, "chỉ hai buổi đủ điều kiện × hai học viên active");
    assert.ok(rows.every((r) => r.status === "pending" && r.registrant_id === null && r.join_url === null));
    assert.deepEqual(await regs(off), [], "lớp tắt zoom_auto không có dòng nào");

    const again = await withTransaction(pool, (client) => reconcileRegistrantRows(client));
    assert.equal(again.seeded, 0, "chạy lại không chèn thêm");
    assert.equal((await regs(on)).length, 4);
  } finally {
    await cleanup(on);
    await cleanup(off);
  }
});

test("ghi danh vào sau (backfill): học viên active mới + buổi mới có meeting ⇒ chỉ dòng thiếu được chèn, dòng cũ giữ nguyên", async () => {
  const fx = await seedCohort(true);
  try {
    await addSession(fx, "b1", { startsAt: FUTURE(0) });
    const a = await addLearner(fx);
    const zoom = fakeZoom();
    await syncZoomRegistrants(deps(zoom.client));
    const before = await statusOf(fx, a, "b1");
    assert.equal(before.status, "created");

    const b = await addLearner(fx);
    await addSession(fx, "b2", { startsAt: FUTURE(1) });
    const summary = await syncZoomRegistrants(deps(zoom.client));
    assert.equal(summary.seeded, 3, "b: b1+b2; a: b2");
    assert.deepEqual(await statusOf(fx, a, "b1"), before, "dòng đã created không bị đụng");
    for (const [learner, session] of [[a, "b2"], [b, "b1"], [b, "b2"]] as const) {
      assert.equal((await statusOf(fx, learner, session)).status, "created");
    }
  } finally {
    await cleanup(fx);
  }
});

// ── Lô 30 ────────────────────────────────────────────────────────────────────────────────────────────────

test("lô: 65 học viên ⇒ 3 lời gọi (30/30/5), không lời gọi nào > 30; mỗi dòng nhận đúng registrant_id + join_url của mình", async () => {
  const fx = await seedCohort(true);
  try {
    await addSession(fx, "buoi", { startsAt: FUTURE(0) });
    for (let i = 0; i < 65; i += 1) await addLearner(fx);
    const meetingId = await meetingOf(fx, "buoi");

    const zoom = fakeZoom();
    const summary = await syncZoomRegistrants(deps(zoom.client));
    const batches = zoom.batches();
    assert.deepEqual(batches.map((b) => emailsOf(b).length), [30, 30, 5]);
    assert.ok(batches.every((b) => emailsOf(b).length <= 30));
    assert.ok(batches.every((b) => b.path === `/v2/meetings/${meetingId}/batch_registrants` && b.body.auto_approve === true));
    assert.equal(summary.created, 65);
    assert.equal(summary.calls, 3);
    assert.equal(new Set(batches.flatMap(emailsOf)).size, 65, "mỗi người đúng một lần");

    const rows = await regs(fx);
    assert.equal(rows.length, 65);
    for (const row of rows) {
      assert.equal(row.status, "created");
      assert.equal(row.registrant_id, registrantIdOf(meetingId, row.email));
      assert.equal(row.join_url, joinUrlOf(meetingId, row.email));
    }
    const nameByEmail = new Map(fx.learners.map((l) => [l.email, { firstName: l.name.split(" ").slice(0, -1).join(" "), lastName: l.name.split(" ").at(-1) }]));
    for (const batch of batches) {
      for (const sent of batch.body.registrants as Array<{ email: string; first_name: string; last_name: string }>) {
        assert.deepEqual(
          { firstName: sent.first_name, lastName: sent.last_name },
          nameByEmail.get(sent.email),
          "tên gửi Zoom là họ tên của đúng học viên",
        );
      }
    }
  } finally {
    await cleanup(fx);
  }
});

test("tên gửi Zoom: nhiều từ, một từ, có dấu, dài > 64 ⇒ body có đủ first_name + last_name đúng giá trị", async () => {
  const fx = await seedCohort(true);
  try {
    await addSession(fx, "buoi", { startsAt: FUTURE(0) });
    const long = `${"Nguyễn ".repeat(12)}Phương`;
    const emoji = `${"😀".repeat(70)} Anh`;
    const cases: Array<{ learner: Learner; first: string; last: string }> = [
      { learner: await addLearner(fx, "active", "Nguyễn Thị Thu Hà"), first: "Nguyễn Thị Thu", last: "Hà" },
      { learner: await addLearner(fx, "active", "Hà"), first: "Hà", last: "Hà" },
      { learner: await addLearner(fx, "active", "  Trần   Đức  Mạnh "), first: "Trần Đức", last: "Mạnh" },
      { learner: await addLearner(fx, "active", long), first: Array.from("Nguyễn ".repeat(12)).slice(0, 64).join("").trim(), last: "Phương" },
      { learner: await addLearner(fx, "active", emoji), first: "😀".repeat(64), last: "Anh" },
      { learner: await addLearner(fx, "active", "Đặng".repeat(30)), first: "Đặng".repeat(16), last: "Đặng".repeat(16) },
    ];

    const zoom = fakeZoom();
    await syncZoomRegistrants(deps(zoom.client));
    const sent = new Map(
      zoom
        .batches()
        .flatMap((b) => b.body.registrants as Array<{ email: string; first_name: string; last_name: string }>)
        .map((r) => [r.email, r]),
    );
    for (const { learner, first, last } of cases) {
      const body = sent.get(learner.email);
      assert.ok(body, "học viên có trong body gửi Zoom");
      assert.equal(body.first_name, first);
      assert.equal(body.last_name, last);
      assert.ok(Array.from(body.first_name).length <= 64 && Array.from(body.last_name).length <= 64);
    }
  } finally {
    await cleanup(fx);
  }
});

test("lô: lô chia theo meeting — hai buổi, mỗi buổi một lô riêng gọi đúng meeting của nó", async () => {
  const fx = await seedCohort(true);
  try {
    await addSession(fx, "s1", { startsAt: FUTURE(0) });
    await addSession(fx, "s2", { startsAt: FUTURE(1) });
    for (let i = 0; i < 3; i += 1) await addLearner(fx);
    const zoom = fakeZoom();
    await syncZoomRegistrants(deps(zoom.client));
    const paths = zoom.batches().map((b) => b.meetingId).sort();
    assert.deepEqual(paths, [await meetingOf(fx, "s1"), await meetingOf(fx, "s2")].sort());
    assert.ok(zoom.batches().every((b) => emailsOf(b).length === 3));
  } finally {
    await cleanup(fx);
  }
});

test("lô: trần lời gọi mỗi nhịp — 65 người, tối đa 2 lời gọi ⇒ 60 người nhịp này, 5 người nhịp sau", async () => {
  const fx = await seedCohort(true);
  try {
    await addSession(fx, "buoi", { startsAt: FUTURE(0) });
    for (let i = 0; i < 65; i += 1) await addLearner(fx);
    const zoom = fakeZoom();
    const first = await syncZoomRegistrants(deps(zoom.client, { maxCallsPerTick: 2 }));
    assert.equal(first.calls, 2);
    assert.equal(first.created, 60);
    assert.equal((await regs(fx)).filter((r) => r.status === "pending").length, 5);
    const second = await syncZoomRegistrants(deps(zoom.client, { maxCallsPerTick: 2 }));
    assert.equal(second.created, 5);
    assert.equal(second.calls, 1);
  } finally {
    await cleanup(fx);
  }
});

test("phản hồi thiếu một người ⇒ người đó còn pending (attempts +1, có backoff), người khác created; hết backoff mới gửi lại đúng người đó", async () => {
  const fx = await seedCohort(true);
  try {
    await addSession(fx, "buoi", { startsAt: FUTURE(0) });
    const learners = [await addLearner(fx), await addLearner(fx), await addLearner(fx)];
    const dropped = learners[1]!;
    const zoom = fakeZoom((call) => {
      if (!call.path.endsWith("/batch_registrants")) return undefined;
      const kept = (call.body.registrants as Array<{ email: string }>).filter((r) => r.email !== dropped.email);
      return jsonResponse(201, {
        registrants: kept.map((r) => ({ email: r.email, registrant_id: registrantIdOf(call.meetingId, r.email), join_url: joinUrlOf(call.meetingId, r.email) })),
      });
    });
    const first = await syncZoomRegistrants(deps(zoom.client));
    assert.equal(first.created, 2);
    assert.equal(first.failed, 1);
    const stuck = await statusOf(fx, dropped, "buoi");
    assert.equal(stuck.status, "pending");
    assert.equal(stuck.registrant_id, null);
    assert.equal(stuck.join_url, null);
    assert.equal(stuck.attempts, 1);
    assert.equal(stuck.last_error_code, "transient:not_in_response");
    assert.ok(stuck.next_attempt_at && stuck.next_attempt_at.getTime() > Date.now());
    for (const other of [learners[0]!, learners[2]!]) assert.equal((await statusOf(fx, other, "buoi")).status, "created");

    const callsBefore = zoom.calls.length;
    await syncZoomRegistrants(deps(zoom.client));
    assert.equal(zoom.calls.length, callsBefore, "còn trong backoff ⇒ không gọi Zoom");

    await pool.query("UPDATE lop_hoc.zoom_registrants SET next_attempt_at = now() - interval '1 second' WHERE status = 'pending' AND enrollment_id = $1", [dropped.enrollmentId]);
    const retry = await syncZoomRegistrants(deps(zoom.client));
    assert.equal(retry.calls, 1);
    assert.deepEqual(emailsOf(zoom.batches().at(-1)!), [dropped.email], "chỉ gửi lại người còn thiếu");
  } finally {
    await cleanup(fx);
  }
});

test("email khớp phản hồi bỏ qua hoa/thường và khoảng trắng của Zoom", async () => {
  const fx = await seedCohort(true);
  try {
    await addSession(fx, "buoi", { startsAt: FUTURE(0) });
    const learner = await addLearner(fx);
    const zoom = fakeZoom((call) =>
      call.path.endsWith("/batch_registrants")
        ? jsonResponse(201, { registrants: [{ email: `  ${learner.email.toUpperCase()} `, registrant_id: "reg_x", join_url: "https://zoom.us/w/1?tk=x" }] })
        : undefined,
    );
    await syncZoomRegistrants(deps(zoom.client));
    const row = await statusOf(fx, learner, "buoi");
    assert.equal(row.status, "created");
    assert.equal(row.registrant_id, "reg_x");
  } finally {
    await cleanup(fx);
  }
});

// ── Huỷ khi rời lớp, duyệt lại khi quay lại ──────────────────────────────────────────────────────────────

test("active → refunded ⇒ lượt sau gọi huỷ đúng registrant_id, dòng cancelled; lượt kế không gọi Zoom", async () => {
  const fx = await seedCohort(true);
  try {
    await addSession(fx, "buoi", { startsAt: FUTURE(0) });
    const stays = await addLearner(fx);
    const leaves = await addLearner(fx);
    const zoom = fakeZoom();
    await syncZoomRegistrants(deps(zoom.client));
    assert.equal(zoom.statuses().length, 0);

    await setEnrollment(leaves, "refunded");
    const summary = await syncZoomRegistrants(deps(zoom.client));
    assert.equal(summary.queuedForCancel, 1);
    assert.equal(summary.cancelled, 1);
    const [cancel] = zoom.statuses();
    assert.equal(cancel!.method, "PUT");
    assert.equal(cancel!.path, `/v2/meetings/${await meetingOf(fx, "buoi")}/registrants/status`);
    assert.deepEqual(cancel!.body, { action: "cancel", registrants: [{ id: registrantIdOf(await meetingOf(fx, "buoi"), leaves.email), email: leaves.email }] });
    assert.equal((await statusOf(fx, leaves, "buoi")).status, "cancelled");
    assert.equal((await statusOf(fx, stays, "buoi")).status, "created");

    const callsBefore = zoom.calls.length;
    await syncZoomRegistrants(deps(zoom.client));
    assert.equal(zoom.calls.length, callsBefore, "không còn gì để làm ⇒ không gọi Zoom");
  } finally {
    await cleanup(fx);
  }
});

test("suspended → active: huỷ rồi duyệt lại ĐÚNG registrant_id cũ, join_url giữ nguyên, không tạo registrant mới", async () => {
  const fx = await seedCohort(true);
  try {
    await addSession(fx, "buoi", { startsAt: FUTURE(0) });
    const learner = await addLearner(fx);
    const zoom = fakeZoom();
    await syncZoomRegistrants(deps(zoom.client));
    const original = await statusOf(fx, learner, "buoi");

    await setEnrollment(learner, "suspended");
    await syncZoomRegistrants(deps(zoom.client));
    assert.equal((await statusOf(fx, learner, "buoi")).status, "cancelled");
    assert.equal(zoom.statuses().at(-1)!.body.action, "cancel");

    await setEnrollment(learner, "active");
    const back = await syncZoomRegistrants(deps(zoom.client));
    assert.equal(back.approved, 1);
    assert.equal(back.created, 0, "không tạo registrant mới");
    assert.deepEqual(zoom.statuses().at(-1)!.body, { action: "approve", registrants: [{ id: original.registrant_id, email: learner.email }] });
    const restored = await statusOf(fx, learner, "buoi");
    assert.equal(restored.status, "created");
    assert.equal(restored.registrant_id, original.registrant_id);
    assert.equal(restored.join_url, original.join_url);
    assert.equal(zoom.batches().length, 1, "chỉ một lần batch_registrants cho cả vòng đời");
  } finally {
    await cleanup(fx);
  }
});

test("dòng chưa từng tới Zoom mà ghi danh rút: đóng thẳng cancelled, không gọi Zoom; quay lại active thì về pending rồi tạo", async () => {
  const fx = await seedCohort(true);
  try {
    await addSession(fx, "buoi", { startsAt: FUTURE(0) });
    const learner = await addLearner(fx);
    await withTransaction(pool, (client) => reconcileRegistrantRows(client));
    await setEnrollment(learner, "refunded");
    const zoom = fakeZoom();
    const summary = await syncZoomRegistrants(deps(zoom.client));
    assert.equal(summary.cancelledLocal, 1);
    assert.equal(zoom.calls.length, 0);
    assert.equal((await statusOf(fx, learner, "buoi")).status, "cancelled");

    await setEnrollment(learner, "active");
    const back = await syncZoomRegistrants(deps(zoom.client));
    assert.equal(back.requeued, 1);
    assert.equal(back.created, 1);
    assert.equal((await statusOf(fx, learner, "buoi")).status, "created");
  } finally {
    await cleanup(fx);
  }
});

test("cancel_pending có registrant_id mà ghi danh active lại (Zoom có thể đã huỷ, ghi DB lỗi) ⇒ đúng một lời gọi approve cho id đó rồi mới created", async () => {
  const fx = await seedCohort(true);
  try {
    await addSession(fx, "buoi", { startsAt: FUTURE(0) });
    const learner = await addLearner(fx);
    const other = await addLearner(fx);
    const zoom = fakeZoom();
    await syncZoomRegistrants(deps(zoom.client));
    const original = await statusOf(fx, learner, "buoi");
    // Mô phỏng: Zoom đã huỷ nhưng ghi `cancelled` lỗi ⇒ dòng còn cancel_pending, rồi học viên active lại.
    await pool.query("UPDATE lop_hoc.zoom_registrants SET status = 'cancel_pending' WHERE enrollment_id = $1", [learner.enrollmentId]);

    const callsBefore = zoom.calls.length;
    const summary = await syncZoomRegistrants(deps(zoom.client));
    const issued = zoom.calls.slice(callsBefore);
    assert.equal(issued.length, 1, "đúng một lời gọi Zoom");
    assert.equal(issued[0]!.method, "PUT");
    assert.deepEqual(issued[0]!.body, { action: "approve", registrants: [{ id: original.registrant_id, email: learner.email }] });
    assert.equal(summary.approved, 1);
    assert.equal(summary.cancelled, 0, "không huỷ học viên đã active lại");
    const after = await statusOf(fx, learner, "buoi");
    assert.deepEqual([after.status, after.registrant_id, after.join_url], ["created", original.registrant_id, original.join_url]);
    assert.equal((await statusOf(fx, other, "buoi")).status, "created");

    await syncZoomRegistrants(deps(zoom.client));
    assert.equal(zoom.calls.length, callsBefore + 1, "nhịp sau không gọi thêm");
  } finally {
    await cleanup(fx);
  }
});

test("cancel_pending mà ghi danh active lại và approve trả lỗi (503 / 400 terminal) ⇒ KHÔNG created, giữ cancel_pending kèm backoff", async () => {
  for (const failure of [jsonResponse(503, {}), jsonResponse(400, { code: 3000, message: "tự do" })]) {
    const fx = await seedCohort(true);
    try {
      await addSession(fx, "buoi", { startsAt: FUTURE(0) });
      const learner = await addLearner(fx);
      const zoom = fakeZoom((call) => (call.path.endsWith("/registrants/status") ? failure.clone() : undefined));
      await syncZoomRegistrants(deps(zoom.client));
      await pool.query("UPDATE lop_hoc.zoom_registrants SET status = 'cancel_pending' WHERE enrollment_id = $1", [learner.enrollmentId]);

      const summary = await syncZoomRegistrants(deps(zoom.client));
      assert.equal(summary.approved, 0);
      assert.equal(summary.failed, 1);
      assert.deepEqual(zoom.statuses().map((c) => c.body.action), ["approve"], "chỉ thử approve, không gửi cancel");
      const row = await statusOf(fx, learner, "buoi");
      assert.equal(row.status, "cancel_pending");
      assert.equal(row.attempts, 1);
      assert.ok(row.last_error_code);
      assert.ok(row.next_attempt_at && row.next_attempt_at.getTime() > Date.now());

      await syncZoomRegistrants(deps(zoom.client));
      assert.equal(zoom.statuses().length, 1, "đang backoff ⇒ không gọi lại");
      assert.equal((await statusOf(fx, learner, "buoi")).status, "cancel_pending", "không bao giờ created khi chưa approve thành công");
    } finally {
      await cleanup(fx);
    }
  }
});

test("cancel_pending mà ghi danh vẫn không active ⇒ vẫn gọi cancel (không đi đường approve)", async () => {
  const fx = await seedCohort(true);
  try {
    await addSession(fx, "buoi", { startsAt: FUTURE(0) });
    const learner = await addLearner(fx);
    const zoom = fakeZoom();
    await syncZoomRegistrants(deps(zoom.client));
    await setEnrollment(learner, "refunded");
    await pool.query("UPDATE lop_hoc.zoom_registrants SET status = 'cancel_pending' WHERE enrollment_id = $1", [learner.enrollmentId]);
    const summary = await syncZoomRegistrants(deps(zoom.client));
    assert.deepEqual(zoom.statuses().map((c) => c.body.action), ["cancel"]);
    assert.equal(summary.cancelled, 1);
    assert.equal((await statusOf(fx, learner, "buoi")).status, "cancelled");
  } finally {
    await cleanup(fx);
  }
});

test("buổi bị huỷ ⇒ huỷ registrant của mọi học viên; buổi đã kết thúc thì registrant để nguyên dù học viên rút", async () => {
  const fx = await seedCohort(true);
  try {
    await addSession(fx, "se_huy", { startsAt: FUTURE(0) });
    await addSession(fx, "da_qua", { startsAt: PAST });
    const a = await addLearner(fx);
    const b = await addLearner(fx);
    const zoom = fakeZoom();
    await syncZoomRegistrants(deps(zoom.client));
    // Buổi đã qua không được seed: dựng tay dòng created như dữ liệu lịch sử.
    for (const learner of [a, b]) {
      await pool.query(
        `INSERT INTO lop_hoc.zoom_registrants (cohort_session_id, enrollment_id, registrant_id, join_url, status)
         VALUES ($1, $2, $3, 'https://zoom.us/w/old', 'created')`,
        [fx.sessions.da_qua, learner.enrollmentId, `old_${learner.email.split("@")[0]}`],
      );
    }
    await pool.query("UPDATE lop_hoc.cohort_sessions SET status = 'cancelled' WHERE id = $1", [fx.sessions.se_huy]);
    await setEnrollment(b, "refunded");

    const summary = await syncZoomRegistrants(deps(zoom.client));
    assert.equal(summary.cancelled, 2, "hai registrant của buổi bị huỷ");
    for (const learner of [a, b]) assert.equal((await statusOf(fx, learner, "se_huy")).status, "cancelled");
    assert.equal((await statusOf(fx, a, "da_qua")).status, "created");
    assert.equal((await statusOf(fx, b, "da_qua")).status, "created", "buổi đã qua: không đụng");
  } finally {
    await cleanup(fx);
  }
});

test("lớp tắt zoom_auto: không tạo registrant mới nhưng học viên đã rút vẫn bị huỷ link", async () => {
  const fx = await seedCohort(true);
  try {
    await addSession(fx, "buoi", { startsAt: FUTURE(0) });
    const created = await addLearner(fx);
    const zoom = fakeZoom();
    await syncZoomRegistrants(deps(zoom.client));
    const newcomer = await addLearner(fx);
    await withTransaction(pool, (client) => reconcileRegistrantRows(client));
    assert.equal((await statusOf(fx, newcomer, "buoi")).status, "pending");

    await pool.query("UPDATE lop_hoc.cohorts SET zoom_auto = false WHERE id = $1", [fx.cohortId]);
    await setEnrollment(created, "refunded");
    const callsBefore = zoom.batches().length;
    const summary = await syncZoomRegistrants(deps(zoom.client));
    assert.equal(zoom.batches().length, callsBefore, "tắt cờ ⇒ không tạo thêm");
    assert.equal((await statusOf(fx, newcomer, "buoi")).status, "pending");
    assert.equal(summary.cancelled, 1);
    assert.equal((await statusOf(fx, created, "buoi")).status, "cancelled");
  } finally {
    await cleanup(fx);
  }
});

// ── Nhịp thứ hai không làm gì ────────────────────────────────────────────────────────────────────────────

test("chạy hai lượt liên tiếp không có thay đổi ⇒ lượt hai KHÔNG gọi Zoom và không ghi lại dòng nào", async () => {
  const fx = await seedCohort(true);
  try {
    await addSession(fx, "buoi", { startsAt: FUTURE(0) });
    for (let i = 0; i < 4; i += 1) await addLearner(fx);
    const zoom = fakeZoom();
    const first = await syncZoomRegistrants(deps(zoom.client));
    assert.equal(first.created, 4);
    const callsAfterFirst = zoom.calls.length;
    const snapshot = JSON.stringify(await regs(fx));
    const updatedAt = (await pool.query("SELECT max(updated_at) AS m FROM lop_hoc.zoom_registrants WHERE cohort_session_id = $1", [fx.sessions.buoi])).rows[0]!.m as Date;

    const second = await syncZoomRegistrants(deps(zoom.client));
    assert.equal(zoom.calls.length, callsAfterFirst, "lượt hai không gọi Zoom");
    assert.deepEqual(
      { ...second, pausedUntil: undefined },
      { seeded: 0, cancelledLocal: 0, queuedForCancel: 0, requeued: 0, created: 0, cancelled: 0, approved: 0, failed: 0, calls: 0, pausedUntil: undefined },
    );
    assert.equal(JSON.stringify(await regs(fx)), snapshot);
    const after = (await pool.query("SELECT max(updated_at) AS m FROM lop_hoc.zoom_registrants WHERE cohort_session_id = $1", [fx.sessions.buoi])).rows[0]!.m as Date;
    assert.equal(after.getTime(), updatedAt.getTime(), "lượt hai không ghi lại dòng nào");
  } finally {
    await cleanup(fx);
  }
});

// ── Lỗi từ Zoom ──────────────────────────────────────────────────────────────────────────────────────────

test("429: dừng cả nhịp ngay, dòng giữ nguyên (không tính lỗi), pausedUntil theo Retry-After", async () => {
  const fx = await seedCohort(true);
  try {
    await addSession(fx, "buoi", { startsAt: FUTURE(0) });
    for (let i = 0; i < 65; i += 1) await addLearner(fx);
    const zoom = fakeZoom(() => jsonResponse(429, { code: 429, message: "tự do" }, { "Retry-After": "300" }));
    const before = Date.now();
    const summary = await syncZoomRegistrants(deps(zoom.client));
    assert.equal(zoom.calls.length, 1, "429 ở lô đầu ⇒ không gọi lô sau");
    assert.ok(summary.pausedUntil && summary.pausedUntil.getTime() >= before + 299_000);
    assert.equal(summary.failed, 0);
    const rows = await regs(fx);
    assert.ok(rows.every((r) => r.status === "pending" && r.attempts === 0 && r.next_attempt_at === null && r.last_error_code === null));
  } finally {
    await cleanup(fx);
  }
});

test("lỗi cấp meeting (404 mã 3001): cả meeting failed với đúng một lời gọi, không gọi các lô còn lại; hết backoff vẫn thử lại", async () => {
  const fx = await seedCohort(true);
  try {
    await addSession(fx, "buoi", { startsAt: FUTURE(0) });
    for (let i = 0; i < 65; i += 1) await addLearner(fx);
    let broken = true;
    const zoom = fakeZoom(() => (broken ? jsonResponse(404, { code: 3001, message: "Họ tên Nguyễn Văn A" }) : undefined));
    const summary = await syncZoomRegistrants(deps(zoom.client));
    assert.equal(zoom.calls.length, 1);
    assert.equal(summary.failed, 65);
    const rows = await regs(fx);
    assert.ok(rows.every((r) => r.status === "failed" && r.last_error_code === "terminal:zoom_3001" && r.attempts === 1));
    assert.ok(rows.every((r) => r.next_attempt_at && r.next_attempt_at.getTime() > Date.now() + 3_000_000), "terminal chờ gần trọn trần 1 giờ");

    await syncZoomRegistrants(deps(zoom.client));
    assert.equal(zoom.calls.length, 1, "đang backoff ⇒ im");

    broken = false;
    await pool.query("UPDATE lop_hoc.zoom_registrants SET next_attempt_at = now() - interval '1 second'");
    const recovered = await syncZoomRegistrants(deps(zoom.client));
    assert.equal(recovered.created, 65, "dòng failed hết backoff được thử lại");
  } finally {
    await cleanup(fx);
  }
});

test("một email hỏng làm cả lô bị 400: tách đôi để cô lập — người hợp lệ vẫn created, người hỏng failed", async () => {
  const fx = await seedCohort(true);
  try {
    await addSession(fx, "buoi", { startsAt: FUTURE(0) });
    const learners = [];
    for (let i = 0; i < 6; i += 1) learners.push(await addLearner(fx));
    const bad = learners[3]!;
    const zoom = fakeZoom((call) =>
      call.path.endsWith("/batch_registrants") && emailsOf(call).includes(bad.email) ? jsonResponse(400, { code: 300, message: "Invalid email" }) : undefined,
    );
    const summary = await syncZoomRegistrants(deps(zoom.client));
    assert.equal(summary.created, 5);
    assert.equal(summary.failed, 1);
    const badRow = await statusOf(fx, bad, "buoi");
    assert.equal(badRow.status, "failed");
    assert.equal(badRow.last_error_code, "terminal:zoom_300");
    for (const l of learners.filter((x) => x !== bad)) assert.equal((await statusOf(fx, l, "buoi")).status, "created");
    assert.ok(zoom.batches().every((b) => emailsOf(b).length <= 30));

    const callsBefore = zoom.calls.length;
    await syncZoomRegistrants(deps(zoom.client));
    assert.equal(zoom.calls.length, callsBefore, "dòng failed còn backoff ⇒ không gọi lại");
  } finally {
    await cleanup(fx);
  }
});

test("lỗi tạm (503): dòng giữ pending, attempts +1, có backoff; lượt sau im; hết backoff thì tạo được", async () => {
  const fx = await seedCohort(true);
  try {
    await addSession(fx, "buoi", { startsAt: FUTURE(0) });
    const learner = await addLearner(fx);
    let down = true;
    const zoom = fakeZoom(() => (down ? jsonResponse(503, {}) : undefined));
    const first = await syncZoomRegistrants(deps(zoom.client));
    assert.equal(first.failed, 1);
    const row = await statusOf(fx, learner, "buoi");
    assert.equal(row.status, "pending");
    assert.equal(row.attempts, 1);
    assert.equal(row.last_error_code, "transient:http_503");
    assert.ok(row.next_attempt_at && row.next_attempt_at.getTime() > Date.now());

    const calls = zoom.calls.length;
    await syncZoomRegistrants(deps(zoom.client));
    assert.equal(zoom.calls.length, calls);

    down = false;
    await pool.query("UPDATE lop_hoc.zoom_registrants SET next_attempt_at = now() - interval '1 second'");
    assert.equal((await syncZoomRegistrants(deps(zoom.client))).created, 1);
    const ok = await statusOf(fx, learner, "buoi");
    assert.deepEqual([ok.status, ok.attempts, ok.last_error_code, ok.next_attempt_at], ["created", 0, null, null]);
  } finally {
    await cleanup(fx);
  }
});

test("huỷ lỗi tạm: dòng giữ cancel_pending với backoff, không bị coi là đã huỷ; meeting 404 khi huỷ ⇒ coi như đã huỷ", async () => {
  const fx = await seedCohort(true);
  try {
    await addSession(fx, "buoi", { startsAt: FUTURE(0) });
    const learner = await addLearner(fx);
    let mode: "503" | "404" | "ok" = "503";
    const zoom = fakeZoom((call) => {
      if (!call.path.endsWith("/registrants/status")) return undefined;
      if (mode === "503") return jsonResponse(503, {});
      if (mode === "404") return jsonResponse(404, { code: 3001 });
      return undefined;
    });
    await syncZoomRegistrants(deps(zoom.client));
    await setEnrollment(learner, "refunded");
    const first = await syncZoomRegistrants(deps(zoom.client));
    assert.equal(first.failed, 1);
    const row = await statusOf(fx, learner, "buoi");
    assert.equal(row.status, "cancel_pending");
    assert.equal(row.attempts, 1);
    assert.ok(row.next_attempt_at && row.next_attempt_at.getTime() > Date.now());

    const calls = zoom.calls.length;
    await syncZoomRegistrants(deps(zoom.client));
    assert.equal(zoom.calls.length, calls, "backoff");

    mode = "404";
    await pool.query("UPDATE lop_hoc.zoom_registrants SET next_attempt_at = now() - interval '1 second'");
    await syncZoomRegistrants(deps(zoom.client));
    assert.equal((await statusOf(fx, learner, "buoi")).status, "cancelled", "meeting đã mất ⇒ không còn gì để thu hồi");
  } finally {
    await cleanup(fx);
  }
});

// ── Quyền của role worker thật ───────────────────────────────────────────────────────────────────────────

test("dưới role hnca_worker_user thật: đối soát chạy trọn vòng tạo → huỷ → duyệt lại (quyền INSERT/UPDATE zoom_registrants + SELECT nguoi_dung)", async (t) => {
  const workerUrl = process.env.TEST_HNCA_WORKER_USER_URL;
  if (!workerUrl) {
    t.skip("không có TEST_HNCA_WORKER_USER_URL");
    return;
  }
  const workerPool = new Pool({ connectionString: workerUrl });
  const fx = await seedCohort(true);
  try {
    await addSession(fx, "buoi", { startsAt: FUTURE(0) });
    const learner = await addLearner(fx);
    const zoom = fakeZoom();
    const created = await syncZoomRegistrants(deps(zoom.client, { pool: workerPool }));
    assert.equal(created.created, 1);
    await setEnrollment(learner, "suspended");
    assert.equal((await syncZoomRegistrants(deps(zoom.client, { pool: workerPool }))).cancelled, 1);
    await setEnrollment(learner, "active");
    assert.equal((await syncZoomRegistrants(deps(zoom.client, { pool: workerPool }))).approved, 1);
    assert.equal((await statusOf(fx, learner, "buoi")).status, "created");
  } finally {
    await workerPool.end();
    await cleanup(fx);
  }
});

// ── Cron ─────────────────────────────────────────────────────────────────────────────────────────────────

async function waitFor(predicate: () => boolean, ms = 8_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("hết giờ chờ điều kiện");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/**
 * Dừng cron rồi chạy `fn` (dọn fixture) trong lúc giữ advisory lock của job. `stop()` không chờ nhịp đã bắt
 * đầu, mà nhịp giữ lock suốt phần ghi DB ⇒ có được lock nghĩa là nhịp đó đã xong, còn nhịp trễ gặp lock bận
 * và không ghi gì. Không giữ lock thì nhịp đang bay có thể chèn lại registrant giữa hai câu DELETE của
 * `cleanup`, làm DELETE enrollments vướng `zoom_registrants_enrollment_id_fkey`.
 */
async function stopCronThen(handle: CronHandle | undefined, fn: () => Promise<void>): Promise<void> {
  handle?.stop();
  if (!handle) return fn();
  const client = await pool.connect();
  try {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const { rows } = await client.query<{ locked: boolean }>("SELECT pg_try_advisory_lock($1) AS locked", [ZOOM_REGISTRANT_SYNC_JOB.lockId]);
      if (rows[0]!.locked) break;
      if (Date.now() > deadline) throw new Error("hết giờ chờ nhịp cron cuối nhả advisory lock");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    try {
      await fn();
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [ZOOM_REGISTRANT_SYNC_JOB.lockId]);
    }
  } finally {
    client.release();
  }
}

async function waitForRegistrantStatus(fx: Fixture, learner: Learner, sessionKey: string, status: string): Promise<void> {
  const deadline = Date.now() + 8_000;
  for (;;) {
    const row = (await regs(fx, sessionKey)).find((r) => r.email === learner.email);
    if (row?.status === status) return;
    if (Date.now() > deadline) throw new Error(`hết giờ chờ dòng registrant thành ${status}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

test("cron: replica khác giữ advisory lock ⇒ bỏ lỡ nhịp im lặng, không gọi Zoom, không đẩy Kuma; nhả lock thì chạy và đẩy up kèm số đếm", async () => {
  const fx = await seedCohort(true);
  const holder = await pool.connect();
  let handle: CronHandle | undefined;
  try {
    await addSession(fx, "buoi", { startsAt: FUTURE(0) });
    await addLearner(fx);
    await addLearner(fx);
    await holder.query("SELECT pg_advisory_lock($1)", [ZOOM_REGISTRANT_SYNC_JOB.lockId]);
    const zoom = fakeZoom();
    const pushes: Array<[string, string]> = [];
    handle = startZoomRegistrantSyncCron(
      { ...ZOOM_REGISTRANT_SYNC_JOB, intervalMs: 150 },
      { pool, logger: logger(), zoom: zoom.client, push: async (s, m) => void pushes.push([s, m]) },
    );
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(zoom.calls.length, 0);
    assert.deepEqual(pushes, []);
    await holder.query("SELECT pg_advisory_unlock($1)", [ZOOM_REGISTRANT_SYNC_JOB.lockId]);
    await waitFor(() => pushes.length > 0);
    assert.equal(pushes[0]![0], "up");
    assert.match(pushes[0]![1], /^seeded=2 created=2 cancelled=0 approved=0 failed=0$/);
    assert.equal(handle.consecutiveFailures(), 0);
  } finally {
    await holder.query("SELECT pg_advisory_unlock_all()").catch(() => undefined);
    holder.release();
    await stopCronThen(handle, () => cleanup(fx));
  }
});

test("cron: dòng lỗi ⇒ Kuma down kèm số đếm cố định; 429 ⇒ các nhịp sau tạm nghỉ, không gọi Zoom nữa", async () => {
  const fx = await seedCohort(true);
  let handle: CronHandle | undefined;
  try {
    await addSession(fx, "buoi", { startsAt: FUTURE(0) });
    await addLearner(fx);
    const zoom = fakeZoom(() => jsonResponse(429, { code: 429, message: "tự do" }, { "Retry-After": "300" }));
    const pushes: Array<[string, string]> = [];
    handle = startZoomRegistrantSyncCron(
      { ...ZOOM_REGISTRANT_SYNC_JOB, intervalMs: 100 },
      { pool, logger: logger(), zoom: zoom.client, push: async (s, m) => void pushes.push([s, m]) },
    );
    await waitFor(() => pushes.length >= 3);
    assert.deepEqual(pushes[0], ["down", "seeded=1 created=0 cancelled=0 approved=0 failed=0"]);
    assert.ok(pushes.slice(1).every(([s, m]) => s === "down" && m === "rate_limited_paused"));
    assert.equal(zoom.calls.length, 1, "đang nghỉ vì 429 thì không gọi Zoom thêm");
  } finally {
    await stopCronThen(handle, () => cleanup(fx));
  }
});

/** Chờ tới khi không còn nhịp nào giữ advisory lock của job: mọi việc seed/gọi Zoom của nhịp đã xong. */
async function waitLockFree(): Promise<void> {
  const client = await pool.connect();
  try {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const { rows } = await client.query<{ locked: boolean }>("SELECT pg_try_advisory_lock($1) AS locked", [ZOOM_REGISTRANT_SYNC_JOB.lockId]);
      if (rows[0]!.locked) {
        await client.query("SELECT pg_advisory_unlock($1)", [ZOOM_REGISTRANT_SYNC_JOB.lockId]);
        return;
      }
      if (Date.now() > deadline) throw new Error("hết giờ chờ nhịp cron nhả advisory lock");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  } finally {
    client.release();
  }
}

/**
 * Pool bọc để test giữ một nhịp lại ở `pool.connect()` (trước khi nó giữ advisory lock) cho tới khi gọi `release()`.
 * `lockResults` ghi kết quả `pg_try_advisory_lock` của lock job ở từng lần nhịp lấy lock; `done` mở khi nhịp trả kết nối lần đầu.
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
          if (typeof args[0] === "string" && args[0].includes("pg_try_advisory_lock") && (args[1] as unknown[] | undefined)?.[0] === ZOOM_REGISTRANT_SYNC_JOB.lockId) lockResults.push(result.rows[0]?.locked === true);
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

test("cron: stop() đến khi nhịp còn chờ kết nối ⇒ giữ được lock rồi vẫn không seed, không gọi Zoom, không đẩy Kuma; đối chứng không stop ⇒ có seed và gọi Zoom", async () => {
  const fx = await seedCohort(true);
  let handle: CronHandle | undefined;
  try {
    await addSession(fx, "buoi", { startsAt: FUTURE(0) });
    await addLearner(fx);
    await addLearner(fx);
    const seededRows = async () => (await pool.query<{ n: string }>("SELECT count(*)::text AS n FROM lop_hoc.zoom_registrants WHERE cohort_session_id = $1", [fx.sessions.buoi])).rows[0]!.n;

    // Đối chứng: không stop ⇒ nhịp bị giữ lại rồi thả ra chắc chắn seed và gọi Zoom.
    const control = gatedPool();
    const controlZoom = fakeZoom();
    const controlPushes: Array<[string, string]> = [];
    handle = startZoomRegistrantSyncCron(
      { ...ZOOM_REGISTRANT_SYNC_JOB, intervalMs: 3_600_000 },
      { pool: control.pool, logger: logger(), zoom: controlZoom.client, push: async (s, m) => void controlPushes.push([s, m]) },
    );
    assert.equal(await seededRows(), "0", "nhịp đang bị giữ ở connect() thì chưa seed gì");
    control.release();
    await control.done;
    await waitLockFree();
    await waitFor(() => controlPushes.length > 0);
    assert.deepEqual(control.lockResults, [true]);
    assert.equal(await seededRows(), "2", "đối chứng: nhịp không bị stop phải seed hai dòng");
    assert.ok(controlZoom.calls.length > 0, "đối chứng: nhịp không bị stop phải gọi Zoom");
    handle.stop();
    await stopCronThen(handle, async () => {
      await pool.query("DELETE FROM lop_hoc.zoom_registrants WHERE cohort_session_id = $1", [fx.sessions.buoi]);
    });
    assert.equal(await seededRows(), "0");

    // Ca chính: stop() trong lúc nhịp còn chờ kết nối, rồi mới thả.
    const held = gatedPool();
    const zoom = fakeZoom();
    const pushes: Array<[string, string]> = [];
    handle = startZoomRegistrantSyncCron(
      { ...ZOOM_REGISTRANT_SYNC_JOB, intervalMs: 3_600_000 },
      { pool: held.pool, logger: logger(), zoom: zoom.client, push: async (s, m) => void pushes.push([s, m]) },
    );
    handle.stop();
    held.release();
    await held.done;
    await waitLockFree();
    assert.deepEqual(held.lockResults, [true], "nhịp phải thật sự giữ được lock (không phải gặp lock bận)");
    assert.equal(zoom.calls.length, 0, "đã stop ⇒ không gọi Zoom");
    assert.equal(await seededRows(), "0", "đã stop ⇒ không seed registrant");
    assert.deepEqual(pushes, [], "đã stop ⇒ không đẩy Kuma");
  } finally {
    await stopCronThen(handle, () => cleanup(fx));
  }
});

test("nối env: thiếu bất kỳ biến Zoom nào ⇒ không chạy job, log cảnh báo một lần, không ném", () => {
  const full = { ZOOM_ACCOUNT_ID: "a", ZOOM_CLIENT_ID: "c", ZOOM_CLIENT_SECRET: "s", ZOOM_HOST_USER_ID: "h", KUMA_ZOOM_REGISTRANTS_PUSH_URL: undefined, CF_ACCESS_CLIENT_ID: undefined, CF_ACCESS_CLIENT_SECRET: undefined };
  for (const missing of ["ZOOM_ACCOUNT_ID", "ZOOM_CLIENT_ID", "ZOOM_CLIENT_SECRET", "ZOOM_HOST_USER_ID"] as const) {
    const before = allLogs.length;
    const handle = startZoomRegistrantSync({ ...full, [missing]: undefined }, pool, logger());
    assert.equal(handle, undefined, `thiếu ${missing}`);
    assert.equal(allLogs.length, before + 1);
    assert.match(String(allLogs.at(-1)![1]), /KHÔNG chạy/);
  }
});

test("nối env: đủ biến ⇒ ZoomClient dùng credential từ env và job tạo registrant; chưa có Kuma ⇒ đúng một cảnh báo", async () => {
  const fx = await seedCohort(true);
  let handle: CronHandle | undefined;
  try {
    await addSession(fx, "buoi", { startsAt: FUTURE(0) });
    const learner = await addLearner(fx);
    const meetingId = await meetingOf(fx, "buoi");
    const seen: Array<{ url: string; auth: string | undefined }> = [];
    const zoom = fakeZoom();
    const fetchFn: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      seen.push({ url: `${url.hostname}${url.pathname}${url.search}`, auth: (init?.headers as Record<string, string> | undefined)?.Authorization });
      if (url.hostname === "zoom.us") return new Response(JSON.stringify({ access_token: "tok-env", token_type: "bearer", expires_in: 3600 }), { status: 200 });
      return zoom.fetchFn(input, init);
    };
    const warnsBefore = allLogs.length;
    handle = startZoomRegistrantSync(
      { ZOOM_ACCOUNT_ID: "acc-env", ZOOM_CLIENT_ID: "cid-env", ZOOM_CLIENT_SECRET: "sec-env", ZOOM_HOST_USER_ID: "host-env", KUMA_ZOOM_REGISTRANTS_PUSH_URL: undefined, CF_ACCESS_CLIENT_ID: undefined, CF_ACCESS_CLIENT_SECRET: undefined },
      pool,
      logger(),
      fetchFn,
    );
    assert.ok(handle);
    await waitFor(() => seen.some((s) => s.url.startsWith("api.zoom.us")));
    await waitFor(() => zoom.batches().length > 0);
    await waitForRegistrantStatus(fx, learner, "buoi", "created");
    handle.stop();
    assert.equal(seen[0]!.url, "zoom.us/oauth/token?grant_type=account_credentials&account_id=acc-env");
    assert.equal(seen[0]!.auth, `Basic ${Buffer.from("cid-env:sec-env").toString("base64")}`);
    assert.equal(seen[1]!.url, `api.zoom.us/v2/meetings/${meetingId}/batch_registrants`);
    assert.equal(seen[1]!.auth, "Bearer tok-env");
    const warns = allLogs.slice(warnsBefore).filter((entry) => /PUSH MONITOR/.test(String(entry[1])));
    assert.equal(warns.length, 1, "chưa có KUMA_ZOOM_REGISTRANTS_PUSH_URL ⇒ đúng một cảnh báo");
  } finally {
    await stopCronThen(handle, () => cleanup(fx));
  }
});

// ── Không rò dữ liệu cá nhân ─────────────────────────────────────────────────────────────────────────────

test("log của job không chứa email, tên học viên, join_url hay chữ tự do của Zoom", () => {
  assert.ok(allLogs.length > 0, "test này chỉ có nghĩa khi các test trước đã sinh log");
  const text = JSON.stringify(allLogs);
  assert.doesNotMatch(text, /@example\.invalid/);
  assert.doesNotMatch(text, /Học viên \d/);
  assert.doesNotMatch(text, /zoom\.us\/w\//);
  assert.doesNotMatch(text, /tk=/);
  assert.doesNotMatch(text, /Nguyễn Văn A/);
  assert.doesNotMatch(text, /tự do/);
});
