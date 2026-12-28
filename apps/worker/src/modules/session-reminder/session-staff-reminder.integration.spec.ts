import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import "dotenv/config";
import { Pool, type PoolClient } from "pg";
import type { Logger } from "pino";
import type { MailSender } from "../mail/mail-sender.js";
import { createEmailDeliveryPollerConfig } from "../notification/email-delivery.poller.js";
import type { EmailDeliveryClaimedItem } from "../notification/email-delivery.types.js";
import { runNotificationFanoutHandler } from "../notification/notification-fanout.handler.js";
import type { OutboxClaimedItem } from "../outbox/outbox.types.js";
import { emitDueSessionReminderEvents, emitDueSessionStaffReminderEvents } from "./session-reminder.repository.js";

const connectionString = process.env.DATABASE_URL ?? "";
if (!/\/[^/?]*test[^/?]*(?:\?|$)/i.test(connectionString)) throw new Error("session staff reminder integration requires DATABASE_URL for a test database");
const pool = new Pool({ connectionString });
const WEB = "https://app.hungnghiepcungai.test";
const env = { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: new Date("2000-01-01T00:00:00Z"), HNCA_WEB_BASE_URL: WEB };
const MARKER_PREFIX = "session_staff_reminder_";

after(async () => {
  await cleanupResidue();
  await pool.end();
});

function logger(): Logger {
  return { info: () => undefined, error: () => undefined, warn: () => undefined } as unknown as Logger;
}

class CapturingSender implements MailSender {
  readonly messages: Array<{ to: string; subject: string; html: string; text: string }> = [];

  async send(message: { to: string; subject: string; html: string; text: string }): Promise<void> {
    this.messages.push(message);
  }
}

interface Fixture {
  marker: string;
  cohortCode: string;
  zoomSessionId: string;
  offlineSessionId: string;
  noStaffSessionId: string;
  users: { lead: string; assistant: string; technician: string; learner: string; bystander: string };
}

function emailOf(marker: string, who: string): string {
  return `${marker}.${who}@example.invalid`;
}

async function seed(client: PoolClient): Promise<Fixture> {
  const marker = `${MARKER_PREFIX}${randomUUID().slice(0, 8)}`;
  const course = await client.query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id", [`${marker}-course`, marker]);
  const version = await client.query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $3) RETURNING id", [course.rows[0]!.id, `${marker}-v1`, marker]);
  const cohortCode = `${marker}-C`;
  const cohort = await client.query<{ id: string }>(
    "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, $4, current_date) RETURNING id",
    [course.rows[0]!.id, version.rows[0]!.id, cohortCode, marker],
  );
  const user = async (who: string, hoTen: string, danhXung: string | null) =>
    (await client.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten, danh_xung) VALUES ($1, $2, $3) RETURNING id", [emailOf(marker, who), hoTen, danhXung])).rows[0]!.id;
  const users = {
    lead: await user("lead", "Trần Văn Hùng", "anh"),
    assistant: await user("assistant", "Lê Thị Mai", "chi"),
    technician: await user("technician", "Phạm Quốc Bảo", "anh"),
    learner: await user("learner", "Nguyễn Thị Lan", "chi"),
    bystander: await user("bystander", "Người Ngoài", null),
  };
  await client.query("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, 'active', now())", [users.learner, cohort.rows[0]!.id]);
  const lessonIds: string[] = [];
  for (const order of [1, 2, 3]) {
    lessonIds.push((await client.query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, $3) RETURNING id", [version.rows[0]!.id, order, `Bài ${order} "AI"`])).rows[0]!.id);
  }
  const makeSession = async (lessonId: string, minutes: number, extra: { provider?: string; meetingId?: string; passcode?: string; locationName?: string; locationAddress?: string }) =>
    (await client.query<{ id: string }>(
      `INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, status, calendar_event_uid, meeting_provider, meeting_id, meeting_passcode, location_name, location_address)
       VALUES ($1, $2, now() + make_interval(mins => $3::int), 120, 'scheduled', $4, $5, $6, $7, $8, $9) RETURNING id`,
      [cohort.rows[0]!.id, lessonId, minutes, `${marker}-${minutes}@test.invalid`, extra.provider ?? null, extra.meetingId ?? null, extra.passcode ?? null, extra.locationName ?? null, extra.locationAddress ?? null],
    )).rows[0]!;
  const zoomSession = await makeSession(lessonIds[0]!, 60, { provider: "zoom", meetingId: "82370357497", passcode: "Pw1234" });
  const offlineSession = await makeSession(lessonIds[1]!, 90, { locationName: "Phòng 3 HNCA", locationAddress: "12 Lê Lợi" });
  const noStaffSession = await makeSession(lessonIds[2]!, 100, { provider: "zoom", meetingId: "11122233344" });
  const assign = (sessionId: string, userId: string, role: string) =>
    client.query("INSERT INTO lop_hoc.session_staff (cohort_session_id, user_id, role, assigned_by) VALUES ($1, $2, $3, $4)", [sessionId, userId, role, users.lead]);
  await assign(zoomSession.id, users.lead, "lead");
  await assign(zoomSession.id, users.assistant, "assistant");
  await assign(zoomSession.id, users.technician, "technician");
  await assign(offlineSession.id, users.lead, "lead");
  await assign(offlineSession.id, users.technician, "technician");
  return { marker, cohortCode, zoomSessionId: zoomSession.id, offlineSessionId: offlineSession.id, noStaffSessionId: noStaffSession.id, users };
}

