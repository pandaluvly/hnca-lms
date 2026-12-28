// Test tích hợp THẬT — cần Postgres sống (DB test, xem DATABASE_URL). D14
// (PLAN-web-hoc-vien-C.md task 5): `submission.reviewed` -> `data_json` có
// thêm `cohort_id`/`cohort_session_id`. Đây là hành vi END-TO-END của
// `runNotificationFanoutHandler` (không chỉ của `resolveSubmissionReviewedTarget`
// — xem `notification-fanout.repository.integration.spec.ts` cho test cô lập
// từng vế điều kiện JOIN), nên cần gọi ĐÚNG hàm handler trên DB thật để chứng
// minh: (a) tìm được buổi -> notification có đủ hai id; (b) KHÔNG tìm được
// buổi (dữ liệu lệch) -> notification VẪN được tạo, chỉ thiếu hai id — không
// làm hỏng fanout (Task 5 behaviour, KHÔNG được throw).
//
// Mỗi test tự mở transaction riêng và ROLLBACK ở cuối (kể cả khi assertion
// throw) — không để lại dữ liệu thật nào trên DB test.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import "dotenv/config";
import type { PoolClient } from "pg";
import { Pool } from "pg";
import type { Logger } from "pino";
import { runNotificationFanoutHandler } from "./notification-fanout.handler.js";
import type { OutboxClaimedItem } from "../outbox/outbox.types.js";

