import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import "dotenv/config";
import { Pool, type PoolClient } from "pg";
import type { Logger } from "pino";
import { MailSendError, type MailMessage, type MailSender } from "../mail/mail-sender.js";
import { createEmailDeliveryPollerConfig } from "../notification/email-delivery.poller.js";
import type { EmailDeliveryClaimedItem } from "../notification/email-delivery.types.js";
import { runNotificationFanoutHandler } from "../notification/notification-fanout.handler.js";
import type { OutboxClaimedItem } from "../outbox/outbox.types.js";
import { CONSUMER_NAME, outboxHandlersFor } from "../../config/constants.js";
import { emitDueThankYouEvents, findDueThankYous } from "./thank-you.repository.js";
import { findThankYouDeliveryContext } from "../notification/email-delivery.repository.js";

const connectionString = process.env.DATABASE_URL ?? "";
if (!/\/[^/?]*test[^/?]*(?:\?|$)/i.test(connectionString)) throw new Error("thank-you integration requires DATABASE_URL for a test database");
const pool = new Pool({ connectionString });
const cutoff = { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: new Date("2000-01-01T00:00:00Z") };
const sendAt = new Date("2035-10-11T02:00:00.000Z");

after(async () => {
  await cleanupResidue();
  await pool.end();
});

function logger(): Logger {
  return { info: () => undefined, error: () => undefined, warn: () => undefined } as unknown as Logger;
}

class CapturingSender implements MailSender {
  readonly calls: Array<MailMessage & { to: string }> = [];

  async send(message: MailMessage): Promise<void> {
    this.calls.push(message);
  }
}

interface Fixture {
  marker: string;
  courseSlug: string;
  courseId: string;
  courseOwned: boolean;
  versionId: string;
  lessonIds: string[];
  cohortId: string;
  activeUserId: string;
  activeEnrollmentId: string;
  completedUserId: string;
  completedEnrollmentId: string;
}

async function seed(client: PoolClient, options: { courseSlug?: string; courseTitle?: string } = {}): Promise<Fixture> {
  const marker = `thank_you_${randomUUID().slice(0, 8)}`;
  const courseSlug = options.courseSlug ?? `${marker}-course`;
  const insertedCourse = await client.query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) ON CONFLICT (slug) DO NOTHING RETURNING id", [courseSlug, options.courseTitle ?? "Khoá Cơ bản"]);
  const courseOwned = insertedCourse.rowCount === 1;
  const course = courseOwned ? insertedCourse : await client.query<{ id: string }>("SELECT id FROM lop_hoc.courses WHERE slug = $1", [courseSlug]);
  const version = await client.query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $3) RETURNING id", [course.rows[0]!.id, `${marker}-v1`, marker]);
  const cohort = await client.query<{ id: string }>(
    "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, zalo_group_invite_url) VALUES ($1, $2, $3, 'CB-K02', '2035-10-01', $4) RETURNING id",
    [course.rows[0]!.id, version.rows[0]!.id, `${marker}-C`, "https://zalo.me/g/thank-you"],
  );
  const activeUser = await client.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten, danh_xung) VALUES ($1, 'Nguyễn Thị Lan', 'chi') RETURNING id", [`${marker}.active@example.invalid`]);
  const completedUser = await client.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Nguyễn Văn Minh') RETURNING id", [`${marker}.completed@example.invalid`]);
  const withdrawnUser = await client.query<{ id: string }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Nguyễn Văn Rút') RETURNING id", [`${marker}.withdrawn@example.invalid`]);
  const active = await client.query<{ id: string }>("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at, dong_y_nhan_tin) VALUES ($1, $2, 'active', now(), true) RETURNING id", [activeUser.rows[0]!.id, cohort.rows[0]!.id]);
  const completed = await client.query<{ id: string }>("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, dong_y_nhan_tin) VALUES ($1, $2, 'completed', false) RETURNING id", [completedUser.rows[0]!.id, cohort.rows[0]!.id]);
  await client.query("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status) VALUES ($1, $2, 'withdrawn')", [withdrawnUser.rows[0]!.id, cohort.rows[0]!.id]);
  const lessons = [];
  for (const order of [1, 2, 3]) {
    lessons.push(await client.query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, $3) RETURNING id", [version.rows[0]!.id, order, `Buổi ${order}`]));
  }
  await client.query("INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, status, calendar_event_uid) VALUES ($1, $2, '2035-10-08T12:00:00.000Z', 120, 'completed', $3)", [cohort.rows[0]!.id, lessons[0]!.rows[0]!.id, `${marker}-one@test.invalid`]);
  await client.query("INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, status, assignment_deadline, calendar_event_uid) VALUES ($1, $2, '2035-10-10T12:00:00.000Z', 120, 'completed', '2035-10-18T16:59:59.000Z', $3)", [cohort.rows[0]!.id, lessons[1]!.rows[0]!.id, `${marker}-two@test.invalid`]);
  await client.query("INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, status, calendar_event_uid) VALUES ($1, $2, '2035-10-11T12:00:00.000Z', 120, 'cancelled', $3)", [cohort.rows[0]!.id, lessons[2]!.rows[0]!.id, `${marker}-cancelled@test.invalid`]);
  return { marker, courseSlug, courseId: course.rows[0]!.id, courseOwned, versionId: version.rows[0]!.id, lessonIds: lessons.map((lesson) => lesson.rows[0]!.id), cohortId: cohort.rows[0]!.id, activeUserId: activeUser.rows[0]!.id, activeEnrollmentId: active.rows[0]!.id, completedUserId: completedUser.rows[0]!.id, completedEnrollmentId: completed.rows[0]!.id };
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

