import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import "dotenv/config";
import { Pool, type PoolClient } from "pg";
import type { Logger } from "pino";
import { MailSendError, type MailSender } from "../mail/mail-sender.js";
import { createEmailDeliveryPollerConfig } from "../notification/email-delivery.poller.js";
import type { EmailDeliveryClaimedItem } from "../notification/email-delivery.types.js";
import { runNotificationFanoutHandler } from "../notification/notification-fanout.handler.js";
import type { OutboxClaimedItem } from "../outbox/outbox.types.js";
import { outboxHandlersFor, CONSUMER_NAME } from "../../config/constants.js";
import { emitDueSessionReminderEvents } from "./session-reminder.repository.js";

const connectionString = process.env.DATABASE_URL ?? "";
if (!/\/[^/?]*test[^/?]*(?:\?|$)/i.test(connectionString)) throw new Error("session reminder integration requires DATABASE_URL for a test database");
const pool = new Pool({ connectionString });
const cutoff = { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: new Date("2000-01-01T00:00:00Z") };

after(async () => {
  await cleanupSessionReminderResidue();
  await pool.end();
});

function logger(): Logger {
  return { info: () => undefined, error: () => undefined, warn: () => undefined } as unknown as Logger;
}

class CapturingSender implements MailSender {
  readonly calls: string[] = [];
  readonly messages: Array<{ to: string; html: string; text: string }> = [];

  async send(message: { to: string; html: string; text: string }): Promise<void> {
    this.calls.push(message.to);
    this.messages.push(message);
  }
}

interface Fixture {
  marker: string;
  cohortId: string;
  activeEnrollmentId: string;
  activeUserId: string;
  dueSessionId: string;
}

async function seed(client: PoolClient): Promise<Fixture> {
  const marker = `session_reminder_${randomUUID().slice(0, 8)}`;
  const course = await client.query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id", [`${marker}-course`, marker]);
  const version = await client.query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $3) RETURNING id", [course.rows[0]!.id, `${marker}-v1`, marker]);
  const cohort = await client.query<{ id: string }>(
    "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, zalo_group_invite_url) VALUES ($1, $2, $3, $4, current_date, $5) RETURNING id",
    [course.rows[0]!.id, version.rows[0]!.id, `${marker}-C`, marker, "https://zalo.me/g/session-reminder"],
  );
  const activeUser = await client.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten, danh_xung) VALUES ($1, 'Nguyễn Thị Lan', 'chi') RETURNING id", [`${marker}.active@example.invalid`]);
  const withdrawnUser = await client.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Nguyễn Văn Rút') RETURNING id", [`${marker}.withdrawn@example.invalid`]);
  const activeEnrollment = await client.query<{ id: string }>("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, 'active', now()) RETURNING id", [activeUser.rows[0]!.id, cohort.rows[0]!.id]);
  await client.query("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status) VALUES ($1, $2, 'withdrawn')", [withdrawnUser.rows[0]!.id, cohort.rows[0]!.id]);
  const lessons = [] as Array<{ rows: Array<{ id: string }> }>;
  for (const order of [1, 2, 3, 4]) {
    lessons.push(await client.query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, $3) RETURNING id", [version.rows[0]!.id, order, `Buổi ${order}`]));
  }
  const makeSession = async (lessonId: string, minutes: number, status = "scheduled") => {
    const row = await client.query<{ id: string }>(
      "INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, status, calendar_event_uid) VALUES ($1, $2, now() + make_interval(mins => $3::int), 120, $4, $5) RETURNING id",
      [cohort.rows[0]!.id, lessonId, minutes, status, `${marker}-${minutes}-${status}@test.invalid`],
    );
    return row.rows[0]!.id;
  };
  const dueSessionId = await makeSession(lessons[0]!.rows[0]!.id, 60);
  await makeSession(lessons[1]!.rows[0]!.id, 121);
  await makeSession(lessons[2]!.rows[0]!.id, -1);
  await makeSession(lessons[3]!.rows[0]!.id, 60, "cancelled");
  return { marker, cohortId: cohort.rows[0]!.id, activeEnrollmentId: activeEnrollment.rows[0]!.id, activeUserId: activeUser.rows[0]!.id, dueSessionId };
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
  if (!course.rows[0]) return;
  const cohort = await pool.query<{ id: string }>("SELECT id FROM lop_hoc.cohorts WHERE course_id = $1", [course.rows[0].id]);
  const cohortIds = cohort.rows.map((row) => row.id);
  const sessions = cohortIds.length === 0 ? [] : (await pool.query<{ id: string }>("SELECT id FROM lop_hoc.cohort_sessions WHERE cohort_id = ANY($1::bigint[])", [cohortIds])).rows;
  if (sessions.length > 0) await pool.query("DELETE FROM he_thong.outbox_events WHERE aggregate_type = 'cohort_session' AND aggregate_id = ANY($1::bigint[])", [sessions.map((row) => row.id)]);
  if (cohortIds.length > 0) {
    await pool.query("DELETE FROM lop_hoc.zoom_registrants WHERE enrollment_id IN (SELECT id FROM lop_hoc.enrollments WHERE cohort_id = ANY($1::bigint[]))", [cohortIds]);
    await pool.query("DELETE FROM lop_hoc.hoc_bu WHERE enrollment_id IN (SELECT id FROM lop_hoc.enrollments WHERE cohort_id = ANY($1::bigint[]))", [cohortIds]);
    await pool.query("DELETE FROM lop_hoc.enrollments WHERE cohort_id = ANY($1::bigint[])", [cohortIds]);
    await pool.query("DELETE FROM lop_hoc.cohort_sessions WHERE cohort_id = ANY($1::bigint[])", [cohortIds]);
    await pool.query("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [cohortIds]);
  }
  await pool.query("DELETE FROM lop_hoc.lessons WHERE curriculum_version_id IN (SELECT id FROM lop_hoc.curriculum_versions WHERE course_id = $1)", [course.rows[0].id]);
  await pool.query("DELETE FROM lop_hoc.curriculum_versions WHERE course_id = $1", [course.rows[0].id]);
  await pool.query("DELETE FROM lop_hoc.courses WHERE id = $1", [course.rows[0].id]);
  await pool.query("DELETE FROM he_thong.notifications WHERE user_id IN (SELECT id FROM he_thong.nguoi_dung WHERE email LIKE $1)", [`${marker}.%@example.invalid`]);
  await pool.query("DELETE FROM he_thong.nguoi_dung WHERE email LIKE $1", [`${marker}.%@example.invalid`]);
}