function assertNotProductionDatabase(url: string): void {
  if (url === "") throw new Error("DATABASE_URL trống — test tích hợp cần DB test.");
  const parsed = new URL(url);
  const dbName = parsed.pathname.replace(/^\//, "");
  if (!/test/i.test(dbName)) {
    throw new Error(`Từ chối chạy: tên database "${dbName}" không chứa "test". Test này GHI dữ liệu — chỉ chạy trên DB test.`);
  }
}

assertNotProductionDatabase(process.env.DATABASE_URL ?? "");

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

function fakeLogger(): Logger {
  return { info: () => undefined } as unknown as Logger;
}

interface SeededSubmission {
  cohortId: string;
  sessionId: string | null;
  submissionId: string;
}

interface SeededEnrollment {
  enrollmentId: string;
  userId: string;
  cohortId: string;
}

async function seedEnrollment(client: PoolClient, marker: string, zaloGroupInviteUrl: string | null = "https://zalo.me/g/invite"): Promise<SeededEnrollment> {
  const course = await client.query<{ id: string }>(`INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id`, [
    `${marker}-course`,
    marker,
  ]);
  const courseId = course.rows[0]!.id;
  const version = await client.query<{ id: string }>(
    `INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $3) RETURNING id`,
    [courseId, `${marker}-v1`, marker],
  );
  const cohort = await client.query<{ id: string }>(
    `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, zalo_group_invite_url)
     VALUES ($1, $2, $3, $4, current_date, $5) RETURNING id`,
    [courseId, version.rows[0]!.id, `${marker}-C`, marker, zaloGroupInviteUrl],
  );
  const user = await client.query<{ id: string }>(`INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id`, [
    `${marker}@example.invalid`,
    marker,
  ]);
  const enrollment = await client.query<{ id: string }>(
    `INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, 'active', now()) RETURNING id`,
    [user.rows[0]!.id, cohort.rows[0]!.id],
  );
  return { enrollmentId: enrollment.rows[0]!.id, userId: user.rows[0]!.id, cohortId: cohort.rows[0]!.id };
}

/**
 * Dựng đủ chuỗi FK để `submission.reviewed` resolve được user + (tuỳ
 * `withSession`) buổi khớp: course -> curriculum_version -> lesson ->
 * assignment, cohort (+ cohort_session nếu `withSession`), user -> enrollment
 * -> assignment_submission. Ghi qua CHÍNH `client` (trong transaction của bài
 * test) để ROLLBACK cuối test dọn sạch, không cần DELETE tay.
 */
async function seedSubmission(client: PoolClient, marker: string, withSession: boolean): Promise<SeededSubmission> {
  const course = await client.query<{ id: string }>(`INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id`, [
    `${marker}-course`,
    marker,
  ]);
  const courseId = course.rows[0]!.id;

  const version = await client.query<{ id: string }>(
    `INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $3) RETURNING id`,
    [courseId, `${marker}-v1`, marker],
  );
  const versionId = version.rows[0]!.id;

  const lesson = await client.query<{ id: string }>(
    `INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 1, $2) RETURNING id`,
    [versionId, marker],
  );
  const lessonId = lesson.rows[0]!.id;

  const assignment = await client.query<{ id: string }>(
    `INSERT INTO lop_hoc.assignments (lesson_id, title, prompt_markdown) VALUES ($1, $2, 'x') RETURNING id`,
    [lessonId, marker],
  );
  const assignmentId = assignment.rows[0]!.id;

  const cohort = await client.query<{ id: string }>(
    `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, $4, current_date) RETURNING id`,
    [courseId, versionId, `${marker}-C`, marker],
  );
  const cohortId = cohort.rows[0]!.id;

  let sessionId: string | null = null;
  if (withSession) {
    const session = await client.query<{ id: string }>(
      `INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, calendar_event_uid) VALUES ($1, $2, now(), $3) RETURNING id`,
      [cohortId, lessonId, `${marker}-cs@example.test`],
    );
    sessionId = session.rows[0]!.id;
  }
  // withSession=false: KHÔNG tạo cohort_session cho (cohortId, lessonId) —
  // đây chính là "dữ liệu lệch" mà Task 5 phải chịu được (buổi chưa tồn tại,
  // vd chưa release) mà KHÔNG được làm hỏng fanout.

  const user = await client.query<{ id: string }>(`INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id`, [
    `${marker}@example.invalid`,
    marker,
  ]);
  const userId = user.rows[0]!.id;

  const enrollment = await client.query<{ id: string }>(`INSERT INTO lop_hoc.enrollments (user_id, cohort_id) VALUES ($1, $2) RETURNING id`, [
    userId,
    cohortId,
  ]);
  const enrollmentId = enrollment.rows[0]!.id;

  const submission = await client.query<{ id: string }>(
    `INSERT INTO lop_hoc.assignment_submissions (enrollment_id, assignment_id, submission_text) VALUES ($1, $2, 'x') RETURNING id`,
    [enrollmentId, assignmentId],
  );
  const submissionId = submission.rows[0]!.id;

  return { cohortId, sessionId, submissionId };
}

function makeItem(over: Partial<OutboxClaimedItem>): OutboxClaimedItem {
  return {
    id: 1,
    attempts: 0,
    correlation_id: null,
    event_id: randomUUID(),
    event_type: "submission.reviewed",
    aggregate_type: "submission",
    aggregate_id: "0",
    payload_json: {},
    schema_version: 1,
    occurred_at: new Date(),
    max_attempts: 5,
    ...over,
  };
}

const OLD_CUTOFF = { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: new Date("2000-01-01T00:00:00Z") };

test("D14: submission.reviewed với buổi khớp -> notification.data_json có cohort_id + cohort_session_id đúng buổi", async () => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const marker = `d14_handler_ok_${randomUUID().slice(0, 8)}`;
    const seeded = await seedSubmission(client, marker, true);
    assert.ok(seeded.sessionId, "fixture withSession=true phải có sessionId");

    const item = makeItem({ payload_json: { submission_id: seeded.submissionId } });
    await runNotificationFanoutHandler(client, item, OLD_CUTOFF, fakeLogger());

    const { rows } = await client.query<{ data_json: unknown }>(`SELECT data_json FROM he_thong.notifications WHERE source_event_id = $1`, [
      item.event_id,
    ]);
    assert.equal(rows.length, 1, "phải tạo đúng 1 notification cho user của submission");
    assert.deepEqual(rows[0]!.data_json, {
      submission_id: seeded.submissionId,
      cohort_id: seeded.cohortId,
      cohort_session_id: seeded.sessionId,
    });
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
});

test("D14: submission.reviewed KHÔNG tìm được buổi (dữ liệu lệch) -> notification VẪN được tạo, data_json chỉ còn submission_id", async () => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const marker = `d14_handler_noses_${randomUUID().slice(0, 8)}`;
    const seeded = await seedSubmission(client, marker, false);
    assert.equal(seeded.sessionId, null, "fixture withSession=false không được có sessionId");

    const item = makeItem({ payload_json: { submission_id: seeded.submissionId } });
    await runNotificationFanoutHandler(client, item, OLD_CUTOFF, fakeLogger());

    const { rows } = await client.query<{ data_json: unknown }>(`SELECT data_json FROM he_thong.notifications WHERE source_event_id = $1`, [
      item.event_id,
    ]);
    assert.equal(rows.length, 1, "buổi không tìm được KHÔNG được làm hỏng fanout — notification vẫn phải được tạo");
    assert.deepEqual(rows[0]!.data_json, { submission_id: seeded.submissionId }, "thiếu buổi -> KHÔNG có cohort_id/cohort_session_id, không phải giá trị null/rác");
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
});

