// Test tích hợp THẬT — cần Postgres sống (DB test, xem DATABASE_URL). `enrollment.withdrawn`:
// đúng một notification + email cho đúng học viên vừa được rút khỏi lớp, và bộ lọc người nhận của
// các event khác KHÔNG nhận ghi danh `withdrawn`.
//
// Mỗi test tự mở transaction riêng và ROLLBACK ở cuối — không để lại dữ liệu trên DB test.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, after } from "node:test";
import type { Pool as PgPool, PoolClient } from "pg";
import { Pool } from "pg";
import type { Logger } from "pino";
import { renderEmailMessage } from "./email-delivery.poller.js";
import { isEnrollmentWithdrawnDeliverable } from "./email-delivery.repository.js";
import { runNotificationFanoutHandler } from "./notification-fanout.handler.js";
import type { OutboxClaimedItem } from "../outbox/outbox.types.js";

const databaseUrl = process.env.DATABASE_URL ?? "";
if (!/\/[^/?]*test[^/?]*(?:\?.*)?$/i.test(databaseUrl)) {
  throw new Error("enrollment-withdrawn integration requires a test DATABASE_URL.");
}
const pool = new Pool({ connectionString: databaseUrl });
after(async () => {
  await pool.end();
});

const OLD_CUTOFF = { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: new Date("2000-01-01T00:00:00Z") };
const logger = { info: () => undefined, warn: () => undefined } as unknown as Logger;

function makeItem(over: Partial<OutboxClaimedItem>): OutboxClaimedItem {
  return {
    id: 1,
    attempts: 0,
    correlation_id: null,
    event_id: randomUUID(),
    event_type: "enrollment.withdrawn",
    aggregate_type: "enrollment",
    aggregate_id: "0",
    payload_json: {},
    schema_version: 1,
    occurred_at: new Date(),
    max_attempts: 5,
    ...over,
  };
}

interface Seeded {
  cohortId: string;
  cohortCode: string;
  sessionId: string;
  sessionDate: string;
  withdrawn: { enrollmentId: string; userId: string };
  control: { enrollmentId: string; userId: string };
}

/** Một lớp có buổi học sắp tới, một học viên `withdrawn` và một học viên `active` làm đối chứng. */
async function seed(client: PoolClient): Promise<Seeded> {
  const marker = `wd_${randomUUID().slice(0, 8)}`;
  const course = await client.query<{ id: string }>(`INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id`, [`${marker}-course`, marker]);
  const version = await client.query<{ id: string }>(
    `INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $3) RETURNING id`,
    [course.rows[0]!.id, `${marker}-v1`, marker],
  );
  const cohortCode = `${marker}-C`;
  const cohort = await client.query<{ id: string }>(
    `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, zalo_group_invite_url)
     VALUES ($1, $2, $3, $4, current_date, 'https://zalo.me/g/invite') RETURNING id`,
    [course.rows[0]!.id, version.rows[0]!.id, cohortCode, marker],
  );
  const lesson = await client.query<{ id: string }>(
    `INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 1, $2) RETURNING id`,
    [version.rows[0]!.id, `${marker} buổi 1`],
  );
  const session = await client.query<{ id: string; session_date: string }>(
    `INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, calendar_event_uid)
     VALUES ($1, $2, now() + interval '3 days', $3)
     RETURNING id, to_char(session_date AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS session_date`,
    [cohort.rows[0]!.id, lesson.rows[0]!.id, `${marker}@hnca.test`],
  );
  const enroll = async (label: string, status: string) => {
    const user = await client.query<{ id: string }>(`INSERT INTO he_thong.nguoi_dung (email, ho_ten, danh_xung) VALUES ($1, $2, 'chi') RETURNING id`, [
      `${marker}-${label}@example.invalid`,
      `${marker} ${label}`,
    ]);
    const enrollment = await client.query<{ id: string }>(
      `INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, $3, now()) RETURNING id`,
      [user.rows[0]!.id, cohort.rows[0]!.id, status],
    );
    return { enrollmentId: enrollment.rows[0]!.id, userId: user.rows[0]!.id };
  };
  return {
    cohortId: cohort.rows[0]!.id,
    cohortCode,
    sessionId: session.rows[0]!.id,
    sessionDate: session.rows[0]!.session_date,
    withdrawn: await enroll("withdrawn", "withdrawn"),
    control: await enroll("control", "active"),
  };
}

async function withRollback(body: (client: PoolClient) => Promise<void>): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await body(client);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
}

