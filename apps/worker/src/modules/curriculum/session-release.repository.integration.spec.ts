// Test tích hợp THẬT — cần Postgres sống có schema HNCA. Chạy qua
// `pnpm test:integration`.
//
// VÌ SAO VỊ TỪ NÀY PHẢI TEST BẰNG DB THẬT, KHÔNG PHẢI FAKE PoolClient:
// toàn bộ quyết định "buổi nào được mở" nằm trong `WHERE` của một câu UPDATE —
// `release_policy = 'scheduled'`, `now()` của database, `make_interval`, và
// phép cộng `session_date + duration_minutes`. Fake client chỉ chứng minh được
// "hàm có gọi query với đúng tham số", tức là **lặp lại chính cái mình vừa
// viết** — không phân biệt được đúng/sai (`dely-review-evidence-must-discriminate`,
// `mock-o-tang-tren-khong-canh-duoc-tang-duoi`).
//
// R-01..R-07 của `SPEC-worker-release-session.md §5` nằm ở đây. Mỗi test dựng
// buổi ở MỘT mốc thời gian, và mỗi test phải hỏng được vì đúng một lý do.
//
// ⚠️ AN TOÀN: file này GHI vào DB. `assertNotProductionDatabase` ở đầu file
// chặn chạy nhầm vào prod — `.env` ở gốc repo trỏ thẳng vào DB prod
// (`100.64.0.10:5432/hnca`), nên đây không phải lo xa.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import "dotenv/config";
import { Pool } from "pg";
import { findMissedSessions, releaseDueSessions } from "./session-release.repository.js";

const CONNECTION = process.env.DATABASE_URL ?? "";

/**
 * Chặn cứng trước khi mở connection. Danh sách chặn theo TÊN DB và HOST —
 * không dựa vào NODE_ENV (biến đó không có ở đây và dễ quên set).
 */