async function cleanup(fixture: Fixture): Promise<void> {
  const cohortIds = [fixture.cohortId];
  const userIds = (await pool.query<{ id: string }>("SELECT id FROM he_thong.nguoi_dung WHERE email LIKE $1", [`${fixture.marker}.%@example.invalid`])).rows.map((row) => row.id);
  if (cohortIds.length > 0) {
    await pool.query("DELETE FROM lop_hoc.khao_sat_lien_he WHERE form_assignment_id IN (SELECT id FROM lop_hoc.form_assignments WHERE target_type = 'cohort' AND target_id = ANY($1::bigint[]))", [cohortIds]);
    await pool.query("DELETE FROM lop_hoc.form_answers WHERE response_id IN (SELECT id FROM lop_hoc.form_responses WHERE form_assignment_id IN (SELECT id FROM lop_hoc.form_assignments WHERE target_type = 'cohort' AND target_id = ANY($1::bigint[])))", [cohortIds]);
    await pool.query("DELETE FROM lop_hoc.form_responses WHERE form_assignment_id IN (SELECT id FROM lop_hoc.form_assignments WHERE target_type = 'cohort' AND target_id = ANY($1::bigint[]))", [cohortIds]);
    await pool.query("DELETE FROM lop_hoc.form_participations WHERE form_assignment_id IN (SELECT id FROM lop_hoc.form_assignments WHERE target_type = 'cohort' AND target_id = ANY($1::bigint[]))", [cohortIds]);
    await pool.query("DELETE FROM lop_hoc.form_assignments WHERE target_type = 'cohort' AND target_id = ANY($1::bigint[])", [cohortIds]);
    await pool.query("DELETE FROM he_thong.outbox_events WHERE aggregate_type = 'cohort' AND aggregate_id = ANY($1::bigint[])", [cohortIds]);
  }
  if (userIds.length > 0) {
    await pool.query("DELETE FROM he_thong.notification_deliveries WHERE notification_id IN (SELECT id FROM he_thong.notifications WHERE user_id = ANY($1::bigint[]))", [userIds]);
    await pool.query("DELETE FROM he_thong.notifications WHERE user_id = ANY($1::bigint[])", [userIds]);
  }
  if (cohortIds.length > 0) {
    await pool.query("DELETE FROM lop_hoc.enrollments WHERE cohort_id = ANY($1::bigint[])", [cohortIds]);
    await pool.query("DELETE FROM lop_hoc.cohort_sessions WHERE cohort_id = ANY($1::bigint[])", [cohortIds]);
    await pool.query("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [cohortIds]);
  }
  await pool.query("DELETE FROM lop_hoc.lessons WHERE id = ANY($1::bigint[])", [fixture.lessonIds]);
  await pool.query("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [fixture.versionId]);
  if (fixture.courseOwned) {
    await pool.query(
      "DELETE FROM lop_hoc.courses c WHERE c.id = $1 AND NOT EXISTS (SELECT 1 FROM lop_hoc.cohorts cohort WHERE cohort.course_id = c.id) AND NOT EXISTS (SELECT 1 FROM lop_hoc.curriculum_versions version WHERE version.course_id = c.id)",
      [fixture.courseId],
    );
  }
  if (userIds.length > 0) await pool.query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])", [userIds]);
}