async function cleanupSessionReminderResidue(): Promise<void> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT cs.id
       FROM lop_hoc.cohort_sessions cs
       JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
       JOIN lop_hoc.courses co ON co.id = c.course_id
      WHERE co.slug LIKE 'session_reminder_%'`,
  );
  if (rows.length > 0) await pool.query("DELETE FROM he_thong.outbox_events WHERE aggregate_type = 'cohort_session' AND aggregate_id = ANY($1::bigint[])", [rows.map((row) => row.id)]);
  const courses = await pool.query<{ slug: string }>("SELECT slug FROM lop_hoc.courses WHERE slug LIKE 'session_reminder_%'");
  for (const course of courses.rows) await cleanup(course.slug.replace(/-course$/, ""));
}

test("session reminder: worker role only emits active learner inside [start-2h, start), and fan-out forces email", async () => {
  await cleanupSessionReminderResidue();
  const client = await pool.connect();
  let fixture: Fixture | undefined;
  try {
    fixture = await seed(client);
  } finally {
    client.release();
  }
  try {
    await asWorker(emitDueSessionReminderEvents);
    const event = await pool.query<{ event_id: string; payload_json: Record<string, unknown> }>("SELECT event_id, payload_json FROM he_thong.outbox_events WHERE aggregate_id = $1 AND event_type = 'session.reminder_due'", [fixture.dueSessionId]);
    assert.equal(event.rows.length, 1);
    assert.equal(event.rows[0]!.payload_json.user_id, fixture.activeUserId);
    assert.equal(event.rows[0]!.payload_json.cohort_id, fixture.cohortId, "payload mang lớp chứa buổi để thư dựng link /lop-cua-toi/<lớp>/buoi/<mã>");
    const allCohortEvents = await pool.query(
      "SELECT 1 FROM he_thong.outbox_events WHERE event_type = 'session.reminder_due' AND aggregate_id IN (SELECT id FROM lop_hoc.cohort_sessions WHERE cohort_id = $1)",
      [fixture.cohortId],
    );
    assert.equal(allCohortEvents.rowCount, 1, "chỉ học viên active của buổi nằm trong cửa sổ hai giờ được xếp event");
    await pool.query("INSERT INTO he_thong.notification_preferences (user_id, notification_type, web_enabled, email_enabled) VALUES ($1, 'session_reminder', false, false)", [fixture.activeUserId]);
    const item: OutboxClaimedItem = {
      id: 1, attempts: 0, correlation_id: null, event_id: event.rows[0]!.event_id, event_type: "session.reminder_due", aggregate_type: "cohort_session", aggregate_id: fixture.dueSessionId,
      payload_json: event.rows[0]!.payload_json, schema_version: 1, occurred_at: new Date(), max_attempts: 5,
    };
    const fanout = await pool.connect();
    try {
      await fanout.query("BEGIN");
      await runNotificationFanoutHandler(fanout, item, cutoff, logger());
      const deliveries = await fanout.query<{ channel: string; dedupe_key: string; title: string }>(
        "SELECT d.channel, d.dedupe_key, n.title FROM he_thong.notification_deliveries d JOIN he_thong.notifications n ON n.id = d.notification_id WHERE n.source_event_id = $1",
        [item.event_id],
      );
      assert.deepEqual(deliveries.rows.map((row) => row.channel), ["email"]);
      assert.equal(deliveries.rows[0]!.dedupe_key, event.rows[0]!.payload_json.reminder_dedupe_key);
      assert.match(deliveries.rows[0]!.title, /^Nhắc lịch: Buổi \d+ bắt đầu lúc .* hôm nay$/);
      await fanout.query("ROLLBACK");
    } finally {
      fanout.release();
    }
  } finally {
    if (fixture) await cleanup(fixture.marker);
  }
});

test("session reminder: fan-out validity fence rejects a cancelled or moved old event", async () => {
  await cleanupSessionReminderResidue();
  const client = await pool.connect();
  let fixture: Fixture | undefined;
  try {
    fixture = await seed(client);
  } finally {
    client.release();
  }
  try {
    await asWorker(emitDueSessionReminderEvents);
    const event = await pool.query<{ event_id: string; payload_json: Record<string, unknown> }>("SELECT event_id, payload_json FROM he_thong.outbox_events WHERE aggregate_id = $1 AND event_type = 'session.reminder_due'", [fixture.dueSessionId]);
    const item: OutboxClaimedItem = {
      id: 1, attempts: 0, correlation_id: null, event_id: event.rows[0]!.event_id, event_type: "session.reminder_due", aggregate_type: "cohort_session", aggregate_id: fixture.dueSessionId,
      payload_json: event.rows[0]!.payload_json, schema_version: 1, occurred_at: new Date(), max_attempts: 5,
    };
    await pool.query("UPDATE lop_hoc.cohort_sessions SET status = 'cancelled' WHERE id = $1", [fixture.dueSessionId]);
    await asWorker(async (worker) => {
      await runNotificationFanoutHandler(worker, item, cutoff, logger());
      const notifications = await worker.query("SELECT 1 FROM he_thong.notifications WHERE source_event_id = $1", [item.event_id]);
      assert.equal(notifications.rowCount, 0, "event cũ của buổi đã huỷ không được tạo notification hoặc delivery");
    });
    await pool.query("UPDATE lop_hoc.cohort_sessions SET status = 'scheduled', session_date = now() + interval '90 minutes' WHERE id = $1", [fixture.dueSessionId]);
    await asWorker(async (worker) => {
      await runNotificationFanoutHandler(worker, item, cutoff, logger());
      const notifications = await worker.query("SELECT 1 FROM he_thong.notifications WHERE source_event_id = $1", [item.event_id]);
      assert.equal(notifications.rowCount, 0, "event giờ cũ của buổi đã đổi lịch không được tạo notification hoặc delivery");
    });
  } finally {
    if (fixture) await cleanup(fixture.marker);
  }
});

test("session reminder: send-time fence rejects a queued delivery after the session is cancelled", async () => {
  await cleanupSessionReminderResidue();
  const client = await pool.connect();
  let fixture: Fixture | undefined;
  try {
    fixture = await seed(client);
  } finally {
    client.release();
  }
  try {
    await asWorker(emitDueSessionReminderEvents);
    const event = await pool.query<{ event_id: string; payload_json: Record<string, unknown> }>("SELECT event_id, payload_json FROM he_thong.outbox_events WHERE aggregate_id = $1 AND event_type = 'session.reminder_due'", [fixture.dueSessionId]);
    const item: OutboxClaimedItem = {
      id: 1, attempts: 0, correlation_id: null, event_id: event.rows[0]!.event_id, event_type: "session.reminder_due", aggregate_type: "cohort_session", aggregate_id: fixture.dueSessionId,
      payload_json: event.rows[0]!.payload_json, schema_version: 1, occurred_at: new Date(), max_attempts: 5,
    };
    await asWorker((worker) => runNotificationFanoutHandler(worker, item, cutoff, logger()));
    const sender = new CapturingSender();
    const config = createEmailDeliveryPollerConfig({
      pool, sender, logger: logger(), setPollerHealthy: () => {}, zaloBotChatUrl: "https://zalo.me/1000000000000000000", webBaseUrl: "https://app.hungnghiepcungai.test",
    });
    const leaseToken = randomUUID();
    const claimed = await asWorker((worker) => config.claim(worker, 10, leaseToken, 60));
    const delivery = claimed.find((claimedItem) => claimedItem.notification_type === "session_reminder") as EmailDeliveryClaimedItem | undefined;
    assert.ok(delivery, "phải claim được delivery đã xếp khi buổi còn hợp lệ");
    for (const other of claimed.filter((claimedItem) => claimedItem.id !== delivery!.id)) {
      await asWorker((worker) => config.releaseLease(other, worker, leaseToken));
    }
    await pool.query("UPDATE lop_hoc.cohort_sessions SET status = 'cancelled' WHERE id = $1", [fixture.dueSessionId]);
    await assert.rejects(config.performExternalEffect(delivery!, { leaseToken }), (error: unknown) => error instanceof MailSendError && error.kind === "rejected");
    assert.equal(sender.calls.length, 0, "không gọi provider khi buổi đã mất hiệu lực sau lúc claim");
    await asWorker((worker) => config.recordEffectResult(delivery!, worker, leaseToken, { ok: false, outcome: { attempts: 1, nextAttemptAt: null, deadLetter: true, metadata: null } }));
    const result = await pool.query<{ status: string; error_message: string }>("SELECT status, error_message FROM he_thong.notification_deliveries WHERE id = $1", [delivery!.id]);
    assert.deepEqual(result.rows[0], { status: "dead_letter", error_message: "rejected" });
  } finally {
    if (fixture) await cleanup(fixture.marker);
  }
});

test("session reminder: send-time fence rejects a queued delivery after the learner withdraws", async () => {
  await cleanupSessionReminderResidue();
  const client = await pool.connect();
  let fixture: Fixture | undefined;
  try {
    fixture = await seed(client);
  } finally {
    client.release();
  }
  try {
    await asWorker(emitDueSessionReminderEvents);
    const event = await pool.query<{ event_id: string; payload_json: Record<string, unknown> }>("SELECT event_id, payload_json FROM he_thong.outbox_events WHERE aggregate_id = $1 AND event_type = 'session.reminder_due'", [fixture.dueSessionId]);
    const item: OutboxClaimedItem = {
      id: 1, attempts: 0, correlation_id: null, event_id: event.rows[0]!.event_id, event_type: "session.reminder_due", aggregate_type: "cohort_session", aggregate_id: fixture.dueSessionId,
      payload_json: event.rows[0]!.payload_json, schema_version: 1, occurred_at: new Date(), max_attempts: 5,
    };
    await asWorker((worker) => runNotificationFanoutHandler(worker, item, cutoff, logger()));
    const sender = new CapturingSender();
    const config = createEmailDeliveryPollerConfig({
      pool, sender, logger: logger(), setPollerHealthy: () => {}, zaloBotChatUrl: "https://zalo.me/1000000000000000000", webBaseUrl: "https://app.hungnghiepcungai.test",
    });
    const leaseToken = randomUUID();
    const claimed = await asWorker((worker) => config.claim(worker, 10, leaseToken, 60));
    const delivery = claimed.find((claimedItem) => claimedItem.notification_type === "session_reminder") as EmailDeliveryClaimedItem | undefined;
    assert.ok(delivery, "phải claim được delivery đã xếp khi buổi còn hợp lệ");
    for (const other of claimed.filter((claimedItem) => claimedItem.id !== delivery!.id)) {
      await asWorker((worker) => config.releaseLease(other, worker, leaseToken));
    }
    await pool.query("UPDATE lop_hoc.enrollments SET status = 'withdrawn' WHERE id = $1", [fixture.activeEnrollmentId]);
    await assert.rejects(config.performExternalEffect(delivery!, { leaseToken }), (error: unknown) => error instanceof MailSendError && error.kind === "rejected");
    assert.equal(sender.calls.length, 0, "không gọi provider khi học viên đã rút sau lúc claim");
    await asWorker((worker) => config.recordEffectResult(delivery!, worker, leaseToken, { ok: false, outcome: { attempts: 1, nextAttemptAt: null, deadLetter: true, metadata: null } }));
    const result = await pool.query<{ status: string; error_message: string }>("SELECT status, error_message FROM he_thong.notification_deliveries WHERE id = $1", [delivery!.id]);
    assert.deepEqual(result.rows[0], { status: "dead_letter", error_message: "rejected" });
  } finally {
    if (fixture) await cleanup(fixture.marker);
  }
});

test("session reminder: two worker scans are idempotent; reschedule emits one changed-time event and move-back emits none", async () => {
  await cleanupSessionReminderResidue();
  const client = await pool.connect();
  let fixture: Fixture | undefined;
  try {
    fixture = await seed(client);
  } finally {
    client.release();
  }
  try {
    const scans = await Promise.all([asWorker(emitDueSessionReminderEvents), asWorker(emitDueSessionReminderEvents)]);
    assert.equal(scans[0]! + scans[1]!, 1, "hai cron chạy đồng thời chỉ được ghi một event");
    const firstRows = await pool.query("SELECT 1 FROM he_thong.outbox_events WHERE aggregate_id = $1 AND event_type = 'session.reminder_due'", [fixture.dueSessionId]);
    assert.equal(firstRows.rowCount, 1, "hai cron chạy đồng thời phải chỉ xếp một event");
    await pool.query("UPDATE lop_hoc.cohort_sessions SET session_date = now() + interval '90 minutes' WHERE id = $1", [fixture.dueSessionId]);
    assert.equal(await asWorker(emitDueSessionReminderEvents), 1, "dời lịch trong cửa sổ phải xếp đúng một event mới");
    const changed = await pool.query<{ payload_json: { is_rescheduled: boolean } }>("SELECT payload_json FROM he_thong.outbox_events WHERE aggregate_id = $1 AND event_type = 'session.reminder_due' ORDER BY id", [fixture.dueSessionId]);
    assert.equal(changed.rows.length, 2);
    assert.equal(changed.rows[1]!.payload_json.is_rescheduled, true);
    await pool.query("UPDATE lop_hoc.cohort_sessions SET session_date = (SELECT min((payload_json->>'session_date')::timestamptz) FROM he_thong.outbox_events WHERE aggregate_id = $1) WHERE id = $1", [fixture.dueSessionId]);
    assert.equal(await asWorker(emitDueSessionReminderEvents), 0, "dời lại giờ đã nhắc không được xếp event thứ ba");
  } finally {
    if (fixture) await cleanup(fixture.marker);
  }
});

test("session reminder: archived cohort is skipped", async () => {
  await cleanupSessionReminderResidue();
  const client = await pool.connect();
  let fixture: Fixture | undefined;
  try {
    fixture = await seed(client);
    await client.query("UPDATE lop_hoc.cohorts SET status = 'archived' WHERE id = $1", [fixture.cohortId]);
  } finally {
    client.release();
  }
  try {
    await asWorker(emitDueSessionReminderEvents);
    const events = await pool.query("SELECT 1 FROM he_thong.outbox_events WHERE aggregate_id = $1 AND event_type = 'session.reminder_due'", [fixture.dueSessionId]);
    assert.equal(events.rowCount, 0, "cohort archived không được xếp email");
  } finally {
    if (fixture) await cleanup(fixture.marker);
  }
});

interface HocBuFixture extends Fixture {
  makeUpUserId: string;
  makeUpEnrollmentId: string;
  hocBuId: string;
  laterCohortId: string;
  laterOwnUserId: string;
  laterSessionId: string;
}

/** Lớp gốc (fixture) + lớp sau cùng khoá có một buổi sắp tới; một học viên của lớp gốc được xếp học bù vào buổi đó. */
async function seedHocBuReminder(client: PoolClient): Promise<HocBuFixture> {
  const fixture = await seed(client);
  const base = await client.query<{ course_id: string; curriculum_version_id: string; lesson_id: string }>(
    `SELECT c.course_id, c.curriculum_version_id, (SELECT id FROM lop_hoc.lessons WHERE curriculum_version_id = c.curriculum_version_id ORDER BY order_index LIMIT 1) AS lesson_id
       FROM lop_hoc.cohorts c WHERE c.id = $1`,
    [fixture.cohortId],
  );
  const later = await client.query<{ id: string }>(
    "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, zalo_group_invite_url) VALUES ($1, $2, $3, $4, current_date, $5) RETURNING id",
    [base.rows[0]!.course_id, base.rows[0]!.curriculum_version_id, `${fixture.marker}-LATER`, `${fixture.marker}-later`, "https://zalo.me/g/lop-sau"],
  );
  const laterSession = await client.query<{ id: string }>(
    "INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid) VALUES ($1, $2, now() + interval '90 minutes', 120, $3) RETURNING id",
    [later.rows[0]!.id, base.rows[0]!.lesson_id, `${fixture.marker}-later@test.invalid`],
  );
  const laterOwn = await client.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Học Viên Lớp Sau') RETURNING id", [`${fixture.marker}.later@example.invalid`]);
  await client.query("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, 'active', now())", [laterOwn.rows[0]!.id, later.rows[0]!.id]);
  const makeUp = await client.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten, danh_xung) VALUES ($1, 'Trần Văn Bù', 'anh') RETURNING id", [`${fixture.marker}.makeup@example.invalid`]);
  const enrollment = await client.query<{ id: string }>("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, 'active', now()) RETURNING id", [makeUp.rows[0]!.id, fixture.cohortId]);
  const hocBu = await client.query<{ id: string }>(
    "INSERT INTO lop_hoc.hoc_bu (enrollment_id, buoi_goc_id, buoi_bu_id, xep_by) VALUES ($1, $2, $3, $4) RETURNING id",
    [enrollment.rows[0]!.id, fixture.dueSessionId, laterSession.rows[0]!.id, makeUp.rows[0]!.id],
  );
  return {
    ...fixture,
    makeUpUserId: makeUp.rows[0]!.id,
    makeUpEnrollmentId: enrollment.rows[0]!.id,
    hocBuId: hocBu.rows[0]!.id,
    laterCohortId: later.rows[0]!.id,
    laterOwnUserId: laterOwn.rows[0]!.id,
    laterSessionId: laterSession.rows[0]!.id,
  };
}

async function reminderEvents(sessionId: string) {
  const { rows } = await pool.query<{ event_id: string; payload_json: Record<string, unknown> }>(
    "SELECT event_id, payload_json FROM he_thong.outbox_events WHERE aggregate_id = $1 AND event_type = 'session.reminder_due' ORDER BY id",
    [sessionId],
  );
  return rows;
}

function reminderItem(event: { event_id: string; payload_json: Record<string, unknown> }, sessionId: string): OutboxClaimedItem {
  return { id: 1, attempts: 0, correlation_id: null, event_id: event.event_id, event_type: "session.reminder_due", aggregate_type: "cohort_session", aggregate_id: sessionId, payload_json: event.payload_json, schema_version: 1, occurred_at: new Date(), max_attempts: 5 };
}

test("session reminder học bù: người học bù nhận đúng một nhắc cho buổi bù, kèm dòng 'Buổi học bù', link qua lớp gốc, không có link nhóm Zalo lớp sau", async () => {
  await cleanupSessionReminderResidue();
  const client = await pool.connect();
  let fixture: HocBuFixture | undefined;
  try {
    fixture = await seedHocBuReminder(client);
  } finally {
    client.release();
  }
  try {
    await asWorker(emitDueSessionReminderEvents);
    assert.equal(await asWorker(emitDueSessionReminderEvents), 0, "quét lần hai không xếp thêm");
    const events = await reminderEvents(fixture.laterSessionId);
    const users = events.map((event) => event.payload_json.user_id).sort();
    assert.deepEqual(users, [fixture.laterOwnUserId, fixture.makeUpUserId].sort(), "học viên lớp sau và người học bù mỗi người đúng một nhắc");
    const own = events.find((event) => event.payload_json.user_id === fixture!.laterOwnUserId)!;
    assert.equal(own.payload_json.hoc_bu_id, null);
    assert.equal(own.payload_json.cohort_id, fixture.laterCohortId);
    assert.equal(own.payload_json.zalo_group_invite_url, "https://zalo.me/g/lop-sau");
    const makeUp = events.find((event) => event.payload_json.user_id === fixture!.makeUpUserId)!;
    assert.equal(makeUp.payload_json.hoc_bu_id, fixture.hocBuId);
    assert.equal(makeUp.payload_json.cohort_goc_id, fixture.cohortId);
    assert.equal(makeUp.payload_json.cohort_id, fixture.laterCohortId);
    assert.equal(makeUp.payload_json.zalo_group_invite_url, null, "người học bù không được mời vào nhóm Zalo của lớp sau");
    assert.match(String(makeUp.payload_json.reminder_dedupe_key), new RegExp(`^session_reminder:${fixture.laterSessionId}:\\d+:${fixture.makeUpUserId}$`), "khoá idempotency theo buổi, ngày và người");

    await asWorker((worker) => runNotificationFanoutHandler(worker, reminderItem(makeUp, fixture!.laterSessionId), cutoff, logger()));
    const sender = new CapturingSender();
    const messages: Array<{ text: string; to: string }> = [];
    const config = createEmailDeliveryPollerConfig({
      pool, sender: { send: async (message) => { messages.push({ text: message.text, to: message.to }); } }, logger: logger(), setPollerHealthy: () => {}, zaloBotChatUrl: "https://zalo.me/1000000000000000000", webBaseUrl: "https://app.hungnghiepcungai.test",
    });
    const leaseToken = randomUUID();
    const claimed = await asWorker((worker) => config.claim(worker, 20, leaseToken, 60));
    const delivery = claimed.find((item) => item.notification_type === "session_reminder" && (item.notification_data_json as { user_id: string }).user_id === fixture!.makeUpUserId) as EmailDeliveryClaimedItem | undefined;
    assert.ok(delivery, "phải có delivery email cho người học bù");
    for (const other of claimed.filter((item) => item.id !== delivery!.id)) await asWorker((worker) => config.releaseLease(other, worker, leaseToken));
    await config.performExternalEffect(delivery!, { leaseToken });
    assert.equal(messages.length, 1);
    assert.match(messages[0]!.text, /^Buổi học bù\n\nChào anh Bù,/);
    assert.ok(messages[0]!.text.includes(`https://app.hungnghiepcungai.test/lop-cua-toi/${fixture.cohortId}/buoi/${fixture.laterSessionId}`));
    assert.doesNotMatch(messages[0]!.text, /zalo\.me\/g\/lop-sau/);
    assert.equal(sender.calls.length, 0);
  } finally {
    if (fixture) await cleanup(fixture.marker);
  }
});