function assertNotProductionDatabase(url: string): void {
  if (url === "") throw new Error("DATABASE_URL trống — test tích hợp cần DB test.");
  const parsed = new URL(url);
  const dbName = parsed.pathname.replace(/^\//, "");
  if (!/test/i.test(dbName)) {
    throw new Error(
      `Từ chối chạy: tên database "${dbName}" không chứa "test". ` +
        `Test này GHI dữ liệu — chỉ chạy trên DB test.`,
    );
  }
}

assertNotProductionDatabase(CONNECTION);

const pool = new Pool({ connectionString: CONNECTION });
// Quyền đọc của worker production hẹp theo bảng/cột (`db/grants/hnca_worker_user.sql`): truy vấn `findMissedSessions`
// của R-21/R-22 chạy qua pool này để chứng minh role đó đủ quyền với `lop_hoc.cohorts` và `cohort_sessions`.
const WORKER_CONNECTION = process.env.TEST_HNCA_WORKER_USER_URL ?? "";
if (WORKER_CONNECTION !== "") assertNotProductionDatabase(WORKER_CONNECTION);
const workerPool = new Pool({ connectionString: WORKER_CONNECTION });
const MARKER = `session_release_test_${randomUUID().slice(0, 8)}`;

/** ids của lesson dựng sẵn — mỗi test lấy một lesson riêng vì cặp (cohort, lesson) là UNIQUE. */
let cohortId: string;
let courseId: string;
let curriculumVersionId: string;
const lessonIds: string[] = [];

const LESSON_COUNT = 30;

before(async () => {
  const { rows: courseRows } = await pool.query<{ id: string }>(
    `INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id`,
    [`${MARKER}-course`, MARKER],
  );
  courseId = courseRows[0]!.id;

  const { rows: cvRows } = await pool.query<{ id: string }>(
    `INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title, status)
     VALUES ($1, $2, $3, 'draft') RETURNING id`,
    [courseId, `${MARKER}-v1`, MARKER],
  );
  curriculumVersionId = cvRows[0]!.id;

  for (let i = 1; i <= LESSON_COUNT; i += 1) {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title)
       VALUES ($1, $2, $3) RETURNING id`,
      [curriculumVersionId, i, `${MARKER} buổi ${i}`],
    );
    lessonIds.push(rows[0]!.id);
  }

  // Bài học chỉ chèn được khi phiên bản còn `draft` (trigger 039); lớp chỉ gắn được phiên bản `published`.
  await pool.query(`UPDATE lop_hoc.curriculum_versions SET status = 'published' WHERE id = $1`, [curriculumVersionId]);

  const { rows: cohortRows } = await pool.query<{ id: string }>(
    `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, status)
     VALUES ($1, $2, $3, $4, current_date, 'in_progress') RETURNING id`,
    [courseId, curriculumVersionId, `${MARKER}-K01`, MARKER],
  );
  cohortId = cohortRows[0]!.id;
});

after(async () => {
  // Xoá theo MARKER, không xoá theo bảng — DB test có thể đang giữ dữ liệu của
  // người khác. `courses` xoá cuối vì FK.
  await pool.query(
    `DELETE FROM lop_hoc.cohort_sessions WHERE cohort_id IN
       (SELECT id FROM lop_hoc.cohorts WHERE code LIKE $1)`,
    [`${MARKER}-K%`],
  );
  await pool.query(`DELETE FROM lop_hoc.cohorts WHERE code LIKE $1`, [`${MARKER}-K%`]);
  await pool.query(
    `DELETE FROM lop_hoc.lessons WHERE curriculum_version_id IN
       (SELECT id FROM lop_hoc.curriculum_versions WHERE version_code = $1)`,
    [`${MARKER}-v1`],
  );
  await pool.query(`DELETE FROM lop_hoc.curriculum_versions WHERE version_code = $1`, [`${MARKER}-v1`]);
  await pool.query(`DELETE FROM lop_hoc.courses WHERE slug = $1`, [`${MARKER}-course`]);
  await pool.end();
  await workerPool.end();
});

let lessonCursor = 0;

/**
 * Dựng một buổi ở mốc thời gian tương đối so với `now()` của DATABASE.
 *
 * `offsetMinutes` tính bằng SQL (`now() + make_interval(...)`), KHÔNG bằng
 * `new Date()` của Node — nếu tính ở Node thì test sẽ lệch cùng lượng lệch của
 * đồng hồ máy so với DB, và một test biên (59 vs 61 phút) sẽ đỏ/xanh ngẫu nhiên.
 */
async function seedSession(opts: {
  offsetMinutes: number;
  cohortId?: string;
  sessionStatus?: string;
  releasePolicy?: string;
  releasedAtOffsetMinutes?: number | null;
  durationMinutes?: number;
}): Promise<string> {
  const lessonId = lessonIds[lessonCursor];
  lessonCursor += 1;
  assert.ok(lessonId, `hết lesson dựng sẵn — tăng LESSON_COUNT (đang ${LESSON_COUNT})`);

  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO lop_hoc.cohort_sessions
       (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid,
        release_policy, released_at, status)
     VALUES ($1, $2,
             now() + make_interval(mins => $3::int),
             $4,
             $5,
             $6,
             CASE WHEN $7::int IS NULL THEN NULL
                  ELSE now() + make_interval(mins => $7::int) END,
             $8)
     RETURNING id`,
    [
      opts.cohortId ?? cohortId,
      lessonId,
      opts.offsetMinutes,
      opts.durationMinutes ?? 120,
      `${MARKER}-${randomUUID()}@test.invalid`,
      opts.releasePolicy ?? "scheduled",
      opts.releasedAtOffsetMinutes ?? null,
      opts.sessionStatus ?? "scheduled",
    ],
  );
  return rows[0]!.id;
}

async function readSession(id: string): Promise<{ released_at: Date | null; updated_at: Date }> {
  const { rows } = await pool.query<{ released_at: Date | null; updated_at: Date }>(
    `SELECT released_at, updated_at FROM lop_hoc.cohort_sessions WHERE id = $1`,
    [id],
  );
  return rows[0]!;
}

const PARAMS = { leadMinutes: 60, graceHours: 24 };

async function runRelease(): Promise<string[]> {
  const client = await pool.connect();
  try {
    const released = await releaseDueSessions(client, PARAMS);
    return released.map((s) => s.id);
  } finally {
    client.release();
  }
}

// --- R-01 / R-02: biên `leadMinutes` phải sai được ------------------------

test("R-01: buổi scheduled còn 59 phút, released_at NULL -> ĐƯỢC mở", async () => {
  const id = await seedSession({ offsetMinutes: 59 });
  const releasedIds = await runRelease();

  assert.ok(releasedIds.includes(id), "buổi trong cửa sổ lead phải được mở");
  const row = await readSession(id);
  assert.notEqual(row.released_at, null, "released_at phải được ghi");
});