async function cleanupResidue(): Promise<void> {
  const markers = await pool.query<{ slug: string }>("SELECT slug FROM lop_hoc.courses WHERE slug LIKE 'thank_you_%-course'");
  for (const row of markers.rows) {
    const marker = row.slug.replace(/-course$/, "");
    const course = await pool.query<{ id: string }>("SELECT id FROM lop_hoc.courses WHERE slug = $1", [row.slug]);
    const cohorts = await pool.query<{ id: string }>("SELECT id FROM lop_hoc.cohorts WHERE course_id = $1", [course.rows[0]!.id]);
    for (const cohort of cohorts.rows) {
      await pool.query("DELETE FROM he_thong.outbox_events WHERE aggregate_type = 'cohort' AND aggregate_id = $1", [cohort.id]);
      await pool.query("DELETE FROM lop_hoc.form_participations WHERE form_assignment_id IN (SELECT id FROM lop_hoc.form_assignments WHERE target_type = 'cohort' AND target_id = $1)", [cohort.id]);
      await pool.query("DELETE FROM lop_hoc.form_assignments WHERE target_type = 'cohort' AND target_id = $1", [cohort.id]);
      await pool.query("DELETE FROM lop_hoc.enrollments WHERE cohort_id = $1", [cohort.id]);
      await pool.query("DELETE FROM lop_hoc.cohort_sessions WHERE cohort_id = $1", [cohort.id]);
      await pool.query("DELETE FROM lop_hoc.cohorts WHERE id = $1", [cohort.id]);
    }
    await pool.query("DELETE FROM lop_hoc.lessons WHERE curriculum_version_id IN (SELECT id FROM lop_hoc.curriculum_versions WHERE course_id = $1)", [course.rows[0]!.id]);
    await pool.query("DELETE FROM lop_hoc.curriculum_versions WHERE course_id = $1", [course.rows[0]!.id]);
    await pool.query(
      "DELETE FROM lop_hoc.courses c WHERE c.id = $1 AND NOT EXISTS (SELECT 1 FROM lop_hoc.cohorts cohort WHERE cohort.course_id = c.id) AND NOT EXISTS (SELECT 1 FROM lop_hoc.curriculum_versions version WHERE version.course_id = c.id)",
      [course.rows[0]!.id],
    );
    await pool.query("DELETE FROM he_thong.nguoi_dung WHERE email LIKE $1", [`${marker}.%@example.invalid`]);
  }
}