test("session reminder học bù: hai dòng da_xep của cùng một người cùng trỏ một buổi bù ⇒ đúng một event, một notification, một email", async () => {
  await cleanupSessionReminderResidue();
  const client = await pool.connect();
  let fixture: HocBuFixture | undefined;
  try {
    fixture = await seedHocBuReminder(client);
    const other = await client.query<{ id: string }>("SELECT id FROM lop_hoc.cohort_sessions WHERE cohort_id = $1 AND id <> $2 ORDER BY id LIMIT 1", [fixture.cohortId, fixture.dueSessionId]);
    await client.query("INSERT INTO lop_hoc.hoc_bu (enrollment_id, buoi_goc_id, buoi_bu_id, xep_by) VALUES ($1, $2, $3, $4)", [fixture.makeUpEnrollmentId, other.rows[0]!.id, fixture.laterSessionId, fixture.makeUpUserId]);
  } finally {
    client.release();
  }
  try {
    await asWorker(emitDueSessionReminderEvents);
    assert.equal(await asWorker(emitDueSessionReminderEvents), 0);
    const mine = (await reminderEvents(fixture.laterSessionId)).filter((event) => event.payload_json.user_id === fixture!.makeUpUserId);
    assert.equal(mine.length, 1, "một người một buổi bù một event dù có hai dòng hoc_bu");
    await asWorker((worker) => runNotificationFanoutHandler(worker, reminderItem(mine[0]!, fixture!.laterSessionId), cutoff, logger()));
    const notifications = await pool.query("SELECT 1 FROM he_thong.notifications WHERE user_id = $1", [fixture.makeUpUserId]);
    assert.equal(notifications.rowCount, 1);
    const deliveries = await pool.query("SELECT 1 FROM he_thong.notification_deliveries WHERE channel = 'email' AND notification_id IN (SELECT id FROM he_thong.notifications WHERE user_id = $1)", [fixture.makeUpUserId]);
    assert.equal(deliveries.rowCount, 1, "đúng một email");
  } finally {
    if (fixture) await cleanup(fixture.marker);
  }
});

