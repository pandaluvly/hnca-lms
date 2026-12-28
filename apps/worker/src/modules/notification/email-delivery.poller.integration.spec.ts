import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { after, test } from "node:test";
import { Pool } from "pg";
import { withTransaction } from "../../db/tx.js";
import { buildDeadLetterMetadata, classifyError, computeNextAttempt } from "../../runtime/retry.js";
import { createConfiguredMailSender } from "../mail/configured-mail-sender.js";
import { MailSendError, type MailMessage, type MailSender } from "../mail/mail-sender.js";
import { createEmailDeliveryPollerConfig } from "./email-delivery.poller.js";
import { runNotificationFanoutHandler } from "./notification-fanout.handler.js";
import type { OutboxClaimedItem } from "../outbox/outbox.types.js";
import * as webDeliveryRepository from "./delivery.repository.js";

/**
 * `zalo_link_created` (mẫu thư riêng, `buildZaloLinkEmail`) PHẢI ở CÙNG file với các test khác
 * claim từ `he_thong.notification_deliveries` — `node:test` chạy các `test()` TRONG MỘT file TUẦN
 * TỰ, nhưng hai FILE `*.integration.spec.ts` chạy song song (worker process riêng mỗi file, xem
 * `pnpm test:integration`); hai file cùng claim từ MỘT hàng đợi dùng chung (không lọc theo file)
 * có thể lấy nhầm hàng của nhau trong cùng cửa sổ SKIP LOCKED, làm cả hai bên ngẫu nhiên thấy 0
 * hàng hoặc thiếu hàng của chính nó. Gộp vào đây (thay vì file `email-delivery-zalo-link
 * .integration.spec.ts` riêng) loại bỏ hẳn khả năng đó cho MỌI cặp test trong nhóm này.
 */
class CapturingSender implements MailSender {
  readonly messages: MailMessage[] = [];
  async send(message: MailMessage): Promise<void> {
    this.messages.push(message);
  }
}

const databaseUrl = process.env.DATABASE_URL ?? "";
if (!/\/[^/?]*test[^/?]*/i.test(databaseUrl)) throw new Error("email delivery integration requires a test database");

const pool = new Pool({ connectionString: databaseUrl });
const workerDatabaseUrl = process.env.TEST_HNCA_WORKER_USER_URL ?? "";
if (!/\/[^/?]*test[^/?]*/i.test(workerDatabaseUrl)) throw new Error("chung nhan email integration requires TEST_HNCA_WORKER_USER_URL on a test database");
const workerPool = new Pool({ connectionString: workerDatabaseUrl });
const MARKER = `email_delivery_test.${randomUUID()}`;
const run = promisify(execFile);
const REPO_ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));
const BACKFILL_SCRIPT = fileURLToPath(new URL("../../../../../db/send-enrollment-access-email.mjs", import.meta.url));

class FakeSender implements MailSender {
  readonly calls: string[] = [];

  constructor(private readonly error: MailSendError | undefined) {}

  async send(message: { to: string }): Promise<void> {
    this.calls.push(message.to);
    if (this.error) throw this.error;
  }
}

async function seedDelivery(options: { attempts?: number; maxAttempts?: number; email?: string } = {}): Promise<number> {
  const suffix = randomUUID();
  const user = await pool.query<{ id: number }>(
    `INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id`,
    [options.email ?? `${MARKER}.${suffix}@example.invalid`, MARKER],
  );
  const notification = await pool.query<{ id: number }>(
    `INSERT INTO he_thong.notifications (user_id, target_type, source_event_id, type, title, body)
     VALUES ($1, 'user', $2, 'escalation_assigned', $3, 'body') RETURNING id`,
    [user.rows[0]!.id, randomUUID(), MARKER],
  );
  const delivery = await pool.query<{ id: number }>(
    `INSERT INTO he_thong.notification_deliveries (notification_id, channel, dedupe_key, attempts, max_attempts)
     VALUES ($1, 'email', $2, $3, $4) RETURNING id`,
    [notification.rows[0]!.id, `${MARKER}:${suffix}`, options.attempts ?? 0, options.maxAttempts ?? 5],
  );
  return delivery.rows[0]!.id;
}

async function seedZaloLinkDelivery(linkedAtIso: string): Promise<number> {
  const suffix = randomUUID();
  const user = await pool.query<{ id: number }>(
    `INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id`,
    [`${MARKER}.${suffix}@example.invalid`, MARKER],
  );
  const dataJson = {
    zalo_display_name: "Nguyễn Văn A",
    unlink_url: "https://app.hungnghiepcungai.test/huy-lien-ket-zalo?t=abc.def",
    linked_at: linkedAtIso,
  };
  const notification = await pool.query<{ id: number }>(
    `INSERT INTO he_thong.notifications (user_id, target_type, source_event_id, type, title, body, data_json)
     VALUES ($1, 'user', $2, 'zalo_link_created', $3, 'body', $4) RETURNING id`,
    [user.rows[0]!.id, randomUUID(), MARKER, JSON.stringify(dataJson)],
  );
  const delivery = await pool.query<{ id: number }>(
    `INSERT INTO he_thong.notification_deliveries (notification_id, channel, dedupe_key)
     VALUES ($1, 'email', $2) RETURNING id`,
    [notification.rows[0]!.id, `${MARKER}:${suffix}`],
  );
  return delivery.rows[0]!.id;
}

async function seedEnrollmentAccessDelivery(type: "enrollment_access" | "enrollment_link_reminder" = "enrollment_access"): Promise<number> {
  const suffix = randomUUID();
  const user = await pool.query<{ id: number }>(
    `INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id`,
    [`${MARKER}.${suffix}@example.invalid`, MARKER],
  );
  const notification = await pool.query<{ id: number }>(
    `INSERT INTO he_thong.notifications (user_id, target_type, source_event_id, type, title, body, data_json)
     VALUES ($1, 'user', $2, $5, $3, 'body', $4) RETURNING id`,
    [user.rows[0]!.id, randomUUID(), MARKER, JSON.stringify({ cohortTitle: "Lớp test", registeredEmail: `${MARKER}.${suffix}@example.invalid`, sessions: [], zaloGroupInviteUrl: null }), type],
  );
  const delivery = await pool.query<{ id: number }>(
    `INSERT INTO he_thong.notification_deliveries (notification_id, channel, dedupe_key)
     VALUES ($1, 'email', $2) RETURNING id`,
    [notification.rows[0]!.id, `${MARKER}:${suffix}`],
  );
  return delivery.rows[0]!.id;
}

async function readDelivery(id: number) {
  const { rows } = await pool.query<{ status: string; attempts: number; sent_at: Date | null; error_message: string | null }>(
    `SELECT status, attempts, sent_at, error_message FROM he_thong.notification_deliveries WHERE id = $1`,
    [id],
  );
  return rows[0]!;
}

async function readDeliveryEvents(id: number): Promise<string[]> {
  const { rows } = await pool.query<{ event_type: string }>(
    `SELECT event_type
       FROM he_thong.outbox_events
      WHERE aggregate_type = 'notification'
        AND aggregate_id = (SELECT notification_id FROM he_thong.notification_deliveries WHERE id = $1)
      ORDER BY id`,
    [id],
  );
  return rows.map((row) => row.event_type);
}