test("thank you: worker role gates 09:00 VN, excludes withdrawn, ignores cancelled latest session, caps 48h, and is idempotent", async () => {
  await cleanupResidue();
  const client = await pool.connect();
  let fixture: Fixture | undefined;
  try {
    fixture = await seed(client);
  } finally {
    client.release();
  }
  try {
    assert.equal(await asWorker((worker) => emitDueThankYouEvents(worker, new Date("2035-10-11T01:59:00.000Z"), fixture!.cohortId)), 0, "08:59 VN chưa được xếp");
    const runs = await Promise.all([asWorker((worker) => emitDueThankYouEvents(worker, sendAt, fixture!.cohortId)), asWorker((worker) => emitDueThankYouEvents(worker, sendAt, fixture!.cohortId))]);
    assert.equal(runs[0]! + runs[1]!, 2, "hai lượt cron chỉ xếp đúng active và completed một lần");
    const events = await pool.query<{ event_id: string; payload_json: { user_id: string; thank_you_dedupe_key: string } }>("SELECT event_id, payload_json FROM he_thong.outbox_events WHERE event_type = 'cohort.thank_you_due' AND aggregate_id = $1 ORDER BY payload_json->>'user_id'", [fixture.cohortId]);
    assert.deepEqual(events.rows.map((row) => row.payload_json.user_id), [fixture.activeUserId, fixture.completedUserId].sort(), "withdrawn không được nhận event");
    assert.deepEqual(events.rows.map((row) => row.payload_json.thank_you_dedupe_key), [fixture.activeUserId, fixture.completedUserId].sort().map((userId) => `cohort_thank_you:${fixture!.cohortId}:${userId}`));
    const context = await findThankYouDeliveryContext(pool, { cohortId: fixture.cohortId, userId: fixture.activeUserId });
    assert.equal(context?.totalSessions, 2, "buổi cancelled muộn hơn không được tính vào tổng buổi hoặc quyết định buổi cuối");
    assert.equal(context?.assignmentDeadline?.toISOString(), "2035-10-18T16:59:59.000Z");
    assert.equal((await asWorker((worker) => findDueThankYous(worker, new Date("2035-10-13T02:00:00.000Z"), fixture!.cohortId))).length, 0, "đúng +48 giờ không còn trong cửa sổ");
    for (const userId of [fixture.activeUserId, fixture.completedUserId]) {
      await pool.query("INSERT INTO he_thong.notification_preferences (user_id, notification_type, web_enabled, email_enabled) VALUES ($1, 'cohort_thank_you', false, false)", [userId]);
    }

    for (const event of events.rows) {
      const item: OutboxClaimedItem = { id: 1, attempts: 0, correlation_id: null, event_id: event.event_id, event_type: "cohort.thank_you_due", aggregate_type: "cohort", aggregate_id: fixture.cohortId, payload_json: event.payload_json, schema_version: 1, occurred_at: sendAt, max_attempts: 5 };
      await asWorker((worker) => runNotificationFanoutHandler(worker, item, cutoff, logger()));
    }
    const deliveries = await pool.query<{ user_id: string; channel: string; dedupe_key: string }>(
      "SELECT n.user_id::text, d.channel, d.dedupe_key FROM he_thong.notification_deliveries d JOIN he_thong.notifications n ON n.id = d.notification_id WHERE n.source_event_id = ANY($1::uuid[]) ORDER BY n.user_id",
      [events.rows.map((row) => row.event_id)],
    );
    assert.deepEqual(deliveries.rows.map((row) => row.channel), ["email", "email"], "forced email không phụ thuộc preference");
    assert.deepEqual(deliveries.rows.map((row) => row.dedupe_key), [fixture.activeUserId, fixture.completedUserId].sort().map((userId) => `cohort_thank_you:${fixture!.cohortId}:${userId}`));
  } finally {
    if (fixture) await cleanup(fixture);
  }
});

