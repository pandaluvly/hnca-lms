// Test tích hợp THẬT cho poller `telegram_action` — cần Postgres sống đã áp
// đủ `db/migrations/001..011.sql`. Chạy qua `pnpm --filter @hnca/worker test:integration`.
//
// KHÔNG mock DB: ba constraint của migration 011
// (`chk_action_skip_reason_consistency`, `chk_action_lease_consistency`,
// `chk_action_enrollment_pair`) cộng partial index `idx_action_receipts_claim`
// CHÍNH LÀ lưới chặn vòng lặp R1 — mock DB thì chúng không tồn tại và test
// mất hết giá trị.
//
// Hai hàng đầu (R1 lớp 1, phạm vi lớp 2) assert bằng **ĐẾM SỐ LẦN GỌI**
// gateway, không bằng kết quả nghiệp vụ: "áp lớp 2 cho mọi action" là loại
// sai mà nghiệp vụ vẫn đúng — chỉ số lần gọi mới lộ ra.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import "dotenv/config";
import { Pool } from "pg";
import pino, { type Logger } from "pino";
import { LEASE_RECLAIM_JOBS } from "../../config/constants.js";
import { withTransaction } from "../../db/tx.js";
import { reclaimExpiredLeases } from "../reconciliation/lease-reclaim.repository.js";
import { createTelegramActionPollerConfig } from "./telegram-action.poller.js";
import * as repository from "./telegram-action.repository.js";
import type { TelegramActionCommand, TelegramActionExecutor } from "./telegram-action.executor.js";
import type { TelegramActionClaimedItem } from "./telegram-action.types.js";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const logger = pino({ level: "silent" });

const MARKER = `telegram_action_test.${randomUUID()}`;
// Không có handler nào trong OUTBOX_HANDLER_REGISTRY -> outbox poller (nếu ai
// đó chạy song song) không claim mất row seed.
const SEED_EVENT_TYPE = "escalation.created";

const TARGET_CHAT_ID = "-1001234567890"; // dạng chat_id supergroup thật: âm, 13 chữ số.
const OTHER_CHAT_ID = "-1009999999999";
const TELEGRAM_USER_ID = "77700001";

let userId: number;
let cohortId: number;
let enrollmentId: number;
let courseId: number;
let curriculumVersionId: number;

/** Gateway giả — ĐẾM từng loại lời gọi. Đây là instrument của hàng 1, 2, 6. */
class CountingExecutor implements TelegramActionExecutor {
  memberCalls: Array<{ chatId: string; telegramUserId: string }> = [];
  performCalls: TelegramActionCommand[] = [];
  memberStatus = true;

  async isStillMember(chatId: string, telegramUserId: string): Promise<boolean> {
    this.memberCalls.push({ chatId, telegramUserId });
    return this.memberStatus;
  }

  async perform(command: TelegramActionCommand): Promise<unknown> {
    this.performCalls.push(command);
    return { fake: true };
  }

  get totalCalls(): number {
    return this.memberCalls.length + this.performCalls.length;
  }
}

before(async () => {
  const { rows: userRows } = await pool.query<{ id: number }>(
    `INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Telegram Action Test') RETURNING id`,
    [`${MARKER}@test.local`],
  );
  userId = userRows[0]!.id;

  await pool.query(`INSERT INTO he_thong.telegram_accounts (user_id, telegram_user_id) VALUES ($1, $2)`, [
    userId,
    TELEGRAM_USER_ID,
  ]);

  const { rows: courseRows } = await pool.query<{ id: number }>(
    `INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Test Course') RETURNING id`,
    [`course.${MARKER}`],
  );
  courseId = courseRows[0]!.id;

  const { rows: versionRows } = await pool.query<{ id: number }>(
    `INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title, status)
     VALUES ($1, 'v1', 'Test Version', 'published') RETURNING id`,
    [courseId],
  );
  curriculumVersionId = versionRows[0]!.id;

  const { rows: cohortRows } = await pool.query<{ id: number }>(
    `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, telegram_group_id)
     VALUES ($1, $2, $3, 'Test Cohort', CURRENT_DATE, $4) RETURNING id`,
    [courseId, curriculumVersionId, `cohort.${MARKER}`, TARGET_CHAT_ID],
  );
  cohortId = cohortRows[0]!.id;

  const { rows: enrollmentRows } = await pool.query<{ id: number }>(
    `INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at)
     VALUES ($1, $2, 'active', now()) RETURNING id`,
    [userId, cohortId],
  );
  enrollmentId = enrollmentRows[0]!.id;
});

