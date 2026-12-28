import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { after, before, test } from "node:test";
import pg from "pg";

const databaseUrl = process.env.DATABASE_URL ?? "";
if (!/\/[^/?]*test[^/?]*/i.test(databaseUrl)) throw new Error("backfill integration requires a test DATABASE_URL");

const run = promisify(execFile);
const pool = new pg.Pool({ connectionString: databaseUrl });
const marker = `backfill-${randomUUID().slice(0, 8)}`;
let ids;
let confirmationCode;

before(async () => {
  const course = await pool.query("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id", [`${marker}-course`, marker]);
  const version = await pool.query("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $3) RETURNING id", [course.rows[0].id, `${marker}-v1`, marker]);
  const cohort = await pool.query(
    "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, zalo_group_invite_url) VALUES ($1, $2, $3, $4, current_date, $5) RETURNING id",
    [course.rows[0].id, version.rows[0].id, `${marker}-C`, marker, "https://zalo.me/g/backfill-test"],
  );
  const lesson = await pool.query("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 1, $2) RETURNING id", [version.rows[0].id, `${marker}-lesson`]);
  await pool.query(
    "INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, calendar_event_uid) VALUES ($1, $2, '2030-01-02T03:04:05.000Z', $3)",
    [cohort.rows[0].id, lesson.rows[0].id, `${marker}-calendar`],
  );
  const user = await pool.query("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id", [`${marker}@example.test`, marker]);
  const enrollment = await pool.query("INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, 'active', now()) RETURNING id", [user.rows[0].id, cohort.rows[0].id]);
  ids = { courseId: course.rows[0].id, versionId: version.rows[0].id, cohortId: cohort.rows[0].id, lessonId: lesson.rows[0].id, userId: user.rows[0].id, enrollmentId: enrollment.rows[0].id };
});

after(async () => {
  await pool.query("DELETE FROM he_thong.outbox_events WHERE aggregate_id = $1", [ids.enrollmentId]);
  await pool.query("DELETE FROM he_thong.notification_deliveries WHERE notification_id IN (SELECT id FROM he_thong.notifications WHERE user_id = $1 AND type = 'enrollment_access')", [ids.userId]);
  await pool.query("DELETE FROM he_thong.notifications WHERE user_id = $1 AND type = 'enrollment_access'", [ids.userId]);
  await pool.query("DELETE FROM lop_hoc.enrollments WHERE id = $1", [ids.enrollmentId]);
  await pool.query("DELETE FROM lop_hoc.cohort_sessions WHERE cohort_id = $1", [ids.cohortId]);
  await pool.query("DELETE FROM lop_hoc.lessons WHERE id = $1", [ids.lessonId]);
  await pool.query("DELETE FROM lop_hoc.cohorts WHERE id = $1", [ids.cohortId]);
  await pool.query("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [ids.versionId]);
  await pool.query("DELETE FROM lop_hoc.courses WHERE id = $1", [ids.courseId]);
  await pool.query("DELETE FROM he_thong.nguoi_dung WHERE id = $1", [ids.userId]);
  await pool.end();
});

async function backfillOutboxEvents() {
  const result = await pool.query("SELECT count(*)::int AS count FROM he_thong.outbox_events WHERE aggregate_id = $1", [ids.enrollmentId]);
  return result.rows[0].count;
}

async function queuedEnrollmentEmails() {
  const result = await pool.query(
    `SELECT n.data_json, d.dedupe_key, d.channel
       FROM he_thong.notifications n
       JOIN he_thong.notification_deliveries d ON d.notification_id = n.id
      WHERE n.user_id = $1 AND n.type = 'enrollment_access'
      ORDER BY n.id`,
    [ids.userId],
  );
  return result.rows;
}

test("DRY in danh sách + mã xác nhận nhưng không ghi outbox", async () => {
  const before = await backfillOutboxEvents();
  const { stdout } = await run(process.execPath, ["db/send-enrollment-access-email.mjs", "--cohort", ids.cohortId], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: databaseUrl } });
  assert.match(stdout, new RegExp(`${ids.enrollmentId}.*${marker}@example\\.test`, "s"));
  const match = /Mã xác nhận danh sách hiện tại: ([a-f0-9]{64})/.exec(stdout);
  assert.ok(match);
  confirmationCode = match[1];
  assert.match(stdout, /DRY RUN/);
  assert.equal(await backfillOutboxEvents(), before);
  assert.deepEqual(await queuedEnrollmentEmails(), []);
});

test("mã sai không ghi outbox", async () => {
  await assert.rejects(
    run(process.execPath, ["db/send-enrollment-access-email.mjs", "--cohort", ids.cohortId, "--confirm", "0".repeat(64)], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: databaseUrl } }),
    (error) => {
      assert.match(error.stderr, /Mã xác nhận không khớp/);
      return true;
    },
  );
  assert.equal(await backfillOutboxEvents(), 0);
  assert.deepEqual(await queuedEnrollmentEmails(), []);
});

test("mã đúng chỉ xếp một email đủ nội dung, không phát enrollment.created", async () => {
  await run(process.execPath, ["db/send-enrollment-access-email.mjs", "--cohort", ids.cohortId, "--confirm", confirmationCode], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: databaseUrl } });
  assert.equal(await backfillOutboxEvents(), 0);
  assert.deepEqual(await queuedEnrollmentEmails(), [
    {
      channel: "email",
      dedupe_key: `enrollment:${ids.enrollmentId}:email`,
      data_json: {
        cohortTitle: marker,
        courseTitle: marker,
        hoTen: marker,
        danhXung: null,
        registeredEmail: `${marker}@example.test`,
        sessions: [{ title: `${marker}-lesson`, start_time: "2030-01-02T03:04:05+00:00" }],
        zaloGroupInviteUrl: "https://zalo.me/g/backfill-test",
      },
    },
  ]);
  const notification = await pool.query(
    "SELECT title, body FROM he_thong.notifications WHERE user_id = $1 AND type = 'enrollment_access'",
    [ids.userId],
  );
  assert.deepEqual(notification.rows, [{ title: "Thông tin vào học", body: "Thông tin vào học của anh/chị đã sẵn sàng." }]);
});

test("chạy xác nhận lần hai không tạo notification hay email trùng", async () => {
  await run(process.execPath, ["db/send-enrollment-access-email.mjs", "--cohort", ids.cohortId, "--confirm", confirmationCode], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: databaseUrl } });
  assert.equal(await backfillOutboxEvents(), 0);
  assert.equal((await queuedEnrollmentEmails()).length, 1);
});