async function asWorker<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL ROLE hnca_worker_user");
    const value = await fn(client);
    await client.query("COMMIT");
    return value;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function cleanup(marker: string): Promise<void> {
  const course = await pool.query<{ id: string }>("SELECT id FROM lop_hoc.courses WHERE slug = $1", [`${marker}-course`]);
  if (course.rows[0]) {
    const cohortIds = (await pool.query<{ id: string }>("SELECT id FROM lop_hoc.cohorts WHERE course_id = $1", [course.rows[0].id])).rows.map((row) => row.id);
    if (cohortIds.length > 0) {
      const sessionIds = (await pool.query<{ id: string }>("SELECT id FROM lop_hoc.cohort_sessions WHERE cohort_id = ANY($1::bigint[])", [cohortIds])).rows.map((row) => row.id);
      if (sessionIds.length > 0) {
        await pool.query("DELETE FROM he_thong.outbox_events WHERE aggregate_type = 'cohort_session' AND aggregate_id = ANY($1::bigint[])", [sessionIds]);
        await pool.query("DELETE FROM lop_hoc.session_staff WHERE cohort_session_id = ANY($1::bigint[])", [sessionIds]);
      }
      await pool.query("DELETE FROM lop_hoc.enrollments WHERE cohort_id = ANY($1::bigint[])", [cohortIds]);
      await pool.query("DELETE FROM lop_hoc.cohort_sessions WHERE cohort_id = ANY($1::bigint[])", [cohortIds]);
      await pool.query("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [cohortIds]);
    }
    await pool.query("DELETE FROM lop_hoc.lessons WHERE curriculum_version_id IN (SELECT id FROM lop_hoc.curriculum_versions WHERE course_id = $1)", [course.rows[0].id]);
    await pool.query("DELETE FROM lop_hoc.curriculum_versions WHERE course_id = $1", [course.rows[0].id]);
    await pool.query("DELETE FROM lop_hoc.courses WHERE id = $1", [course.rows[0].id]);
  }
  await pool.query("DELETE FROM he_thong.notifications WHERE user_id IN (SELECT id FROM he_thong.nguoi_dung WHERE email LIKE $1)", [`${marker}.%@example.invalid`]);
  await pool.query("DELETE FROM he_thong.nguoi_dung WHERE email LIKE $1", [`${marker}.%@example.invalid`]);
}

async function cleanupResidue(): Promise<void> {
  const courses = await pool.query<{ slug: string }>("SELECT slug FROM lop_hoc.courses WHERE slug LIKE $1", [`${MARKER_PREFIX}%`]);
  for (const course of courses.rows) await cleanup(course.slug.replace(/-course$/, ""));
}

async function withFixture(fn: (fixture: Fixture) => Promise<void>): Promise<void> {
  await cleanupResidue();
  const client = await pool.connect();
  let fixture: Fixture | undefined;
  try {
    fixture = await seed(client);
  } finally {
    client.release();
  }
  try {
    await fn(fixture);
  } finally {
    await cleanup(fixture.marker);
  }
}

interface StaffEvent {
  event_id: string;
  aggregate_id: string;
  payload_json: Record<string, unknown>;
}

async function staffEvents(fixture: Fixture): Promise<StaffEvent[]> {
  const { rows } = await pool.query<StaffEvent>(
    `SELECT event_id, aggregate_id::text, payload_json FROM he_thong.outbox_events
      WHERE event_type = 'session.staff_reminder_due'
        AND aggregate_id IN (SELECT id FROM lop_hoc.cohort_sessions WHERE cohort_id = (SELECT id FROM lop_hoc.cohorts WHERE code = $1))
      ORDER BY id`,
    [fixture.cohortCode],
  );
  return rows;
}

function asItem(event: StaffEvent): OutboxClaimedItem {
  return {
    id: 1, attempts: 0, correlation_id: null, event_id: event.event_id, event_type: "session.staff_reminder_due", aggregate_type: "cohort_session", aggregate_id: event.aggregate_id,
    payload_json: event.payload_json, schema_version: 1, occurred_at: new Date(), max_attempts: 5,
  };
}

function clock(date: Date): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);
}