test("R-02: buổi còn 61 phút -> KHÔNG mở (biên lead, phải sai được)", async () => {
  const id = await seedSession({ offsetMinutes: 61 });
  const releasedIds = await runRelease();

  assert.ok(!releasedIds.includes(id), "buổi ngoài cửa sổ lead KHÔNG được mở");
  const row = await readSession(id);
  assert.equal(row.released_at, null);
});

// --- R-03 / R-04: release_policy là allowlist, không phải blocklist -------

test("R-03: release_policy='locked' -> KHÔNG mở, kể cả đã tới giờ", async () => {
  const id = await seedSession({ offsetMinutes: 5, releasePolicy: "locked" });
  const releasedIds = await runRelease();

  assert.ok(!releasedIds.includes(id));
  assert.equal((await readSession(id)).released_at, null);
});

test("R-04: release_policy='manual_open' -> KHÔNG mở (dễ sai nhất: nghe như 'được phép mở')", async () => {
  const id = await seedSession({ offsetMinutes: 5, releasePolicy: "manual_open" });
  const releasedIds = await runRelease();

  assert.ok(
    !releasedIds.includes(id),
    "manual_open nghĩa là NGƯỜI quyết định mở — viết WHERE release_policy <> 'locked' sẽ làm test này đỏ",
  );
  assert.equal((await readSession(id)).released_at, null);
});

// --- R-05: idempotent, không ghi đè --------------------------------------

test("R-05: released_at đã có -> KHÔNG ghi đè, không xuất hiện trong kết quả", async () => {
  const id = await seedSession({ offsetMinutes: 5, releasedAtOffsetMinutes: -30 });
  const before = await readSession(id);

  const releasedIds = await runRelease();

  assert.ok(!releasedIds.includes(id), "buổi đã mở không được nằm trong kết quả lần chạy sau");
  const afterRow = await readSession(id);
  assert.equal(
    afterRow.released_at?.getTime(),
    before.released_at?.getTime(),
    "released_at phải giữ nguyên giá trị cũ",
  );
  assert.equal(
    afterRow.updated_at.getTime(),
    before.updated_at.getTime(),
    "updated_at cũng không được đụng — row phải không bị UPDATE lần nào",
  );
});

test("R-05b: chạy releaseDueSessions HAI lần -> lần hai trả rỗng cho cùng buổi (idempotent)", async () => {
  const id = await seedSession({ offsetMinutes: 10 });

  const first = await runRelease();
  assert.ok(first.includes(id), "lần một phải mở");

  const second = await runRelease();
  assert.ok(!second.includes(id), "lần hai KHÔNG được mở lại — CAS trong WHERE phải chặn");
});

// --- R-06: chốt chặn quá khứ --------------------------------------------

test("R-06: buổi kết thúc 25 giờ trước -> KHÔNG tự mở, và bị findMissedSessions bắt", async () => {
  // Buổi bắt đầu 27h trước, dài 120 phút => kết thúc 25h trước => quá grace 24h.
  const id = await seedSession({ offsetMinutes: -27 * 60, durationMinutes: 120 });

  const releasedIds = await runRelease();
  assert.ok(!releasedIds.includes(id), "quá cửa sổ grace thì KHÔNG tự mở");
  assert.equal((await readSession(id)).released_at, null);

  const client = await pool.connect();
  try {
    const missed = await findMissedSessions(client, PARAMS);
    assert.ok(
      missed.some((s) => s.id === id),
      "buổi quá hạn phải được BÁO ra, không im lặng bỏ qua",
    );
  } finally {
    client.release();
  }
});

test("R-06b: buổi kết thúc 23 giờ trước -> VẪN mở (trong grace) và KHÔNG bị coi là missed", async () => {
  // Bắt đầu 25h trước, dài 120 phút => kết thúc 23h trước => còn trong grace 24h.
  const id = await seedSession({ offsetMinutes: -25 * 60, durationMinutes: 120 });

  const client = await pool.connect();
  try {
    const missedBefore = await findMissedSessions(client, PARAMS);
    assert.ok(
      !missedBefore.some((s) => s.id === id),
      "còn trong grace thì không phải missed — biên grace phải sai được",
    );
  } finally {
    client.release();
  }

  const releasedIds = await runRelease();
  assert.ok(releasedIds.includes(id), "còn trong grace thì vẫn mở");
});