function withdrawnItem(seeded: Seeded, over: Partial<OutboxClaimedItem> = {}): OutboxClaimedItem {
  return makeItem({
    aggregate_id: seeded.withdrawn.enrollmentId,
    payload_json: { enrollment_id: seeded.withdrawn.enrollmentId, cohort_id: seeded.cohortId, user_id: seeded.withdrawn.userId },
    ...over,
  });
}

async function notificationsOf(client: PoolClient, userId: string) {
  const { rows } = await client.query<{ id: number; type: string; title: string; body: string; data_json: unknown }>(
    `SELECT id, type, title, body, data_json FROM he_thong.notifications WHERE user_id = $1 ORDER BY id`,
    [userId],
  );
  return rows;
}

async function deliveriesOf(client: PoolClient, userId: string) {
  const { rows } = await client.query<{ channel: string; dedupe_key: string; delayed: boolean }>(
    `SELECT d.channel, d.dedupe_key, d.next_retry_at > now() AS delayed
       FROM he_thong.notification_deliveries d
       JOIN he_thong.notifications n ON n.id = d.notification_id
      WHERE n.user_id = $1
      ORDER BY d.channel, d.dedupe_key`,
    [userId],
  );
  return rows;
}

test("enrollment.withdrawn: đúng một notification + email bắt buộc cho đúng học viên, nội dung có mã lớp, không có lý do; người khác trong lớp không nhận gì", async () => {
  await withRollback(async (client) => {
    const seeded = await seed(client);
    const item = withdrawnItem(seeded);

    await runNotificationFanoutHandler(client, item, OLD_CUTOFF, logger);

    const mine = await notificationsOf(client, seeded.withdrawn.userId);
    assert.equal(mine.length, 1);
    assert.equal(mine[0]!.type, "enrollment_withdrawn");
    assert.equal(mine[0]!.title, "Đã rút khỏi lớp học");
    assert.equal(mine[0]!.body, `Chị đã được rút khỏi lớp ${seeded.cohortCode}. Cần hỗ trợ, nhắn Bé Thông hoặc đội ngũ.`);
    assert.deepEqual(mine[0]!.data_json, { enrollment_id: seeded.withdrawn.enrollmentId, cohort_id: seeded.cohortId, user_id: seeded.withdrawn.userId });

    const deliveries = await deliveriesOf(client, seeded.withdrawn.userId);
    assert.deepEqual(
      deliveries.map((d) => [d.channel, d.dedupe_key]),
      [
        ["email", `enrollment:${seeded.withdrawn.enrollmentId}:email:withdrawn:${item.event_id}`],
        ["web", `${mine[0]!.id}:web:${seeded.withdrawn.userId}`],
      ],
    );

    assert.deepEqual(await notificationsOf(client, seeded.control.userId), []);
  });
});

test("enrollment.withdrawn: phát lại cùng event không xếp thêm; rút lần hai (event mới) xếp thêm một email", async () => {
  await withRollback(async (client) => {
    const seeded = await seed(client);
    const first = withdrawnItem(seeded);

    await runNotificationFanoutHandler(client, first, OLD_CUTOFF, logger);
    await runNotificationFanoutHandler(client, first, OLD_CUTOFF, logger);
    assert.equal((await deliveriesOf(client, seeded.withdrawn.userId)).filter((d) => d.channel === "email").length, 1);

    await runNotificationFanoutHandler(client, withdrawnItem(seeded), OLD_CUTOFF, logger);
    assert.equal((await deliveriesOf(client, seeded.withdrawn.userId)).filter((d) => d.channel === "email").length, 2);
  });
});

test("enrollment.withdrawn: email đi ngay dù đang trong quiet hours của người nhận", async () => {
  await withRollback(async (client) => {
    const seeded = await seed(client);
    await client.query(
      `INSERT INTO he_thong.notification_preferences (user_id, notification_type, quiet_hours_enabled, quiet_hours_start, quiet_hours_end, timezone)
       SELECT $1, 'enrollment_withdrawn', true,
              ((now() AT TIME ZONE 'Asia/Ho_Chi_Minh') - interval '1 hour')::time,
              ((now() AT TIME ZONE 'Asia/Ho_Chi_Minh') + interval '1 hour')::time,
              'Asia/Ho_Chi_Minh'`,
      [seeded.withdrawn.userId],
    );

    await runNotificationFanoutHandler(client, withdrawnItem(seeded), OLD_CUTOFF, logger);

    const deliveries = await deliveriesOf(client, seeded.withdrawn.userId);
    assert.deepEqual(deliveries.map((d) => [d.channel, d.delayed]), [["email", false], ["web", false]]);
  });
});

