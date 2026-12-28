import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import pg from "pg";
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
].map((name) => readFileSync(new URL(`../../../db/migrations/${name}`, import.meta.url), "utf8").replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, ""));

interface SentMessage { chatId: string; text: string }

function fakeZalo() {
  const sent: SentMessage[] = [];
  const client: ZaloBotApi = {
    async getMe() { return { ok: true }; },
    async sendMessage(params) {
      sent.push({ chatId: params.chat_id, text: params.text });
      return { ok: true, result: { message_id: randomUUID() } };
    },
  };
  return { sent, client };
}

type Role = "lead" | "assistant" | "technician";

describe("nhắc lịch Zalo cho người đứng lớp (Postgres thật, role hnca_zalobot_user)", () => {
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

  async function seedCohort() {
    const suffix = `${runId}-${seedCount++}`;
    const course = await admin.query<{ id: string }>("INSERT INTO lop_hoc.courses (title, slug) VALUES ($1, $2) RETURNING id", [`Staff reminder ${suffix}`, `ss-${suffix}`]);
    courseIds.push(course.rows[0].id);
    const version = await admin.query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, 'v1', $2) RETURNING id", [course.rows[0].id, `Giáo trình ${suffix}`]);
    versionIds.push(version.rows[0].id);
    const lesson = await admin.query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, title, order_index) VALUES ($1, $2, 1) RETURNING id", [version.rows[0].id, `Bài mở đầu ${suffix}`]);
    lessonIds.push(lesson.rows[0].id);
    const lesson2 = await admin.query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, title, order_index) VALUES ($1, $2, 2) RETURNING id", [version.rows[0].id, `Bài hai ${suffix}`]);
    lessonIds.push(lesson2.rows[0].id);
    await admin.query("UPDATE lop_hoc.curriculum_versions SET status = 'published' WHERE id = $1", [version.rows[0].id]);
    const cohort = await admin.query<{ id: string }>(
      `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, capacity, start_date, status, cho_phep_hoi_be_thong)
       VALUES ($1, $2, $3, $4, 30, CURRENT_DATE, 'upcoming', FALSE) RETURNING id`,
      [course.rows[0].id, version.rows[0].id, `SS-${suffix}`, `Lớp SS ${suffix}`],
    );
    cohortIds.push(cohort.rows[0].id);
    const groupChat = `ss-group-${suffix}`;
    chatIds.push(groupChat);
    await admin.query("INSERT INTO he_thong.zalo_group_cohorts (zalo_chat_id, cohort_id) VALUES ($1, $2)", [groupChat, cohort.rows[0].id]);
    return { cohortId: cohort.rows[0].id, lessonId: lesson.rows[0].id, lessonId2: lesson2.rows[0].id, code: `SS-${suffix}`, groupChat };
  }

  async function seedUser(name: string, salutation: "anh" | "chi" | null, options: { enrollIn?: string; linked?: boolean } = {}) {
    const index = userIds.length;
    const user = await admin.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten, danh_xung) VALUES ($1, $2, $3) RETURNING id", [`ss-${runId}-${index}@example.test`, name, salutation]);
    userIds.push(user.rows[0].id);
    if (options.enrollIn) {
      await admin.query("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, 'active', now())", [user.rows[0].id, options.enrollIn]);
    }
    const chatId = `ss-private-${runId}-${index}`;
    if (options.linked !== false) {
      chatIds.push(chatId);
      await admin.query("INSERT INTO he_thong.zalo_links (user_id, zalo_user_id, linked_via) VALUES ($1, $2, 'test')", [user.rows[0].id, chatId]);
    }
    return { userId: user.rows[0].id, chatId };
  }

  async function seedSession(
    cohortId: string,
    lessonId: string,
    minutes: number,
    extra: { provider?: string; meetingId?: string; passcode?: string; locationName?: string; locationAddress?: string } = {},
  ) {
    const session = await admin.query<{ id: string }>(
      `INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid, status, meeting_provider, meeting_id, meeting_passcode, location_name, location_address)
       VALUES ($1, $2, $3, 120, $4, 'scheduled', $5, $6, $7, $8, $9) RETURNING id`,
      [cohortId, lessonId, new Date(Date.now() + minutes * 60_000), `ss-${runId}-${sessionIds.length}`, extra.provider ?? null, extra.meetingId ?? null, extra.passcode ?? null, extra.locationName ?? null, extra.locationAddress ?? null],
    );
    sessionIds.push(session.rows[0].id);
    return session.rows[0].id;
  }

  async function assign(sessionId: string, userId: string, role: Role, assignedBy: string) {
    await admin.query("INSERT INTO lop_hoc.session_staff (cohort_session_id, user_id, role, assigned_by) VALUES ($1, $2, $3, $4)", [sessionId, userId, role, assignedBy]);
  }

  async function tick(zalo: ReturnType<typeof fakeZalo>) {
    return runSessionReminderTick({ pool: bot, send: createOutboundSender({ pool: bot, zaloClient: zalo.client }), webBaseUrl: WEB });
  }

  before(async () => {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) throw new Error("DATABASE_URL is required for session staff reminder integration tests");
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
    if (chatIds.length) await admin.query("DELETE FROM he_thong.zalo_group_cohorts WHERE zalo_chat_id = ANY($1)", [chatIds]);
    if (userIds.length) await admin.query("DELETE FROM he_thong.zalo_links WHERE user_id = ANY($1::bigint[])", [userIds]);
    if (sessionIds.length) await admin.query("DELETE FROM lop_hoc.session_staff WHERE cohort_session_id = ANY($1::bigint[])", [sessionIds]);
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

  it("mỗi người đứng lớp đã liên kết Zalo nhận đúng một tin riêng theo vai trò; nhóm, học viên, người ngoài không nhận chữ của người đứng lớp", async () => {
    const seed = await seedCohort();
    const lead = await seedUser("Trần Văn Hùng", "anh");
    const assistant = await seedUser("Lê Thị Mai", "chi");
    const technician = await seedUser("Phạm Quốc Bảo", "anh");
    const unlinkedStaff = await seedUser("Chưa Liên Kết", null, { linked: false });
    const learner = await seedUser("Nguyễn Thị Lan", "chi", { enrollIn: seed.cohortId });
    const bystander = await seedUser("Người Ngoài", "anh");
    const session = await seedSession(seed.cohortId, seed.lessonId, 60, { provider: "zoom", meetingId: "82370357497", passcode: "Pw1234" });
    await assign(session, lead.userId, "lead", lead.userId);
    await assign(session, assistant.userId, "assistant", lead.userId);
    await assign(session, technician.userId, "technician", lead.userId);
    await seedSession(seed.cohortId, seed.lessonId2, 100, { provider: "zoom", meetingId: "11122233344" });
    const zalo = fakeZalo();
    await tick(zalo);

    const textOf = (chatId: string) => zalo.sent.filter((message) => message.chatId === chatId).map((message) => message.text);
    const leadTexts = textOf(lead.chatId).filter((text) => text.includes("đứng lớp chính"));
    assert.equal(leadTexts.length, 1);
    assert.match(leadTexts[0], new RegExp(`^Chào anh Hùng, hôm nay \\d\\d:\\d\\d anh đứng lớp chính lớp ${seed.code} buổi 1/2 "Bài mở đầu .*"\\.`));
    assert.ok(leadTexts[0].includes(`${WEB}/zoom/day.html?buoi=${session}`));
    assert.ok(leadTexts[0].includes(`Nếu link lỗi: vào ${WEB}/giang-vien bấm Bắt đầu dạy.`));
    assert.ok(leadTexts[0].includes("Cùng đứng lớp: Trợ giảng: Lê Thị Mai; Kỹ thuật: Phạm Quốc Bảo."));
    assert.equal(leadTexts[0].includes("zoom.us/j/"), false);

    const assistantTexts = textOf(assistant.chatId);
    assert.equal(assistantTexts.length, 1);
    assert.match(assistantTexts[0], /^Chào chị Mai, hôm nay \d\d:\d\d chị là trợ giảng lớp /);
    assert.ok(assistantTexts[0].includes(", giảng viên chính Trần Văn Hùng."));
    assert.ok(assistantTexts[0].includes("https://zoom.us/j/82370357497 (Meeting ID 823 7035 7497 · Passcode Pw1234)"));
    assert.equal(assistantTexts[0].includes("Admit"), false);

    const technicianTexts = textOf(technician.chatId);
    assert.equal(technicianTexts.length, 1);
    assert.match(technicianTexts[0], /^Chào anh Bảo, hôm nay \d\d:\d\d anh là kỹ thuật viên lớp /);
    assert.ok(technicianTexts[0].includes("Anh trông phòng chờ và bấm Admit cho học viên."));

    assert.deepEqual(textOf(unlinkedStaff.chatId), [], "người đứng lớp chưa liên kết Zalo không có tin nào");
    assert.deepEqual(textOf(bystander.chatId), [], "người không đứng lớp không nhận tin");
    const learnerTexts = textOf(learner.chatId);
    assert.ok(learnerTexts.length >= 1 && learnerTexts.every((text) => text.startsWith("Chào chị Lan") && !text.includes("đứng lớp") && !text.includes("Admit")));
    const groupTexts = textOf(seed.groupChat);
    assert.ok(groupTexts.length >= 1);
    for (const text of groupTexts) {
      assert.equal(/đứng lớp|trợ giảng|kỹ thuật viên|Admit|day\.html|zoom\.us|Meeting ID/.test(text), false, `tin nhóm không được mang chữ của người đứng lớp: ${text}`);
    }
  });

  it("hai nhịp liên tiếp và hai nhịp đồng thời chỉ gửi một tin cho mỗi người đứng lớp", async () => {
    const seed = await seedCohort();
    const lead = await seedUser("Trần Văn Hùng", "anh");
    const technician = await seedUser("Phạm Quốc Bảo", "anh");
    const session = await seedSession(seed.cohortId, seed.lessonId, 60, { provider: "zoom", meetingId: "82370357497" });
    await assign(session, lead.userId, "lead", lead.userId);
    await assign(session, technician.userId, "technician", lead.userId);
    const zalo = fakeZalo();
    await Promise.all([tick(zalo), tick(zalo)]);
    await tick(zalo);
    assert.equal(zalo.sent.filter((message) => message.chatId === lead.chatId).length, 1);
    assert.equal(zalo.sent.filter((message) => message.chatId === technician.chatId).length, 1);
    const claimed = await admin.query("SELECT status FROM he_thong.zalo_session_reminders WHERE session_id = $1 AND zalo_chat_id = ANY($2)", [session, [lead.chatId, technician.chatId]]);
    assert.deepEqual(claimed.rows.map((row) => row.status), ["sent", "sent"]);
  });

  it("buổi không có người đứng lớp thì chỉ có tin cho học viên và nhóm, không có tin đứng lớp nào", async () => {
    const seed = await seedCohort();
    const learner = await seedUser("Nguyễn Thị Lan", "chi", { enrollIn: seed.cohortId });
    const idle = await seedUser("Rảnh Rỗi", "anh");
    await seedSession(seed.cohortId, seed.lessonId, 60, { provider: "zoom", meetingId: "82370357497" });
    const zalo = fakeZalo();
    await tick(zalo);
    assert.deepEqual(zalo.sent.filter((message) => message.chatId === idle.chatId), []);
    assert.deepEqual(zalo.sent.filter((message) => message.chatId === learner.chatId || message.chatId === seed.groupChat).length, 2);
    assert.equal(zalo.sent.some((message) => message.text.includes("đứng lớp") || message.text.includes("trợ giảng")), false);
  });

  it("buổi trực tiếp: tin có giờ và địa điểm, không có hướng dẫn Zoom; buổi dời giờ gửi lại có dấu đổi giờ", async () => {
    const seed = await seedCohort();
    const lead = await seedUser("Trần Văn Hùng", "anh");
    const technician = await seedUser("Phạm Quốc Bảo", "anh");
    const session = await seedSession(seed.cohortId, seed.lessonId, 60, { locationName: "Phòng 3 HNCA", locationAddress: "12 Lê Lợi" });
    await assign(session, lead.userId, "lead", lead.userId);
    await assign(session, technician.userId, "technician", lead.userId);
    const zalo = fakeZalo();
    await tick(zalo);
    for (const target of [lead, technician]) {
      const texts = zalo.sent.filter((message) => message.chatId === target.chatId).map((message) => message.text);
      assert.equal(texts.length, 1);
      assert.ok(texts[0].includes("Địa điểm: Phòng 3 HNCA, 12 Lê Lợi."), texts[0]);
      assert.equal(/zoom|Admit|day\.html/i.test(texts[0]), false, texts[0]);
    }
    await admin.query("UPDATE lop_hoc.cohort_sessions SET session_date = $2 WHERE id = $1", [session, new Date(Date.now() + 80 * 60_000)]);
    await tick(zalo);
    const resent = zalo.sent.filter((message) => message.chatId === lead.chatId);
    assert.equal(resent.length, 2, "dời giờ thì gửi lại một lần");
    assert.ok(resent[1].text.startsWith("Lưu ý: buổi học đã đổi giờ.\n"));
    await tick(zalo);
    assert.equal(zalo.sent.filter((message) => message.chatId === lead.chatId).length, 2);
  });

  it("câu truy vấn người đứng lớp lỗi thì học viên và nhóm vẫn nhận, nhịp không ném lỗi", async () => {
    const seed = await seedCohort();
    const lead = await seedUser("Trần Văn Hùng", "anh");
    const learner = await seedUser("Nguyễn Thị Lan", "chi", { enrollIn: seed.cohortId });
    const session = await seedSession(seed.cohortId, seed.lessonId, 60, { provider: "zoom", meetingId: "82370357497" });
    await assign(session, lead.userId, "lead", lead.userId);
    const brokenStaffQuery = {
      query: (text: unknown, params?: unknown) => {
        if (typeof text === "string" && text.includes("staff.role AS role")) return Promise.reject(Object.assign(new Error("boom"), { code: "42501" }));
        return (bot.query as (...args: unknown[]) => Promise<unknown>)(text, params);
      },
    } as unknown as pg.Pool;
    const zalo = fakeZalo();
    const result = await runSessionReminderTick({ pool: brokenStaffQuery, send: createOutboundSender({ pool: bot, zaloClient: zalo.client }), webBaseUrl: WEB });
    assert.equal(result.sent, 2);
    assert.deepEqual(zalo.sent.map((message) => message.chatId).sort(), [learner.chatId, seed.groupChat].sort());
    assert.equal(zalo.sent.some((message) => message.chatId === lead.chatId), false);
  });

  it("múi giờ sai ở một lớp chỉ làm hỏng người đứng lớp của lớp đó: dòng bị đánh failed, lớp khác và học viên vẫn nhận", async () => {
    const broken = await seedCohort();
    const fine = await seedCohort();
    await admin.query("UPDATE lop_hoc.cohorts SET timezone = 'Không/CóThật' WHERE id = $1", [broken.cohortId]);
    const brokenLead = await seedUser("Trần Văn Hùng", "anh");
    const fineLead = await seedUser("Phạm Quốc Bảo", "anh");
    const learner = await seedUser("Nguyễn Thị Lan", "chi", { enrollIn: fine.cohortId });
    const brokenSession = await seedSession(broken.cohortId, broken.lessonId, 60, { provider: "zoom", meetingId: "82370357497" });
    const fineSession = await seedSession(fine.cohortId, fine.lessonId, 60, { provider: "zoom", meetingId: "82370357497" });
    await assign(brokenSession, brokenLead.userId, "lead", brokenLead.userId);
    await assign(fineSession, fineLead.userId, "lead", fineLead.userId);
    const zalo = fakeZalo();
    const result = await tick(zalo);
    assert.equal(zalo.sent.some((message) => message.chatId === brokenLead.chatId), false);
    assert.equal(zalo.sent.filter((message) => message.chatId === fineLead.chatId).length, 1);
    assert.ok(zalo.sent.some((message) => message.chatId === learner.chatId));
    assert.ok(zalo.sent.some((message) => message.chatId === fine.groupChat));
    assert.ok(result.failed >= 1);
    const row = await admin.query("SELECT status, failure_reason FROM he_thong.zalo_session_reminders WHERE session_id = $1 AND zalo_chat_id = $2", [brokenSession, brokenLead.chatId]);
    assert.deepEqual(row.rows, [{ status: "failed", failure_reason: "send_failed" }], "lỗi sau khi claim phải đánh failed, không để kẹt pending");
  });
});