test("email vào học: enrollment active xếp đúng một email bắt buộc, event khác id lặp lại không xếp thêm; link trống bị DB từ chối", async () => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const marker = `enrollment_access_${randomUUID().slice(0, 8)}`;
    const seeded = await seedEnrollment(client, marker);
    await client.query(
      `INSERT INTO he_thong.notification_preferences (user_id, notification_type, web_enabled, email_enabled)
       VALUES ($1, 'enrollment_access', false, false)`,
      [seeded.userId],
    );
    const first = makeItem({
      event_type: "enrollment.created",
      aggregate_type: "enrollment",
      aggregate_id: seeded.enrollmentId,
      payload_json: { enrollment_id: seeded.enrollmentId },
    });
    const repeated = makeItem({
      event_type: "enrollment.created",
      aggregate_type: "enrollment",
      aggregate_id: seeded.enrollmentId,
      payload_json: { enrollment_id: seeded.enrollmentId },
    });
    await runNotificationFanoutHandler(client, first, OLD_CUTOFF, fakeLogger());
    await runNotificationFanoutHandler(client, repeated, OLD_CUTOFF, fakeLogger());

    const deliveries = await client.query<{ channel: string; dedupe_key: string; data_json: { zaloGroupInviteUrl: string | null } }>(
      `SELECT d.channel, d.dedupe_key, n.data_json
         FROM he_thong.notification_deliveries d
         JOIN he_thong.notifications n ON n.id = d.notification_id
        WHERE n.type = 'enrollment_access' AND n.user_id = $1`,
      [seeded.userId],
    );
    assert.deepEqual(deliveries.rows.map((row) => row.channel), ["email"]);
    assert.equal(deliveries.rows[0]!.dedupe_key, `enrollment:${seeded.enrollmentId}:email`);
    assert.equal(deliveries.rows[0]!.data_json.zaloGroupInviteUrl, "https://zalo.me/g/invite");
    await assert.rejects(
      client.query(`UPDATE lop_hoc.cohorts SET zalo_group_invite_url = 'https://zalo.me/g/' WHERE id = $1`, [seeded.cohortId]),
      /chk_cohorts_zalo_group_invite_url/,
    );
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
});

test("email vào học: event reopened:true cho ghi danh đã có email cũ xếp thêm một email; event không reopened vẫn dedupe như cũ", async () => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const seeded = await seedEnrollment(client, `enrollment_reopened_${randomUUID().slice(0, 8)}`);
    const created = (payload: Record<string, unknown>) =>
      makeItem({
        event_type: "enrollment.created",
        aggregate_type: "enrollment",
        aggregate_id: seeded.enrollmentId,
        payload_json: { enrollment_id: seeded.enrollmentId, ...payload },
      });
    const activatedAt = "2026-10-26T01:00:00.000Z";

    await runNotificationFanoutHandler(client, created({}), OLD_CUTOFF, fakeLogger());
    await runNotificationFanoutHandler(client, created({ reopened: true, activated_at: activatedAt }), OLD_CUTOFF, fakeLogger());
    // Cùng lần mở lại phát lại bằng event_id khác, và một event cũ không `reopened`: không xếp thêm.
    await runNotificationFanoutHandler(client, created({ reopened: true, activated_at: activatedAt }), OLD_CUTOFF, fakeLogger());
    await runNotificationFanoutHandler(client, created({ reopened: false }), OLD_CUTOFF, fakeLogger());

    const { rows } = await client.query<{ dedupe_key: string }>(
      `SELECT d.dedupe_key
         FROM he_thong.notification_deliveries d
         JOIN he_thong.notifications n ON n.id = d.notification_id
        WHERE n.type = 'enrollment_access' AND n.user_id = $1 AND d.channel = 'email'
        ORDER BY d.dedupe_key`,
      [seeded.userId],
    );
    assert.deepEqual(rows.map((row) => row.dedupe_key), [
      `enrollment:${seeded.enrollmentId}:email`,
      `enrollment:${seeded.enrollmentId}:email:reopened:${activatedAt}`,
    ]);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
});