async function runOneCycle(sender: MailSender, accepts: (item: { id: number; title: string }) => boolean = (item) => item.title === MARKER, options: { deliveryPool?: Pool; webBaseUrl?: string; logger?: { error: (...args: unknown[]) => unknown; warn: (...args: unknown[]) => unknown } } = {}): Promise<void> {
  const cyclePool = options.deliveryPool ?? pool;
  const config = createEmailDeliveryPollerConfig({
    pool: cyclePool,
    webBaseUrl: options.webBaseUrl,
    sender,
    logger: (options.logger ?? { error: () => undefined, warn: () => undefined }) as never,
    setPollerHealthy: () => {},
    zaloBotChatUrl: "https://zalo.me/1000000000000000000",
  });
  const leaseToken = randomUUID();
  const claimed = await withTransaction(cyclePool, (client) => config.claim(client, config.batchSize, leaseToken, config.leaseTtlSec));
  const ours = claimed.filter(accepts);
  const foreign = claimed.filter((item) => !accepts(item));
  if (foreign.length > 0) {
    const client = await cyclePool.connect();
    try {
      for (const item of foreign) await config.releaseLease(item, client, leaseToken);
    } finally {
      client.release();
    }
  }
  for (const item of ours) {
    let result: Parameters<typeof config.recordEffectResult>[3];
    try {
      await config.performExternalEffect(item, { leaseToken });
      result = { ok: true };
    } catch (error) {
      const attempts = item.attempts + 1;
      const deadLetter = classifyError(error) === "terminal" || attempts >= item.max_attempts;
      result = {
        ok: false,
        outcome: {
          attempts,
          nextAttemptAt: deadLetter ? null : computeNextAttempt(config.retryPolicyFor(item), attempts),
          deadLetter,
          metadata: deadLetter ? buildDeadLetterMetadata(error, { attempts, correlation_id: item.correlation_id }, "email_delivery") : null,
        },
      };
    }
    await withTransaction(cyclePool, (tx) => config.recordEffectResult(item, tx, leaseToken, result));
  }
}

async function readBackfillOutboxEvents(enrollmentId: number, notificationId: number) {
  const { rows } = await pool.query<{ event_type: string; aggregate_type: string; aggregate_id: number }>(
    `SELECT event_type, aggregate_type, aggregate_id
       FROM he_thong.outbox_events
      WHERE (aggregate_type = 'enrollment' AND aggregate_id = $1)
         OR (aggregate_type = 'notification' AND aggregate_id = $2)
      ORDER BY id`,
    [enrollmentId, notificationId],
  );
  return rows;
}

after(async () => {
  const cnUsers = `(SELECT id FROM he_thong.nguoi_dung WHERE email LIKE '${MARKER}.cn.%')`;
  await pool.query(`DELETE FROM he_thong.outbox_events WHERE aggregate_type = 'notification' AND aggregate_id IN (SELECT id FROM he_thong.notifications WHERE user_id IN ${cnUsers})`);
  await pool.query(`DELETE FROM he_thong.notification_deliveries WHERE notification_id IN (SELECT id FROM he_thong.notifications WHERE user_id IN ${cnUsers})`);
  await pool.query(`DELETE FROM he_thong.notifications WHERE user_id IN ${cnUsers}`);
  await pool.query(`DELETE FROM lop_hoc.chung_nhan WHERE enrollment_id IN (SELECT id FROM lop_hoc.enrollments WHERE user_id IN ${cnUsers})`);
  await pool.query(`DELETE FROM lop_hoc.hoc_bu WHERE enrollment_id IN (SELECT id FROM lop_hoc.enrollments WHERE user_id IN ${cnUsers})`);
  await pool.query(`DELETE FROM lop_hoc.enrollments WHERE user_id IN ${cnUsers}`);
  await pool.query(`DELETE FROM lop_hoc.cohort_sessions WHERE cohort_id IN (SELECT id FROM lop_hoc.cohorts WHERE course_id IN (SELECT id FROM lop_hoc.courses WHERE slug LIKE '${MARKER}.cn.%'))`);
  await pool.query(`DELETE FROM lop_hoc.lessons WHERE curriculum_version_id IN (SELECT id FROM lop_hoc.curriculum_versions WHERE course_id IN (SELECT id FROM lop_hoc.courses WHERE slug LIKE '${MARKER}.cn.%'))`);
  await pool.query(`DELETE FROM lop_hoc.cohorts WHERE course_id IN (SELECT id FROM lop_hoc.courses WHERE slug LIKE '${MARKER}.cn.%')`);
  await pool.query(`DELETE FROM lop_hoc.curriculum_versions WHERE course_id IN (SELECT id FROM lop_hoc.courses WHERE slug LIKE '${MARKER}.cn.%')`);
  await pool.query(`DELETE FROM lop_hoc.courses WHERE slug LIKE '${MARKER}.cn.%'`);
  await pool.query(`DELETE FROM he_thong.nguoi_dung WHERE email LIKE '${MARKER}.cn.%'`);
  await pool.query(`DELETE FROM he_thong.outbox_events WHERE aggregate_type = 'notification' AND aggregate_id IN (SELECT id FROM he_thong.notifications WHERE title = $1)`, [MARKER]);
  await pool.query(`DELETE FROM he_thong.notification_deliveries WHERE dedupe_key LIKE $1`, [`${MARKER}%`]);
  await pool.query(`DELETE FROM he_thong.notifications WHERE title = $1`, [MARKER]);
  await pool.query(`DELETE FROM he_thong.nguoi_dung WHERE ho_ten = $1`, [MARKER]);
  await workerPool.end();
  await pool.end();
});

test("quota failure remains non-sent with a visible code and exhausts into a terminal row", async () => {
  const id = await seedDelivery({ maxAttempts: 2 });
  const sender = new FakeSender(new MailSendError("quota"));
  await runOneCycle(sender);
  const retry = await readDelivery(id);
  assert.equal(retry.status, "pending");
  assert.equal(retry.attempts, 1);
  assert.equal(retry.error_message, "quota");

  await pool.query(`UPDATE he_thong.notification_deliveries SET next_retry_at = now() WHERE id = $1`, [id]);
  await runOneCycle(sender);
  const exhausted = await readDelivery(id);
  assert.equal(exhausted.status, "dead_letter");
  assert.equal(exhausted.attempts, 2);
  assert.equal(exhausted.error_message, "quota");
  assert.equal(exhausted.sent_at, null);
  assert.deepEqual(await readDeliveryEvents(id), ["notification.failed"]);
});

test("rejected recipient terminates immediately instead of consuming retries", async () => {
  const id = await seedDelivery();
  const sender = new FakeSender(new MailSendError("rejected"));
  await runOneCycle(sender);
  const row = await readDelivery(id);
  assert.equal(row.status, "dead_letter");
  assert.equal(row.attempts, 1);
  assert.equal(row.error_message, "rejected");
  assert.deepEqual(await readDeliveryEvents(id), ["notification.failed"]);
});

test("successful mail sends before settling sent and emits notification.delivered", async () => {
  const id = await seedDelivery();
  const sender = new FakeSender(undefined);
  await runOneCycle(sender);
  const row = await readDelivery(id);
  assert.equal(sender.calls.length, 1);
  assert.equal(row.status, "sent");
  assert.ok(row.sent_at instanceof Date);
  assert.deepEqual(await readDeliveryEvents(id), ["notification.delivered"]);
});