test("session reminder học bù: đổi giờ buổi bù ⇒ người học bù nhận event 'đổi lịch' (is_rescheduled) với tiêu đề 'Đổi giờ'", async () => {
  await cleanupSessionReminderResidue();
  const client = await pool.connect();
  let fixture: HocBuFixture | undefined;
  try {
    fixture = await seedHocBuReminder(client);
  } finally {
    client.release();
  }
  try {
    await asWorker(emitDueSessionReminderEvents);
    await pool.query("UPDATE lop_hoc.cohort_sessions SET session_date = now() + interval '100 minutes' WHERE id = $1", [fixture.laterSessionId]);
    await asWorker(emitDueSessionReminderEvents);
    const mine = (await reminderEvents(fixture.laterSessionId)).filter((event) => event.payload_json.user_id === fixture!.makeUpUserId);
    assert.deepEqual(mine.map((event) => event.payload_json.is_rescheduled), [false, true], "event thứ hai của người học bù là biến thể đổi lịch");
    await asWorker((worker) => runNotificationFanoutHandler(worker, reminderItem(mine[1]!, fixture!.laterSessionId), cutoff, logger()));
    const title = await pool.query<{ title: string }>("SELECT title FROM he_thong.notifications WHERE user_id = $1", [fixture.makeUpUserId]);
    assert.ok(title.rows.some((row) => row.title.startsWith("Đổi giờ: ")), "tiêu đề notification là biến thể đổi giờ");
  } finally {
    if (fixture) await cleanup(fixture.marker);
  }
});

