import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import pg from "pg";
import { bootstrap } from "./bootstrap.js";
import { createOutboundSender, ZALO_MONTHLY_CAP } from "./outbound.js";
import { runThankYouTick } from "./thank-you.js";
import type { ZaloBotApi } from "./types.js";
// @ts-expect-error -- invariant helper is JavaScript-only.
import { acquireGrantLock, releaseGrantLock } from "../../../tests/invariants/lib/db-grant-lock.mjs";

const { Pool } = pg;
const WEB = "https://app.hnca.test";
const runId = randomUUID().slice(0, 8);
const ZALOBOT_GRANT_MIGRATIONS = [
  "022_zalo_group_cohorts_outbound.sql",
  "054_session_reminders.sql",
  "055_cam_on_khao_sat.sql",
].map((name) => readFileSync(new URL(`../../../db/migrations/${name}`, import.meta.url), "utf8")
  .replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, ""));

interface SentMessage { chatId: string; text: string }

function fakeZalo() {
  const state = { delayMs: 0, mode: "ok" as "ok" | "failed" | "throw", attempts: [] as SentMessage[], sent: [] as SentMessage[] };
  const client: ZaloBotApi = {
    async getMe() { return { ok: true }; },
    async sendMessage(params) {
      const message = { chatId: params.chat_id, text: params.text };
      state.attempts.push(message);
      if (state.delayMs) await new Promise((resolve) => setTimeout(resolve, state.delayMs));
      if (state.mode === "throw") throw new Error("thank-you fake Zalo failure");
      if (state.mode === "failed") return { ok: false };
      state.sent.push(message);
      return { ok: true, result: { message_id: randomUUID() } };
    },
  };
  return { state, client };
}

function vnDate(year: number, month: number, day: number, hour = 0, minute = 0, second = 0): Date {
  return new Date(Date.UTC(year, month - 1, day, hour - 7, minute, second));
}

function vietnamCalendarDate(now: Date, daysAgo: number): Date {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const year = Number(parts.find((part) => part.type === "year")?.value);
  const month = Number(parts.find((part) => part.type === "month")?.value);
  const day = Number(parts.find((part) => part.type === "day")?.value);
  return new Date(Date.UTC(year, month - 1, day - daysAgo));
}