test("thank you: send-time fence and render-time survey participation use current database state", async () => {
  await cleanupResidue();
  const client = await pool.connect();
  let fixture: Fixture | undefined;
  try {
    fixture = await seed(client, { courseSlug: "co-ban" });
  } finally {
    client.release();
  }
  try {
    await asWorker((worker) => emitDueThankYouEvents(worker, sendAt, fixture.cohortId));
    const events = await pool.query<{ event_id: string; payload_json: Record<string, string> }>("SELECT event_id, payload_json FROM he_thong.outbox_events WHERE event_type = 'cohort.thank_you_due' AND aggregate_id = $1", [fixture.cohortId]);
    for (const event of events.rows) {
      const item: OutboxClaimedItem = { id: 1, attempts: 0, correlation_id: null, event_id: event.event_id, event_type: "cohort.thank_you_due", aggregate_type: "cohort", aggregate_id: fixture.cohortId, payload_json: event.payload_json, schema_version: 1, occurred_at: sendAt, max_attempts: 5 };
      await asWorker((worker) => runNotificationFanoutHandler(worker, item, cutoff, logger()));
    }
    const version = await pool.query<{ id: string }>("SELECT fv.id FROM lop_hoc.form_versions fv JOIN lop_hoc.forms f ON f.id = fv.form_id WHERE f.code = 'khao-sat-cuoi-khoa-co-ban' AND fv.version_code = 'v1'");
    const assignment = await pool.query<{ id: string }>("INSERT INTO lop_hoc.form_assignments (form_version_id, target_type, target_id, response_mode) VALUES ($1, 'cohort', $2, 'student_choice') RETURNING id", [version.rows[0]!.id, fixture.cohortId]);
    await pool.query("INSERT INTO lop_hoc.form_participations (form_assignment_id, user_id) VALUES ($1, $2)", [assignment.rows[0]!.id, fixture.activeUserId]);
    await pool.query("UPDATE lop_hoc.enrollments SET status = 'withdrawn' WHERE id = $1", [fixture.completedEnrollmentId]);
    const sender = new CapturingSender();
    const config = createEmailDeliveryPollerConfig({ pool, sender, logger: logger(), setPollerHealthy: () => {}, webBaseUrl: "https://app.hungnghiepcungai.test", zaloBotChatUrl: "https://zalo.me/1000000000000000000" });
    const leaseToken = randomUUID();
    const claimed = await asWorker((worker) => config.claim(worker, 20, leaseToken, 60));
    const active = claimed.find((item) => (item.notification_data_json as { user_id?: string }).user_id === fixture!.activeUserId) as EmailDeliveryClaimedItem | undefined;
    const withdrawn = claimed.find((item) => (item.notification_data_json as { user_id?: string }).user_id === fixture!.completedUserId) as EmailDeliveryClaimedItem | undefined;
    assert.ok(active && withdrawn, "phải claim được hai delivery đã xếp trước khi trạng thái đổi");
    for (const item of claimed.filter((item) => item.id !== active!.id && item.id !== withdrawn!.id)) await asWorker((worker) => config.releaseLease(item, worker, leaseToken));
    await config.performExternalEffect(active!, { leaseToken });
    assert.equal(sender.calls.length, 1);
    assert.match(sender.calls[0]!.text, /Cảm ơn anh\/chị đã gửi góp ý\./, "đã nộp khảo sát thì không hiện nút/link nữa");
    assert.doesNotMatch(sender.calls[0]!.text, /\/khao-sat/);
    await assert.rejects(config.performExternalEffect(withdrawn!, { leaseToken }), (error: unknown) => error instanceof MailSendError && error.kind === "rejected");
    assert.equal(sender.calls.length, 1, "học viên rút sau fan-out không được gửi mail");
  } finally {
    if (fixture) await cleanup(fixture);
  }
});