test("session reminder học bù: lịch đã huỷ ⇒ không xếp nhắc mới, nhắc cũ không tạo notification và thư đang chờ bị từ chối lúc gửi", async () => {
  await cleanupSessionReminderResidue();
  const client = await pool.connect();
  let fixture: HocBuFixture | undefined;
  try {
    fixture = await seedHocBuReminder(client);
  } finally {
    client.release();
  }
  try {
    await asWorker(emitDueSessionReminderEvents);
    const makeUp = (await reminderEvents(fixture.laterSessionId)).find((event) => event.payload_json.user_id === fixture!.makeUpUserId)!;
    await asWorker((worker) => runNotificationFanoutHandler(worker, reminderItem(makeUp, fixture!.laterSessionId), cutoff, logger()));

    const config = createEmailDeliveryPollerConfig({
      pool, sender: { send: async () => { throw new Error("không được gửi"); } }, logger: logger(), setPollerHealthy: () => {}, zaloBotChatUrl: "https://zalo.me/1000000000000000000", webBaseUrl: "https://app.hungnghiepcungai.test",
    });
    const leaseToken = randomUUID();
    const claimed = await asWorker((worker) => config.claim(worker, 20, leaseToken, 60));
    const delivery = claimed.find((item) => item.notification_type === "session_reminder" && (item.notification_data_json as { user_id: string }).user_id === fixture!.makeUpUserId) as EmailDeliveryClaimedItem | undefined;
    assert.ok(delivery);
    for (const other of claimed.filter((item) => item.id !== delivery!.id)) await asWorker((worker) => config.releaseLease(other, worker, leaseToken));

    await pool.query("UPDATE lop_hoc.hoc_bu SET trang_thai = 'da_huy', huy_by = $2, huy_at = now() WHERE id = $1", [fixture.hocBuId, fixture.makeUpUserId]);
    await assert.rejects(config.performExternalEffect(delivery!, { leaseToken }), (error: unknown) => error instanceof MailSendError && error.kind === "rejected");

    await pool.query("DELETE FROM he_thong.outbox_events WHERE aggregate_id = $1 AND event_type = 'session.reminder_due'", [fixture.laterSessionId]);
    await pool.query("DELETE FROM he_thong.notification_deliveries WHERE notification_id IN (SELECT id FROM he_thong.notifications WHERE user_id = $1)", [fixture.makeUpUserId]);
    await pool.query("DELETE FROM he_thong.notifications WHERE user_id = $1", [fixture.makeUpUserId]);
    await asWorker(emitDueSessionReminderEvents);
    const after = (await reminderEvents(fixture.laterSessionId)).map((event) => event.payload_json.user_id);
    assert.deepEqual(after, [fixture.laterOwnUserId], "sau khi huỷ chỉ còn học viên của chính lớp sau");

    await asWorker((worker) => runNotificationFanoutHandler(worker, reminderItem(makeUp, fixture!.laterSessionId), cutoff, logger()));
    const stale = await pool.query("SELECT 1 FROM he_thong.notifications WHERE source_event_id = $1", [makeUp.event_id]);
    assert.equal(stale.rowCount, 0, "event nhắc cũ của lịch đã huỷ không được tạo notification");
  } finally {
    if (fixture) await cleanup(fixture.marker);
  }
});

test("session reminder event is dispatched to notification fanout", () => {
  assert.deepEqual(outboxHandlersFor("session.reminder_due"), [CONSUMER_NAME.NOTIFICATION_FANOUT]);
});

interface OriginMakeUpFixture {
  marker: string;
  userId: string;
  originCohortId: string;
  originDueSessionId: string;
  makeUpSessionId: string;
  siblingSessionId: string;
  hocBuId: string | null;
}