/** Fan-out các event rồi để poller thư gửi thật qua sender giả; trả thư đã gửi theo người nhận. */
async function deliverEmails(fixture: Fixture, events: StaffEvent[]): Promise<CapturingSender> {
  for (const event of events) await asWorker((worker) => runNotificationFanoutHandler(worker, asItem(event), env, logger()));
  const sender = new CapturingSender();
  const config = createEmailDeliveryPollerConfig({ pool, sender, logger: logger(), setPollerHealthy: () => {}, zaloBotChatUrl: "https://zalo.me/1000000000000000000", webBaseUrl: WEB });
  const leaseToken = randomUUID();
  // Khoá thư chờ của người nhận ngoài fixture trong lúc giành: `claim` lấy `ORDER BY id LIMIT` có `SKIP LOCKED`,
  // nên thư của suite khác còn trong DB test chung không chiếm chỗ của thư fixture.
  const holder = await pool.connect();
  let claimed: EmailDeliveryClaimedItem[];
  try {
    await holder.query("BEGIN");
    await holder.query(
      `SELECT d.id FROM he_thong.notification_deliveries d
         JOIN he_thong.notifications n ON n.id = d.notification_id
         LEFT JOIN he_thong.nguoi_dung u ON u.id = n.user_id
        WHERE d.status = 'pending' AND d.channel = 'email' AND (u.email IS NULL OR u.email NOT LIKE $1)
          FOR UPDATE OF d`,
      [`${fixture.marker}.%`],
    );
    claimed = await asWorker((worker) => config.claim(worker, 50, leaseToken, 60));
  } finally {
    await holder.query("ROLLBACK").catch(() => {});
    holder.release();
  }
  for (const delivery of claimed as EmailDeliveryClaimedItem[]) {
    if (delivery.notification_type === "session_staff_reminder" && delivery.recipient?.includes(fixture.marker)) {
      await config.performExternalEffect(delivery, { leaseToken });
    } else {
      await asWorker((worker) => config.releaseLease(delivery, worker, leaseToken));
    }
  }
  return sender;
}

function messageFor(sender: CapturingSender, fixture: Fixture, who: string, sessionNumber: number): { subject: string; html: string; text: string } {
  const found = sender.messages.filter((message) => message.to === emailOf(fixture.marker, who) && message.text.includes(`buổi ${sessionNumber}/3`));
  assert.equal(found.length, 1, `${who} phải nhận đúng một thư cho buổi ${sessionNumber}`);
  return found[0]!;
}

test("nhắc người đứng lớp: lead, trợ giảng, kỹ thuật mỗi người đúng một event; học viên, người ngoài, buổi không nhân sự không có", async () => {
  await withFixture(async (fixture) => {
    assert.equal(await asWorker(emitDueSessionStaffReminderEvents), 5);
    const events = await staffEvents(fixture);
    assert.equal(events.length, 5);
    const bySession = (sessionId: string) => events.filter((event) => event.aggregate_id === sessionId).map((event) => `${String(event.payload_json.role)}:${String(event.payload_json.user_id)}`).sort();
    assert.deepEqual(bySession(fixture.zoomSessionId), [`assistant:${fixture.users.assistant}`, `lead:${fixture.users.lead}`, `technician:${fixture.users.technician}`].sort());
    assert.deepEqual(bySession(fixture.offlineSessionId), [`lead:${fixture.users.lead}`, `technician:${fixture.users.technician}`].sort());
    assert.deepEqual(bySession(fixture.noStaffSessionId), [], "buổi không có session_staff không xếp gì");
    const recipients = new Set(events.map((event) => String(event.payload_json.user_id)));
    assert.equal(recipients.has(fixture.users.learner), false);
    assert.equal(recipients.has(fixture.users.bystander), false);
  });
});