test("thank you: khóa Nâng Cao vẫn gửi email nhưng không có khối khảo sát", async () => {
  await cleanupResidue();
  const client = await pool.connect();
  let fixture: Fixture | undefined;
  try {
    fixture = await seed(client, { courseSlug: `nang-cao-${randomUUID().slice(0, 8)}`, courseTitle: "Khoá Nâng Cao" });
  } finally {
    client.release();
  }
  try {
    await asWorker((worker) => emitDueThankYouEvents(worker, sendAt, fixture!.cohortId));
    const event = await pool.query<{ event_id: string; payload_json: Record<string, string> }>("SELECT event_id, payload_json FROM he_thong.outbox_events WHERE event_type = 'cohort.thank_you_due' AND aggregate_id = $1 AND payload_json->>'user_id' = $2", [fixture.cohortId, fixture.activeUserId]);
    const item: OutboxClaimedItem = { id: 1, attempts: 0, correlation_id: null, event_id: event.rows[0]!.event_id, event_type: "cohort.thank_you_due", aggregate_type: "cohort", aggregate_id: fixture.cohortId, payload_json: event.rows[0]!.payload_json, schema_version: 1, occurred_at: sendAt, max_attempts: 5 };
    await asWorker((worker) => runNotificationFanoutHandler(worker, item, cutoff, logger()));
    const sender = new CapturingSender();
    const config = createEmailDeliveryPollerConfig({ pool, sender, logger: logger(), setPollerHealthy: () => {}, webBaseUrl: "https://app.hungnghiepcungai.test", zaloBotChatUrl: "https://zalo.me/1000000000000000000" });
    const leaseToken = randomUUID();
    const claimed = await asWorker((worker) => config.claim(worker, 20, leaseToken, 60));
    const active = claimed.find((item) => (item.notification_data_json as { user_id?: string }).user_id === fixture!.activeUserId);
    assert.ok(active, "email cảm ơn của học viên active vẫn phải được claim");
    for (const item of claimed.filter((item) => item.id !== active.id)) await asWorker((worker) => config.releaseLease(item, worker, leaseToken));
    await config.performExternalEffect(active, { leaseToken });
    assert.equal(sender.calls.length, 1);
    assert.doesNotMatch(sender.calls[0]!.html + sender.calls[0]!.text, /Góp ý về khoá học|\/khao-sat/);
  } finally {
    if (fixture) await cleanup(fixture);
  }
});

test("thank you: fan-out rejects an enrollment withdrawn after the cron event", async () => {
  await cleanupResidue();
  const client = await pool.connect();
  let fixture: Fixture | undefined;
  try {
    fixture = await seed(client);
  } finally {
    client.release();
  }
  try {
    await asWorker((worker) => emitDueThankYouEvents(worker, sendAt, fixture!.cohortId));
    const event = await pool.query<{ event_id: string; payload_json: Record<string, string> }>("SELECT event_id, payload_json FROM he_thong.outbox_events WHERE event_type = 'cohort.thank_you_due' AND aggregate_id = $1 AND payload_json->>'user_id' = $2", [fixture.cohortId, fixture.activeUserId]);
    assert.equal(event.rowCount, 1, "cron đã xếp event khi học viên còn active");
    await pool.query("UPDATE lop_hoc.enrollments SET status = 'withdrawn' WHERE id = $1", [fixture.activeEnrollmentId]);
    const row = event.rows[0]!;
    const item: OutboxClaimedItem = { id: 1, attempts: 0, correlation_id: null, event_id: row.event_id, event_type: "cohort.thank_you_due", aggregate_type: "cohort", aggregate_id: fixture.cohortId, payload_json: row.payload_json, schema_version: 1, occurred_at: sendAt, max_attempts: 5 };
    await asWorker((worker) => runNotificationFanoutHandler(worker, item, cutoff, logger()));
    const notifications = await pool.query<{ count: string }>("SELECT count(*)::text AS count FROM he_thong.notifications WHERE source_event_id = $1", [row.event_id]);
    assert.equal(notifications.rows[0]!.count, "0", "rút sau cron nhưng trước fan-out không tạo notification hoặc delivery");
  } finally {
    if (fixture) await cleanup(fixture);
  }
});