beforeEach(async () => {
  // Mỗi test tự dựng lại trạng thái "sạch" của cohort/enrollment — test trước
  // có thể đã đổi chúng để dựng counterexample.
  await pool.query(`UPDATE lop_hoc.cohorts SET telegram_group_id = $2 WHERE id = $1`, [cohortId, TARGET_CHAT_ID]);
  await pool.query(`UPDATE lop_hoc.enrollments SET status = 'active' WHERE id = $1`, [enrollmentId]);
  await pool.query(`DELETE FROM he_thong.telegram_action_receipts WHERE consumer_name = $1`, [MARKER]);
});

after(async () => {
  await pool.query(`DELETE FROM he_thong.telegram_action_receipts WHERE consumer_name = $1`, [MARKER]);
  await pool.query(`DELETE FROM lop_hoc.enrollments WHERE id = $1`, [enrollmentId]);
  await pool.query(`DELETE FROM lop_hoc.cohorts WHERE id = $1`, [cohortId]);
  await pool.query(`DELETE FROM lop_hoc.curriculum_versions WHERE id = $1`, [curriculumVersionId]);
  await pool.query(`DELETE FROM lop_hoc.courses WHERE id = $1`, [courseId]);
  await pool.query(`DELETE FROM he_thong.outbox_events WHERE correlation_id = $1`, [MARKER]);
  await pool.query(`DELETE FROM he_thong.telegram_accounts WHERE user_id = $1`, [userId]);
  await pool.query(`DELETE FROM he_thong.nguoi_dung WHERE id = $1`, [userId]);
  await pool.end();
});

// --- helpers ---------------------------------------------------------------

async function seedEvent(payload: unknown): Promise<string> {
  const eventId = randomUUID();
  await pool.query(
    `INSERT INTO he_thong.outbox_events (event_id, event_type, aggregate_type, aggregate_id, payload_json, correlation_id, status, published_at)
     VALUES ($1, $2, 'test_aggregate', 1, $3::jsonb, $4, 'published', now())`,
    [eventId, SEED_EVENT_TYPE, JSON.stringify(payload), MARKER],
  );
  return eventId;
}

interface SeedReceiptOptions {
  actionType: string;
  targetChatId?: string;
  withEnrollment?: boolean;
  expectedEnrollmentStatus?: string;
  payload?: unknown;
  attempts?: number;
}