/**
 * Lớp gốc (buổi đã qua mà học viên vắng + một buổi còn trong cửa sổ 2 giờ) và lớp sau cùng khoá (buổi bù + một buổi khác
 * cũng trong cửa sổ). Học viên có ghi danh gốc ở trạng thái `originStatus`; `hocBu` chọn dòng học bù trỏ buổi bù.
 */
async function seedOriginMakeUp(
  client: PoolClient,
  options: { originStatus: string; hocBu: "da_xep" | "da_huy" | "none"; ownLaterStatus?: string },
): Promise<OriginMakeUpFixture> {
  const marker = `session_reminder_${randomUUID().slice(0, 8)}`;
  const course = await client.query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id", [`${marker}-course`, marker]);
  const version = await client.query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $3) RETURNING id", [course.rows[0]!.id, `${marker}-v1`, marker]);
  const lessons: string[] = [];
  for (const order of [1, 2, 3]) {
    const lesson = await client.query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, $3) RETURNING id", [version.rows[0]!.id, order, `Buổi ${order}`]);
    lessons.push(lesson.rows[0]!.id);
  }
  const cohort = async (code: string) =>
    (await client.query<{ id: string }>(
      "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, status) VALUES ($1, $2, $3, $4, current_date, 'in_progress') RETURNING id",
      [course.rows[0]!.id, version.rows[0]!.id, `${marker}-${code}`, `${marker}-${code}`],
    )).rows[0]!.id;
  const session = async (cohortId: string, lessonId: string, minutes: number, status: string) =>
    (await client.query<{ id: string }>(
      "INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, status, calendar_event_uid) VALUES ($1, $2, now() + make_interval(mins => $3::int), 120, $4, $5) RETURNING id",
      [cohortId, lessonId, minutes, status, `${marker}-${cohortId}-${lessonId}@test.invalid`],
    )).rows[0]!.id;
  const origin = await cohort("GOC");
  const later = await cohort("SAU");
  const missedSessionId = await session(origin, lessons[0]!, -48 * 60, "completed");
  const originDueSessionId = await session(origin, lessons[1]!, 60, "scheduled");
  const makeUpSessionId = await session(later, lessons[0]!, 90, "scheduled");
  const siblingSessionId = await session(later, lessons[1]!, 100, "scheduled");
  const user = await client.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten, danh_xung) VALUES ($1, 'Lê Văn Bù', 'anh') RETURNING id", [`${marker}.user@example.invalid`]);
  const enrollment = await client.query<{ id: string }>(
    "INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at, completed_at) VALUES ($1, $2, $3, now() - interval '30 days', CASE WHEN $3 = 'completed' THEN now() ELSE NULL END) RETURNING id",
    [user.rows[0]!.id, origin, options.originStatus],
  );
  if (options.ownLaterStatus) {
    await client.query("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, $3, now())", [user.rows[0]!.id, later, options.ownLaterStatus]);
  }
  let hocBuId: string | null = null;
  if (options.hocBu !== "none") {
    const hocBu = await client.query<{ id: string }>(
      "INSERT INTO lop_hoc.hoc_bu (enrollment_id, buoi_goc_id, buoi_bu_id, trang_thai, xep_by, huy_by, huy_at) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
      [enrollment.rows[0]!.id, missedSessionId, makeUpSessionId, options.hocBu, user.rows[0]!.id, options.hocBu === "da_huy" ? user.rows[0]!.id : null, options.hocBu === "da_huy" ? new Date() : null],
    );
    hocBuId = hocBu.rows[0]!.id;
  }
  return { marker, userId: user.rows[0]!.id, originCohortId: origin, originDueSessionId, makeUpSessionId, siblingSessionId, hocBuId };
}

async function eventsForUser(fixture: OriginMakeUpFixture) {
  const { rows } = await pool.query<{ aggregate_id: string; payload_json: Record<string, unknown> }>(
    `SELECT aggregate_id::text AS aggregate_id, payload_json FROM he_thong.outbox_events
      WHERE event_type = 'session.reminder_due' AND aggregate_id = ANY($1::bigint[]) AND payload_json->>'user_id' = $2
      ORDER BY id`,
    [[fixture.originDueSessionId, fixture.makeUpSessionId, fixture.siblingSessionId], fixture.userId],
  );
  return rows;
}

async function withOriginMakeUp(
  options: Parameters<typeof seedOriginMakeUp>[1],
  run: (fixture: OriginMakeUpFixture) => Promise<void>,
): Promise<void> {
  await cleanupSessionReminderResidue();
  const client = await pool.connect();
  let fixture: OriginMakeUpFixture | undefined;
  try {
    fixture = await seedOriginMakeUp(client, options);
  } finally {
    client.release();
  }
  try {
    await run(fixture);
  } finally {
    await cleanup(fixture.marker);
  }
}

test("session reminder học bù, ghi danh gốc completed: có da_xep ⇒ đúng một event của buổi bù, mang hoc_bu_id và lớp gốc", async () => {
  await withOriginMakeUp({ originStatus: "completed", hocBu: "da_xep" }, async (fixture) => {
    await asWorker(emitDueSessionReminderEvents);
    assert.equal(await asWorker(emitDueSessionReminderEvents), 0, "quét lần hai không xếp thêm");
    const events = await eventsForUser(fixture);
    assert.equal(events.length, 1, "người học bù có ghi danh gốc completed nhận đúng một event");
    assert.equal(events[0]!.aggregate_id, fixture.makeUpSessionId);
    assert.equal(events[0]!.payload_json.hoc_bu_id, fixture.hocBuId);
    assert.equal(events[0]!.payload_json.cohort_goc_id, fixture.originCohortId);
  });
});

test("session reminder học bù, ghi danh gốc completed: không có da_xep ⇒ không nhận nhắc buổi nào của lớp cũ dù còn trong cửa sổ", async () => {
  await withOriginMakeUp({ originStatus: "completed", hocBu: "none" }, async (fixture) => {
    await asWorker(emitDueSessionReminderEvents);
    assert.equal((await eventsForUser(fixture)).length, 0);
  });
});

test("session reminder học bù, ghi danh gốc completed: buổi khác của lớp cũ và của lớp bù cùng trong cửa sổ ⇒ chỉ event của đúng buổi bù", async () => {
  await withOriginMakeUp({ originStatus: "completed", hocBu: "da_xep" }, async (fixture) => {
    const due = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM lop_hoc.cohort_sessions WHERE id = ANY($1::bigint[]) AND session_date - interval '2 hours' <= now() AND now() < session_date",
      [[fixture.originDueSessionId, fixture.makeUpSessionId, fixture.siblingSessionId]],
    );
    assert.equal(due.rows[0]!.n, 3, "cả ba buổi đều nằm trong cửa sổ nhắc");
    await asWorker(emitDueSessionReminderEvents);
    assert.deepEqual((await eventsForUser(fixture)).map((event) => event.aggregate_id), [fixture.makeUpSessionId]);
  });
});