test("gửi bù không phát enrollment.created; delivery hoàn tất chỉ phát notification.* trên mọi aggregate liên quan", async () => {
  const suffix = randomUUID();
  const marker = `${MARKER}.backfill.${suffix}`;
  let ids: { courseId: number; versionId: number; cohortId: number; userId: number; enrollmentId: number; notificationId: number; deliveryId: number } | undefined;
  try {
    const course = await pool.query<{ id: number }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id", [`${marker}-course`, marker]);
    const version = await pool.query<{ id: number }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $3) RETURNING id", [course.rows[0]!.id, `${marker}-v1`, marker]);
    const cohort = await pool.query<{ id: number }>("INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, $4, current_date) RETURNING id", [course.rows[0]!.id, version.rows[0]!.id, `${marker}-C`, marker]);
    const user = await pool.query<{ id: number }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id", [`${marker}@example.test`, marker]);
    const enrollment = await pool.query<{ id: number }>("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, 'active', now()) RETURNING id", [user.rows[0]!.id, cohort.rows[0]!.id]);

    const dry = await run(process.execPath, [BACKFILL_SCRIPT, "--cohort", String(cohort.rows[0]!.id)], { cwd: REPO_ROOT, env: { ...process.env, DATABASE_URL: databaseUrl } });
    const confirmation = /Mã xác nhận danh sách hiện tại: ([a-f0-9]{64})/.exec(dry.stdout)?.[1];
    assert.ok(confirmation);
    await run(process.execPath, [BACKFILL_SCRIPT, "--cohort", String(cohort.rows[0]!.id), "--confirm", confirmation], { cwd: REPO_ROOT, env: { ...process.env, DATABASE_URL: databaseUrl } });

    const queued = await pool.query<{ notification_id: number; delivery_id: number }>(
      `SELECT n.id AS notification_id, d.id AS delivery_id
         FROM he_thong.notifications n
         JOIN he_thong.notification_deliveries d ON d.notification_id = n.id
        WHERE n.user_id = $1 AND n.type = 'enrollment_access'`,
      [user.rows[0]!.id],
    );
    assert.equal(queued.rows.length, 1);
    ids = { courseId: course.rows[0]!.id, versionId: version.rows[0]!.id, cohortId: cohort.rows[0]!.id, userId: user.rows[0]!.id, enrollmentId: enrollment.rows[0]!.id, notificationId: queued.rows[0]!.notification_id, deliveryId: queued.rows[0]!.delivery_id };
    assert.deepEqual(await readBackfillOutboxEvents(ids.enrollmentId, ids.notificationId), []);

    const sender = new FakeSender(undefined);
    await runOneCycle(sender, (item) => item.id === ids!.deliveryId);
    assert.equal(sender.calls.length, 1);
    const events = await readBackfillOutboxEvents(ids.enrollmentId, ids.notificationId);
    assert.deepEqual(events, [{ event_type: "notification.delivered", aggregate_type: "notification", aggregate_id: ids.notificationId }]);
    assert.ok(events.every((event) => event.event_type.startsWith("notification.")));
    assert.ok(events.every((event) => event.event_type !== "enrollment.created"));
  } finally {
    if (ids) {
      await pool.query("DELETE FROM he_thong.outbox_events WHERE (aggregate_type = 'enrollment' AND aggregate_id = $1) OR (aggregate_type = 'notification' AND aggregate_id = $2)", [ids.enrollmentId, ids.notificationId]);
      await pool.query("DELETE FROM he_thong.notification_deliveries WHERE id = $1", [ids.deliveryId]);
      await pool.query("DELETE FROM he_thong.notifications WHERE id = $1", [ids.notificationId]);
      await pool.query("DELETE FROM lop_hoc.enrollments WHERE id = $1", [ids.enrollmentId]);
      await pool.query("DELETE FROM lop_hoc.cohorts WHERE id = $1", [ids.cohortId]);
      await pool.query("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [ids.versionId]);
      await pool.query("DELETE FROM lop_hoc.courses WHERE id = $1", [ids.courseId]);
      await pool.query("DELETE FROM he_thong.nguoi_dung WHERE id = $1", [ids.userId]);
    }
  }
});

test("missing mail configuration records config_missing and schedules a retry instead of dead-lettering", async () => {
  const id = await seedDelivery();
  const sender = createConfiguredMailSender({ apiKey: undefined, from: undefined, fromName: undefined });
  await runOneCycle(sender);
  const row = await readDelivery(id);
  assert.equal(row.status, "pending");
  assert.equal(row.attempts, 1);
  assert.equal(row.error_message, "config_missing");
  assert.deepEqual(await readDeliveryEvents(id), []);
});

async function seedScheduledHocBuDelivery(): Promise<number> {
  const fixture = await seedHocBu();
  await fanOut(hocBuEvent(fixture, "hoc_bu.scheduled"));
  const { deliveryIds } = await hocBuCounts(fixture, "scheduled");
  assert.equal(deliveryIds.length, 1);
  return deliveryIds[0]!;
}

async function readRetryState(id: number): Promise<{ status: string; attempts: number; error_message: string | null; retry_in_future: boolean }> {
  const { rows } = await pool.query(
    `SELECT status, attempts, error_message, next_retry_at > now() AS retry_in_future FROM he_thong.notification_deliveries WHERE id = $1`,
    [id],
  );
  return rows[0]!;
}

test("thiếu webBaseUrl: thư học bù không dead_letter, hẹn thử lại; hết max_attempts thì mới dead_letter", async () => {
  const id = await seedScheduledHocBuDelivery();
  const sender = new CapturingSender();

  await runOneCycle(sender, (item) => item.id === id);
  assert.equal(sender.messages.length, 0);
  assert.deepEqual(await readRetryState(id), { status: "pending", attempts: 1, error_message: "config_missing", retry_in_future: true });
  assert.deepEqual(await readDeliveryEvents(id), []);

  const { rows } = await pool.query<{ max_attempts: number }>(`SELECT max_attempts FROM he_thong.notification_deliveries WHERE id = $1`, [id]);
  const maxAttempts = rows[0]!.max_attempts;
  await pool.query(`UPDATE he_thong.notification_deliveries SET attempts = $2, next_retry_at = now() WHERE id = $1`, [id, maxAttempts - 1]);
  await runOneCycle(sender, (item) => item.id === id);
  const last = await readDelivery(id);
  assert.equal(last.status, "dead_letter");
  assert.equal(last.attempts, maxAttempts);
  assert.equal(last.error_message, "config_missing");
  assert.deepEqual(await readDeliveryEvents(id), ["notification.failed"]);
});

test("thiếu webBaseUrl: sau khi cấu hình đủ, lần thử lại gửi được thư", async () => {
  const id = await seedScheduledHocBuDelivery();
  await runOneCycle(new CapturingSender(), (item) => item.id === id);
  assert.equal((await readDelivery(id)).status, "pending");

  await pool.query(`UPDATE he_thong.notification_deliveries SET next_retry_at = now() WHERE id = $1`, [id]);
  const sender = new CapturingSender();
  await runOneCycleWithBaseUrl(sender, id);
  assert.equal(sender.messages.length, 1);
  assert.equal((await readDelivery(id)).status, "sent");
});

test("gửi hỏng ghi đúng một dòng warn có 5 trường enum/số, không lộ địa chỉ nhận", async () => {
  const recipients = [`${MARKER}.logcheck-a@example.invalid`, `${MARKER}.logcheck-b@example.invalid`];
  const calls: Array<{ fields: unknown; message: unknown }> = [];
  const logger = { error: () => undefined, warn: (...args: unknown[]) => calls.push({ fields: args[0], message: args[1] }) };

  const retryId = await seedDelivery({ email: recipients[0] });
  await runOneCycle(new FakeSender(new MailSendError("quota")), (item) => item.id === retryId, { logger });
  const rejectedId = await seedDelivery({ email: recipients[1] });
  await runOneCycle(new FakeSender(new MailSendError("rejected")), (item) => item.id === rejectedId, { logger });

  const notificationIdOf = async (id: number) =>
    (await pool.query<{ notification_id: number }>(`SELECT notification_id FROM he_thong.notification_deliveries WHERE id = $1`, [id])).rows[0]!.notification_id;
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0]!.fields, {
    delivery_id: retryId,
    notification_id: await notificationIdOf(retryId),
    notification_type: "escalation_assigned",
    error_code: "quota",
    dead_letter: false,
  });
  assert.deepEqual(calls[1]!.fields, {
    delivery_id: rejectedId,
    notification_id: await notificationIdOf(rejectedId),
    notification_type: "escalation_assigned",
    error_code: "rejected",
    dead_letter: true,
  });
  const serialized = JSON.stringify(calls);
  assert.ok(!serialized.includes("logcheck"), "log không được chứa địa chỉ nhận");
  assert.ok(!serialized.includes("example.invalid"), "log không được chứa địa chỉ nhận");
});