test("thank you: fan-out rejects a cohort archived after the cron event", async () => {
  await cleanupResidue();
  const client = await pool.connect();
  let fixture: Fixture | undefined;
  try {
    fixture = await seed(client);
  } finally {
    client.release();
  }
  try {
    await asWorker((worker) => emitDueThankYouEvents(worker, sendAt, fixture!.cohortId));
    const event = await pool.query<{ event_id: string; payload_json: Record<string, string> }>("SELECT event_id, payload_json FROM he_thong.outbox_events WHERE event_type = 'cohort.thank_you_due' AND aggregate_id = $1 AND payload_json->>'user_id' = $2", [fixture.cohortId, fixture.activeUserId]);
    assert.equal(event.rowCount, 1, "cron đã xếp event khi lớp chưa archive");
    await pool.query("UPDATE lop_hoc.cohorts SET status = 'archived' WHERE id = $1", [fixture.cohortId]);
    const row = event.rows[0]!;
    const item: OutboxClaimedItem = { id: 1, attempts: 0, correlation_id: null, event_id: row.event_id, event_type: "cohort.thank_you_due", aggregate_type: "cohort", aggregate_id: fixture.cohortId, payload_json: row.payload_json, schema_version: 1, occurred_at: sendAt, max_attempts: 5 };
    await asWorker((worker) => runNotificationFanoutHandler(worker, item, cutoff, logger()));
    const notifications = await pool.query<{ count: string }>("SELECT count(*)::text AS count FROM he_thong.notifications WHERE source_event_id = $1", [row.event_id]);
    assert.equal(notifications.rows[0]!.count, "0", "archive sau cron nhưng trước fan-out không tạo notification hoặc delivery");
  } finally {
    if (fixture) await cleanup(fixture);
  }
});

test("thank you: send-time fence rejects a cohort archived after fan-out", async () => {
  await cleanupResidue();
  const client = await pool.connect();
  let fixture: Fixture | undefined;
  try {
    fixture = await seed(client);
  } finally {
    client.release();
  }
  try {
    await asWorker((worker) => emitDueThankYouEvents(worker, sendAt, fixture!.cohortId));
    const events = await pool.query<{ event_id: string; payload_json: Record<string, string> }>("SELECT event_id, payload_json FROM he_thong.outbox_events WHERE event_type = 'cohort.thank_you_due' AND aggregate_id = $1", [fixture.cohortId]);
    for (const event of events.rows) {
      const item: OutboxClaimedItem = { id: 1, attempts: 0, correlation_id: null, event_id: event.event_id, event_type: "cohort.thank_you_due", aggregate_type: "cohort", aggregate_id: fixture.cohortId, payload_json: event.payload_json, schema_version: 1, occurred_at: sendAt, max_attempts: 5 };
      await asWorker((worker) => runNotificationFanoutHandler(worker, item, cutoff, logger()));
    }
    await pool.query("UPDATE lop_hoc.cohorts SET status = 'archived' WHERE id = $1", [fixture.cohortId]);
    const sender = new CapturingSender();
    const config = createEmailDeliveryPollerConfig({ pool, sender, logger: logger(), setPollerHealthy: () => {}, webBaseUrl: "https://app.hungnghiepcungai.test", zaloBotChatUrl: "https://zalo.me/1000000000000000000" });
    const leaseToken = randomUUID();
    const claimed = await asWorker((worker) => config.claim(worker, 20, leaseToken, 60));
    const active = claimed.find((item) => (item.notification_data_json as { user_id?: string }).user_id === fixture!.activeUserId);
    assert.ok(active, "phải claim được delivery đã xếp trước khi lớp archive");
    for (const item of claimed.filter((item) => item.id !== active!.id)) await asWorker((worker) => config.releaseLease(item, worker, leaseToken));
    await assert.rejects(config.performExternalEffect(active!, { leaseToken }), (error: unknown) => error instanceof MailSendError && error.kind === "rejected");
    assert.equal(sender.calls.length, 0, "archive sau fan-out nhưng trước send không gọi provider");
  } finally {
    if (fixture) await cleanup(fixture);
  }
});

test("thank you event is dispatched to notification fanout", () => {
  assert.deepEqual(outboxHandlersFor("cohort.thank_you_due"), [CONSUMER_NAME.NOTIFICATION_FANOUT]);
});