test("session reminder học bù: ghi danh gốc suspended, withdrawn, transferred, refunded có da_xep ⇒ không event; completed có da_huy ⇒ không event", async () => {
  for (const originStatus of ["suspended", "withdrawn", "transferred", "refunded"]) {
    await withOriginMakeUp({ originStatus, hocBu: "da_xep" }, async (fixture) => {
      await asWorker(emitDueSessionReminderEvents);
      assert.equal((await eventsForUser(fixture)).length, 0, `ghi danh gốc ${originStatus} không nhận nhắc`);
    });
  }
  await withOriginMakeUp({ originStatus: "completed", hocBu: "da_huy" }, async (fixture) => {
    await asWorker(emitDueSessionReminderEvents);
    assert.equal((await eventsForUser(fixture)).length, 0, "lịch đã huỷ không nhắc");
  });
});

test("session reminder học bù, ghi danh gốc completed: đang active ở chính lớp chứa buổi bù ⇒ một event qua nhánh buổi thường, không thêm event học bù", async () => {
  await withOriginMakeUp({ originStatus: "completed", hocBu: "da_xep", ownLaterStatus: "active" }, async (fixture) => {
    await asWorker(emitDueSessionReminderEvents);
    const events = (await eventsForUser(fixture)).filter((event) => event.aggregate_id === fixture.makeUpSessionId);
    assert.equal(events.length, 1);
    assert.equal(events[0]!.payload_json.hoc_bu_id, null, "nhận qua ghi danh của chính lớp, không phải học bù");
  });
});

test("session reminder học bù: ghi danh ở lớp chứa buổi bù chỉ completed (không active) ⇒ vẫn nhận nhắc học bù từ ghi danh gốc", async () => {
  await withOriginMakeUp({ originStatus: "active", hocBu: "da_xep", ownLaterStatus: "completed" }, async (fixture) => {
    await asWorker(emitDueSessionReminderEvents);
    const events = (await eventsForUser(fixture)).filter((event) => event.aggregate_id === fixture.makeUpSessionId);
    assert.equal(events.length, 1);
    assert.equal(events[0]!.payload_json.hoc_bu_id, fixture.hocBuId);
  });
});

test("session reminder: mỗi người nhận đúng link Zoom riêng của chính mình, từ payload tới thư gửi đi", async () => {
  await cleanupSessionReminderResidue();
  const client = await pool.connect();
  let fixture: Fixture | undefined;
  try {
    fixture = await seed(client);
  } finally {
    client.release();
  }
  try {
    const addLearner = async (tag: string) => {
      const user = await pool.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten, danh_xung) VALUES ($1, $2, 'anh') RETURNING id", [`${fixture!.marker}.${tag}@example.invalid`, `Trần Văn ${tag}`]);
      const enrollment = await pool.query<{ id: string }>("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, 'active', now()) RETURNING id", [user.rows[0]!.id, fixture!.cohortId]);
      return { userId: user.rows[0]!.id, enrollmentId: enrollment.rows[0]!.id };
    };
    const registrant = (enrollmentId: string, joinUrl: string | null, status: string) => pool.query(
      "INSERT INTO lop_hoc.zoom_registrants (cohort_session_id, enrollment_id, registrant_id, join_url, status) VALUES ($1, $2, $3, $4, $5)",
      [fixture!.dueSessionId, enrollmentId, joinUrl === null ? null : `reg-${fixture!.marker}-${enrollmentId}`, joinUrl, status],
    );
    await pool.query("UPDATE lop_hoc.cohort_sessions SET meeting_provider = 'zoom', meeting_id = '82370357497', meeting_passcode = 'pass-ABC' WHERE id = $1", [fixture.dueSessionId]);
    const other = await addLearner("khac");
    const pending = await addLearner("cho");
    const none = await addLearner("chua");
    const urlOwn = `https://zoom.test/w/9?tk=own-${fixture.marker}&pwd=a`;
    const urlOther = `https://zoom.test/w/9?tk=other-${fixture.marker}&pwd=b`;
    await registrant(fixture.activeEnrollmentId, urlOwn, "created");
    await registrant(other.enrollmentId, urlOther, "created");
    await registrant(pending.enrollmentId, null, "pending");

    await asWorker(emitDueSessionReminderEvents);
    const events = await pool.query<{ event_id: string; payload_json: { user_id: string; join_url: string | null } }>(
      "SELECT event_id, payload_json FROM he_thong.outbox_events WHERE aggregate_id = $1 AND event_type = 'session.reminder_due'", [fixture.dueSessionId],
    );
    const byUser = new Map(events.rows.map((row) => [row.payload_json.user_id, row]));
    assert.equal(byUser.get(fixture.activeUserId)!.payload_json.join_url, urlOwn);
    assert.equal(byUser.get(other.userId)!.payload_json.join_url, urlOther);
    assert.equal(byUser.get(pending.userId)!.payload_json.join_url, null, "registrant chưa created ⇒ không link");
    assert.equal(byUser.get(none.userId)!.payload_json.join_url, null, "chưa có registrant ⇒ không link");

    const item = (row: { event_id: string; payload_json: unknown }): OutboxClaimedItem => ({
      id: 1, attempts: 0, correlation_id: null, event_id: row.event_id, event_type: "session.reminder_due", aggregate_type: "cohort_session", aggregate_id: fixture!.dueSessionId,
      payload_json: row.payload_json, schema_version: 1, occurred_at: new Date(), max_attempts: 5,
    });
    for (const row of events.rows) await asWorker((worker) => runNotificationFanoutHandler(worker, item(row), cutoff, logger()));
    const notifications = await pool.query<{ email: string; data_json: { join_url: string | null } }>(
      "SELECT u.email, n.data_json FROM he_thong.notifications n JOIN he_thong.nguoi_dung u ON u.id = n.user_id WHERE n.source_event_id = ANY($1::uuid[])", [events.rows.map((row) => row.event_id)],
    );
    const dataByEmail = new Map(notifications.rows.map((row) => [row.email, row.data_json.join_url]));
    assert.equal(dataByEmail.get(`${fixture.marker}.active@example.invalid`), urlOwn);
    assert.equal(dataByEmail.get(`${fixture.marker}.khac@example.invalid`), urlOther);
    assert.equal(dataByEmail.get(`${fixture.marker}.chua@example.invalid`), null);
    const bodies = await pool.query<{ email: string; body: string }>(
      "SELECT u.email, n.body FROM he_thong.notifications n JOIN he_thong.nguoi_dung u ON u.id = n.user_id WHERE n.source_event_id = ANY($1::uuid[])", [events.rows.map((row) => row.event_id)],
    );
    const bodyOf = (tag: string) => bodies.rows.find((row) => row.email === `${fixture!.marker}.${tag}@example.invalid`)!.body;
    assert.ok(bodyOf("active").includes(`Link Zoom riêng của anh/chị: ${urlOwn} (vui lòng không chia sẻ).`));
    assert.ok(bodyOf("active").includes("Meeting ID: 823 7035 7497 · Passcode: pass-ABC"));
    assert.ok(!bodyOf("active").includes(`other-${fixture.marker}`) && bodyOf("khac").includes(urlOther));
    assert.match(bodyOf("chua"), /^Buổi \d+ bắt đầu lúc \d{2}:\d{2} hôm nay\. Nếu link không mở được: .*Meeting ID: 823 7035 7497 · Passcode: pass-ABC$/, "không registrant ⇒ không link riêng, vẫn có dòng dự phòng");
    assert.doesNotMatch(bodyOf("chua"), /Link Zoom riêng/);

    const sender = new CapturingSender();
    const config = createEmailDeliveryPollerConfig({
      pool, sender, logger: logger(), setPollerHealthy: () => {}, zaloBotChatUrl: "https://zalo.me/1000000000000000000", webBaseUrl: "https://app.hungnghiepcungai.test",
    });
    const leaseToken = randomUUID();
    const claimed = await asWorker((worker) => config.claim(worker, 20, leaseToken, 60));
    const mine = claimed.filter((claimedItem) => claimedItem.recipient?.startsWith(fixture!.marker));
    assert.equal(mine.length, 4, "bốn thư nhắc học cho bốn học viên");
    for (const delivery of mine) await config.performExternalEffect(delivery as EmailDeliveryClaimedItem, { leaseToken });
    const mailTo = (tag: string) => sender.messages.find((message) => message.to === `${fixture!.marker}.${tag}@example.invalid`)!;
    assert.ok(mailTo("active").text.includes(urlOwn) && !mailTo("active").text.includes(`other-${fixture.marker}`));
    assert.ok(mailTo("khac").text.includes(urlOther) && !mailTo("khac").text.includes(`own-${fixture.marker}`));
    assert.doesNotMatch(mailTo("chua").text + mailTo("chua").html, /zoom\.test|Link vào lớp của/);
    assert.doesNotMatch(mailTo("cho").text + mailTo("cho").html, /zoom\.test|Link vào lớp của/);
    assert.ok(mailTo("active").html.includes("&amp;pwd=a"), "html escape dấu &");
    for (const tag of ["active", "khac", "chua", "cho"]) {
      assert.ok(mailTo(tag).text.includes("Meeting ID: 823 7035 7497 · Passcode: pass-ABC"), `${tag}: dòng dự phòng Meeting ID + passcode`);
    }
    for (const other of claimed.filter((claimedItem) => !mine.includes(claimedItem))) {
      await asWorker((worker) => config.releaseLease(other, worker, leaseToken));
    }
  } finally {
    if (fixture) await cleanup(fixture.marker);
  }
});