test("gửi thành công không ghi dòng warn thất bại", async () => {
  const calls: unknown[] = [];
  const logger = { error: () => undefined, warn: (...args: unknown[]) => calls.push(args[0]) };
  const id = await seedDelivery();
  await runOneCycle(new CapturingSender(), (item) => item.id === id, { logger });
  assert.equal((await readDelivery(id)).status, "sent");
  assert.deepEqual(calls, []);
});

test("missing user email terminates without calling the sender", async () => {
  const id = await seedDelivery({ email: "" });
  const sender = new FakeSender(undefined);
  await runOneCycle(sender);
  const row = await readDelivery(id);
  assert.equal(sender.calls.length, 0);
  assert.equal(row.status, "dead_letter");
  assert.equal(row.error_message, "rejected");
});

test("zalo_link_created delivery gửi mẫu thư có nút hủy (KHÔNG dùng mẫu chung) + đúng giờ liên kết THẬT, không phải giờ fanout", async () => {
  // Giờ liên kết THẬT khác giờ fanout ít nhất vài phút — nếu poller đọc nhầm
  // `notification_created_at` (giờ INSERT hàng `notifications`, tức giờ fanout) thay vì
  // `data_json.linked_at` (giờ `zalo_links.linked_at` thật, mang theo suốt payload/event), sai
  // lệch này sẽ lộ ra ở câu regex giờ bên dưới khi có backlog outbox/worker.
  const linkedAt = new Date(Date.now() - 6 * 60 * 1000); // 6 phút trước lúc seed (≈ lúc fanout)
  const id = await seedZaloLinkDelivery(linkedAt.toISOString());
  const sender = new CapturingSender();
  const config = createEmailDeliveryPollerConfig({
    pool,
    sender,
    logger: { error: () => undefined, warn: () => undefined } as never,
    setPollerHealthy: () => {},
    zaloBotChatUrl: "https://zalo.me/1000000000000000000",
  });
  const leaseToken = randomUUID();
  const claimed = await withTransaction(pool, (client) => config.claim(client, config.batchSize, leaseToken, config.leaseTtlSec));
  const ours = claimed.filter((item) => item.title === MARKER && item.id === id);
  const foreign = claimed.filter((item) => !(item.title === MARKER && item.id === id));
  const client = await pool.connect();
  try {
    for (const item of foreign) await config.releaseLease(item, client, leaseToken);
  } finally {
    client.release();
  }
  assert.equal(ours.length, 1);
  const item = ours[0]!;
  assert.equal(item.notification_type, "zalo_link_created");

  await config.performExternalEffect(item, { leaseToken });
  await withTransaction(pool, (tx) => config.recordEffectResult(item, tx, leaseToken, { ok: true }));

  assert.equal(sender.messages.length, 1);
  const message = sender.messages[0]!;
  assert.match(message.html, /Nguyễn Văn A/);
  assert.match(message.html, /href="https:\/\/app\.hungnghiepcungai\.test\/huy-lien-ket-zalo\?t=abc\.def"/);
  // Mẫu chung sẽ in NGUYÊN VĂN body ("body") vào <p>; mẫu riêng KHÔNG bao giờ in chữ đó — phân
  // biệt được hai mẫu đã dùng đúng nhánh nào, không chỉ đoán từ tên biến.
  assert.doesNotMatch(message.html, />body</);
  // Giờ hiện trong thư PHẢI khớp `linkedAt` (giờ Việt Nam) — không khớp `now()` lúc gửi thư
  // (poller có thể chạy trễ vài phút/giờ so với lúc ghép, tuỳ backlog).
  const gioVN = new Intl.DateTimeFormat("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", dateStyle: "short", timeStyle: "short" }).format(linkedAt);
  assert.ok(message.text.includes(gioVN), `mong đợi giờ '${gioVN}' (giờ liên kết thật) trong text, nhận: ${message.text}`);
});

test("enrollment_access delivery dùng logo từ HNCA_WEB_BASE_URL, có nút Bé Thông từ env, bỏ khối nhóm lớp khi payload không có link", async () => {
  const id = await seedEnrollmentAccessDelivery();
  const sender = new CapturingSender();
  const warnings: Array<Record<string, unknown>> = [];
  const config = createEmailDeliveryPollerConfig({
    pool,
    sender,
    logger: { error: () => undefined, warn: (fields: Record<string, unknown>) => warnings.push(fields) } as never,
    setPollerHealthy: () => {},
    zaloBotChatUrl: "https://zalo.me/1000000000000000000",
    webBaseUrl: "https://app.hungnghiepcungai.test",
  });
  const leaseToken = randomUUID();
  const claimed = await withTransaction(pool, (client) => config.claim(client, config.batchSize, leaseToken, config.leaseTtlSec));
  const ours = claimed.filter((item) => item.title === MARKER && item.id === id);
  const foreign = claimed.filter((item) => !(item.title === MARKER && item.id === id));
  const client = await pool.connect();
  try {
    for (const item of foreign) await config.releaseLease(item, client, leaseToken);
  } finally {
    client.release();
  }
  assert.equal(ours.length, 1);
  await config.performExternalEffect(ours[0]!, { leaseToken });
  assert.equal(sender.messages.length, 1);
  assert.match(sender.messages[0]!.html, /src="https:\/\/app\.hungnghiepcungai\.test\/brand\/email-logo\.png"/);
  assert.doesNotMatch(sender.messages[0]!.html, /Vào nhóm Zalo lớp/);
  assert.match(sender.messages[0]!.html, /href="https:\/\/zalo\.me\/1000000000000000000"/);
  assert.ok(sender.messages[0]!.text.includes("https://zalo.me/1000000000000000000"));
  assert.ok(warnings.some((fields) => fields.reason === "missing_zalo_group"));
});

test("enrollment_link_reminder delivery dùng mẫu email vào học với tiêu đề nhắc", async () => {
  const id = await seedEnrollmentAccessDelivery("enrollment_link_reminder");
  const sender = new CapturingSender();
  const config = createEmailDeliveryPollerConfig({
    pool,
    sender,
    logger: { error: () => undefined, warn: () => undefined } as never,
    setPollerHealthy: () => {},
    zaloBotChatUrl: "https://zalo.me/1000000000000000000",
  });
  const leaseToken = randomUUID();
  const claimed = await withTransaction(pool, (client) => config.claim(client, config.batchSize, leaseToken, config.leaseTtlSec));
  const ours = claimed.filter((item) => item.title === MARKER && item.id === id);
  const client = await pool.connect();
  try {
    for (const item of claimed.filter((item) => !(item.title === MARKER && item.id === id))) await config.releaseLease(item, client, leaseToken);
  } finally {
    client.release();
  }
  assert.equal(ours.length, 1);
  await config.performExternalEffect(ours[0]!, { leaseToken });
  assert.equal(sender.messages[0]!.subject, "Nhắc: anh/chị chưa nhắn Bé Thông — lớp Lớp test");
  assert.match(sender.messages[0]!.html, /href="https:\/\/zalo\.me\/1000000000000000000"/);
});

test("web delivery claim does not take an email row", async () => {
  const id = await seedDelivery();
  const leaseToken = randomUUID();
  const claimed = await withTransaction(pool, (client) => webDeliveryRepository.claim(client, 50, leaseToken, 60));
  assert.equal(claimed.some((item) => item.id === id), false);
  const client = await pool.connect();
  try {
    for (const item of claimed) await webDeliveryRepository.releaseLease(item, client, leaseToken);
  } finally {
    client.release();
  }
});

interface ChungNhanFixture {
  userId: number;
  enrollmentId: number;
  chungNhanId: number;
  ma: string;
  pdf: Buffer;
  email: string;
}

