import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import pg from "pg";
import { bootstrap } from "./bootstrap.js";
import { createOutboundSender } from "./outbound.js";
import { runSessionReminderTick } from "./session-reminder.js";
import type { ZaloBotApi } from "./types.js";

const { Pool } = pg;
const WEB = "https://app.hnca.test";
const runId = randomUUID().slice(0, 8);
const GRANT_LOCK_KEY = 7_250_924_001;
const ZALOBOT_GRANT_MIGRATIONS = [
  "022_zalo_group_cohorts_outbound.sql",
  "054_session_reminders.sql",
  "063_hoc_bu.sql",
  "066_zoom_link_rieng_zalobot.sql",
  "067_nhac_lich_nguoi_dung_lop.sql",
].map((name) => readFileSync(
  new URL(`../../../db/migrations/${name}`, import.meta.url),
  "utf8",
).replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, ""));

interface SentMessage { chatId: string; text: string }

function fakeZalo() {
  const state = { delayMs: 0, sent: [] as SentMessage[] };
  const client: ZaloBotApi = {
    async getMe() { return { ok: true }; },
    async sendMessage(params) {
      if (state.delayMs) await new Promise((resolve) => setTimeout(resolve, state.delayMs));
      state.sent.push({ chatId: params.chat_id, text: params.text });
      return { ok: true, result: { message_id: randomUUID() } };
    },
  };
  return { state, client };
}