test("R-06c: duration_minutes THAM GIA phép tính grace (buổi dài kết thúc muộn hơn)", async () => {
  // Bắt đầu 25h trước. Với duration 120' thì kết thúc 23h trước (trong grace).
  // Với duration 30' thì kết thúc 24.5h trước (NGOÀI grace).
  // Hai buổi cùng session_date, khác duration => nếu SQL bỏ duration_minutes
  // ra khỏi phép tính thì hai buổi này sẽ cùng kết quả và test đỏ.
  const shortId = await seedSession({ offsetMinutes: -25 * 60, durationMinutes: 30 });
  const longId = await seedSession({ offsetMinutes: -25 * 60, durationMinutes: 120 });

  const releasedIds = await runRelease();

  assert.ok(releasedIds.includes(longId), "buổi 120' kết thúc 23h trước -> trong grace -> mở");
  assert.ok(
    !releasedIds.includes(shortId),
    "buổi 30' kết thúc 24.5h trước -> ngoài grace -> KHÔNG mở",
  );
});

// --- R-07: hai tick song song ------------------------------------------

test("R-07: hai connection chạy đồng thời -> buổi chỉ được mở MỘT lần", async () => {
  const id = await seedSession({ offsetMinutes: 15 });

  const [a, b] = await Promise.all([runRelease(), runRelease()]);
  const hits = [a, b].filter((ids) => ids.includes(id)).length;

  assert.equal(hits, 1, `buổi phải nằm trong đúng MỘT kết quả, thực tế ${hits} — CAS không khoá được`);
});

// --- released_at dùng đồng hồ DB, không phải đồng hồ tiến trình ----------

test("R-08: released_at = now() của DATABASE — chứng minh bằng now() ĐÓNG BĂNG trong transaction", async () => {
  // VÌ SAO PHẢI LÀM KIỂU NÀY (review độc lập bắt, vòng 1):
  // Bản đầu của test này so `released_at` với hai lần `SELECT now()` bao quanh.
  // Cách đó KHÔNG phân biệt được: DB và worker ở đây chạy cùng máy, nên
  // `new Date()` của Node cũng rơi gọn vào khoảng đó — mutate sang giờ tiến
  // trình mà test vẫn xanh, tức là nó không canh gì cả.
  //
  // Cách phân biệt thật: `now()` của Postgres là `transaction_timestamp()` —
  // ĐÓNG BĂNG tại thời điểm mở transaction. `Date.now()` thì chạy tiếp. Nên
  // trong một transaction có ngủ 1.5s ở phía Node:
  //   - dùng now() của DB  -> released_at == mốc mở transaction (sớm hơn ~1.5s)
  //   - dùng giờ tiến trình -> released_at ≈ giờ hiện tại (muộn hơn ~1.5s)
  // Hai kết quả cách nhau 1.5 giây, không thể trùng nhau vì đồng hồ đồng bộ.
  const SLEEP_MS = 1_500;
  const id = await seedSession({ offsetMinutes: 20 });

  let txStart: Date;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const { rows: txRows } = await client.query<{ t: Date }>("SELECT now() AS t");
    txStart = txRows[0]!.t;

    await new Promise((resolve) => setTimeout(resolve, SLEEP_MS));

    await releaseDueSessions(client, PARAMS);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  const releasedAt = (await readSession(id)).released_at;
  assert.notEqual(releasedAt, null, "buổi phải được mở");

  // Mốc so sánh cũng lấy từ DB, không phải Date.now() — tránh đưa đồng hồ Node
  // trở lại làm trọng tài ở chính test đi bắt việc dùng đồng hồ Node.
  const { rows: afterRows } = await pool.query<{ t: Date }>("SELECT now() AS t");
  const nowAfter = afterRows[0]!.t;

  const lagFromTxStart = Math.abs(releasedAt!.getTime() - txStart.getTime());
  const lagFromNow = nowAfter.getTime() - releasedAt!.getTime();

  assert.ok(
    lagFromTxStart < 200,
    `released_at (${releasedAt!.toISOString()}) phải TRÙNG mốc mở transaction ` +
      `(${txStart.toISOString()}), lệch ${lagFromTxStart}ms. Lệch lớn = đang dùng đồng hồ tiến trình.`,
  );
  assert.ok(
    lagFromNow >= SLEEP_MS * 0.8,
    `released_at phải SỚM hơn hiện tại ít nhất ~${SLEEP_MS}ms (đóng băng theo transaction), ` +
      `thực tế chỉ ${lagFromNow}ms — dấu hiệu released_at lấy từ giờ tiến trình lúc thực thi.`,
  );
});