async function seedChungNhan(options: { danhXung?: "anh" | "chi" | null; soBuoi?: number } = {}): Promise<ChungNhanFixture> {
  const suffix = randomUUID();
  const email = `${MARKER}.cn.${suffix}@example.invalid`;
  const user = await pool.query<{ id: number }>(
    `INSERT INTO he_thong.nguoi_dung (email, ho_ten, danh_xung) VALUES ($1, $2, $3) RETURNING id`,
    [email, "Nguyễn Thị Hằng", options.danhXung ?? null],
  );
  const course = await pool.query<{ id: number }>(`INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Khoá cơ bản — Ứng dụng AI') RETURNING id`, [`${MARKER}.cn.${suffix}`]);
  const version = await pool.query<{ id: number }>(
    `INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'CN') RETURNING id`,
    [course.rows[0]!.id, suffix.slice(0, 8)],
  );
  const cohort = await pool.query<{ id: number }>(
    `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, status)
     VALUES ($1, $2, $3, 'CB-K02', current_date, 'completed') RETURNING id`,
    [course.rows[0]!.id, version.rows[0]!.id, `cn-${suffix}`],
  );
  const enrollment = await pool.query<{ id: number }>(
    `INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, 'active', now()) RETURNING id`,
    [user.rows[0]!.id, cohort.rows[0]!.id],
  );
  const ma = `${suffix.replace(/[^0-9A-F]/gi, "").toUpperCase().replace(/[IL]/g, "1").replace(/O/g, "0").padEnd(12, "7").slice(0, 12)}`;
  const formatted = `${ma.slice(0, 4)}-${ma.slice(4, 8)}-${ma.slice(8, 12)}`;
  const pdf = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.from(randomUUID().repeat(40)), Buffer.from([0, 255, 128, 10, 13])]);
  const certificate = await pool.query<{ id: number }>(
    `INSERT INTO lop_hoc.chung_nhan (enrollment_id, ma, ho_ten, ten_khoa, ten_lop, so_buoi, ngay_bat_dau, ngay_ket_thuc, ngay_cap, nguoi_ky, pdf, cap_by)
     VALUES ($1, $2, 'Nguyễn Thị Hằng', 'Khoá cơ bản — Ứng dụng AI', 'CB-K02', $3, '2026-10-16', '2026-10-23', '2026-10-24',
             '[{"ho_ten":"Trần Văn Minh","chuc_danh":"Giảng viên"}]'::jsonb, $4, $5) RETURNING id`,
    [enrollment.rows[0]!.id, formatted, options.soBuoi ?? 3, pdf, user.rows[0]!.id],
  );
  return { userId: user.rows[0]!.id, enrollmentId: enrollment.rows[0]!.id, chungNhanId: certificate.rows[0]!.id, ma: formatted, pdf, email };
}

function chungNhanEvent(fixture: ChungNhanFixture, eventId: string = randomUUID()): OutboxClaimedItem {
  return {
    id: 1,
    attempts: 0,
    correlation_id: null,
    event_id: eventId,
    event_type: "chung_nhan.issued",
    aggregate_type: "chung_nhan",
    aggregate_id: String(fixture.chungNhanId),
    payload_json: { chung_nhan_id: String(fixture.chungNhanId), cohort_id: "1", user_id: String(fixture.userId) },
    schema_version: 1,
    occurred_at: new Date(),
    max_attempts: 5,
  };
}