async function seedReceipt(options: SeedReceiptOptions): Promise<number> {
  const eventId = await seedEvent(options.payload ?? { text: "xin chào" });
  const withEnrollment = options.withEnrollment ?? true;
  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO he_thong.telegram_action_receipts
       (action_key, consumer_name, event_id, action_type, target_chat_id, user_id,
        status, attempts, enrollment_id, expected_enrollment_status)
     VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7, $8, $9)
     RETURNING id`,
    [
      `${MARKER}:${eventId}:${options.actionType}`,
      MARKER,
      eventId,
      options.actionType,
      options.targetChatId ?? TARGET_CHAT_ID,
      userId,
      options.attempts ?? 0,
      withEnrollment ? enrollmentId : null,
      withEnrollment ? (options.expectedEnrollmentStatus ?? "active") : null,
    ],
  );
  return rows[0]!.id;
}

async function fetchReceipt(id: number) {
  const { rows } = await pool.query<{
    status: string;
    skip_reason: string | null;
    lease_token: string | null;
    lease_expires_at: Date | null;
    attempts: number;
    completed_at: Date | null;
    external_result: unknown;
  }>(
    `SELECT status, skip_reason, lease_token, lease_expires_at, attempts, completed_at, external_result
       FROM he_thong.telegram_action_receipts WHERE id = $1`,
    [id],
  );
  return rows[0]!;
}

/**
 * Chạy đúng một vòng của engine cho các receipt của test này: claim (TX1) ->
 * performExternalEffect (ngoài transaction) -> recordEffectResult (TX-B).
 * Không dựng `new Poller()` để khỏi phải đua với vòng lặp nền và
 * `pollIntervalMs`; đây vẫn là ĐÚNG config production, đúng thứ tự engine gọi.
 */
async function runOneCycle(executor: CountingExecutor): Promise<TelegramActionClaimedItem[]> {
  const config = createTelegramActionPollerConfig({
    pool,
    executor,
    logger,
    setPollerHealthy: () => {},
  });
  const leaseToken = randomUUID();
  const claimed = await withTransaction(pool, (client) =>
    config.claim(client, config.batchSize, leaseToken, config.leaseTtlSec),
  );

  // `claim()` là SQL production, KHÔNG lọc theo test marker (đúng hành vi
  // thật). DB `hnca_test` dùng chung nên batch có thể dính receipt của người
  // khác — nhả lease ngay và không xử lý, để không vừa làm bẩn dữ liệu của họ
  // vừa làm hỏng phép đếm số lần gọi gateway ở đây.
  const foreign = claimed.filter((item) => item.consumer_name !== MARKER);
  if (foreign.length > 0) {
    const client = await pool.connect();
    try {
      for (const item of foreign) {
        await repository.releaseLease(item, client, leaseToken);
      }
    } finally {
      client.release();
    }
  }
  const batch = claimed.filter((item) => item.consumer_name === MARKER);

  for (const item of batch) {
    let result: { ok: true } | { ok: false; outcome: ReturnType<typeof buildOutcome> };
    try {
      await config.performExternalEffect(item, { leaseToken });
      result = { ok: true };
    } catch (err) {
      result = { ok: false, outcome: buildOutcome(item, err) };
    }
    await withTransaction(pool, (tx) => config.recordEffectResult(item, tx, leaseToken, result));
  }
  return batch;
}

function buildOutcome(item: TelegramActionClaimedItem, err: unknown) {
  const nextAttempts = item.attempts + 1;
  const deadLetter = nextAttempts >= item.max_attempts;
  return {
    attempts: nextAttempts,
    nextAttemptAt: deadLetter ? null : new Date(Date.now() + 60_000),
    deadLetter,
    metadata: deadLetter
      ? {
          failed_at: new Date().toISOString(),
          attempts: nextAttempts,
          last_error_class: "terminal",
          last_error_message: String(err),
          consumer_name: "telegram_action",
          correlation_id: item.correlation_id,
        }
      : null,
  };
}

// --- Acceptance ------------------------------------------------------------

// Hàng 1 — R1 lớp 1: enrollment lệch ⇒ `skipped`, gateway 0 LẦN GỌI.
// Counterexample: chỉ cài lớp 2 ⇒ học viên join lại hợp lệ vẫn là member ⇒
// vẫn bị kick ⇒ `performCalls.length === 1` ⇒ đỏ.
test("R1 lớp 1: enrollment lệch kỳ vọng -> skipped, KHÔNG gọi gateway lần nào", async () => {
  const id = await seedReceipt({ actionType: "kick_member", expectedEnrollmentStatus: "withdrawn" });
  // Học viên đã đóng tiền lại: DB nói `active`, receipt kỳ vọng `withdrawn`.
  const executor = new CountingExecutor();
  executor.memberStatus = true; // lớp 2 sẽ nói "cứ đá đi" — chỉ lớp 1 chặn được.

  await runOneCycle(executor);

  // Đếm TRƯỚC, chấm trạng thái sau: thiệt hại thật là "đã gọi Telegram", không
  // phải "cột status sai" — assertion đầu tiên phải là cái đo thiệt hại đó.
  const row = await fetchReceipt(id);
  assert.equal(executor.totalCalls, 0, "gateway PHẢI 0 lần gọi — kể cả getChatMember");
  assert.equal(row.status, "skipped");
  assert.equal(row.skip_reason, "enrollment_status_changed");
});

// Hàng 2 — R1 lớp 2 CHỈ cho action phá huỷ.
// Counterexample: áp lớp 2 cho mọi action ⇒ `send_group` gọi thừa 1 lần
// `getChatMember` ⇒ `memberCalls.length === 1` ⇒ đỏ.
test("R1 lớp 2 CHỈ cho action phá huỷ: send_group 0 lần getChatMember, kick_member 1 lần", async () => {
  const sendId = await seedReceipt({ actionType: "send_group" });
  const sendExecutor = new CountingExecutor();
  await runOneCycle(sendExecutor);

  assert.equal(sendExecutor.memberCalls.length, 0, "send_group KHÔNG được tiêu 1 lời gọi getChatMember");
  assert.equal(sendExecutor.performCalls.length, 1);
  assert.equal((await fetchReceipt(sendId)).status, "completed");

  await pool.query(`DELETE FROM he_thong.telegram_action_receipts WHERE consumer_name = $1`, [MARKER]);

  const kickId = await seedReceipt({ actionType: "kick_member" });
  const kickExecutor = new CountingExecutor();
  await runOneCycle(kickExecutor);

  assert.equal(kickExecutor.memberCalls.length, 1, "kick_member PHẢI kiểm membership đúng 1 lần");
  assert.equal(kickExecutor.performCalls.length, 1);
  assert.equal((await fetchReceipt(kickId)).status, "completed");
});

// Hàng 3 — R2: `target_chat_id` lệch mapping hiện tại ⇒ `skipped`.
// Counterexample: bỏ re-verify ⇒ gửi vào NHÓM CŨ, receipt `completed` ⇒ đỏ.
test("R2: cohort đã đổi telegram_group_id -> skipped, KHÔNG gửi vào nhóm cũ", async () => {
  const id = await seedReceipt({ actionType: "send_group", targetChatId: TARGET_CHAT_ID });
  // Cohort chuyển sang nhóm mới SAU khi receipt đã ghi.
  await pool.query(`UPDATE lop_hoc.cohorts SET telegram_group_id = $2 WHERE id = $1`, [cohortId, OTHER_CHAT_ID]);

  const executor = new CountingExecutor();
  await runOneCycle(executor);

  const row = await fetchReceipt(id);
  assert.equal(row.status, "skipped");
  assert.equal(row.skip_reason, "chat_mapping_changed");
  assert.equal(executor.performCalls.length, 0, "KHÔNG được gửi vào nhóm cũ");
});

// Hàng 4 — `skipped` bắt buộc có `skip_reason` VÀ nhả lease.
// Counterexample: giữ lease khi settle `skipped` ⇒ `chk_action_lease_consistency`
// ném ⇒ đỏ. Constraint là của DB, không phải của code này.
test("skipped: có skip_reason và ĐÃ nhả lease (chk_action_lease_consistency)", async () => {
  const id = await seedReceipt({ actionType: "send_group", expectedEnrollmentStatus: "withdrawn" });
  await runOneCycle(new CountingExecutor());

  const row = await fetchReceipt(id);
  assert.equal(row.status, "skipped");
  assert.notEqual(row.skip_reason, null, "chk_action_skip_reason_consistency: skipped BUỘC có lý do");
  assert.equal(row.lease_token, null, "chk_action_lease_consistency: skipped BUỘC nhả lease");
  assert.equal(row.lease_expires_at, null);
});

// Hàng 5 — `skipped` KHÔNG BAO GIỜ bị claim lại.
// Counterexample: dùng `failed` thay `skipped` ⇒ `failed` nằm trong partial
// index/mệnh đề claim ⇒ vòng sau claim nhận lại ⇒ đỏ.
test("skipped không bao giờ bị claim lại (idx_action_receipts_claim)", async () => {
  const id = await seedReceipt({ actionType: "send_group", expectedEnrollmentStatus: "withdrawn" });
  await runOneCycle(new CountingExecutor());

  const secondExecutor = new CountingExecutor();
  const secondBatch = await runOneCycle(secondExecutor);

  // Assertion ĐẦU TIÊN là cái đo đúng thiệt hại: bị claim LẠI. Dùng `failed`
  // thay `skipped` sẽ đỏ ngay ở đây (`failed` nằm trong mệnh đề claim).
  assert.equal(
    secondBatch.some((item) => item.id === id),
    false,
    "receipt đã settle CỐ Ý bỏ qua KHÔNG được xuất hiện trong batch claim lần sau",
  );
  assert.equal(secondExecutor.totalCalls, 0);
  assert.equal((await fetchReceipt(id)).status, "skipped");
});

// Hàng 6 — thứ tự kiểm không đảo.
// Counterexample: đảo lớp 2 lên trước lớp 1 ⇒ trong ca enrollment ĐÃ LỆCH,
// gateway vẫn bị gọi `getChatMember` một lần ⇒ `memberCalls.length === 1` ⇒ đỏ.
test("thứ tự kiểm: enrollment lệch -> lớp 2 KHÔNG BAO GIỜ chạy (getChatMember 0 lần)", async () => {
  const id = await seedReceipt({ actionType: "kick_member", expectedEnrollmentStatus: "suspended" });
  const executor = new CountingExecutor();
  executor.memberStatus = false; // nếu lớp 2 chạy trước, nó sẽ ghi skip_reason KHÁC.

  await runOneCycle(executor);

  const row = await fetchReceipt(id);
  assert.equal(executor.memberCalls.length, 0, "lớp 2 chạy trước lớp 1 = đã tiêu 1 lời gọi cho receipt không được chạm");
  assert.equal(
    row.skip_reason,
    "enrollment_status_changed",
    "lý do skip PHẢI là của lớp 1 — `not_a_member` nghĩa là thứ tự đã bị đảo",
  );
});

// --- Bổ sung: đường thành công và đường bỏ qua lớp 1 --------------------

test("receipt KHÔNG gắn enrollment (3.2/3.4) vẫn chạy được — bỏ qua lớp 1 và R2", async () => {
  const id = await seedReceipt({ actionType: "send_group", withEnrollment: false });
  const executor = new CountingExecutor();
  await runOneCycle(executor);

  const row = await fetchReceipt(id);
  assert.equal(row.status, "completed");
  assert.notEqual(row.completed_at, null, "chk_action_completed_consistency");
  assert.deepEqual(row.external_result, { fake: true });
  assert.equal(executor.performCalls.length, 1);
});

test("R1 lớp 2: không còn là member -> skipped với lý do not_a_member, KHÔNG kick", async () => {
  const id = await seedReceipt({ actionType: "kick_member" });
  const executor = new CountingExecutor();
  executor.memberStatus = false;

  await runOneCycle(executor);

  const row = await fetchReceipt(id);
  assert.equal(row.status, "skipped");
  assert.equal(row.skip_reason, "not_a_member");
  assert.equal(executor.performCalls.length, 0);
});

test("gateway ném -> settle 'failed' (KHÔNG phải skipped), lease nhả, attempts +1", async () => {
  const id = await seedReceipt({ actionType: "send_group" });
  const executor = new CountingExecutor();
  executor.perform = async () => {
    throw new Error("telegram tạm thời hỏng");
  };

  await runOneCycle(executor);

  const row = await fetchReceipt(id);
  assert.equal(row.status, "failed", "`failed` mới được retry; `skipped` thì không — không được lẫn hai thứ");
  assert.equal(row.skip_reason, null, "chk_action_skip_reason_consistency: khác `skipped` thì skip_reason BUỘC NULL");
  assert.equal(row.lease_token, null);
  assert.equal(row.attempts, 1);
});

// --- I-1: lease fencing — hai instance cùng settle một receipt --------------
//
// Ca thật: instance A claim (token A) rồi treo/GC lâu hơn `leaseTtlSec`; cron
// 9004 reclaim đưa receipt về `pending` + `lease_token = NULL`; instance B claim
// lại (token B) và LÀM THẬT. Instance A tỉnh dậy và settle bằng token A — nó
// PHẢI khớp 0 dòng, không được ghi đè kết quả của B.
//
// Counterexample: gỡ `AND lease_token = $2` khỏi settle ⇒ A ghi đè trạng thái
// của B ⇒ `rowCount === 1` và cột status đổi ⇒ đỏ.

/** Đưa receipt về đúng tình trạng "A giữ lease đã hết hạn, cron reclaim, B claim lại". */
async function claimOwn(leaseToken: string, leaseTtlSec: number): Promise<TelegramActionClaimedItem[]> {
  const claimed = await withTransaction(pool, (client) => repository.claim(client, 50, leaseToken, leaseTtlSec));
  // Cùng lý do như `runOneCycle`: DB dùng chung, không được giữ receipt người khác.
  const foreign = claimed.filter((item) => item.consumer_name !== MARKER);
  if (foreign.length > 0) {
    const client = await pool.connect();
    try {
      for (const item of foreign) await repository.releaseLease(item, client, leaseToken);
    } finally {
      client.release();
    }
  }
  return claimed.filter((item) => item.consumer_name === MARKER);
}

async function claimExpireReclaimAndReclaim(id: number) {
  const tokenA = randomUUID();
  // `leaseTtlSec = -1` ⇒ `lease_expires_at` đã ở quá khứ ngay lúc claim: đúng
  // thứ cron 9004 đi tìm, không phải sleep chờ.
  const itemA = (await claimOwn(tokenA, -1)).find((row) => row.id === id)!;
  assert.ok(itemA, "instance A phải claim được receipt");

  const config = LEASE_RECLAIM_JOBS.find((job) => job.name === "action_lease_reclaim")!;
  await withTransaction(pool, (client) => reclaimExpiredLeases(client, config));
  assert.equal((await fetchReceipt(id)).lease_token, null, "cron 9004 PHẢI đã nhả lease của A");

  const tokenB = randomUUID();
  const itemB = (await claimOwn(tokenB, 120)).find((row) => row.id === id)!;
  assert.ok(itemB, "instance B phải claim lại được receipt sau reclaim");

  return { itemA, tokenA, itemB, tokenB };
}

test("lease fencing: settle bằng token CŨ khớp 0 dòng, KHÔNG ghi đè instance mới", async () => {
  const id = await seedReceipt({ actionType: "send_group" });
  const { itemA, tokenA, itemB, tokenB } = await claimExpireReclaimAndReclaim(id);

  const client = await pool.connect();
  try {
    // Cả BA lệnh settle đều phải tự fence — chỉ một cái quên là đủ để mất kết quả.
    assert.equal(
      await repository.settleCompleted(itemA, client, tokenA, { ghost: true }),
      0,
      "settleCompleted bằng token cũ PHẢI khớp 0 dòng",
    );
    assert.equal(
      await repository.settleSkipped(itemA, client, tokenA, "not_a_member"),
      0,
      "settleSkipped bằng token cũ PHẢI khớp 0 dòng",
    );
    assert.equal(
      await repository.settleFailure(itemA, client, tokenA, {
        attempts: 99,
        nextAttemptAt: new Date(Date.now() + 3_600_000),
        deadLetter: true,
        metadata: null,
      }),
      0,
      "settleFailure bằng token cũ PHẢI khớp 0 dòng",
    );

    // `releaseLease` cũng fence: A shutdown không được cướp lease đang chạy của B.
    await repository.releaseLease(itemA, client, tokenA);
  } finally {
    client.release();
  }

  // Thiệt hại thật là "trạng thái của B bị đè", nên nó được chấm ngay sau.
  const row = await fetchReceipt(id);
  assert.equal(row.status, "processing", "receipt vẫn phải đang thuộc về instance B");
  assert.equal(row.lease_token, tokenB, "lease vẫn phải là token B");
  assert.equal(row.attempts, 0, "settleFailure của A không được đụng attempts");
  assert.equal(row.completed_at, null);
  assert.equal(row.skip_reason, null);
  assert.equal(row.external_result, null);

  // B settle bằng token của chính nó thì phải khớp đúng 1 dòng — fence chặn
  // đúng người, không phải chặn tất cả.
  const clientB = await pool.connect();
  try {
    assert.equal(await repository.settleCompleted(itemB, clientB, tokenB, { ok: true }), 1);
  } finally {
    clientB.release();
  }
  assert.equal((await fetchReceipt(id)).status, "completed");
});

test("lease fencing: recordEffectResult mất fence -> WARN, không throw, không ghi đè", async () => {
  const id = await seedReceipt({ actionType: "send_group" });
  const { itemA, tokenA, tokenB } = await claimExpireReclaimAndReclaim(id);

  // Nhánh `warnIfFenceLost` là thứ duy nhất báo cho người vận hành biết "effect
  // ĐÃ xảy ra thật nhưng không ghi được kết quả" — không có test thì nó chưa
  // bao giờ chạy một lần nào.
  const warns: string[] = [];
  const capturingLogger = {
    warn: (msg: unknown) => warns.push(String(msg)),
    info: () => {},
    error: () => {},
  } as unknown as Logger;

  const config = createTelegramActionPollerConfig({
    pool,
    executor: new CountingExecutor(),
    logger: capturingLogger,
    setPollerHealthy: () => {},
  });

  // Không throw: hợp đồng `recordEffectResult` cấm throw ở đây (không có gì để rollback).
  await withTransaction(pool, (tx) => config.recordEffectResult(itemA, tx, tokenA, { ok: true }));

  assert.deepEqual(warns, ["telegram_action settle-completed mất fence"], "PHẢI log đúng cảnh báo mất fence");
  const row = await fetchReceipt(id);
  assert.equal(row.status, "processing", "receipt của instance B không được đổi trạng thái");
  assert.equal(row.lease_token, tokenB);
});

// --- I-6: R2 so sánh CHUỖI, không được đi qua Number() ----------------------
//
// Counterexample: đổi R2 thành `Number(a) !== Number(b)`. Hai chat_id dưới đây
// chỉ khác nhau ở chữ số cuối và đều LỚN HƠN 2^53 ⇒ `Number()` làm chúng bằng
// nhau ⇒ R2 tưởng mapping còn khớp ⇒ GỬI VÀO NHÓM CŨ.
const BIG_CHAT_ID_A = "-1001234567890123456";
const BIG_CHAT_ID_B = "-1001234567890123457";

test("R2: chat_id vượt 2^53 — khác 1 chữ số cuối vẫn PHẢI skipped (không Number() hoá)", async () => {
  assert.equal(Number(BIG_CHAT_ID_A), Number(BIG_CHAT_ID_B), "tiền đề của test: qua Number() thì hai id BẰNG nhau");
  assert.notEqual(BIG_CHAT_ID_A, BIG_CHAT_ID_B);

  await pool.query(`UPDATE lop_hoc.cohorts SET telegram_group_id = $2 WHERE id = $1`, [cohortId, BIG_CHAT_ID_A]);
  const id = await seedReceipt({ actionType: "send_group", targetChatId: BIG_CHAT_ID_B });

  const executor = new CountingExecutor();
  await runOneCycle(executor);

  const row = await fetchReceipt(id);
  assert.equal(executor.performCalls.length, 0, "so sánh qua Number() sẽ gửi vào NHÓM CŨ — đây là thiệt hại thật");
  assert.equal(row.status, "skipped");
  assert.equal(row.skip_reason, "chat_mapping_changed");
});

test("R2: chat_id vượt 2^53 khớp CHÍNH XÁC -> vẫn chạy bình thường", async () => {
  // Mặt còn lại của cùng một lưới: so chuỗi không được chặt tay tới mức chặn
  // luôn ca hợp lệ.
  await pool.query(`UPDATE lop_hoc.cohorts SET telegram_group_id = $2 WHERE id = $1`, [cohortId, BIG_CHAT_ID_A]);
  const id = await seedReceipt({ actionType: "send_group", targetChatId: BIG_CHAT_ID_A });

  const executor = new CountingExecutor();
  await runOneCycle(executor);

  assert.equal(executor.performCalls.length, 1);
  assert.equal(executor.performCalls[0]!.chat_id, BIG_CHAT_ID_A, "chat_id truyền cho gateway giữ nguyên dạng chuỗi");
  assert.equal((await fetchReceipt(id)).status, "completed");
});

test("claim: fence + lease được gắn đúng, releaseLease trả về pending", async () => {
  const id = await seedReceipt({ actionType: "send_group" });
  const leaseToken = randomUUID();
  const batch = await withTransaction(pool, (client) => repository.claim(client, 20, leaseToken, 120));
  const item = batch.find((row) => row.id === id)!;
  assert.ok(item, "receipt vừa seed phải được claim");
  assert.equal(item.target_chat_id, TARGET_CHAT_ID, "BIGINT giữ nguyên dạng chuỗi, không đi qua Number()");
  assert.equal((await fetchReceipt(id)).status, "processing");

  const client = await pool.connect();
  try {
    await repository.releaseLease(item, client, leaseToken);
  } finally {
    client.release();
  }
  const row = await fetchReceipt(id);
  assert.equal(row.status, "pending");
  assert.equal(row.lease_token, null);
});