test("nhắc người đứng lớp: hai nhịp liên tiếp chỉ xếp một lần mỗi người, nhịp học viên không bị ảnh hưởng", async () => {
  await withFixture(async (fixture) => {
    assert.equal(await asWorker(emitDueSessionStaffReminderEvents), 5);
    assert.equal(await asWorker(emitDueSessionStaffReminderEvents), 0, "nhịp thứ hai không xếp thêm");
    const scans = await Promise.all([asWorker(emitDueSessionStaffReminderEvents), asWorker(emitDueSessionStaffReminderEvents)]);
    assert.equal(scans[0]! + scans[1]!, 0);
    assert.equal((await staffEvents(fixture)).length, 5);
    assert.equal(await asWorker(emitDueSessionReminderEvents), 3, "mỗi buổi đến hạn vẫn có đúng một nhắc cho học viên đã ghi danh");
    const learnerEvents = await pool.query<{ payload_json: { user_id: string } }>(
      "SELECT payload_json FROM he_thong.outbox_events WHERE event_type = 'session.reminder_due' AND aggregate_id IN (SELECT id FROM lop_hoc.cohort_sessions WHERE cohort_id = (SELECT id FROM lop_hoc.cohorts WHERE code = $1))",
      [fixture.cohortCode],
    );
    assert.deepEqual([...new Set(learnerEvents.rows.map((row) => row.payload_json.user_id))], [fixture.users.learner], "nhắc học viên chỉ đến học viên, không đến người đứng lớp");
  });
});

test("nhắc người đứng lớp: thư và thông báo trong app đúng câu chữ theo vai trò, buổi Zoom", async () => {
  await withFixture(async (fixture) => {
    await asWorker(emitDueSessionStaffReminderEvents);
    const events = await staffEvents(fixture);
    const sender = await deliverEmails(fixture, events);
    assert.equal(sender.messages.length, 5, "mỗi event một thư, không ai nhận hai lần cho cùng buổi");
    const zoomDate = (await pool.query<{ session_date: Date }>("SELECT session_date FROM lop_hoc.cohort_sessions WHERE id = $1", [fixture.zoomSessionId])).rows[0]!.session_date;
    const start = clock(zoomDate);
    const opens = clock(new Date(zoomDate.getTime() - 30 * 60_000));

    const lead = messageFor(sender, fixture, "lead", 1);
    assert.match(lead.subject, /^Nhắc lịch đứng lớp: Buổi 1 bắt đầu lúc \d\d:\d\d hôm nay$/);
    assert.ok(lead.text.includes(`Chào anh Hùng, hôm nay ${start} anh đứng lớp chính lớp ${fixture.cohortCode} buổi 1/3 "Bài 1 "AI"".`), lead.text);
    assert.ok(lead.text.includes(`Từ ${opens} anh bấm link này để mở phòng Zoom làm chủ phòng: ${WEB}/zoom/day.html?buoi=${fixture.zoomSessionId}`), lead.text);
    assert.ok(lead.text.includes(`Nếu link lỗi: vào ${WEB}/giang-vien bấm Bắt đầu dạy.`));
    assert.ok(lead.text.includes("Phòng chờ đang bật: bấm Admit để cho học viên vào."));
    assert.ok(lead.text.includes("Participants → tên → More → Make co-host"));
    assert.ok(lead.text.includes("Cùng đứng lớp: Trợ giảng: Lê Thị Mai; Kỹ thuật: Phạm Quốc Bảo."));
    assert.equal(lead.text.includes("zoom.us/j/"), false, "giảng viên chính vào bằng trang dạy, không bằng link khách");
    assert.ok(lead.html.includes("&quot;AI&quot;"), "html phải escape tên bài");

    const assistant = messageFor(sender, fixture, "assistant", 1);
    assert.ok(assistant.text.includes(`Chào chị Mai, hôm nay ${start} chị là trợ giảng lớp ${fixture.cohortCode} buổi 1/3 "Bài 1 "AI"", giảng viên chính Trần Văn Hùng.`), assistant.text);
    assert.ok(assistant.text.includes("Vào phòng Zoom: https://zoom.us/j/82370357497 (Meeting ID 823 7035 7497 · Passcode Pw1234) — điền tên và email để vào, rồi nhờ giảng viên chính gán đồng chủ trì."));
    assert.equal(assistant.text.includes("Admit"), false, "trợ giảng không được giao việc trông phòng chờ");
    assert.equal(assistant.text.includes("/zoom/day.html"), false);

    const technician = messageFor(sender, fixture, "technician", 1);
    assert.ok(technician.text.includes(`Chào anh Bảo, hôm nay ${start} anh là kỹ thuật viên lớp ${fixture.cohortCode} buổi 1/3 "Bài 1 "AI"", giảng viên chính Trần Văn Hùng.`), technician.text);
    assert.ok(technician.text.includes("https://zoom.us/j/82370357497 (Meeting ID 823 7035 7497 · Passcode Pw1234)"));
    assert.ok(technician.text.includes("Anh trông phòng chờ và bấm Admit cho học viên."));

    const inApp = await pool.query<{ type: string; title: string; body: string }>(
      "SELECT type, title, body FROM he_thong.notifications WHERE user_id = $1 AND body LIKE '%buổi 1/3%'",
      [fixture.users.lead],
    );
    assert.equal(inApp.rows.length, 1);
    assert.equal(inApp.rows[0]!.type, "session_staff_reminder");
    assert.ok(inApp.rows[0]!.body.includes(`${WEB}/zoom/day.html?buoi=${fixture.zoomSessionId}`));
  });
});