async function fanOut(item: OutboxClaimedItem): Promise<void> {
  const client = await workerPool.connect();
  try {
    await client.query("BEGIN");
    await runNotificationFanoutHandler(client, item, { NOTIFICATION_FANOUT_MIN_OCCURRED_AT: new Date("2000-01-01T00:00:00Z") }, { info: () => undefined } as never);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function chungNhanCounts(fixture: ChungNhanFixture): Promise<{ notifications: number; emailDeliveries: number; deliveryId: number | null }> {
  const notifications = await pool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM he_thong.notifications WHERE user_id = $1 AND type = 'chung_nhan_issued'`,
    [fixture.userId],
  );
  const deliveries = await pool.query<{ id: number }>(
    `SELECT id FROM he_thong.notification_deliveries WHERE channel = 'email' AND dedupe_key = $1`,
    [`chung_nhan:${fixture.chungNhanId}`],
  );
  return { notifications: notifications.rows[0]!.n, emailDeliveries: deliveries.rowCount ?? 0, deliveryId: deliveries.rows[0]?.id ?? null };
}

test("pool của chu kỳ chứng nhận nối bằng hnca_worker_user, không phải chủ sở hữu fixture", async () => {
  const user = await workerPool.query<{ current_user: string }>("SELECT current_user");
  assert.equal(user.rows[0]!.current_user, "hnca_worker_user");
  assert.notEqual((await pool.query<{ current_user: string }>("SELECT current_user")).rows[0]!.current_user, "hnca_worker_user");
});

test("chung_nhan.issued: fan-out tạo một notification và một email delivery; phát lại cùng event hay event khác vẫn một email", async () => {
  const fixture = await seedChungNhan();
  const event = chungNhanEvent(fixture);
  await fanOut(event);
  assert.deepEqual(await chungNhanCounts(fixture), { notifications: 1, emailDeliveries: 1, deliveryId: (await chungNhanCounts(fixture)).deliveryId });
  const stored = await pool.query<{ data_json: Record<string, string> | null }>(
    `SELECT data_json FROM he_thong.notifications WHERE user_id = $1 AND type = 'chung_nhan_issued'`,
    [fixture.userId],
  );
  assert.deepEqual(stored.rows[0]?.data_json, { chung_nhan_id: String(fixture.chungNhanId), cohort_id: "1", user_id: String(fixture.userId) });
  await fanOut(event);
  const afterSameEvent = await chungNhanCounts(fixture);
  assert.equal(afterSameEvent.notifications, 1);
  assert.equal(afterSameEvent.emailDeliveries, 1);
  await fanOut(chungNhanEvent(fixture));
  const afterOtherEvent = await chungNhanCounts(fixture);
  assert.equal(afterOtherEvent.emailDeliveries, 1, "event thứ hai của cùng chứng nhận không được tạo thêm email");
});

test("chung_nhan_issued delivery gửi đúng bytes PDF, đúng tên tệp, link tra cứu; salutation theo danh xưng", async () => {
  const fixture = await seedChungNhan({ danhXung: "chi" });
  await fanOut(chungNhanEvent(fixture));
  const { deliveryId } = await chungNhanCounts(fixture);
  assert.ok(deliveryId !== null);
  const sender = new CapturingSender();
  await runOneCycleWithBaseUrl(sender, deliveryId);

  assert.equal(sender.messages.length, 1);
  const message = sender.messages[0]!;
  assert.equal(message.to, fixture.email);
  assert.equal(message.subject, "Chứng nhận hoàn thành — Khoá cơ bản — Ứng dụng AI");
  assert.equal(message.attachments?.length, 1);
  const attachment = message.attachments![0]!;
  assert.equal(attachment.name, `chung-nhan-${fixture.ma}.pdf`);
  assert.equal(Buffer.from(attachment.contentBase64, "base64").equals(fixture.pdf), true, "bytes gửi đi phải bằng đúng bytes lưu trong lop_hoc.chung_nhan");
  assert.match(message.text, /^Chào chị Hằng,/);
  assert.match(message.text, new RegExp(`https://app\\.chungnhan-test\\.example/chung-nhan/${fixture.ma}`));
  assert.equal((await readDelivery(deliveryId)).status, "sent");
});

test("chứng nhận bị thu hồi trước khi gửi: từ chối, sender không được gọi, delivery dừng với rejected", async () => {
  const fixture = await seedChungNhan();
  await fanOut(chungNhanEvent(fixture));
  const { deliveryId } = await chungNhanCounts(fixture);
  assert.ok(deliveryId !== null);
  await pool.query(
    `UPDATE lop_hoc.chung_nhan SET trang_thai = 'da_thu_hoi', thu_hoi_at = now(), thu_hoi_by = $2, ly_do_thu_hoi = 'Nhập nhầm' WHERE id = $1`,
    [fixture.chungNhanId, fixture.userId],
  );
  const sender = new CapturingSender();
  await runOneCycleWithBaseUrl(sender, deliveryId);
  assert.equal(sender.messages.length, 0);
  const row = await readDelivery(deliveryId);
  assert.equal(row.status, "dead_letter");
  assert.equal(row.error_message, "rejected");
});

test("ghi danh rút khỏi lớp trước khi gửi: từ chối, sender không được gọi", async () => {
  const fixture = await seedChungNhan();
  await fanOut(chungNhanEvent(fixture));
  const { deliveryId } = await chungNhanCounts(fixture);
  assert.ok(deliveryId !== null);
  await pool.query(`UPDATE lop_hoc.enrollments SET status = 'withdrawn' WHERE id = $1`, [fixture.enrollmentId]);
  const sender = new CapturingSender();
  await runOneCycleWithBaseUrl(sender, deliveryId);
  assert.equal(sender.messages.length, 0);
  assert.equal((await readDelivery(deliveryId)).status, "dead_letter");
});

test("chứng nhận thu hồi trước khi fan-out: không tạo notification hay email", async () => {
  const fixture = await seedChungNhan();
  await pool.query(
    `UPDATE lop_hoc.chung_nhan SET trang_thai = 'da_thu_hoi', thu_hoi_at = now(), thu_hoi_by = $2, ly_do_thu_hoi = 'Nhập nhầm' WHERE id = $1`,
    [fixture.chungNhanId, fixture.userId],
  );
  await fanOut(chungNhanEvent(fixture));
  assert.deepEqual(await chungNhanCounts(fixture), { notifications: 0, emailDeliveries: 0, deliveryId: null });
});

/** Gửi đúng một delivery, nối DB bằng role worker, có HNCA_WEB_BASE_URL để dựng link tra cứu. */
function runOneCycleWithBaseUrl(sender: MailSender, deliveryId: number): Promise<void> {
  return runOneCycle(sender, (item) => item.id === deliveryId, { deliveryPool: workerPool, webBaseUrl: "https://app.chungnhan-test.example" });
}

interface HocBuFixture {
  userId: number;
  hocBuId: number;
  email: string;
  cohortGocId: number;
  buoiBuId: number;
}

/** Lớp gốc CB-K01 (hai buổi đã qua, học viên vắng buổi 2) và lớp sau CB-K02 (một buổi ở tương lai); học bù buổi 2 → buổi lớp sau. */
async function seedHocBu(options: { danhXung?: "anh" | "chi" | null } = {}): Promise<HocBuFixture> {
  const suffix = randomUUID();
  const email = `${MARKER}.cn.hb.${suffix}@example.invalid`;
  const user = await pool.query<{ id: number }>(
    `INSERT INTO he_thong.nguoi_dung (email, ho_ten, danh_xung) VALUES ($1, 'Nguyễn Thị Hằng', $2) RETURNING id`,
    [email, options.danhXung ?? null],
  );
  const course = await pool.query<{ id: number }>(`INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Khoá cơ bản') RETURNING id`, [`${MARKER}.cn.hb.${suffix}`]);
  const version = await pool.query<{ id: number }>(
    `INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'HB') RETURNING id`,
    [course.rows[0]!.id, suffix.slice(0, 8)],
  );
  const lessons: number[] = [];
  for (const [index, title] of ["Làm quen AI", "Viết prompt hiệu quả"].entries()) {
    const lesson = await pool.query<{ id: number }>(
      `INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, $3) RETURNING id`,
      [version.rows[0]!.id, index + 1, title],
    );
    lessons.push(lesson.rows[0]!.id);
  }
  const cohort = async (code: string, title: string) =>
    (await pool.query<{ id: number }>(
      `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, status)
       VALUES ($1, $2, $3, $4, current_date, 'in_progress') RETURNING id`,
      [course.rows[0]!.id, version.rows[0]!.id, `${code}-${suffix}`, title],
    )).rows[0]!.id;
  const session = async (cohortId: number, lessonId: number, offsetDays: number, tag: string) =>
    (await pool.query<{ id: number }>(
      `INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid)
       VALUES ($1, $2, now() + ($3 || ' days')::interval, 120, $4) RETURNING id`,
      [cohortId, lessonId, offsetDays, `${MARKER}.hb.${tag}.${suffix}`],
    )).rows[0]!.id;
  const goc = await cohort("HB-K01", "CB-K01");
  const sau = await cohort("HB-K02", "CB-K02");
  await session(goc, lessons[0]!, -9, "goc1");
  const buoiGoc = await session(goc, lessons[1]!, -8, "goc2");
  const buoiBu = await session(sau, lessons[1]!, 3, "bu");
  const enrollment = await pool.query<{ id: number }>(
    `INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, 'active', now()) RETURNING id`,
    [user.rows[0]!.id, goc],
  );
  const hocBu = await pool.query<{ id: number }>(
    `INSERT INTO lop_hoc.hoc_bu (enrollment_id, buoi_goc_id, buoi_bu_id, xep_by) VALUES ($1, $2, $3, $4) RETURNING id`,
    [enrollment.rows[0]!.id, buoiGoc, buoiBu, user.rows[0]!.id],
  );
  return { userId: user.rows[0]!.id, hocBuId: hocBu.rows[0]!.id, email, cohortGocId: goc, buoiBuId: buoiBu };
}

function hocBuEvent(fixture: HocBuFixture, type: "hoc_bu.scheduled" | "hoc_bu.cancelled", eventId: string = randomUUID()): OutboxClaimedItem {
  return {
    id: 1,
    attempts: 0,
    correlation_id: null,
    event_id: eventId,
    event_type: type,
    aggregate_type: "hoc_bu",
    aggregate_id: String(fixture.hocBuId),
    payload_json: { hoc_bu_id: String(fixture.hocBuId), cohort_id: String(fixture.cohortGocId), user_id: String(fixture.userId) },
    schema_version: 1,
    occurred_at: new Date(),
    max_attempts: 5,
  };
}

async function hocBuCounts(fixture: HocBuFixture, loai: "scheduled" | "cancelled"): Promise<{ notifications: number; deliveryIds: number[] }> {
  const notifications = await pool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM he_thong.notifications WHERE user_id = $1 AND type = $2`,
    [fixture.userId, `hoc_bu_${loai}`],
  );
  const deliveries = await pool.query<{ id: number }>(
    `SELECT id FROM he_thong.notification_deliveries WHERE channel = 'email' AND dedupe_key = $1`,
    [`hoc_bu:${fixture.hocBuId}:${loai}`],
  );
  return { notifications: notifications.rows[0]!.n, deliveryIds: deliveries.rows.map((row) => row.id) };
}

async function cancelHocBu(fixture: HocBuFixture): Promise<void> {
  await pool.query(`UPDATE lop_hoc.hoc_bu SET trang_thai = 'da_huy', huy_by = $2, huy_at = now() WHERE id = $1`, [fixture.hocBuId, fixture.userId]);
}

test("hoc_bu.scheduled: fan-out đúng một email dù phát lại cùng event hay event khác; thư ghi đúng buổi, lớp, giờ, link và danh xưng", async () => {
  const fixture = await seedHocBu({ danhXung: "chi" });
  const event = hocBuEvent(fixture, "hoc_bu.scheduled");
  await fanOut(event);
  await fanOut(event);
  assert.equal((await hocBuCounts(fixture, "scheduled")).notifications, 1, "phát lại cùng event không tạo thêm notification");
  await fanOut(hocBuEvent(fixture, "hoc_bu.scheduled"));
  const counts = await hocBuCounts(fixture, "scheduled");
  assert.equal(counts.deliveryIds.length, 1, "event thứ hai của cùng lần xếp không được tạo thêm email");

  const sender = new CapturingSender();
  await runOneCycleWithBaseUrl(sender, counts.deliveryIds[0]!);
  assert.equal(sender.messages.length, 1);
  const message = sender.messages[0]!;
  assert.equal(message.to, fixture.email);
  assert.equal(message.subject, "Lịch học bù: Buổi 2 — Viết prompt hiệu quả");
  assert.match(message.text, /^Chào chị Hằng,/);
  assert.match(message.text, /học bù Viết prompt hiệu quả \(buổi 2 của lớp CB-K01\) cùng lớp CB-K02, vào \d{2}:\d{2} ngày \d{2}\/\d{2}\/\d{4}/);
  assert.match(message.text, new RegExp(`https://app\\.chungnhan-test\\.example/lop-cua-toi/${fixture.cohortGocId}/buoi/${fixture.buoiBuId}`));
  assert.match(message.text, /điểm danh như buổi thường/);
  assert.doesNotMatch(message.text, /\bbạn\b/i);
  assert.equal((await readDelivery(counts.deliveryIds[0]!)).status, "sent");
});