describe("nhắc lịch Zalo (Postgres thật, role hnca_zalobot_user)", () => {
  let admin: pg.Pool;
  let bot: pg.Pool;
  let grantLockClient: pg.PoolClient | undefined;
  const userIds: string[] = [];
  const cohortIds: string[] = [];
  const sessionIds: string[] = [];
  const chatIds: string[] = [];
  const courseIds: string[] = [];
  const versionIds: string[] = [];
  const lessonIds: string[] = [];
  let seedCount = 0;

  async function seedCourse() {
    const suffix = `${runId}-${seedCount++}`;
    const course = await admin.query<{ id: string }>(
      "INSERT INTO lop_hoc.courses (title, slug) VALUES ($1, $2) RETURNING id",
      [`Session reminder ${suffix}`, `sr-${suffix}`],
    );
    courseIds.push(course.rows[0].id);
    const version = await admin.query<{ id: string }>(
      "INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, 'v1', $2) RETURNING id",
      [course.rows[0].id, `Giáo trình ${suffix}`],
    );
    versionIds.push(version.rows[0].id);
    const lesson = await admin.query<{ id: string }>(
      "INSERT INTO lop_hoc.lessons (curriculum_version_id, title, order_index) VALUES ($1, $2, 1) RETURNING id",
      [version.rows[0].id, `Bài nhắc học ${suffix}`],
    );
    lessonIds.push(lesson.rows[0].id);
    await admin.query("UPDATE lop_hoc.curriculum_versions SET status = 'published' WHERE id = $1", [version.rows[0].id]);
    const cohort = await admin.query<{ id: string }>(
      `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, capacity, start_date, status, cho_phep_hoi_be_thong)
       VALUES ($1, $2, $3, $4, 30, CURRENT_DATE, 'upcoming', FALSE) RETURNING id`,
      [course.rows[0].id, version.rows[0].id, `SR-${suffix}`, `Lớp SR ${suffix}`],
    );
    cohortIds.push(cohort.rows[0].id);
    return { cohortId: cohort.rows[0].id, lessonId: lesson.rows[0].id, code: `SR-${suffix}`, courseId: course.rows[0].id };
  }

  async function seedUser(cohortId: string, options: { status?: string; linked?: boolean; salutation?: "anh" | "chi" | null } = {}) {
    const index = userIds.length;
    const user = await admin.query<{ id: string }>(
      "INSERT INTO he_thong.nguoi_dung (email, ho_ten, danh_xung) VALUES ($1, $2, $3) RETURNING id",
      [`sr-${runId}-${index}@example.test`, `Nguyễn Văn Lan${index}`, options.salutation ?? null],
    );
    userIds.push(user.rows[0].id);
    await admin.query(
      "INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, $3, CASE WHEN $3 = 'active' THEN now() ELSE NULL END)",
      [user.rows[0].id, cohortId, options.status ?? "active"],
    );
    const chatId = `sr-private-${runId}-${index}`;
    if (options.linked !== false) {
      chatIds.push(chatId);
      await admin.query("INSERT INTO he_thong.zalo_links (user_id, zalo_user_id, linked_via) VALUES ($1, $2, 'test')", [user.rows[0].id, chatId]);
    }
    return { userId: user.rows[0].id, chatId };
  }

  async function seedSession(cohortId: string, lessonId: string, sessionDate: Date, options: { status?: string; archived?: boolean } = {}) {
    if (options.archived) await admin.query("UPDATE lop_hoc.cohorts SET status = 'archived' WHERE id = $1", [cohortId]);
    const session = await admin.query<{ id: string }>(
      `INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid, status)
       VALUES ($1, $2, $3, 120, $4, $5) RETURNING id`,
      [cohortId, lessonId, sessionDate, `sr-${runId}-${sessionIds.length}`, options.status ?? "scheduled"],
    );
    sessionIds.push(session.rows[0].id);
    return session.rows[0].id;
  }

  async function addGroup(cohortId: string) {
    const chatId = `sr-group-${runId}-${chatIds.length}`;
    chatIds.push(chatId);
    await admin.query("INSERT INTO he_thong.zalo_group_cohorts (zalo_chat_id, cohort_id) VALUES ($1, $2)", [chatId, cohortId]);
    return chatId;
  }

  before(async () => {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) throw new Error("DATABASE_URL is required for session reminder integration tests");
    admin = new Pool({ connectionString: databaseUrl, max: 8 });
    const { rows } = await admin.query<{ db: string }>("SELECT current_database() AS db");
    if (!rows[0].db.endsWith("_test")) throw new Error("refusing non-test database");
    grantLockClient = await admin.connect();
    await grantLockClient.query("SELECT pg_advisory_lock($1)", [GRANT_LOCK_KEY]);
    const role = await grantLockClient.query("SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user'");
    if (role.rowCount === 0) await grantLockClient.query("CREATE ROLE hnca_zalobot_user");
    for (const migration of ZALOBOT_GRANT_MIGRATIONS) await grantLockClient.query(migration);
    bot = new Pool({ connectionString: databaseUrl, max: 6, options: "-c role=hnca_zalobot_user" });
  });

  after(async () => {
    if (sessionIds.length) await admin.query("DELETE FROM he_thong.zalo_session_reminders WHERE session_id = ANY($1::bigint[])", [sessionIds]);
    if (chatIds.length) await admin.query("DELETE FROM he_thong.zalo_outbound_messages WHERE chat_id = ANY($1)", [chatIds]);
    await admin.query("DELETE FROM he_thong.zalo_outbound_messages WHERE chat_id LIKE $1", [`sr-cap-${runId}-%`]);
    if (chatIds.length) await admin.query("DELETE FROM he_thong.zalo_group_cohorts WHERE zalo_chat_id = ANY($1)", [chatIds]);
    if (userIds.length) await admin.query("DELETE FROM he_thong.zalo_links WHERE user_id = ANY($1::bigint[])", [userIds]);
    if (userIds.length) await admin.query("DELETE FROM lop_hoc.zoom_registrants WHERE enrollment_id IN (SELECT id FROM lop_hoc.enrollments WHERE user_id = ANY($1::bigint[]))", [userIds]);
    if (userIds.length) await admin.query("DELETE FROM lop_hoc.hoc_bu WHERE enrollment_id IN (SELECT id FROM lop_hoc.enrollments WHERE user_id = ANY($1::bigint[]))", [userIds]);
    if (userIds.length) await admin.query("DELETE FROM lop_hoc.enrollments WHERE user_id = ANY($1::bigint[])", [userIds]);
    if (sessionIds.length) await admin.query("DELETE FROM lop_hoc.cohort_sessions WHERE id = ANY($1::bigint[])", [sessionIds]);
    if (cohortIds.length) await admin.query("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [cohortIds]);
    if (lessonIds.length) await admin.query("DELETE FROM lop_hoc.lessons WHERE id = ANY($1::bigint[])", [lessonIds]);
    if (versionIds.length) await admin.query("DELETE FROM lop_hoc.curriculum_versions WHERE id = ANY($1::bigint[])", [versionIds]);
    if (courseIds.length) await admin.query("DELETE FROM lop_hoc.courses WHERE id = ANY($1::bigint[])", [courseIds]);
    if (userIds.length) await admin.query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])", [userIds]);
    await bot.end();
    await grantLockClient?.query("SELECT pg_advisory_unlock($1)", [GRANT_LOCK_KEY]).catch(() => undefined);
    grantLockClient?.release();
    await admin.end();
  });

  it("chỉ nhắc trong [bắt đầu−2h, bắt đầu), chỉ active/link còn hiệu lực; vẫn gửi nhóm khi Bé Thông tắt", async () => {
    const seed = await seedCourse();
    const group = await addGroup(seed.cohortId);
    const active = await seedUser(seed.cohortId, { salutation: "chi" });
    const withdrawn = await seedUser(seed.cohortId, { status: "withdrawn" });
    const unlinked = await seedUser(seed.cohortId);
    await admin.query("UPDATE he_thong.zalo_links SET unlinked_at = now() WHERE user_id = $1", [unlinked.userId]);
    const due = await seedSession(seed.cohortId, seed.lessonId, new Date(Date.now() + 60 * 60_000));
    const future = await seedCourse();
    await addGroup(future.cohortId);
    await seedUser(future.cohortId);
    await seedSession(future.cohortId, future.lessonId, new Date(Date.now() + 2 * 60 * 60_000 + 60_000));
    const started = await seedCourse();
    await addGroup(started.cohortId);
    await seedUser(started.cohortId);
    await seedSession(started.cohortId, started.lessonId, new Date(Date.now() - 60_000));
    const zalo = fakeZalo();
    await runSessionReminderTick({ pool: bot, send: createOutboundSender({ pool: bot, zaloClient: zalo.client }), webBaseUrl: WEB });
    assert.deepEqual(zalo.state.sent.map((message) => message.chatId).sort(), [active.chatId, group].sort());
    assert.equal(zalo.state.sent.some((message) => message.chatId === withdrawn.chatId || message.chatId === unlinked.chatId), false);
    assert.match(zalo.state.sent.find((message) => message.chatId === active.chatId)?.text ?? "", /^Chào chị Lan\d+,\n/);
    for (const chatId of [active.chatId, group]) {
      const text = zalo.state.sent.find((message) => message.chatId === chatId)?.text ?? "";
      assert.ok(text.includes(`${WEB}/lop-cua-toi/${seed.cohortId}/buoi/${due}`), text);
      assert.equal(text.includes(`${WEB}/buoi/`), false, text);
    }
    const reminders = await admin.query("SELECT status FROM he_thong.zalo_session_reminders WHERE session_id = $1", [due]);
    assert.equal(reminders.rowCount, 2);
    assert.ok(reminders.rows.every((row) => row.status === "sent"));
  });

  it("bỏ session cancelled, cohort archived và session đã bắt đầu", async () => {
    const cancelled = await seedCourse();
    await addGroup(cancelled.cohortId); await seedUser(cancelled.cohortId);
    await seedSession(cancelled.cohortId, cancelled.lessonId, new Date(Date.now() + 60 * 60_000), { status: "cancelled" });
    const archived = await seedCourse();
    await addGroup(archived.cohortId); await seedUser(archived.cohortId);
    await seedSession(archived.cohortId, archived.lessonId, new Date(Date.now() + 60 * 60_000), { archived: true });
    const past = await seedCourse();
    await addGroup(past.cohortId); await seedUser(past.cohortId);
    await seedSession(past.cohortId, past.lessonId, new Date(Date.now() - 60_000));
    const zalo = fakeZalo();
    await runSessionReminderTick({ pool: bot, send: createOutboundSender({ pool: bot, zaloClient: zalo.client }), webBaseUrl: WEB });
    assert.equal(zalo.state.sent.length, 0);
  });

  it("hai scan đồng thời claim nguyên tử nên mỗi target chỉ nhận một lần", async () => {
    const seed = await seedCourse(); const group = await addGroup(seed.cohortId); const learner = await seedUser(seed.cohortId);
    await seedSession(seed.cohortId, seed.lessonId, new Date(Date.now() + 60 * 60_000));
    const zalo = fakeZalo(); zalo.state.delayMs = 100;
    const send = createOutboundSender({ pool: bot, zaloClient: zalo.client });
    await Promise.all([runSessionReminderTick({ pool: bot, send, webBaseUrl: WEB }), runSessionReminderTick({ pool: bot, send, webBaseUrl: WEB })]);
    assert.deepEqual(zalo.state.sent.map((message) => message.chatId).sort(), [group, learner.chatId].sort());
  });

  it("dời lịch gửi đúng một lần mới với mở đầu đổi giờ; dời lại giờ cũ không gửi lần ba", async () => {
    const seed = await seedCourse(); const group = await addGroup(seed.cohortId); const learner = await seedUser(seed.cohortId);
    const oldTime = new Date(Date.now() + 60 * 60_000); const sessionId = await seedSession(seed.cohortId, seed.lessonId, oldTime);
    const zalo = fakeZalo(); const send = createOutboundSender({ pool: bot, zaloClient: zalo.client });
    await runSessionReminderTick({ pool: bot, send, webBaseUrl: WEB });
    const newTime = new Date(Date.now() + 90 * 60_000);
    await admin.query("UPDATE lop_hoc.cohort_sessions SET session_date = $1 WHERE id = $2", [newTime, sessionId]);
    await runSessionReminderTick({ pool: bot, send, webBaseUrl: WEB });
    await admin.query("UPDATE lop_hoc.cohort_sessions SET session_date = $1 WHERE id = $2", [oldTime, sessionId]);
    await runSessionReminderTick({ pool: bot, send, webBaseUrl: WEB });
    assert.equal(zalo.state.sent.length, 4);
    assert.ok(zalo.state.sent.slice(2).every((message) => message.text.includes("Lưu ý: buổi học đã đổi giờ.")));
    assert.deepEqual(zalo.state.sent.slice(0, 2).map((message) => message.chatId).sort(), [group, learner.chatId].sort());
  });

  it("từ 2400 lượt tháng này chỉ gửi nhóm và đánh dấu private cap_reserved_for_group", async () => {
    const seed = await seedCourse(); const group = await addGroup(seed.cohortId); const learner = await seedUser(seed.cohortId);
    const sessionId = await seedSession(seed.cohortId, seed.lessonId, new Date(Date.now() + 60 * 60_000));
    const monthParts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit" }).formatToParts(new Date());
    const month = `${monthParts.find((part) => part.type === "year")?.value}-${monthParts.find((part) => part.type === "month")?.value}`;
    await admin.query(
      "INSERT INTO he_thong.zalo_outbound_messages (thang, chat_id, loai) SELECT $1, $2 || n, 'notice' FROM generate_series(1, 2400) n",
      [month, `sr-cap-${runId}-`],
    );
    const zalo = fakeZalo();
    await runSessionReminderTick({ pool: bot, send: createOutboundSender({ pool: bot, zaloClient: zalo.client }), webBaseUrl: WEB });
    assert.deepEqual(zalo.state.sent.map((message) => message.chatId), [group]);
    const privateRow = await admin.query<{ status: string; failure_reason: string }>(
      "SELECT status, failure_reason FROM he_thong.zalo_session_reminders WHERE session_id = $1 AND zalo_chat_id = $2", [sessionId, learner.chatId],
    );
    assert.deepEqual(privateRow.rows[0], { status: "failed", failure_reason: "cap_reserved_for_group" });
    await admin.query("DELETE FROM he_thong.zalo_outbound_messages WHERE chat_id LIKE $1", [`sr-cap-${runId}-%`]);
  });

  it("role bot có đúng quyền cần cho query và claim", async () => {
    const result = await bot.query("SELECT has_table_privilege(current_user, 'he_thong.zalo_session_reminders', 'INSERT, UPDATE, SELECT') AS reminders");
    assert.equal(result.rows[0].reminders, true);
  });

  it("không gửi hoặc claim private khi học viên bị withdrawn sau scan", async () => {
    const seed = await seedCourse();
    const learner = await seedUser(seed.cohortId);
    const sessionId = await seedSession(seed.cohortId, seed.lessonId, new Date(Date.now() + 60 * 60_000));
    const zalo = fakeZalo();
    let mutated = false;
    const tickOptions = {
      pool: bot,
      send: createOutboundSender({ pool: bot, zaloClient: zalo.client }),
      webBaseUrl: WEB,
      beforeClaim: async () => {
        mutated = true;
        await admin.query("UPDATE lop_hoc.enrollments SET status = 'withdrawn' WHERE user_id = $1 AND cohort_id = $2", [learner.userId, seed.cohortId]);
      },
    };
    await runSessionReminderTick(tickOptions);
    assert.equal(mutated, true);
    assert.equal(zalo.state.sent.some((message) => message.chatId === learner.chatId), false);
    assert.equal((await admin.query("SELECT 1 FROM he_thong.zalo_session_reminders WHERE session_id = $1 AND zalo_chat_id = $2", [sessionId, learner.chatId])).rowCount, 0);
  });

  it("không gửi hoặc claim private khi Zalo link bị gỡ sau scan", async () => {
    const seed = await seedCourse();
    const learner = await seedUser(seed.cohortId);
    const sessionId = await seedSession(seed.cohortId, seed.lessonId, new Date(Date.now() + 60 * 60_000));
    const zalo = fakeZalo();
    let mutated = false;
    const tickOptions = {
      pool: bot,
      send: createOutboundSender({ pool: bot, zaloClient: zalo.client }),
      webBaseUrl: WEB,
      beforeClaim: async () => {
        mutated = true;
        await admin.query("UPDATE he_thong.zalo_links SET unlinked_at = now() WHERE user_id = $1", [learner.userId]);
      },
    };
    await runSessionReminderTick(tickOptions);
    assert.equal(mutated, true);
    assert.equal(zalo.state.sent.some((message) => message.chatId === learner.chatId), false);
    assert.equal((await admin.query("SELECT 1 FROM he_thong.zalo_session_reminders WHERE session_id = $1 AND zalo_chat_id = $2", [sessionId, learner.chatId])).rowCount, 0);
  });

  it("không gửi hoặc claim group khi session bị cancelled sau scan", async () => {
    const seed = await seedCourse();
    const group = await addGroup(seed.cohortId);
    const sessionId = await seedSession(seed.cohortId, seed.lessonId, new Date(Date.now() + 60 * 60_000));
    const zalo = fakeZalo();
    let mutated = false;
    const tickOptions = {
      pool: bot,
      send: createOutboundSender({ pool: bot, zaloClient: zalo.client }),
      webBaseUrl: WEB,
      beforeClaim: async () => {
        mutated = true;
        await admin.query("UPDATE lop_hoc.cohort_sessions SET status = 'cancelled' WHERE id = $1", [sessionId]);
      },
    };
    await runSessionReminderTick(tickOptions);
    assert.equal(mutated, true);
    assert.equal(zalo.state.sent.some((message) => message.chatId === group), false);
    assert.equal((await admin.query("SELECT 1 FROM he_thong.zalo_session_reminders WHERE session_id = $1 AND zalo_chat_id = $2", [sessionId, group])).rowCount, 0);
  });

  it("không gửi hoặc claim giờ cũ khi session bị dời sau scan", async () => {
    const seed = await seedCourse();
    const group = await addGroup(seed.cohortId);
    const oldTime = new Date(Date.now() + 60 * 60_000);
    const sessionId = await seedSession(seed.cohortId, seed.lessonId, oldTime);
    const zalo = fakeZalo();
    let mutated = false;
    const tickOptions = {
      pool: bot,
      send: createOutboundSender({ pool: bot, zaloClient: zalo.client }),
      webBaseUrl: WEB,
      beforeClaim: async () => {
        mutated = true;
        await admin.query("UPDATE lop_hoc.cohort_sessions SET session_date = $1 WHERE id = $2", [new Date(Date.now() + 90 * 60_000), sessionId]);
      },
    };
    await runSessionReminderTick(tickOptions);
    assert.equal(mutated, true);
    assert.equal(zalo.state.sent.some((message) => message.chatId === group), false);
    assert.equal((await admin.query("SELECT 1 FROM he_thong.zalo_session_reminders WHERE session_id = $1 AND zalo_chat_id = $2", [sessionId, group])).rowCount, 0);
  });

  it("không gửi hoặc claim group khi cohort bị archived sau scan", async () => {
    const seed = await seedCourse();
    const group = await addGroup(seed.cohortId);
    const sessionId = await seedSession(seed.cohortId, seed.lessonId, new Date(Date.now() + 60 * 60_000));
    const zalo = fakeZalo();
    let mutated = false;
    const tickOptions = {
      pool: bot,
      send: createOutboundSender({ pool: bot, zaloClient: zalo.client }),
      webBaseUrl: WEB,
      beforeClaim: async () => {
        mutated = true;
        await admin.query("UPDATE lop_hoc.cohorts SET status = 'archived' WHERE id = $1", [seed.cohortId]);
      },
    };
    await runSessionReminderTick(tickOptions);
    assert.equal(mutated, true);
    assert.equal(zalo.state.sent.some((message) => message.chatId === group), false);
    assert.equal((await admin.query("SELECT 1 FROM he_thong.zalo_session_reminders WHERE session_id = $1 AND zalo_chat_id = $2", [sessionId, group])).rowCount, 0);
  });

  /** Lớp gốc có một người học bù đã liên kết Zalo; lớp sau có nhóm Zalo, một học viên riêng và một buổi đến hạn. */
  async function seedMakeUp(originStatus = "active") {
    const original = await seedCourse();
    const learner = await seedUser(original.cohortId, { salutation: "anh", status: originStatus });
    const missed = await seedSession(original.cohortId, original.lessonId, new Date(Date.now() - 48 * 60 * 60_000));
    const later = await seedCourse();
    const group = await addGroup(later.cohortId);
    const own = await seedUser(later.cohortId);
    const session = await seedSession(later.cohortId, later.lessonId, new Date(Date.now() + 60 * 60_000));
    const enrollment = await admin.query<{ id: string }>("SELECT id FROM lop_hoc.enrollments WHERE user_id = $1", [learner.userId]);
    const hocBu = await admin.query<{ id: string }>(
      "INSERT INTO lop_hoc.hoc_bu (enrollment_id, buoi_goc_id, buoi_bu_id, xep_by) VALUES ($1, $2, $3, $4) RETURNING id",
      [enrollment.rows[0].id, missed, session, learner.userId],
    );
    return { originalCohortId: original.cohortId, learner, group, own, session, hocBuId: hocBu.rows[0].id };
  }

  it("học bù: nhắc riêng đúng một lần cho người học bù (kèm 'Buổi học bù', link qua lớp gốc), nhóm lớp sau và học viên lớp sau vẫn nhận như thường", async () => {
    const seed = await seedMakeUp();
    const zalo = fakeZalo();
    const send = createOutboundSender({ pool: bot, zaloClient: zalo.client });
    await runSessionReminderTick({ pool: bot, send, webBaseUrl: WEB });
    await runSessionReminderTick({ pool: bot, send, webBaseUrl: WEB });
    assert.deepEqual(zalo.state.sent.map((message) => message.chatId).sort(), [seed.group, seed.learner.chatId, seed.own.chatId].sort());
    const privateMessage = zalo.state.sent.find((message) => message.chatId === seed.learner.chatId)!;
    assert.match(privateMessage.text, /^Chào anh Lan\d+,\nBuổi học bù\n/);
    assert.ok(privateMessage.text.includes(`${WEB}/lop-cua-toi/${seed.originalCohortId}/buoi/${seed.session}`));
    const groupMessage = zalo.state.sent.find((message) => message.chatId === seed.group)!;
    assert.doesNotMatch(groupMessage.text, /Buổi học bù|Lan\d|Nguyễn/, "tin nhóm lớp sau không nhắc tới người học bù");
    const rows = await admin.query("SELECT 1 FROM he_thong.zalo_session_reminders WHERE session_id = $1 AND zalo_chat_id = $2 AND status = 'sent'", [seed.session, seed.learner.chatId]);
    assert.equal(rows.rowCount, 1);
  });

  it("học bù: hai dòng da_xep của cùng một người cùng trỏ một buổi bù ⇒ đúng một tin Zalo riêng và một dòng claim", async () => {
    const seed = await seedMakeUp();
    const extra = await seedCourse();
    const other = await seedSession(extra.cohortId, extra.lessonId, new Date(Date.now() - 24 * 60 * 60_000));
    const enrollment = await admin.query<{ id: string }>("SELECT id FROM lop_hoc.enrollments WHERE user_id = $1", [seed.learner.userId]);
    await admin.query("INSERT INTO lop_hoc.hoc_bu (enrollment_id, buoi_goc_id, buoi_bu_id, xep_by) VALUES ($1, $2, $3, $4)", [enrollment.rows[0].id, other, seed.session, seed.learner.userId]);
    const zalo = fakeZalo();
    const send = createOutboundSender({ pool: bot, zaloClient: zalo.client });
    await runSessionReminderTick({ pool: bot, send, webBaseUrl: WEB });
    assert.equal(zalo.state.sent.filter((message) => message.chatId === seed.learner.chatId).length, 1);
    const rows = await admin.query("SELECT 1 FROM he_thong.zalo_session_reminders WHERE session_id = $1 AND zalo_chat_id = $2", [seed.session, seed.learner.chatId]);
    assert.equal(rows.rowCount, 1);
  });

  it("học bù: lịch đã huỷ ⇒ không nhắc riêng; huỷ giữa lúc quét và lúc claim ⇒ không claim, không gửi", async () => {
    const cancelled = await seedMakeUp();
    await admin.query("UPDATE lop_hoc.hoc_bu SET trang_thai = 'da_huy', huy_by = $2, huy_at = now() WHERE id = $1", [cancelled.hocBuId, cancelled.learner.userId]);
    const midway = await seedMakeUp();
    const zalo = fakeZalo();
    const offered: string[] = [];
    await runSessionReminderTick({
      pool: bot,
      send: createOutboundSender({ pool: bot, zaloClient: zalo.client }),
      webBaseUrl: WEB,
      beforeClaim: async (target) => {
        offered.push(target.zalo_chat_id);
        if (target.zalo_chat_id === midway.learner.chatId) {
          await admin.query("UPDATE lop_hoc.hoc_bu SET trang_thai = 'da_huy', huy_by = $2, huy_at = now() WHERE id = $1", [midway.hocBuId, midway.learner.userId]);
        }
      },
    });
    const privateChats = zalo.state.sent.map((message) => message.chatId);
    assert.equal(offered.includes(cancelled.learner.chatId), false, "lịch đã huỷ không lọt vào danh sách đến hạn");
    assert.equal(privateChats.includes(cancelled.learner.chatId), false, "lịch đã huỷ không được nhắc");
    assert.equal(privateChats.includes(midway.learner.chatId), false, "huỷ sau lúc quét: claim phải bị chặn");
    assert.equal((await admin.query("SELECT 1 FROM he_thong.zalo_session_reminders WHERE session_id = $1 AND zalo_chat_id = $2", [midway.session, midway.learner.chatId])).rowCount, 0);
    assert.ok(privateChats.includes(cancelled.own.chatId) && privateChats.includes(midway.own.chatId), "học viên lớp sau không bị ảnh hưởng");
  });

  it("học bù, ghi danh gốc completed: lượt quét đưa người học bù vào danh sách đến hạn, đúng một mục riêng", async () => {
    const seed = await seedMakeUp("completed");
    const zalo = fakeZalo();
    const offered: string[] = [];
    await runSessionReminderTick({
      pool: bot,
      send: createOutboundSender({ pool: bot, zaloClient: zalo.client }),
      webBaseUrl: WEB,
      beforeClaim: async (target) => { offered.push(`${target.zalo_chat_id}|${target.target_kind}|${target.session_id}`); },
    });
    assert.equal(offered.filter((entry) => entry === `${seed.learner.chatId}|private|${seed.session}`).length, 1);
  });

  it("học bù, ghi danh gốc completed: đúng một tin riêng và một dòng claim sent; nhóm lớp sau chỉ nhận tin nhóm của lớp", async () => {
    const seed = await seedMakeUp("completed");
    const zalo = fakeZalo();
    const send = createOutboundSender({ pool: bot, zaloClient: zalo.client });
    await runSessionReminderTick({ pool: bot, send, webBaseUrl: WEB });
    await runSessionReminderTick({ pool: bot, send, webBaseUrl: WEB });
    const toLearner = zalo.state.sent.filter((message) => message.chatId === seed.learner.chatId);
    assert.equal(toLearner.length, 1, "đúng một tin riêng cho người học bù dù quét hai lần");
    assert.match(toLearner[0].text, /^Chào anh Lan\d+,\nBuổi học bù\n/);
    assert.ok(toLearner[0].text.includes(`${WEB}/lop-cua-toi/${seed.originalCohortId}/buoi/${seed.session}`));
    const toGroup = zalo.state.sent.filter((message) => message.chatId === seed.group);
    assert.equal(toGroup.length, 1, "nhóm lớp sau nhận đúng một tin của lớp");
    assert.doesNotMatch(toGroup[0].text, /Buổi học bù|Lan\d|Nguyễn/);
    const claims = await admin.query("SELECT status FROM he_thong.zalo_session_reminders WHERE session_id = $1 AND zalo_chat_id = $2", [seed.session, seed.learner.chatId]);
    assert.equal(claims.rowCount, 1, "một dòng claim");
    assert.equal(claims.rows[0].status, "sent");
  });

  it("ghi danh completed không có học bù: không tin riêng, không claim, dù lớp cũ còn buổi trong cửa sổ; nhóm lớp vẫn nhận", async () => {
    const seed = await seedCourse();
    const group = await addGroup(seed.cohortId);
    const completed = await seedUser(seed.cohortId, { status: "completed" });
    const session = await seedSession(seed.cohortId, seed.lessonId, new Date(Date.now() + 60 * 60_000));
    const zalo = fakeZalo();
    await runSessionReminderTick({ pool: bot, send: createOutboundSender({ pool: bot, zaloClient: zalo.client }), webBaseUrl: WEB });
    assert.equal(zalo.state.sent.filter((message) => message.chatId === completed.chatId).length, 0);
    assert.equal((await admin.query("SELECT 1 FROM he_thong.zalo_session_reminders WHERE session_id = $1 AND zalo_chat_id = $2", [session, completed.chatId])).rowCount, 0);
    assert.equal(zalo.state.sent.filter((message) => message.chatId === group).length, 1);
  });

  it("học bù: ghi danh gốc suspended, withdrawn, transferred, refunded ⇒ không tin riêng, không claim", async () => {
    for (const status of ["suspended", "withdrawn", "transferred", "refunded"]) {
      const seed = await seedMakeUp(status);
      const zalo = fakeZalo();
      await runSessionReminderTick({ pool: bot, send: createOutboundSender({ pool: bot, zaloClient: zalo.client }), webBaseUrl: WEB });
      assert.equal(zalo.state.sent.filter((message) => message.chatId === seed.learner.chatId).length, 0, `ghi danh gốc ${status}`);
      assert.equal((await admin.query("SELECT 1 FROM he_thong.zalo_session_reminders WHERE session_id = $1 AND zalo_chat_id = $2", [seed.session, seed.learner.chatId])).rowCount, 0, `claim ${status}`);
    }
  });

  it("học bù: ghi danh ở lớp chứa buổi bù chỉ completed (không active) ⇒ vẫn nhận đúng một tin riêng học bù từ ghi danh gốc", async () => {
    const seed = await seedMakeUp("active");
    const bu = await admin.query<{ cohort_id: string }>("SELECT cohort_id FROM lop_hoc.cohort_sessions WHERE id = $1", [seed.session]);
    await admin.query("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status) VALUES ($1, $2, 'completed')", [seed.learner.userId, bu.rows[0].cohort_id]);
    const zalo = fakeZalo();
    await runSessionReminderTick({ pool: bot, send: createOutboundSender({ pool: bot, zaloClient: zalo.client }), webBaseUrl: WEB });
    const toLearner = zalo.state.sent.filter((message) => message.chatId === seed.learner.chatId);
    assert.equal(toLearner.length, 1);
    assert.match(toLearner[0].text, /Buổi học bù/);
  });

  it("học bù, ghi danh gốc completed bị rút giữa lúc quét và lúc claim ⇒ không claim, không gửi", async () => {
    const seed = await seedMakeUp("completed");
    const zalo = fakeZalo();
    let flipped = 0;
    await runSessionReminderTick({
      pool: bot,
      send: createOutboundSender({ pool: bot, zaloClient: zalo.client }),
      webBaseUrl: WEB,
      beforeClaim: async (target) => {
        if (target.zalo_chat_id !== seed.learner.chatId) return;
        flipped += 1;
        await admin.query("UPDATE lop_hoc.enrollments SET status = 'withdrawn' WHERE user_id = $1", [seed.learner.userId]);
      },
    });
    assert.equal(flipped, 1, "người học bù đã được đưa tới bước claim");
    assert.equal(zalo.state.sent.filter((message) => message.chatId === seed.learner.chatId).length, 0);
    assert.equal((await admin.query("SELECT 1 FROM he_thong.zalo_session_reminders WHERE session_id = $1 AND zalo_chat_id = $2", [seed.session, seed.learner.chatId])).rowCount, 0);
  });

  /** Gắn registrant Zoom cho ghi danh của `userId` ở buổi `sessionId`. */
  async function addRegistrant(userId: string, sessionId: string, joinUrl: string, status = "created") {
    const enrollment = await admin.query<{ id: string }>("SELECT id FROM lop_hoc.enrollments WHERE user_id = $1", [userId]);
    await admin.query(
      `INSERT INTO lop_hoc.zoom_registrants (cohort_session_id, enrollment_id, registrant_id, join_url, status)
       VALUES ($1, $2, $3, $4, $5)`,
      [sessionId, enrollment.rows[0].id, status === "created" ? `reg-${runId}-${userId}-${sessionId}` : null, status === "created" ? joinUrl : null, status],
    );
  }

  it("link riêng: mỗi học viên nhận đúng link của chính mình, tin nhóm không mang link nào", async () => {
    const seed = await seedCourse();
    const group = await addGroup(seed.cohortId);
    const a = await seedUser(seed.cohortId);
    const b = await seedUser(seed.cohortId);
    const sessionId = await seedSession(seed.cohortId, seed.lessonId, new Date(Date.now() + 60 * 60_000));
    await admin.query("UPDATE lop_hoc.cohort_sessions SET meeting_provider = 'zoom', meeting_id = '82370357497', meeting_passcode = 'pass-ABC' WHERE id = $1", [sessionId]);
    const urlA = `https://zoom.test/w/1?tk=A-${runId}&pwd=pa`;
    const urlB = `https://zoom.test/w/1?tk=B-${runId}&pwd=pb`;
    await addRegistrant(a.userId, sessionId, urlA);
    await addRegistrant(b.userId, sessionId, urlB);
    const zalo = fakeZalo();
    await runSessionReminderTick({ pool: bot, send: createOutboundSender({ pool: bot, zaloClient: zalo.client }), webBaseUrl: WEB });
    const textA = zalo.state.sent.find((message) => message.chatId === a.chatId)!.text;
    const textB = zalo.state.sent.find((message) => message.chatId === b.chatId)!.text;
    assert.ok(textA.includes(`tk=A-${runId}&amp;pwd=pa`), "tin của A có link của A (đã escape HTML)");
    assert.ok(!textA.includes(`B-${runId}`), "tin của A không có link của B");
    assert.ok(textB.includes(`tk=B-${runId}&amp;pwd=pb`));
    assert.ok(!textB.includes(`A-${runId}`));
    assert.match(textA, /Link vào lớp của anh\/chị \(link riêng, vui lòng không chia sẻ\): /);
    const groupText = zalo.state.sent.find((message) => message.chatId === group)!.text;
    assert.doesNotMatch(groupText, /zoom\.test|Link vào lớp của anh/, "tin nhóm không bao giờ mang link riêng");
    for (const text of [textA, textB]) {
      assert.ok(text.includes("Nếu link không mở được: mở app Zoom → Join → nhập Meeting ID: 823 7035 7497 · Passcode: pass-ABC"));
    }
    assert.doesNotMatch(groupText, /Meeting ID|Passcode|823 7035 7497|pass-ABC/, "tin nhóm không mang Meeting ID/passcode");
  });

  it("link riêng: registrant chưa created, buổi khoá hoặc chưa có registrant ⇒ tin riêng như cũ, không link", async () => {
    const seed = await seedCourse();
    const pending = await seedUser(seed.cohortId);
    const none = await seedUser(seed.cohortId);
    const sessionId = await seedSession(seed.cohortId, seed.lessonId, new Date(Date.now() + 60 * 60_000));
    await addRegistrant(pending.userId, sessionId, "unused", "pending");
    const locked = await seedCourse();
    const lockedUser = await seedUser(locked.cohortId);
    const lockedSession = await seedSession(locked.cohortId, locked.lessonId, new Date(Date.now() + 60 * 60_000));
    await addRegistrant(lockedUser.userId, lockedSession, "https://zoom.test/w/locked");
    await admin.query("UPDATE lop_hoc.cohort_sessions SET release_policy = 'locked', meeting_provider = 'zoom', meeting_id = '82370357497', meeting_passcode = 'pass-ABC' WHERE id = $1", [lockedSession]);
    await admin.query("UPDATE lop_hoc.cohort_sessions SET meeting_provider = 'zoom', meeting_id = '82370357497' WHERE id = $1", [sessionId]);
    const zalo = fakeZalo();
    await runSessionReminderTick({ pool: bot, send: createOutboundSender({ pool: bot, zaloClient: zalo.client }), webBaseUrl: WEB });
    for (const target of [pending, none, lockedUser]) {
      const text = zalo.state.sent.find((message) => message.chatId === target.chatId)?.text ?? "";
      assert.ok(text.length > 0, "vẫn nhận tin nhắc");
      assert.doesNotMatch(text, /zoom\.test|Link vào lớp của anh/);
      if (target === lockedUser) assert.doesNotMatch(text, /Meeting ID/, "buổi khoá ⇒ không Meeting ID");
      else assert.match(text, /Meeting ID: 823 7035 7497\n?/, "buổi có ID ⇒ vẫn có dòng dự phòng dù thiếu link");
    }
    assert.doesNotMatch(zalo.state.sent.find((message) => message.chatId === pending.chatId)!.text, /Passcode/, "thiếu passcode ⇒ chỉ in ID");
  });

  it("link riêng: người học bù (ghi danh gốc ở lớp khác, không có registrant của buổi bù) không nhận link; học viên lớp sau nhận link của chính mình", async () => {
    const seed = await seedMakeUp();
    await addRegistrant(seed.own.userId, seed.session, `https://zoom.test/w/own-${runId}`);
    const zalo = fakeZalo();
    await runSessionReminderTick({ pool: bot, send: createOutboundSender({ pool: bot, zaloClient: zalo.client }), webBaseUrl: WEB });
    const privateMessage = zalo.state.sent.find((message) => message.chatId === seed.learner.chatId)!;
    assert.match(privateMessage.text, /Buổi học bù/);
    assert.doesNotMatch(privateMessage.text, /zoom\.test|Link vào lớp của anh/);
    assert.ok(zalo.state.sent.find((message) => message.chatId === seed.own.chatId)!.text.includes(`https://zoom.test/w/own-${runId}`));
  });

  it("bootstrap production khởi động vòng nhắc lịch", async () => {
    const seed = await seedCourse();
    const group = await addGroup(seed.cohortId);
    const learner = await seedUser(seed.cohortId);
    await seedSession(seed.cohortId, seed.lessonId, new Date(Date.now() + 60 * 60_000));
    const zalo = fakeZalo();
    const app = await bootstrap({
      pool: bot,
      zaloClient: zalo.client,
      listen: true,
      env: { PORT: "0", ZALO_WEBHOOK_SECRET: "session-reminder-wiring", HNCA_WEB_BASE_URL: WEB },
    });
    try {
      const deadline = Date.now() + 2_000;
      while (zalo.state.sent.length < 2 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
      assert.ok(app.stopSessionReminder, "bootstrap phải trả stop handle của vòng nhắc lịch");
      assert.deepEqual(zalo.state.sent.map((message) => message.chatId).sort(), [group, learner.chatId].sort());
    } finally {
      await app.stopHeartbeat?.();
      await app.stopOutboundKuma?.();
      await app.stopInboundSilenceKuma?.();
      await app.stopWebsiteOrderAlert?.();
      await app.stopSessionReminder?.();
      if (app.server.listening) await new Promise<void>((resolve) => app.server.close(() => resolve()));
      process.removeAllListeners("SIGTERM");
      process.removeAllListeners("SIGINT");
    }
  });
});