test("session reminder: buổi bị khoá (release_policy locked) không mang link riêng", async () => {
  await cleanupSessionReminderResidue();
  const client = await pool.connect();
  let fixture: Fixture | undefined;
  try {
    fixture = await seed(client);
  } finally {
    client.release();
  }
  try {
    await pool.query(
      "INSERT INTO lop_hoc.zoom_registrants (cohort_session_id, enrollment_id, registrant_id, join_url, status) VALUES ($1, $2, $3, 'https://zoom.test/w/locked', 'created')",
      [fixture.dueSessionId, fixture.activeEnrollmentId, `reg-${fixture.marker}`],
    );
    await pool.query("UPDATE lop_hoc.cohort_sessions SET release_policy = 'locked', meeting_provider = 'zoom', meeting_id = '82370357497', meeting_passcode = 'pass' WHERE id = $1", [fixture.dueSessionId]);
    await asWorker(emitDueSessionReminderEvents);
    const locked = await pool.query<{ payload_json: { join_url: string | null; zoom_meeting_id: string | null; zoom_passcode: string | null } }>("SELECT payload_json FROM he_thong.outbox_events WHERE aggregate_id = $1 AND event_type = 'session.reminder_due'", [fixture.dueSessionId]);
    assert.equal(locked.rows.length, 1);
    assert.equal(locked.rows[0]!.payload_json.join_url, null);
    assert.equal(locked.rows[0]!.payload_json.zoom_meeting_id, null, "buổi khoá ⇒ không Meeting ID");
    assert.equal(locked.rows[0]!.payload_json.zoom_passcode, null);
  } finally {
    if (fixture) await cleanup(fixture.marker);
  }
});

test("session reminder học bù: ghi danh gốc ở lớp khác không có registrant của buổi bù ⇒ không link; học viên lớp sau vẫn nhận link của chính mình", async () => {
  await cleanupSessionReminderResidue();
  const client = await pool.connect();
  let fixture: HocBuFixture | undefined;
  try {
    fixture = await seedHocBuReminder(client);
  } finally {
    client.release();
  }
  try {
    const laterEnrollment = await pool.query<{ id: string }>("SELECT id FROM lop_hoc.enrollments WHERE user_id = $1", [fixture.laterOwnUserId]);
    const addRegistrant = (enrollmentId: string, joinUrl: string) => pool.query(
      "INSERT INTO lop_hoc.zoom_registrants (cohort_session_id, enrollment_id, registrant_id, join_url, status) VALUES ($1, $2, $3, $4, 'created')",
      [fixture!.laterSessionId, enrollmentId, `reg-${fixture!.marker}-${enrollmentId}`, joinUrl],
    );
    await addRegistrant(laterEnrollment.rows[0]!.id, "https://zoom.test/w/later-own");
    await asWorker(emitDueSessionReminderEvents);
    const events = await reminderEvents(fixture.laterSessionId);
    const own = events.find((event) => event.payload_json.user_id === fixture!.laterOwnUserId)!;
    const makeUp = events.find((event) => event.payload_json.user_id === fixture!.makeUpUserId)!;
    assert.equal(own.payload_json.join_url, "https://zoom.test/w/later-own");
    assert.equal(makeUp.payload_json.join_url, null, "người học bù không có registrant ⇒ không link");
  } finally {
    if (fixture) await cleanup(fixture.marker);
  }
});

test("session reminder: Meeting ID không kèm passcode ⇒ payload chỉ có ID; provider không phải zoom ⇒ không có ID", async () => {
  await cleanupSessionReminderResidue();
  const client = await pool.connect();
  let fixture: Fixture | undefined;
  try {
    fixture = await seed(client);
  } finally {
    client.release();
  }
  try {
    await pool.query("UPDATE lop_hoc.cohort_sessions SET meeting_provider = 'zoom', meeting_id = '82370357497' WHERE id = $1", [fixture.dueSessionId]);
    await asWorker(emitDueSessionReminderEvents);
    const first = await reminderEvents(fixture.dueSessionId);
    assert.equal(first[0]!.payload_json.zoom_meeting_id, "82370357497");
    assert.equal(first[0]!.payload_json.zoom_passcode, null);
    await pool.query("DELETE FROM he_thong.outbox_events WHERE aggregate_id = $1", [fixture.dueSessionId]);
    await pool.query("UPDATE lop_hoc.cohort_sessions SET meeting_provider = 'google_meet', meeting_passcode = 'x' WHERE id = $1", [fixture.dueSessionId]);
    await asWorker(emitDueSessionReminderEvents);
    const second = await reminderEvents(fixture.dueSessionId);
    assert.equal(second[0]!.payload_json.zoom_meeting_id, null);
    assert.equal(second[0]!.payload_json.zoom_passcode, null);
  } finally {
    if (fixture) await cleanup(fixture.marker);
  }
});