test("hoc_bu: chưa chọn danh xưng ⇒ anh/chị; đã huỷ thì thư xếp lịch không đi và không có fan-out mới", async () => {
  const fixture = await seedHocBu();
  await fanOut(hocBuEvent(fixture, "hoc_bu.scheduled"));
  const { deliveryIds } = await hocBuCounts(fixture, "scheduled");
  assert.equal(deliveryIds.length, 1);
  await cancelHocBu(fixture);

  const sender = new CapturingSender();
  await runOneCycleWithBaseUrl(sender, deliveryIds[0]!);
  assert.equal(sender.messages.length, 0, "lịch đã huỷ trước khi gửi: thư xếp lịch không được đi");
  assert.equal((await readDelivery(deliveryIds[0]!)).status, "dead_letter");

  const fixture2 = await seedHocBu();
  await cancelHocBu(fixture2);
  await fanOut(hocBuEvent(fixture2, "hoc_bu.scheduled"));
  assert.deepEqual(await hocBuCounts(fixture2, "scheduled"), { notifications: 0, deliveryIds: [] }, "event xếp lịch tới sau khi đã huỷ: không tạo gì");
});

test("hoc_bu.cancelled: đúng một email huỷ, chưa chọn danh xưng ⇒ anh/chị; lịch còn hiệu lực thì không gửi thư huỷ", async () => {
  const fixture = await seedHocBu();
  await fanOut(hocBuEvent(fixture, "hoc_bu.cancelled"));
  assert.deepEqual(await hocBuCounts(fixture, "cancelled"), { notifications: 0, deliveryIds: [] }, "lịch chưa huỷ: không có thư huỷ");

  await cancelHocBu(fixture);
  const event = hocBuEvent(fixture, "hoc_bu.cancelled");
  await fanOut(event);
  await fanOut(event);
  await fanOut(hocBuEvent(fixture, "hoc_bu.cancelled"));
  const counts = await hocBuCounts(fixture, "cancelled");
  assert.equal(counts.deliveryIds.length, 1, "phát lại hay event khác của cùng lần huỷ vẫn một email");

  const sender = new CapturingSender();
  await runOneCycleWithBaseUrl(sender, counts.deliveryIds[0]!);
  assert.equal(sender.messages.length, 1);
  const message = sender.messages[0]!;
  assert.equal(message.subject, "Huỷ lịch học bù buổi 2");
  assert.match(message.text, /^Chào anh\/chị Hằng,/);
  assert.match(message.text, /Lịch học bù Viết prompt hiệu quả vào \d{2}:\d{2} ngày \d{2}\/\d{2}\/\d{4} đã được huỷ\. Đội ngũ sẽ báo lịch mới khi có\./);
});

interface SessionReminderEmailFixture {
  deliveryId: number;
  /** Đường dẫn trang buổi học mà thư phải trỏ tới. */
  sessionPath: string;
}

/**
 * Hàng email `session_reminder` đã xếp sẵn. Học viên có ghi danh gốc `originStatus`, vắng một buổi đã qua; buổi bù ở lớp sau
 * cùng khoá, còn trong tương lai. `branch` chọn nhắc học bù (mang `hoc_bu_id`) hay nhắc buổi thường của chính lớp gốc.
 */
async function seedSessionReminderDelivery(originStatus: string, branch: "hoc_bu" | "buoi_thuong"): Promise<SessionReminderEmailFixture> {
  const suffix = randomUUID();
  const email = `${MARKER}.cn.sr.${suffix}@example.invalid`;
  const user = await pool.query<{ id: number }>(`INSERT INTO he_thong.nguoi_dung (email, ho_ten, danh_xung) VALUES ($1, 'Phạm Văn Nhắc', 'anh') RETURNING id`, [email]);
  const course = await pool.query<{ id: number }>(`INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Khoá nhắc') RETURNING id`, [`${MARKER}.cn.sr.${suffix}`]);
  const version = await pool.query<{ id: number }>(`INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'SR') RETURNING id`, [course.rows[0]!.id, suffix.slice(0, 8)]);
  const lessons: number[] = [];
  for (const [index, title] of ["Bài một", "Bài hai"].entries()) {
    lessons.push((await pool.query<{ id: number }>(`INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, $3) RETURNING id`, [version.rows[0]!.id, index + 1, title])).rows[0]!.id);
  }
  const cohort = async (code: string) =>
    (await pool.query<{ id: number }>(
      `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, status) VALUES ($1, $2, $3, $4, current_date, 'in_progress') RETURNING id`,
      [course.rows[0]!.id, version.rows[0]!.id, `SR-${code}-${suffix}`, `Lớp ${code}`],
    )).rows[0]!.id;
  const session = async (cohortId: number, lessonId: number, hours: number, status: string) =>
    (await pool.query<{ id: number; session_date: Date }>(
      `INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, status, calendar_event_uid)
       VALUES ($1, $2, now() + make_interval(hours => $3::int), 120, $4, $5) RETURNING id, session_date`,
      [cohortId, lessonId, hours, status, `${MARKER}.sr.${cohortId}.${lessonId}.${suffix}`],
    )).rows[0]!;
  const goc = await cohort("GOC");
  const sau = await cohort("SAU");
  const missed = await session(goc, lessons[0]!, -48, "completed");
  const originFuture = await session(goc, lessons[1]!, 1, "scheduled");
  const makeUp = await session(sau, lessons[0]!, 1, "scheduled");
  const enrollment = await pool.query<{ id: number }>(
    `INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, $3, now() - interval '30 days') RETURNING id`,
    [user.rows[0]!.id, goc, originStatus],
  );
  const hocBu = await pool.query<{ id: number }>(
    `INSERT INTO lop_hoc.hoc_bu (enrollment_id, buoi_goc_id, buoi_bu_id, xep_by) VALUES ($1, $2, $3, $4) RETURNING id`,
    [enrollment.rows[0]!.id, missed.id, makeUp.id, user.rows[0]!.id],
  );
  const target = branch === "hoc_bu" ? makeUp : originFuture;
  const data = {
    session_id: String(target.id),
    cohort_id: String(branch === "hoc_bu" ? sau : goc),
    session_date: target.session_date.toISOString(),
    duration_minutes: 120,
    lesson_title: branch === "hoc_bu" ? "Bài một" : "Bài hai",
    session_number: 1,
    total_sessions: 2,
    cohort_title: branch === "hoc_bu" ? "Lớp SAU" : "Lớp GOC",
    registered_email: email,
    ho_ten: "Phạm Văn Nhắc",
    danh_xung: "anh",
    zalo_group_invite_url: null,
    is_rescheduled: false,
    user_id: String(user.rows[0]!.id),
    enrollment_id: String(enrollment.rows[0]!.id),
    hoc_bu_id: branch === "hoc_bu" ? String(hocBu.rows[0]!.id) : null,
    cohort_goc_id: branch === "hoc_bu" ? String(goc) : null,
  };
  const notification = await pool.query<{ id: number }>(
    `INSERT INTO he_thong.notifications (user_id, target_type, source_event_id, type, title, body, data_json)
     VALUES ($1, 'user', $2, 'session_reminder', $3, 'body', $4) RETURNING id`,
    [user.rows[0]!.id, randomUUID(), MARKER, JSON.stringify(data)],
  );
  const delivery = await pool.query<{ id: number }>(
    `INSERT INTO he_thong.notification_deliveries (notification_id, channel, dedupe_key) VALUES ($1, 'email', $2) RETURNING id`,
    [notification.rows[0]!.id, `${MARKER}:${suffix}`],
  );
  return { deliveryId: delivery.rows[0]!.id, sessionPath: `/lop-cua-toi/${goc}/buoi/${target.id}` };
}