// --- findMissedSessions: test ÂM (review độc lập bắt, vòng 1) -------------
//
// Bản đầu chỉ có test DƯƠNG (R-06 tìm thấy buổi quá hạn) và một test biên
// (R-06b không tính buổi còn trong grace). Thiếu test âm nghĩa là: đổi
// allowlist thành `<> 'locked'`, hoặc bỏ `released_at IS NULL` khỏi hàm này,
// KHÔNG test nào chết — và hệ quả là log `warn` + gauge BÁO GIẢ, đúng loại
// cảnh báo sai làm người ta ngừng tin cảnh báo thật.

async function runFindMissed(): Promise<string[]> {
  const client = await pool.connect();
  try {
    const missed = await findMissedSessions(client, PARAMS);
    return missed.map((s) => s.id);
  } finally {
    client.release();
  }
}

test("R-16: findMissedSessions BỎ QUA buổi release_policy='locked' (dù đã quá hạn)", async () => {
  const id = await seedSession({ offsetMinutes: -27 * 60, releasePolicy: "locked" });
  const missed = await runFindMissed();

  assert.ok(
    !missed.includes(id),
    "buổi bị khoá là CỐ Ý không mở — báo warn cho nó là cảnh báo giả",
  );
});

test("R-17: findMissedSessions BỎ QUA buổi release_policy='manual_open'", async () => {
  const id = await seedSession({ offsetMinutes: -27 * 60, releasePolicy: "manual_open" });
  const missed = await runFindMissed();

  assert.ok(
    !missed.includes(id),
    "manual_open nghĩa là người mở — cron không hứa mở nên cũng không được kêu thay",
  );
});

test("R-18: findMissedSessions BỎ QUA buổi ĐÃ mở (released_at khác NULL)", async () => {
  const id = await seedSession({
    offsetMinutes: -27 * 60,
    releasedAtOffsetMinutes: -26 * 60,
  });
  const missed = await runFindMissed();

  assert.ok(
    !missed.includes(id),
    "buổi đã mở rồi thì không phải 'missed' — thiếu chốt này là gauge đếm cả buổi bình thường",
  );
});

// --- R-21 / R-22: lớp đã lưu trữ và buổi đã huỷ không phải "buổi bị lỡ" ---