test("enrollment.withdrawn: ghi danh không còn withdrawn, hoặc user/lớp trong payload lệch ⇒ không tạo gì", async () => {
  await withRollback(async (client) => {
    const seeded = await seed(client);
    const other = await client.query<{ id: string }>(
      `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date)
       SELECT course_id, curriculum_version_id, code || '-other', title, current_date FROM lop_hoc.cohorts WHERE id = $1 RETURNING id`,
      [seeded.cohortId],
    );
    const payloads = [
      { enrollment_id: seeded.control.enrollmentId, cohort_id: seeded.cohortId, user_id: seeded.control.userId },
      { enrollment_id: seeded.withdrawn.enrollmentId, cohort_id: seeded.cohortId, user_id: seeded.control.userId },
      { enrollment_id: seeded.withdrawn.enrollmentId, cohort_id: other.rows[0]!.id, user_id: seeded.withdrawn.userId },
    ];
    for (const payload of payloads) {
      await runNotificationFanoutHandler(client, makeItem({ payload_json: payload }), OLD_CUTOFF, logger);
    }
    assert.deepEqual(await notificationsOf(client, seeded.withdrawn.userId), []);
    assert.deepEqual(await notificationsOf(client, seeded.control.userId), []);
  });
});

test("học viên withdrawn KHÔNG nhận email của enrollment.created, nhắc liên kết, đổi lịch hay nhắc học; học viên active vẫn nhận (đối chứng)", async () => {
  await withRollback(async (client) => {
    const seeded = await seed(client);
    const { withdrawn, control } = seeded;

    const runFor = async (who: { enrollmentId: string; userId: string }) => {
      await runNotificationFanoutHandler(client, makeItem({ event_type: "enrollment.created", payload_json: { enrollment_id: who.enrollmentId } }), OLD_CUTOFF, logger);
      await runNotificationFanoutHandler(
        client,
        makeItem({ event_type: "enrollment.link_reminder_requested", payload_json: { enrollment_id: who.enrollmentId, reminder_date: "2026-10-27" } }),
        OLD_CUTOFF,
        logger,
      );
      await runNotificationFanoutHandler(
        client,
        makeItem({
          event_type: "session.reminder_due",
          payload_json: {
            enrollment_id: who.enrollmentId,
            user_id: who.userId,
            session_id: seeded.sessionId,
            session_date: seeded.sessionDate,
            reminder_dedupe_key: `wd:${who.enrollmentId}`,
            session_number: 1,
            is_rescheduled: false,
          },
        }),
        OLD_CUTOFF,
        logger,
      );
    };
    await runFor(control);
    await runFor(withdrawn);
    // Đổi lịch fan-out theo lớp: chỉ ghi danh `active` của lớp.
    await runNotificationFanoutHandler(
      client,
      makeItem({ event_type: "session.rescheduled", payload_json: { cohort_id: seeded.cohortId, cohort_session_id: seeded.sessionId } }),
      OLD_CUTOFF,
      logger,
    );

    assert.deepEqual(
      (await notificationsOf(client, control.userId)).map((n) => n.type).sort(),
      ["enrollment_access", "enrollment_link_reminder", "session_reminder", "session_rescheduled"],
    );
    assert.deepEqual(await notificationsOf(client, withdrawn.userId), []);
  });
});

test("thư enrollment_withdrawn dùng mẫu chung (tiêu đề + nội dung) và chỉ gửi khi ghi danh vẫn withdrawn", async () => {
  await withRollback(async (client) => {
    const seeded = await seed(client);
    await runNotificationFanoutHandler(client, withdrawnItem(seeded), OLD_CUTOFF, logger);
    const [notification] = await notificationsOf(client, seeded.withdrawn.userId);

    const message = renderEmailMessage(
      { id: 1, notification_id: notification!.id, notification_type: "enrollment_withdrawn", title: notification!.title, body: notification!.body, notification_data_json: notification!.data_json } as never,
      { logger, zaloBotChatUrl: "https://zalo.me/bot" },
    );
    assert.equal(message.subject, "Đã rút khỏi lớp học");
    assert.match(message.text, new RegExp(seeded.cohortCode));

    const pg = client as unknown as PgPool;
    assert.equal(await isEnrollmentWithdrawnDeliverable(pg, seeded.withdrawn), true);
    assert.equal(await isEnrollmentWithdrawnDeliverable(pg, seeded.control), false);
    await client.query(`UPDATE lop_hoc.enrollments SET status = 'active' WHERE id = $1`, [seeded.withdrawn.enrollmentId]);
    assert.equal(await isEnrollmentWithdrawnDeliverable(pg, seeded.withdrawn), false);
  });
});