describe("cảm ơn Zalo theo lớp (Postgres thật, role hnca_zalobot_user)", () => {
  let admin: pg.Pool;
  let bot: pg.Pool;
  let grantLockClient: pg.PoolClient | undefined;
  const cohortIds: string[] = [];
  const sessionIds: string[] = [];
  const chatIds: string[] = [];
  const courseIds: string[] = [];
  const versionIds: string[] = [];
  const lessonIds: string[] = [];
  let seedCount = 0;

  async function seedCohort(options: { lessonCount?: number; courseSlug?: string } = {}) {
    const suffix = `${runId}-${seedCount++}`;
    const courseSlug = options.courseSlug ?? `ty-${suffix}`;
    const insertedCourse = await admin.query<{ id: string }>("INSERT INTO lop_hoc.courses (title, slug) VALUES ($1, $2) ON CONFLICT (slug) DO NOTHING RETURNING id", [`Thank you ${suffix}`, courseSlug]);
    const course = insertedCourse.rowCount === 1
      ? insertedCourse
      : await admin.query<{ id: string }>("SELECT id FROM lop_hoc.courses WHERE slug = $1", [courseSlug]);
    if (insertedCourse.rowCount === 1) courseIds.push(course.rows[0].id);
    const version = await admin.query<{ id: string }>(
      "INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $3) RETURNING id",
      [course.rows[0].id, `v1-${suffix}`, `Giáo trình ${suffix}`],
    );
    versionIds.push(version.rows[0].id);
    const lesson = await admin.query<{ id: string }>(
      "INSERT INTO lop_hoc.lessons (curriculum_version_id, title, order_index) VALUES ($1, $2, 1) RETURNING id",
      [version.rows[0].id, `Bài cảm ơn ${suffix}`],
    );
    lessonIds.push(lesson.rows[0].id);
    const cohortLessonIds = [lesson.rows[0].id];
    for (let orderIndex = 2; orderIndex <= (options.lessonCount ?? 1); orderIndex += 1) {
      const extraLesson = await admin.query<{ id: string }>(
        "INSERT INTO lop_hoc.lessons (curriculum_version_id, title, order_index) VALUES ($1, $2, $3) RETURNING id",
        [version.rows[0].id, `Bài cảm ơn ${suffix}-${orderIndex}`, orderIndex],
      );
      lessonIds.push(extraLesson.rows[0].id);
      cohortLessonIds.push(extraLesson.rows[0].id);
    }
    await admin.query("UPDATE lop_hoc.curriculum_versions SET status = 'published' WHERE id = $1", [version.rows[0].id]);
    const cohort = await admin.query<{ id: string }>(
      `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, capacity, start_date, status, cho_phep_hoi_be_thong)
       VALUES ($1, $2, $3, $4, 30, CURRENT_DATE, 'upcoming', FALSE) RETURNING id`,
      [course.rows[0].id, version.rows[0].id, `TY-${suffix}`, `Lớp cảm ơn ${suffix}`],
    );
    cohortIds.push(cohort.rows[0].id);
    return { cohortId: cohort.rows[0].id, lessonId: lesson.rows[0].id, lessonIds: cohortLessonIds, code: `TY-${suffix}` };
  }

  async function seedSession(cohortId: string, lessonId: string, sessionDate: Date, status = "scheduled") {
    const session = await admin.query<{ id: string }>(
      `INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid, status)
       VALUES ($1, $2, $3, 120, $4, $5) RETURNING id`,
      [cohortId, lessonId, sessionDate, `ty-${runId}-${sessionIds.length}`, status],
    );
    sessionIds.push(session.rows[0].id);
    return session.rows[0].id;
  }

  async function addGroup(cohortId: string) {
    const chatId = `ty-group-${runId}-${chatIds.length}`;
    chatIds.push(chatId);
    await admin.query("INSERT INTO he_thong.zalo_group_cohorts (zalo_chat_id, cohort_id) VALUES ($1, $2)", [chatId, cohortId]);
    return chatId;
  }

  async function tick(now: Date, zalo = fakeZalo(), beforeClaim?: () => Promise<void>) {
    await runThankYouTick({
      pool: bot,
      send: createOutboundSender({ pool: bot, zaloClient: zalo.client }),
      webBaseUrl: WEB,
      now,
      beforeClaim,
    });
    return zalo;
  }

  before(async () => {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) throw new Error("DATABASE_URL is required for thank-you integration tests");
    admin = new Pool({ connectionString: databaseUrl, max: 8 });
    const { rows } = await admin.query<{ db: string }>("SELECT current_database() AS db");
    if (!rows[0].db.endsWith("_test")) throw new Error("refusing non-test database");
    grantLockClient = await admin.connect();
    await acquireGrantLock(grantLockClient);
    const role = await grantLockClient.query("SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user'");
    if (role.rowCount === 0) await grantLockClient.query("CREATE ROLE hnca_zalobot_user");
    for (const migration of ZALOBOT_GRANT_MIGRATIONS) await grantLockClient.query(migration);
    bot = new Pool({ connectionString: databaseUrl, max: 6, options: "-c role=hnca_zalobot_user" });
  });

  after(async () => {
    if (cohortIds.length) await admin.query("DELETE FROM he_thong.zalo_cohort_thank_you WHERE cohort_id = ANY($1::bigint[])", [cohortIds]);
    if (chatIds.length) await admin.query("DELETE FROM he_thong.zalo_outbound_messages WHERE chat_id = ANY($1)", [chatIds]);
    await admin.query("DELETE FROM he_thong.zalo_outbound_messages WHERE chat_id LIKE $1", [`ty-cap-${runId}-%`]);
    if (chatIds.length) await admin.query("DELETE FROM he_thong.zalo_group_cohorts WHERE zalo_chat_id = ANY($1)", [chatIds]);
    if (sessionIds.length) await admin.query("DELETE FROM lop_hoc.cohort_sessions WHERE id = ANY($1::bigint[])", [sessionIds]);
    if (cohortIds.length) await admin.query("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [cohortIds]);
    if (lessonIds.length) await admin.query("DELETE FROM lop_hoc.lessons WHERE id = ANY($1::bigint[])", [lessonIds]);
    if (versionIds.length) await admin.query("DELETE FROM lop_hoc.curriculum_versions WHERE id = ANY($1::bigint[])", [versionIds]);
    if (courseIds.length) await admin.query("DELETE FROM lop_hoc.courses c WHERE c.id = ANY($1::bigint[]) AND NOT EXISTS (SELECT 1 FROM lop_hoc.cohorts cohort WHERE cohort.course_id = c.id)", [courseIds]);
    await bot.end();
    if (grantLockClient) await releaseGrantLock(grantLockClient);
    grantLockClient?.release();
    await admin.end();
  });

  it("trước 09:00 giờ Việt Nam không gửi; đúng 09:00 gửi một lần cho mỗi nhóm", async () => {
    const seed = await seedCohort({ courseSlug: "co-ban" });
    const groups = [await addGroup(seed.cohortId), await addGroup(seed.cohortId)];
    await seedSession(seed.cohortId, seed.lessonId, vnDate(2030, 5, 1, 20));
    const before = await tick(vnDate(2030, 5, 2, 8, 59, 59));
    assert.equal(before.state.sent.length, 0);
    const atNine = await tick(vnDate(2030, 5, 2, 9));
    assert.deepEqual(atNine.state.sent.map((message) => message.chatId).sort(), groups.sort());
    assert.ok(atNine.state.sent.every((message) => message.text.includes(`/lop-cua-toi/${seed.cohortId}/khao-sat`)));
  });

  it("khóa Nâng Cao vẫn nhận cảm ơn nhưng không có link khảo sát", async () => {
    const seed = await seedCohort({ courseSlug: `nang-cao-${runId}` });
    const group = await addGroup(seed.cohortId);
    await seedSession(seed.cohortId, seed.lessonId, vnDate(2030, 5, 4, 20));
    const zalo = await tick(vnDate(2030, 5, 5, 9));
    assert.deepEqual(zalo.state.sent.map((message) => message.chatId), [group]);
    assert.doesNotMatch(zalo.state.sent[0]!.text, /\/khao-sat|Góp ý về khoá học/);
  });

  it("claim nguyên tử giữ một tin khi hai nhịp cùng chạy", async () => {
    const seed = await seedCohort(); const group = await addGroup(seed.cohortId);
    await seedSession(seed.cohortId, seed.lessonId, vnDate(2030, 6, 1, 20));
    const zalo = fakeZalo(); zalo.state.delayMs = 100;
    const options = { pool: bot, send: createOutboundSender({ pool: bot, zaloClient: zalo.client }), webBaseUrl: WEB, now: vnDate(2030, 6, 2, 9) };
    await Promise.all([runThankYouTick(options), runThankYouTick(options)]);
    assert.deepEqual(zalo.state.sent.map((message) => message.chatId), [group]);
  });

  it("bỏ ngoài cửa sổ 48 giờ và cohort archived", async () => {
    const stale = await seedCohort(); await addGroup(stale.cohortId);
    await seedSession(stale.cohortId, stale.lessonId, vnDate(2030, 7, 1, 20));
    const archived = await seedCohort(); await addGroup(archived.cohortId);
    await seedSession(archived.cohortId, archived.lessonId, vnDate(2030, 7, 1, 20));
    await admin.query("UPDATE lop_hoc.cohorts SET status = 'archived' WHERE id = $1", [archived.cohortId]);
    const zalo = await tick(vnDate(2030, 7, 4, 9, 0, 1));
    assert.equal(zalo.state.sent.length, 0);
  });

  it("claim kiểm lại cohort khi bị archive sau scan", async () => {
    const seed = await seedCohort(); const group = await addGroup(seed.cohortId);
    await seedSession(seed.cohortId, seed.lessonId, vnDate(2030, 8, 1, 20));
    const zalo = await tick(vnDate(2030, 8, 2, 9), fakeZalo(), async () => {
      await admin.query("UPDATE lop_hoc.cohorts SET status = 'archived' WHERE id = $1", [seed.cohortId]);
    });
    assert.equal(zalo.state.sent.some((message) => message.chatId === group), false);
    assert.equal((await admin.query("SELECT 1 FROM he_thong.zalo_cohort_thank_you WHERE cohort_id = $1", [seed.cohortId])).rowCount, 0);
  });

  it("bỏ session cuối cancelled và dùng session không huỷ gần nhất", async () => {
    const seed = await seedCohort({ lessonCount: 2 }); const group = await addGroup(seed.cohortId);
    await seedSession(seed.cohortId, seed.lessonId, vnDate(2030, 9, 1, 20));
    await seedSession(seed.cohortId, seed.lessonIds[1], vnDate(2030, 9, 3, 20), "cancelled");
    const zalo = await tick(vnDate(2030, 9, 2, 9));
    assert.deepEqual(zalo.state.sent.map((message) => message.chatId), [group]);
  });

  it("đánh dấu failed cap khi bộ đếm tháng dùng chung đã đầy", async () => {
    const seed = await seedCohort(); const group = await addGroup(seed.cohortId);
    await seedSession(seed.cohortId, seed.lessonId, vnDate(2030, 10, 1, 20));
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit" }).formatToParts(new Date());
    const month = `${parts.find((part) => part.type === "year")?.value}-${parts.find((part) => part.type === "month")?.value}`;
    const baseline = await admin.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM he_thong.zalo_outbound_messages WHERE thang = $1", [month],
    );
    const rowsToCap = ZALO_MONTHLY_CAP - Number(baseline.rows[0]?.count ?? 0);
    assert.ok(rowsToCap >= 2, "test database must have space for the reply and session-reminder rows");
    await admin.query(
      `INSERT INTO he_thong.zalo_outbound_messages (thang, chat_id, loai)
       SELECT $1, $2 || n,
         CASE n WHEN 1 THEN 'reply' WHEN 2 THEN 'session_reminder' ELSE 'notice' END
       FROM generate_series(1, $3) n`,
      [month, `ty-cap-${runId}-`, rowsToCap],
    );
    const seededKinds = await admin.query<{ loai: string; count: string }>(
      "SELECT loai, count(*)::text AS count FROM he_thong.zalo_outbound_messages WHERE chat_id LIKE $1 GROUP BY loai ORDER BY loai",
      [`ty-cap-${runId}-%`],
    );
    assert.deepEqual(seededKinds.rows, [
      { loai: "notice", count: String(rowsToCap - 2) },
      { loai: "reply", count: "1" },
      { loai: "session_reminder", count: "1" },
    ]);
    const zalo = await tick(vnDate(2030, 10, 2, 9));
    assert.equal(zalo.state.sent.length, 0);
    const row = await admin.query<{ status: string; failure_reason: string }>(
      "SELECT status, failure_reason FROM he_thong.zalo_cohort_thank_you WHERE cohort_id = $1 AND zalo_chat_id = $2", [seed.cohortId, group],
    );
    assert.deepEqual(row.rows[0], { status: "failed", failure_reason: "cap" });
    await admin.query("DELETE FROM he_thong.zalo_outbound_messages WHERE chat_id LIKE $1", [`ty-cap-${runId}-%`]);
  });

  it("đánh dấu send_failed khi Zalo trả ok:false hoặc ném lỗi", async () => {
    for (const mode of ["failed", "throw"] as const) {
      const seed = await seedCohort(); const group = await addGroup(seed.cohortId);
      await seedSession(seed.cohortId, seed.lessonId, vnDate(2030, 11, 1, 20));
      const zalo = fakeZalo(); zalo.state.mode = mode;
      await tick(vnDate(2030, 11, 2, 9), zalo);
      assert.equal(zalo.state.attempts.length, 1, `${mode} still reaches the sender once`);
      assert.equal(zalo.state.sent.length, 0, `${mode} has no successful send`);
      const row = await admin.query<{ status: string; failure_reason: string }>(
        "SELECT status, failure_reason FROM he_thong.zalo_cohort_thank_you WHERE cohort_id = $1 AND zalo_chat_id = $2", [seed.cohortId, group],
      );
      assert.deepEqual(row.rows[0], { status: "failed", failure_reason: "send_failed" });
    }
  });

  it("bootstrap thật khởi động vòng cảm ơn", async () => {
    const seed = await seedCohort(); const group = await addGroup(seed.cohortId);
    const now = new Date();
    const vnNow = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", hour12: false }).format(now);
    const lastSessionDay = Number(vnNow) >= 9 ? 1 : 2;
    const date = vietnamCalendarDate(now, lastSessionDay);
    await seedSession(seed.cohortId, seed.lessonId, vnDate(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), 20));
    const zalo = fakeZalo(); zalo.state.delayMs = 100;
    let poolEndedAfterThankYou = false;
    const shutdownPool = {
      query: bot.query.bind(bot),
      connect: bot.connect.bind(bot),
      end: async () => { poolEndedAfterThankYou = zalo.state.sent.length === 1; },
    } as unknown as pg.Pool;
    const app = await bootstrap({
      pool: shutdownPool, zaloClient: zalo.client, listen: true,
      env: { PORT: "0", ZALO_WEBHOOK_SECRET: "thank-you-wiring", HNCA_WEB_BASE_URL: WEB },
    });
    try {
      const deadline = Date.now() + 2_000;
      while (zalo.state.attempts.length < 1 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
      assert.ok(app.stopThankYou, "bootstrap phải trả stop handle của vòng cảm ơn");
      await app.shutdown();
      assert.deepEqual(zalo.state.sent.map((message) => message.chatId), [group]);
      assert.equal(poolEndedAfterThankYou, true, "shutdown chờ vòng cảm ơn đang gửi trước khi đóng pool");
    } finally {
      if (app.server.listening) await app.shutdown();
      process.removeAllListeners("SIGTERM"); process.removeAllListeners("SIGINT");
    }
  });
});