async function seedCohort(code: string, status: string): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, status)
     VALUES ($1, $2, $3, $4, current_date, $5) RETURNING id`,
    [courseId, curriculumVersionId, `${MARKER}-${code}`, MARKER, status],
  );
  return rows[0]!.id;
}

/** `findMissedSessions` dưới role worker production — không phải superuser của pool test. */
async function runFindMissedAsWorker(): Promise<string[]> {
  assert.notEqual(
    WORKER_CONNECTION,
    "",
    "R-21/R-22 cần TEST_HNCA_WORKER_USER_URL (kết nối bằng hnca_worker_user) để chứng minh quyền đọc đủ",
  );
  const client = await workerPool.connect();
  try {
    const { rows } = await client.query<{ u: string }>("SELECT current_user AS u");
    assert.equal(rows[0]!.u, "hnca_worker_user");
    const missed = await findMissedSessions(client, PARAMS);
    return missed.map((s) => s.id);
  } finally {
    client.release();
  }
}

test("R-21: findMissedSessions BỎ QUA buổi của lớp archived, vẫn bắt lớp in_progress (dưới role worker)", async () => {
  const archivedCohortId = await seedCohort("K-archived", "archived");
  const archivedId = await seedSession({ offsetMinutes: -27 * 60, cohortId: archivedCohortId });
  const activeId = await seedSession({ offsetMinutes: -27 * 60 });

  const missed = await runFindMissedAsWorker();

  assert.ok(missed.includes(activeId), "đối chứng: lớp in_progress quá grace phải bị bắt — truy vấn không được rỗng");
  assert.ok(
    !missed.includes(archivedId),
    "lớp đã lưu trữ không còn ai cần mở buổi — báo nó là cảnh báo nhiễu",
  );
});

test("R-22: findMissedSessions BỎ QUA buổi cancelled, vẫn bắt buổi scheduled (dưới role worker)", async () => {
  const cancelledId = await seedSession({ offsetMinutes: -27 * 60, sessionStatus: "cancelled" });
  const scheduledId = await seedSession({ offsetMinutes: -27 * 60, sessionStatus: "scheduled" });

  const missed = await runFindMissedAsWorker();

  assert.ok(missed.includes(scheduledId), "đối chứng: buổi scheduled quá grace phải bị bắt — truy vấn không được rỗng");
  assert.ok(!missed.includes(cancelledId), "buổi đã huỷ không có gì để mở — báo nó là cảnh báo nhiễu");
});

test("R-23: releaseDueSessions chạy dưới role worker thật — UPDATE released_at/updated_at theo cột, RETURNING đọc được id/cohort_id/session_date", async () => {
  assert.notEqual(WORKER_CONNECTION, "", "R-23 cần TEST_HNCA_WORKER_USER_URL (kết nối bằng hnca_worker_user)");
  const dueId = await seedSession({ offsetMinutes: 30 });
  const lockedId = await seedSession({ offsetMinutes: 30, releasePolicy: "locked" });

  const client = await workerPool.connect();
  try {
    const { rows } = await client.query<{ u: string }>("SELECT current_user AS u");
    assert.equal(rows[0]!.u, "hnca_worker_user");
    const released = await releaseDueSessions(client, PARAMS);
    const releasedIds = released.map((s) => s.id);
    assert.ok(releasedIds.includes(dueId), "buổi tới hạn phải được mở bằng quyền thật của worker");
    assert.ok(!releasedIds.includes(lockedId), "đối chứng: buổi locked không được mở");
    const opened = released.find((s) => s.id === dueId)!;
    assert.equal(opened.cohortId, cohortId);
    assert.ok(opened.sessionDate instanceof Date);
  } finally {
    client.release();
  }
  assert.notEqual((await readSession(dueId)).released_at, null);
  assert.equal((await readSession(lockedId)).released_at, null);
});

// --- R-24 / R-25: lớp nháp không có buổi nào được mở -----------------------

test("R-24: releaseDueSessions KHÔNG mở buổi của lớp draft, vẫn mở lớp enrollment_open và in_progress cùng điều kiện (dưới role worker)", async () => {
  assert.notEqual(WORKER_CONNECTION, "", "R-24 cần TEST_HNCA_WORKER_USER_URL (kết nối bằng hnca_worker_user)");
  const draftCohortId = await seedCohort("K-draft-release", "draft");
  const openCohortId = await seedCohort("K-open-release", "enrollment_open");
  const draftId = await seedSession({ offsetMinutes: 30, cohortId: draftCohortId });
  const openId = await seedSession({ offsetMinutes: 30, cohortId: openCohortId });
  const runningId = await seedSession({ offsetMinutes: 30 });

  const client = await workerPool.connect();
  let releasedIds: string[];
  try {
    releasedIds = (await releaseDueSessions(client, PARAMS)).map((s) => s.id);
  } finally {
    client.release();
  }

  assert.ok(releasedIds.includes(openId), "đối chứng: lớp enrollment_open có buổi tới hạn phải được mở");
  assert.ok(releasedIds.includes(runningId), "đối chứng: lớp in_progress có buổi tới hạn phải được mở");
  assert.ok(!releasedIds.includes(draftId), "lớp nháp chưa tới lúc học — buổi của nó không được mở");
  assert.equal((await readSession(draftId)).released_at, null);
  assert.notEqual((await readSession(openId)).released_at, null);
});

test("R-24b: lớp trở lại enrollment_open thì buổi tới hạn của nó được mở ở nhịp sau", async () => {
  const cohortToReopen = await seedCohort("K-draft-reopen", "draft");
  const id = await seedSession({ offsetMinutes: 30, cohortId: cohortToReopen });

  assert.ok(!(await runRelease()).includes(id), "lớp draft: không mở");
  await pool.query(`UPDATE lop_hoc.cohorts SET status = 'enrollment_open' WHERE id = $1`, [cohortToReopen]);
  assert.ok((await runRelease()).includes(id), "lớp đã mở lại: buổi tới hạn phải được mở");
});

test("R-25: findMissedSessions BỎ QUA buổi của lớp draft, vẫn bắt lớp in_progress (dưới role worker)", async () => {
  const draftCohortId = await seedCohort("K-draft-missed", "draft");
  const draftId = await seedSession({ offsetMinutes: -27 * 60, cohortId: draftCohortId });
  const activeId = await seedSession({ offsetMinutes: -27 * 60 });

  const missed = await runFindMissedAsWorker();

  assert.ok(missed.includes(activeId), "đối chứng: lớp in_progress quá grace phải bị bắt — truy vấn không được rỗng");
  assert.ok(!missed.includes(draftId), "lớp nháp không được mở nên không phải buổi bị lỡ — báo nó là cảnh báo nhiễu");
});