test("session_reminder học bù: ghi danh gốc completed ⇒ thư nhắc buổi học bù được gửi (một thư), delivery sent", async () => {
  const fixture = await seedSessionReminderDelivery("completed", "hoc_bu");
  const sender = new CapturingSender();
  await runOneCycleWithBaseUrl(sender, fixture.deliveryId);
  assert.equal(sender.messages.length, 1, "đúng một thư");
  assert.match(sender.messages[0]!.text, /Buổi học bù/);
  assert.equal((await readDelivery(fixture.deliveryId)).status, "sent");
});

test("session_reminder buổi thường: ghi danh completed ⇒ không gửi thư, delivery bị từ chối", async () => {
  const fixture = await seedSessionReminderDelivery("completed", "buoi_thuong");
  const sender = new CapturingSender();
  await runOneCycleWithBaseUrl(sender, fixture.deliveryId);
  assert.equal(sender.messages.length, 0, "không gửi thư nhắc buổi của lớp mà học viên đã học xong");
  assert.notEqual((await readDelivery(fixture.deliveryId)).status, "sent");
});

test("session_reminder học bù: ghi danh gốc suspended ⇒ không gửi thư", async () => {
  const fixture = await seedSessionReminderDelivery("suspended", "hoc_bu");
  const sender = new CapturingSender();
  await runOneCycleWithBaseUrl(sender, fixture.deliveryId);
  assert.equal(sender.messages.length, 0);
  assert.notEqual((await readDelivery(fixture.deliveryId)).status, "sent");
});

test("session_reminder: ghi danh active ⇒ cả nhắc buổi thường lẫn nhắc học bù đều gửi", async () => {
  const regular = await seedSessionReminderDelivery("active", "buoi_thuong");
  const makeUp = await seedSessionReminderDelivery("active", "hoc_bu");
  const sender = new CapturingSender();
  await runOneCycleWithBaseUrl(sender, regular.deliveryId);
  await runOneCycleWithBaseUrl(sender, makeUp.deliveryId);
  assert.equal(sender.messages.length, 2);
  assert.ok(sender.messages[0]!.text.includes(regular.sessionPath), "buổi thường: link nằm dưới lớp chứa buổi");
  assert.ok(sender.messages[1]!.text.includes(makeUp.sessionPath), "học bù: link nằm dưới lớp gốc");
  for (const message of sender.messages) assert.doesNotMatch(message.text, /\/\/[^/\s]+\/buoi\//, "không còn link ngắn /buoi/<mã>");
});

interface EnrollmentWithdrawnFixture {
  userId: number;
  enrollmentId: number;
  cohortId: number;
  cohortCode: string;
  deliveryId: number;
}

/** Học viên có ghi danh `withdrawn`, event `enrollment.withdrawn` đã fan-out ⇒ một delivery email đang chờ. */
async function seedEnrollmentWithdrawnDelivery(): Promise<EnrollmentWithdrawnFixture> {
  const suffix = randomUUID();
  const user = await pool.query<{ id: number }>(
    `INSERT INTO he_thong.nguoi_dung (email, ho_ten, danh_xung) VALUES ($1, 'Lê Thị Rút', 'chi') RETURNING id`,
    [`${MARKER}.cn.wd.${suffix}@example.invalid`],
  );
  const course = await pool.query<{ id: number }>(`INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Khoá rút') RETURNING id`, [`${MARKER}.cn.wd.${suffix}`]);
  const version = await pool.query<{ id: number }>(
    `INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'WD') RETURNING id`,
    [course.rows[0]!.id, suffix.slice(0, 8)],
  );
  const cohortCode = `WD-${suffix}`;
  const cohort = await pool.query<{ id: number }>(
    `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, status)
     VALUES ($1, $2, $3, 'WD-K01', current_date, 'in_progress') RETURNING id`,
    [course.rows[0]!.id, version.rows[0]!.id, cohortCode],
  );
  const enrollment = await pool.query<{ id: number }>(
    `INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, 'withdrawn', now()) RETURNING id`,
    [user.rows[0]!.id, cohort.rows[0]!.id],
  );
  await fanOut({
    id: 1,
    attempts: 0,
    correlation_id: null,
    event_id: randomUUID(),
    event_type: "enrollment.withdrawn",
    aggregate_type: "enrollment",
    aggregate_id: String(enrollment.rows[0]!.id),
    payload_json: { enrollment_id: String(enrollment.rows[0]!.id), cohort_id: String(cohort.rows[0]!.id), user_id: String(user.rows[0]!.id) },
    schema_version: 1,
    occurred_at: new Date(),
    max_attempts: 5,
  });
  const delivery = await pool.query<{ id: number }>(
    `SELECT d.id
       FROM he_thong.notification_deliveries d
       JOIN he_thong.notifications n ON n.id = d.notification_id
      WHERE n.user_id = $1 AND n.type = 'enrollment_withdrawn' AND d.channel = 'email'`,
    [user.rows[0]!.id],
  );
  assert.equal(delivery.rowCount, 1, "fan-out xếp đúng một email");
  return { userId: user.rows[0]!.id, enrollmentId: enrollment.rows[0]!.id, cohortId: cohort.rows[0]!.id, cohortCode, deliveryId: delivery.rows[0]!.id };
}

test("enrollment_withdrawn: ghi danh vẫn withdrawn ⇒ thư được gửi, delivery sent", async () => {
  const fixture = await seedEnrollmentWithdrawnDelivery();
  const sender = new CapturingSender();
  await runOneCycleWithBaseUrl(sender, fixture.deliveryId);
  assert.equal(sender.messages.length, 1, "đúng một thư");
  assert.match(sender.messages[0]!.text, new RegExp(fixture.cohortCode));
  assert.equal((await readDelivery(fixture.deliveryId)).status, "sent");
});

test("enrollment_withdrawn: ghi danh đã mở lại về active trước lúc gửi ⇒ từ chối, sender không được gọi, delivery dừng với rejected", async () => {
  const fixture = await seedEnrollmentWithdrawnDelivery();
  await pool.query(`UPDATE lop_hoc.enrollments SET status = 'active' WHERE id = $1`, [fixture.enrollmentId]);
  const sender = new CapturingSender();
  await runOneCycleWithBaseUrl(sender, fixture.deliveryId);
  assert.equal(sender.messages.length, 0);
  const row = await readDelivery(fixture.deliveryId);
  assert.equal(row.status, "dead_letter");
  assert.equal(row.error_message, "rejected");
});