test("nhắc người đứng lớp: buổi không phải Zoom có giờ và địa điểm, không có dòng Zoom", async () => {
  await withFixture(async (fixture) => {
    await asWorker(emitDueSessionStaffReminderEvents);
    const sender = await deliverEmails(fixture, await staffEvents(fixture));
    for (const who of ["lead", "technician"]) {
      const message = messageFor(sender, fixture, who, 2);
      assert.ok(message.text.includes("Địa điểm: Phòng 3 HNCA, 12 Lê Lợi."), message.text);
      assert.equal(/zoom/i.test(message.text), false, `${who}: buổi trực tiếp không có hướng dẫn Zoom`);
      assert.equal(message.text.includes("Admit"), false);
    }
    assert.ok(messageFor(sender, fixture, "technician", 2).text.includes("là kỹ thuật viên"));
  });
});

test("nhắc người đứng lớp: dời giờ xếp lại một lần có dấu đổi giờ; bỏ phân công thì event cũ không tạo thông báo", async () => {
  await withFixture(async (fixture) => {
    await asWorker(emitDueSessionStaffReminderEvents);
    await pool.query("UPDATE lop_hoc.cohort_sessions SET session_date = now() + interval '80 minutes' WHERE id = $1", [fixture.zoomSessionId]);
    assert.equal(await asWorker(emitDueSessionStaffReminderEvents), 3, "đổi giờ trong cửa sổ xếp lại đúng ba người của buổi đó");
    const rescheduled = (await staffEvents(fixture)).filter((event) => event.aggregate_id === fixture.zoomSessionId && event.payload_json.is_rescheduled === true);
    assert.equal(rescheduled.length, 3);
    assert.equal(await asWorker(emitDueSessionStaffReminderEvents), 0);

    const oldEvent = (await staffEvents(fixture)).find((event) => event.aggregate_id === fixture.zoomSessionId && event.payload_json.is_rescheduled === false)!;
    await asWorker((worker) => runNotificationFanoutHandler(worker, asItem(oldEvent), env, logger()));
    const stale = await pool.query("SELECT 1 FROM he_thong.notifications WHERE source_event_id = $1", [oldEvent.event_id]);
    assert.equal(stale.rowCount, 0, "event giờ cũ không tạo thông báo");

    const current = rescheduled.find((event) => event.payload_json.role === "assistant")!;
    await pool.query("DELETE FROM lop_hoc.session_staff WHERE cohort_session_id = $1 AND user_id = $2", [fixture.zoomSessionId, fixture.users.assistant]);
    await asWorker((worker) => runNotificationFanoutHandler(worker, asItem(current), env, logger()));
    const removed = await pool.query("SELECT 1 FROM he_thong.notifications WHERE source_event_id = $1", [current.event_id]);
    assert.equal(removed.rowCount, 0, "người đã bị bỏ phân công không nhận thông báo");

    const leadEvent = rescheduled.find((event) => event.payload_json.role === "lead")!;
    const sender = await deliverEmails(fixture, [leadEvent]);
    assert.match(sender.messages[0]!.subject, /^Đổi giờ: Buổi 1 bắt đầu lúc/);
    assert.ok(sender.messages[0]!.text.startsWith("Lưu ý: buổi học đã đổi giờ."));
  });
});