test("email vào học: lớp không có link Zalo giữ payload email trong hàng đợi không có link", async () => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const marker = `enrollment_access_without_zalo_${randomUUID().slice(0, 8)}`;
    const seeded = await seedEnrollment(client, marker, null);
    await runNotificationFanoutHandler(client, makeItem({
      event_type: "enrollment.created",
      aggregate_type: "enrollment",
      aggregate_id: seeded.enrollmentId,
      payload_json: { enrollment_id: seeded.enrollmentId },
    }), OLD_CUTOFF, fakeLogger());

    const queued = await client.query<{ channel: string; data_json: { zaloGroupInviteUrl: string | null } }>(
      `SELECT d.channel, n.data_json
         FROM he_thong.notification_deliveries d
         JOIN he_thong.notifications n ON n.id = d.notification_id
        WHERE n.type = 'enrollment_access' AND n.user_id = $1`,
      [seeded.userId],
    );
    assert.deepEqual(queued.rows.filter((row) => row.channel === "email"), [{ channel: "email", data_json: { enrollmentId: seeded.enrollmentId, userId: seeded.userId, registeredEmail: `${marker}@example.invalid`, hoTen: marker, danhXung: null, courseTitle: marker, cohortTitle: marker, zaloGroupInviteUrl: null, sessions: [] } }]);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
});

function reminderItem(enrollmentId: string, reminderDate: string): OutboxClaimedItem {
  return makeItem({
    event_type: "enrollment.link_reminder_requested",
    aggregate_type: "enrollment",
    aggregate_id: enrollmentId,
    payload_json: { enrollment_id: enrollmentId, user_id: "0", cohort_id: "0", reminder_date: reminderDate },
  });
}

async function reminderDeliveries(client: PoolClient, userId: string) {
  const { rows } = await client.query<{ channel: string; dedupe_key: string }>(
    `SELECT d.channel, d.dedupe_key
       FROM he_thong.notification_deliveries d
       JOIN he_thong.notifications n ON n.id = d.notification_id
      WHERE n.type = 'enrollment_link_reminder' AND n.user_id = $1 AND d.channel = 'email'
      ORDER BY d.id`,
    [userId],
  );
  return rows;
}

test("email nhắc liên kết (SET ROLE hnca_worker_user): hai event cùng ngày ⇒ một email; ngày khác ⇒ thêm một; email bắt buộc dù tắt preference", async () => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const seeded = await seedEnrollment(client, `link_reminder_${randomUUID().slice(0, 8)}`);
    await client.query(
      `INSERT INTO he_thong.notification_preferences (user_id, notification_type, web_enabled, email_enabled)
       VALUES ($1, 'enrollment_link_reminder', false, false)`,
      [seeded.userId],
    );
    await client.query("SET LOCAL ROLE hnca_worker_user");
    await runNotificationFanoutHandler(client, reminderItem(seeded.enrollmentId, "2026-10-08"), OLD_CUTOFF, fakeLogger());
    await runNotificationFanoutHandler(client, reminderItem(seeded.enrollmentId, "2026-10-08"), OLD_CUTOFF, fakeLogger());
    assert.deepEqual(await reminderDeliveries(client, seeded.userId), [
      { channel: "email", dedupe_key: `enrollment:${seeded.enrollmentId}:link-reminder:2026-10-08` },
    ]);
    const notifications = await client.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM he_thong.notifications WHERE type = 'enrollment_link_reminder' AND user_id = $1",
      [seeded.userId],
    );
    assert.equal(notifications.rows[0]!.n, 1, "event lặp trong ngày không tạo thêm notification");

    await runNotificationFanoutHandler(client, reminderItem(seeded.enrollmentId, "2026-10-09"), OLD_CUTOFF, fakeLogger());
    assert.equal((await reminderDeliveries(client, seeded.userId)).length, 2);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
});

test("email nhắc liên kết: học viên đã nhắn Bé Thông hoặc không còn active ⇒ không xếp email", async () => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const linked = await seedEnrollment(client, `link_reminder_linked_${randomUUID().slice(0, 8)}`);
    await client.query(
      "INSERT INTO he_thong.zalo_links (user_id, zalo_user_id, linked_via) VALUES ($1, $2, 'phone')",
      [linked.userId, `z-${randomUUID()}`],
    );
    const withdrawn = await seedEnrollment(client, `link_reminder_withdrawn_${randomUUID().slice(0, 8)}`);
    await client.query("UPDATE lop_hoc.enrollments SET status = 'withdrawn' WHERE id = $1", [withdrawn.enrollmentId]);
    await client.query("SET LOCAL ROLE hnca_worker_user");
    await runNotificationFanoutHandler(client, reminderItem(linked.enrollmentId, "2026-10-08"), OLD_CUTOFF, fakeLogger());
    assert.deepEqual(await reminderDeliveries(client, linked.userId), []);

    await runNotificationFanoutHandler(client, reminderItem(withdrawn.enrollmentId, "2026-10-08"), OLD_CUTOFF, fakeLogger());
    assert.deepEqual(await reminderDeliveries(client, withdrawn.userId), []);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
});
