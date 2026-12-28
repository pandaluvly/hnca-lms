// Test tích hợp THẬT — cần Postgres sống (DB `hnca_test`). Chạy qua
// `pnpm test:integration`. Mục tiêu: bắt lỗi CÚ PHÁP SQL thật (ON CONFLICT
// tham chiếu partial index, ép kiểu ::time, AT TIME ZONE) mà unit test với
// fake PoolClient không thể phát hiện — PLAN-worker-phase2.md §3.5.
//
// Seed tối thiểu (chỉ `he_thong.nguoi_dung` + `he_thong.notification_preferences`)
// — KHÔNG seed đủ chuỗi FK submission/enrollment/cohort (đã có unit test cho
// `resolveTargetUserIds`'s logic join, ở đây chỉ cần verify các câu SQL viết
// tay chạy đúng thật trên schema thật).
//
// NGOẠI LỆ — `resolveSubmissionReviewedTarget` (D14, PLAN-web-hoc-vien-C.md
// task 5, cuối file): câu JOIN 2 điều kiện (`cs.cohort_id = e.cohort_id AND
// cs.lesson_id = a.lesson_id`) đúng loại lỗi mà fake PoolClient không phát
// hiện được — nếu thiếu MỘT vế, Postgres vẫn trả row, chỉ trả SAI buổi (buổi
// của cohort khác cùng lesson, hoặc buổi của lesson khác cùng cohort). Cần
// fixture cô lập từng vế của AND (memory review bar) -> seed đủ chuỗi FK thật
// ở khối riêng cuối file.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import "dotenv/config";
import { Pool } from "pg";
import {
  computeNextQuietHoursEnd,
  fetchLocalTime,
  fetchPreferences,
  insertDelivery,
  insertNotification,
  resolveSessionReminderTarget,
  resolveSubmissionReviewedTarget,
  resolveTargetUserIds,
} from "./notification-fanout.repository.js";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const TEST_MARKER = `notif_fanout_repo_test.${randomUUID()}`;

async function seedUser(): Promise<number> {
  // Email PHẢI duy nhất mỗi lần gọi (uq_users_email_normalized) — dùng UUID
  // riêng cho từng user, KHÔNG dùng chung TEST_MARKER (gọi 2 lần trong cùng
  // file sẽ đụng unique constraint).
  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id`,
    [`${TEST_MARKER}.${randomUUID()}@example.invalid`, TEST_MARKER],
  );
  return rows[0]!.id;
}

let seededUserId: number;
let seededUserId2: number;

after(async () => {
  await pool.query(`DELETE FROM he_thong.notification_deliveries WHERE notification_id IN (SELECT id FROM he_thong.notifications WHERE title = $1)`, [
    TEST_MARKER,
  ]);
  await pool.query(`DELETE FROM he_thong.notifications WHERE title = $1`, [TEST_MARKER]);
  await pool.query(`DELETE FROM he_thong.notification_preferences WHERE user_id = ANY($1::bigint[])`, [
    [seededUserId, seededUserId2].filter(Boolean),
  ]);
  await pool.query(`DELETE FROM he_thong.nguoi_dung WHERE email LIKE $1`, [`${TEST_MARKER}%`]);

  // D14 fixture cleanup — GỘP vào đây (không đăng ký `after()` riêng): nhiều
  // `after()` cùng file chạy theo THỨ TỰ ĐĂNG KÝ (không phải LIFO) — một
  // `after()` thứ hai đứng SAU khối này sẽ dùng `pool` SAU KHI `pool.end()`
  // đã chạy ở cuối hàm này -> "Cannot use a pool after calling end on the
  // pool" (bắt được bằng chạy thật `pnpm test:integration`, không phải suy
  // luận suông).
  await pool.query(`DELETE FROM lop_hoc.assignment_submissions WHERE id = ANY($1::bigint[])`, [
    [d14SubmissionSameCohortId, d14SubmissionOtherCohortId, d14SubmissionNoSessionId].filter(Boolean),
  ]);
  await pool.query(`DELETE FROM lop_hoc.enrollments WHERE id = ANY($1::bigint[])`, [[d14EnrollmentE1Id, d14EnrollmentE2Id].filter(Boolean)]);
  await pool.query(`DELETE FROM lop_hoc.cohort_sessions WHERE id = ANY($1::bigint[])`, [
    [d14SessionC1L1Id, d14SessionC1L2Id, d14SessionC2L1Id].filter(Boolean),
  ]);
  await pool.query(`DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])`, [[d14CohortC1Id, d14CohortC2Id].filter(Boolean)]);
  await pool.query(`DELETE FROM lop_hoc.assignments WHERE id = ANY($1::bigint[])`, [
    [d14AssignmentA1Id, d14AssignmentA2Id, d14AssignmentA3Id].filter(Boolean),
  ]);
  await pool.query(`DELETE FROM lop_hoc.lessons WHERE id = ANY($1::bigint[])`, [[d14LessonL1Id, d14LessonL2Id, d14LessonL3Id].filter(Boolean)]);
  await pool.query(`DELETE FROM lop_hoc.curriculum_versions WHERE id = $1`, [d14CurriculumVersionId]);
  await pool.query(`DELETE FROM lop_hoc.courses WHERE id = $1`, [d14CourseId]);
  await pool.query(`DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])`, [[d14UserU1Id, d14UserU2Id].filter(Boolean)]);

  // T2 fixture cleanup (D16, PLAN-web-hoc-vien-F-offline.md task 2) — GỘP vào
  // ĐÂY, cùng lý do đã ghi ở khối D14 phía trên (không đăng ký after() riêng).
  await pool.query(`DELETE FROM lop_hoc.enrollments WHERE id = ANY($1::bigint[])`, [
    [t2EnrollmentActiveId, t2EnrollmentPendingId, t2EnrollmentOtherCohortId].filter(Boolean),
  ]);
  await pool.query(`DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])`, [[t2CohortAId, t2CohortBId].filter(Boolean)]);
  await pool.query(`DELETE FROM lop_hoc.curriculum_versions WHERE id = $1`, [t2CurriculumVersionId]);
  await pool.query(`DELETE FROM lop_hoc.courses WHERE id = $1`, [t2CourseId]);
  await pool.query(`DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])`, [
    [t2UserActiveId, t2UserPendingId, t2UserOtherCohortId].filter(Boolean),
  ]);

  await pool.end();
});

// --- insertNotification / insertDelivery -----------------------------------

test("insertNotification + insertDelivery: SQL thật chạy đúng (ON CONFLICT partial index, dedupe_key UNIQUE)", async () => {
  seededUserId = await seedUser();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const sourceEventId = randomUUID();

    const id1 = await insertNotification(client, {
      userId: seededUserId,
      sourceEventId,
      type: "submission_reviewed",
      title: TEST_MARKER,
      body: "body",
    });
    assert.ok(id1 > 0);

    // Gọi lại CÙNG (source_event_id, user_id) -> ON CONFLICT DO NOTHING +
    // fallback SELECT phải trả ĐÚNG id1 (không tạo row mới).
    const id2 = await insertNotification(client, {
      userId: seededUserId,
      sourceEventId,
      type: "submission_reviewed",
      title: TEST_MARKER,
      body: "body khác — không quan trọng, ON CONFLICT DO NOTHING không update",
    });
    assert.equal(id2, id1, "ON CONFLICT (source_event_id, user_id) đúng partial index — không tạo notification trùng");

    await insertDelivery(client, { notificationId: id1, channel: "web", dedupeTarget: String(seededUserId) });
    // Gọi lại — dedupe_key trùng -> ON CONFLICT DO NOTHING, KHÔNG throw.
    await assert.doesNotReject(insertDelivery(client, { notificationId: id1, channel: "web", dedupeTarget: String(seededUserId) }));

    const { rows: deliveryRows } = await client.query(`SELECT count(*)::int AS n FROM he_thong.notification_deliveries WHERE notification_id = $1`, [
      id1,
    ]);
    assert.equal(deliveryRows[0].n, 1, "dedupe_key UNIQUE chặn tạo delivery trùng");

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
});

// --- fetchPreferences / fetchLocalTime / computeNextQuietHoursEnd ----------

test("fetchPreferences: null khi chưa có row; ::text cast trả đúng định dạng HH:MM:SS thật", async () => {
  seededUserId2 = await seedUser();

  const noPref = await fetchPreferences(pool as unknown as import("pg").PoolClient, seededUserId2, "submission_reviewed");
  assert.equal(noPref, null);

  await pool.query(
    `INSERT INTO he_thong.notification_preferences (user_id, notification_type, quiet_hours_enabled, quiet_hours_start, quiet_hours_end, timezone)
     VALUES ($1, 'submission_reviewed', true, '22:00:00', '07:00:00', 'Asia/Ho_Chi_Minh')`,
    [seededUserId2],
  );

  const pref = await fetchPreferences(pool as unknown as import("pg").PoolClient, seededUserId2, "submission_reviewed");
  assert.ok(pref);
  assert.equal(pref!.quiet_hours_start, "22:00:00");
  assert.equal(pref!.quiet_hours_end, "07:00:00");
  assert.equal(pref!.timezone, "Asia/Ho_Chi_Minh");
  assert.equal(pref!.quiet_hours_enabled, true);
});

test("fetchLocalTime: AT TIME ZONE chạy được thật, trả chuỗi HH:MM:SS hợp lệ", async () => {
  const local = await fetchLocalTime(pool as unknown as import("pg").PoolClient, "Asia/Ho_Chi_Minh");
  assert.match(local, /^\d{2}:\d{2}:\d{2}$/);
});

test("computeNextQuietHoursEnd: ::time cast cả 2 vế không lỗi kiểu tham số, trả Date hợp lệ trong tương lai", async () => {
  const next = await computeNextQuietHoursEnd(pool as unknown as import("pg").PoolClient, "Asia/Ho_Chi_Minh", "07:00:00");
  assert.ok(next instanceof Date);
  assert.ok(next.getTime() > Date.now() - 24 * 3_600_000, "phải là thời điểm hợp lý (trong vòng 24h qua hoặc tương lai)");
});

// --- resolveSubmissionReviewedTarget (D14, PLAN-web-hoc-vien-C.md task 5) --
//
// Fixture: 1 curriculum dùng chung bởi 2 cohort (C1, C2) — kiểm tra ĐÚNG cả
// hai vế của điều kiện JOIN `cs.cohort_id = e.cohort_id AND cs.lesson_id =
// a.lesson_id` (memory review bar "Two-part conditions need a fixture that
// isolates each half"), ĐÃ ĐO THẬT bằng mutation (xoá từng vế, chạy lại bộ
// test này trên DB thật, PHỤC HỒI ngay sau khi đo — không để mutant lại):
//   - Xoá vế `cs.lesson_id = a.lesson_id`: JOIN chỉ còn lọc cohort_id ->
//     cohort C1 khớp NHIỀU buổi (CS1_L1 và CS1_L2) -> Postgres KHÔNG có
//     ORDER BY nên thứ tự trả về không đảm bảo — test "trong CÙNG cohort..."
//     tình cờ vẫn xanh (trùng đúng buổi theo thứ tự insert), NHƯNG test "dữ
//     liệu lệch... -> null" ĐỎ CHẮC CHẮN: submission dùng lesson L3 (không
//     buổi nào ở bất kỳ cohort nào), mutant vẫn khớp NHẦM một buổi khác của
//     cùng cohort C1 -> trả object thay vì null. Đây là guard thật cho vế này.
//   - Xoá vế `cs.cohort_id = e.cohort_id`: JOIN chỉ còn lọc lesson_id ->
//     lesson L1 khớp buổi ở CẢ C1 lẫn C2 -> test "hai cohort cùng lesson..."
//     ĐỎ CHẮC CHẮN (`44 !== 46`, tức trả buổi của C1 thay vì C2).
//   - lesson L1 (assignment A1), lesson L2 (assignment A2): CÙNG cohort C1 có
//     buổi cho CẢ HAI — cần để dựng ca "dữ liệu lệch" ở trên có candidate sai
//     để nhầm vào.
//   - cohort C1 và C2 CÙNG có buổi cho lesson L1 — dựng ca "hai cohort cùng
//     lesson" ở trên.
//   - lesson L3 (assignment A3) KHÔNG có cohort_session nào ở cohort C1 (dữ
//     liệu lệch thật — vd buổi chưa được tạo) -> null, không throw.
const D14_MARKER = `d14_target_test_${randomUUID().slice(0, 8)}`;
let d14CourseId: string;
let d14CurriculumVersionId: string;
let d14LessonL1Id: string;
let d14LessonL2Id: string;
let d14LessonL3Id: string;
let d14AssignmentA1Id: string;
let d14AssignmentA2Id: string;
let d14AssignmentA3Id: string;
let d14CohortC1Id: string;
let d14CohortC2Id: string;
let d14SessionC1L1Id: string;
let d14SessionC1L2Id: string;
let d14SessionC2L1Id: string;
let d14UserU1Id: number;
let d14UserU2Id: number;
let d14EnrollmentE1Id: string;
let d14EnrollmentE2Id: string;
let d14SubmissionSameCohortId: number;
let d14SubmissionOtherCohortId: number;
let d14SubmissionNoSessionId: number;

before(async () => {
  const course = await pool.query<{ id: string }>(`INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id`, [
    `${D14_MARKER}-course`,
    D14_MARKER,
  ]);
  d14CourseId = course.rows[0]!.id;

  const version = await pool.query<{ id: string }>(
    `INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $3) RETURNING id`,
    [d14CourseId, `${D14_MARKER}-v1`, D14_MARKER],
  );
  d14CurriculumVersionId = version.rows[0]!.id;

  const lessonL1 = await pool.query<{ id: string }>(
    `INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 1, $2) RETURNING id`,
    [d14CurriculumVersionId, `${D14_MARKER}-L1`],
  );
  d14LessonL1Id = lessonL1.rows[0]!.id;
  const lessonL2 = await pool.query<{ id: string }>(
    `INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 2, $2) RETURNING id`,
    [d14CurriculumVersionId, `${D14_MARKER}-L2`],
  );
  d14LessonL2Id = lessonL2.rows[0]!.id;
  const lessonL3 = await pool.query<{ id: string }>(
    `INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 3, $2) RETURNING id`,
    [d14CurriculumVersionId, `${D14_MARKER}-L3`],
  );
  d14LessonL3Id = lessonL3.rows[0]!.id;

  const a1 = await pool.query<{ id: string }>(
    `INSERT INTO lop_hoc.assignments (lesson_id, title, prompt_markdown) VALUES ($1, $2, 'x') RETURNING id`,
    [d14LessonL1Id, `${D14_MARKER}-A1`],
  );
  d14AssignmentA1Id = a1.rows[0]!.id;
  const a2 = await pool.query<{ id: string }>(
    `INSERT INTO lop_hoc.assignments (lesson_id, title, prompt_markdown) VALUES ($1, $2, 'x') RETURNING id`,
    [d14LessonL2Id, `${D14_MARKER}-A2`],
  );
  d14AssignmentA2Id = a2.rows[0]!.id;
  const a3 = await pool.query<{ id: string }>(
    `INSERT INTO lop_hoc.assignments (lesson_id, title, prompt_markdown) VALUES ($1, $2, 'x') RETURNING id`,
    [d14LessonL3Id, `${D14_MARKER}-A3`],
  );
  d14AssignmentA3Id = a3.rows[0]!.id;

  const cohortC1 = await pool.query<{ id: string }>(
    `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, $4, current_date) RETURNING id`,
    [d14CourseId, d14CurriculumVersionId, `${D14_MARKER}-C1`, D14_MARKER],
  );
  d14CohortC1Id = cohortC1.rows[0]!.id;
  const cohortC2 = await pool.query<{ id: string }>(
    `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, $4, current_date) RETURNING id`,
    [d14CourseId, d14CurriculumVersionId, `${D14_MARKER}-C2`, D14_MARKER],
  );
  d14CohortC2Id = cohortC2.rows[0]!.id;

  const sessionC1L1 = await pool.query<{ id: string }>(
    `INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, calendar_event_uid) VALUES ($1, $2, now(), $3) RETURNING id`,
    [d14CohortC1Id, d14LessonL1Id, `${D14_MARKER}-cs-c1l1@example.test`],
  );
  d14SessionC1L1Id = sessionC1L1.rows[0]!.id;
  const sessionC1L2 = await pool.query<{ id: string }>(
    `INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, calendar_event_uid) VALUES ($1, $2, now(), $3) RETURNING id`,
    [d14CohortC1Id, d14LessonL2Id, `${D14_MARKER}-cs-c1l2@example.test`],
  );
  d14SessionC1L2Id = sessionC1L2.rows[0]!.id;
  const sessionC2L1 = await pool.query<{ id: string }>(
    `INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, calendar_event_uid) VALUES ($1, $2, now(), $3) RETURNING id`,
    [d14CohortC2Id, d14LessonL1Id, `${D14_MARKER}-cs-c2l1@example.test`],
  );
  d14SessionC2L1Id = sessionC2L1.rows[0]!.id;
  // Cố ý KHÔNG tạo cohort_session cho (C1, L3) -> data lệch thật cho test "no session".

  const u1 = await pool.query<{ id: number }>(`INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id`, [
    `${D14_MARKER}.u1@example.invalid`,
    D14_MARKER,
  ]);
  d14UserU1Id = u1.rows[0]!.id;
  const u2 = await pool.query<{ id: number }>(`INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id`, [
    `${D14_MARKER}.u2@example.invalid`,
    D14_MARKER,
  ]);
  d14UserU2Id = u2.rows[0]!.id;

  const e1 = await pool.query<{ id: string }>(`INSERT INTO lop_hoc.enrollments (user_id, cohort_id) VALUES ($1, $2) RETURNING id`, [
    d14UserU1Id,
    d14CohortC1Id,
  ]);
  d14EnrollmentE1Id = e1.rows[0]!.id;
  const e2 = await pool.query<{ id: string }>(`INSERT INTO lop_hoc.enrollments (user_id, cohort_id) VALUES ($1, $2) RETURNING id`, [
    d14UserU2Id,
    d14CohortC2Id,
  ]);
  d14EnrollmentE2Id = e2.rows[0]!.id;

  // S1: enrollment E1 (cohort C1) nộp A1 (lesson L1) -> phải trả CS1_L1, KHÔNG
  // phải CS1_L2 (cùng cohort, khác lesson) -> cô lập vế lesson_id.
  const s1 = await pool.query<{ id: number }>(
    `INSERT INTO lop_hoc.assignment_submissions (enrollment_id, assignment_id, submission_text) VALUES ($1, $2, 'x') RETURNING id`,
    [d14EnrollmentE1Id, d14AssignmentA1Id],
  );
  d14SubmissionSameCohortId = s1.rows[0]!.id;

  // S2: enrollment E2 (cohort C2) cũng nộp A1 (lesson L1, cùng lesson với S1)
  // -> phải trả CS2_L1 (cohort C2), KHÔNG phải CS1_L1 (cohort C1) -> cô lập
  // vế cohort_id.
  const s2 = await pool.query<{ id: number }>(
    `INSERT INTO lop_hoc.assignment_submissions (enrollment_id, assignment_id, submission_text) VALUES ($1, $2, 'x') RETURNING id`,
    [d14EnrollmentE2Id, d14AssignmentA1Id],
  );
  d14SubmissionOtherCohortId = s2.rows[0]!.id;

  // S3: enrollment E1 (cohort C1) nộp A3 (lesson L3) — không có cohort_session
  // nào cho (C1, L3) -> data lệch thật.
  const s3 = await pool.query<{ id: number }>(
    `INSERT INTO lop_hoc.assignment_submissions (enrollment_id, assignment_id, submission_text) VALUES ($1, $2, 'x') RETURNING id`,
    [d14EnrollmentE1Id, d14AssignmentA3Id],
  );
  d14SubmissionNoSessionId = s3.rows[0]!.id;
});

test("resolveSubmissionReviewedTarget: trong CÙNG cohort, chọn đúng buổi theo lesson_id của assignment (không phải buổi khác lesson)", async () => {
  const target = await resolveSubmissionReviewedTarget(pool as unknown as import("pg").PoolClient, d14SubmissionSameCohortId);
  assert.ok(target, "phải tìm được buổi — dữ liệu fixture đủ");
  // Cột nguồn là BIGINT -> `pg` trả string cho cả target lẫn id seed (không
  // có type parser tuỳ biến trong repo này, xem `db/pool.ts`) -> Number() cả
  // hai vế để so sánh đúng giá trị, không phụ thuộc kiểu string/number.
  assert.equal(Number(target!.cohortId), Number(d14CohortC1Id));
  assert.equal(Number(target!.cohortSessionId), Number(d14SessionC1L1Id), "phải là buổi của L1, KHÔNG phải buổi L2 cùng cohort");
});

test("resolveSubmissionReviewedTarget: hai cohort cùng lesson, chọn đúng buổi theo cohort_id của enrollment (không phải buổi cohort khác)", async () => {
  const target = await resolveSubmissionReviewedTarget(pool as unknown as import("pg").PoolClient, d14SubmissionOtherCohortId);
  assert.ok(target, "phải tìm được buổi — dữ liệu fixture đủ");
  assert.equal(Number(target!.cohortId), Number(d14CohortC2Id));
  assert.equal(Number(target!.cohortSessionId), Number(d14SessionC2L1Id), "phải là buổi của cohort C2, KHÔNG phải buổi C1 cùng lesson");
});

test("resolveSubmissionReviewedTarget: dữ liệu lệch (lesson chưa có buổi ở cohort này) -> null, không throw", async () => {
  const target = await resolveSubmissionReviewedTarget(pool as unknown as import("pg").PoolClient, d14SubmissionNoSessionId);
  assert.equal(target, null);
});

// --- resolveTargetUserIds("session.location_changed") — D16 (PLAN-web-hoc-vien-F-offline.md
// task 2), acceptance row "Đổi địa điểm báo đúng người" -----------------------
//
// fake-PoolClient unit test (notification-fanout.repository.spec.ts) chỉ
// chứng minh được CÚ PHÁP SQL (cột nào, có điều kiện status='active' hay
// không) — nó không phân biệt được THAM SỐ $1 thật, nên không thể bắt mutant
// đổi cohort_id -> course_id. Fixture ở đây có CHỦ Ý 2 cohort CÙNG course, để
// cô lập đúng vế "theo cohort, KHÔNG theo course" — nếu code lỡ join qua
// course_id (đúng counterexample "gửi cho mọi học viên của course" của plan)
// thì uOtherCohort (cohort B, cùng course) sẽ lọt vào kết quả của cohort A.
// Cũng cô lập vế status='active': uPending (cohort A, status='pending') phải
// bị loại.
const T2_MARKER = `t2_location_changed_test_${randomUUID().slice(0, 8)}`;
let t2CourseId: string;
let t2CurriculumVersionId: string;
let t2CohortAId: string;
let t2CohortBId: string;
let t2UserActiveId: number;
let t2UserPendingId: number;
let t2UserOtherCohortId: number;
let t2EnrollmentActiveId: string;
let t2EnrollmentPendingId: string;
let t2EnrollmentOtherCohortId: string;

before(async () => {
  const course = await pool.query<{ id: string }>(`INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id`, [
    `${T2_MARKER}-course`,
    T2_MARKER,
  ]);
  t2CourseId = course.rows[0]!.id;

  const version = await pool.query<{ id: string }>(
    `INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $3) RETURNING id`,
    [t2CourseId, `${T2_MARKER}-v1`, T2_MARKER],
  );
  t2CurriculumVersionId = version.rows[0]!.id;

  // 2 cohort CÙNG course — điểm mấu chốt của test này.
  const cohortA = await pool.query<{ id: string }>(
    `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, $4, current_date) RETURNING id`,
    [t2CourseId, t2CurriculumVersionId, `${T2_MARKER}-A`, T2_MARKER],
  );
  t2CohortAId = cohortA.rows[0]!.id;
  const cohortB = await pool.query<{ id: string }>(
    `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, $4, current_date) RETURNING id`,
    [t2CourseId, t2CurriculumVersionId, `${T2_MARKER}-B`, T2_MARKER],
  );
  t2CohortBId = cohortB.rows[0]!.id;

  const uActive = await pool.query<{ id: number }>(`INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id`, [
    `${T2_MARKER}.active@example.invalid`,
    T2_MARKER,
  ]);
  t2UserActiveId = uActive.rows[0]!.id;
  const uPending = await pool.query<{ id: number }>(`INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id`, [
    `${T2_MARKER}.pending@example.invalid`,
    T2_MARKER,
  ]);
  t2UserPendingId = uPending.rows[0]!.id;
  const uOtherCohort = await pool.query<{ id: number }>(`INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id`, [
    `${T2_MARKER}.other-cohort@example.invalid`,
    T2_MARKER,
  ]);
  t2UserOtherCohortId = uOtherCohort.rows[0]!.id;

  // Cohort A: 1 active (phải nhận) + 1 pending (KHÔNG được nhận — cô lập vế status).
  const eActive = await pool.query<{ id: string }>(
    `INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, 'active', now()) RETURNING id`,
    [t2UserActiveId, t2CohortAId],
  );
  t2EnrollmentActiveId = eActive.rows[0]!.id;
  const ePending = await pool.query<{ id: string }>(
    `INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status) VALUES ($1, $2, 'pending') RETURNING id`,
    [t2UserPendingId, t2CohortAId],
  );
  t2EnrollmentPendingId = ePending.rows[0]!.id;
  // Cohort B (CÙNG course với A): 1 active — KHÔNG được nhận khi truy vấn cho cohort A
  // (cô lập vế cohort, chặn counterexample "gửi cho mọi học viên của course").
  const eOther = await pool.query<{ id: string }>(
    `INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, 'active', now()) RETURNING id`,
    [t2UserOtherCohortId, t2CohortBId],
  );
  t2EnrollmentOtherCohortId = eOther.rows[0]!.id;
});

test("resolveTargetUserIds(session.location_changed): CHỈ enrollment active của ĐÚNG cohort này — không lẫn cohort khác cùng course, không lẫn enrollment chưa active", async () => {
  const ids = await resolveTargetUserIds(pool as unknown as import("pg").PoolClient, "session.location_changed", { cohort_id: Number(t2CohortAId) });
  assert.deepEqual(
    ids.map(Number).sort((a, b) => a - b),
    [Number(t2UserActiveId)],
    "chỉ user active của cohort A — KHÔNG có user pending (cohort A) và KHÔNG có user của cohort B dù CÙNG course",
  );
});

test("resolveTargetUserIds(session.location_changed) vs session.rescheduled: cùng cohort_id -> CÙNG một kết quả (dùng chung query, không lệch nhau)", async () => {
  const idsLocationChanged = await resolveTargetUserIds(pool as unknown as import("pg").PoolClient, "session.location_changed", {
    cohort_id: Number(t2CohortAId),
  });
  const idsRescheduled = await resolveTargetUserIds(pool as unknown as import("pg").PoolClient, "session.rescheduled", {
    cohort_id: Number(t2CohortAId),
  });
  assert.deepEqual(idsLocationChanged.sort(), idsRescheduled.sort());
});

// --- resolveSessionReminderTarget: nhánh học bù và nhánh buổi thường theo trạng thái ghi danh --------------------

interface ReminderTargetFixture {
  marker: string;
  userId: number;
  enrollmentId: string;
  originFutureSessionId: string;
  originFutureSessionDate: string;
  makeUpSessionId: string;
  makeUpSessionDate: string;
  hocBuId: string;
}

/** Ghi danh gốc `originStatus` (buổi đã qua vắng, một buổi tương lai của chính lớp) + học bù `hocBuStatus` vào buổi tương lai của lớp sau cùng khoá. */
async function seedReminderTarget(originStatus: string, hocBuStatus: "da_xep" | "da_huy" = "da_xep"): Promise<ReminderTargetFixture> {
  const marker = `fanout_rst_${randomUUID().slice(0, 8)}`;
  const course = await pool.query<{ id: string }>("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id", [`${marker}-course`, marker]);
  const version = await pool.query<{ id: string }>("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $3) RETURNING id", [course.rows[0]!.id, `${marker}-v1`, marker]);
  const lessons: string[] = [];
  for (const order of [1, 2]) {
    const lesson = await pool.query<{ id: string }>("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, $2, $3) RETURNING id", [version.rows[0]!.id, order, `${marker}-L${order}`]);
    lessons.push(lesson.rows[0]!.id);
  }
  const cohort = async (code: string) =>
    (await pool.query<{ id: string }>(
      "INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, status) VALUES ($1, $2, $3, $4, current_date, 'in_progress') RETURNING id",
      [course.rows[0]!.id, version.rows[0]!.id, `${marker}-${code}`, marker],
    )).rows[0]!.id;
  const session = async (cohortId: string, lessonId: string, hours: number, status: string) =>
    (await pool.query<{ id: string; session_date: Date }>(
      "INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, status, calendar_event_uid) VALUES ($1, $2, now() + make_interval(hours => $3::int), 120, $4, $5) RETURNING id, session_date",
      [cohortId, lessonId, hours, status, `${marker}-${cohortId}-${lessonId}@example.test`],
    )).rows[0]!;
  const origin = await cohort("GOC");
  const later = await cohort("SAU");
  const missed = await session(origin, lessons[0]!, -48, "completed");
  const originFuture = await session(origin, lessons[1]!, 3, "scheduled");
  const makeUp = await session(later, lessons[0]!, 2, "scheduled");
  const user = await pool.query<{ id: number }>("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id", [`${marker}.user@example.invalid`, marker]);
  const enrollment = await pool.query<{ id: string }>(
    "INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, $3, now() - interval '30 days') RETURNING id",
    [user.rows[0]!.id, origin, originStatus],
  );
  const hocBu = await pool.query<{ id: string }>(
    "INSERT INTO lop_hoc.hoc_bu (enrollment_id, buoi_goc_id, buoi_bu_id, trang_thai, xep_by, huy_by, huy_at) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
    [enrollment.rows[0]!.id, missed.id, makeUp.id, hocBuStatus, user.rows[0]!.id, hocBuStatus === "da_huy" ? user.rows[0]!.id : null, hocBuStatus === "da_huy" ? new Date() : null],
  );
  return {
    marker,
    userId: user.rows[0]!.id,
    enrollmentId: enrollment.rows[0]!.id,
    originFutureSessionId: originFuture.id,
    originFutureSessionDate: originFuture.session_date.toISOString(),
    makeUpSessionId: makeUp.id,
    makeUpSessionDate: makeUp.session_date.toISOString(),
    hocBuId: hocBu.rows[0]!.id,
  };
}

async function cleanupReminderTarget(marker: string): Promise<void> {
  const cohorts = "(SELECT id FROM lop_hoc.cohorts WHERE title = $1)";
  await pool.query(`DELETE FROM lop_hoc.hoc_bu WHERE enrollment_id IN (SELECT id FROM lop_hoc.enrollments WHERE cohort_id IN ${cohorts})`, [marker]);
  await pool.query(`DELETE FROM lop_hoc.enrollments WHERE cohort_id IN ${cohorts}`, [marker]);
  await pool.query(`DELETE FROM lop_hoc.cohort_sessions WHERE cohort_id IN ${cohorts}`, [marker]);
  await pool.query("DELETE FROM lop_hoc.cohorts WHERE title = $1", [marker]);
  await pool.query("DELETE FROM lop_hoc.lessons WHERE title LIKE $1", [`${marker}-L%`]);
  await pool.query("DELETE FROM lop_hoc.curriculum_versions WHERE title = $1", [marker]);
  await pool.query("DELETE FROM lop_hoc.courses WHERE slug = $1", [`${marker}-course`]);
  await pool.query("DELETE FROM he_thong.nguoi_dung WHERE email = $1", [`${marker}.user@example.invalid`]);
}

async function resolveReminder(fixture: ReminderTargetFixture, branch: "hoc_bu" | "buoi_thuong") {
  const client = await pool.connect();
  try {
    return branch === "hoc_bu"
      ? await resolveSessionReminderTarget(client, { enrollmentId: fixture.enrollmentId, userId: String(fixture.userId), sessionId: fixture.makeUpSessionId, sessionDate: fixture.makeUpSessionDate, hocBuId: fixture.hocBuId })
      : await resolveSessionReminderTarget(client, { enrollmentId: fixture.enrollmentId, userId: String(fixture.userId), sessionId: fixture.originFutureSessionId, sessionDate: fixture.originFutureSessionDate });
  } finally {
    client.release();
  }
}

test("resolveSessionReminderTarget nhánh học bù: ghi danh gốc completed ⇒ trả đúng học viên", async () => {
  const fixture = await seedReminderTarget("completed");
  try {
    assert.deepEqual(await resolveReminder(fixture, "hoc_bu"), { userId: fixture.userId });
  } finally {
    await cleanupReminderTarget(fixture.marker);
  }
});

test("resolveSessionReminderTarget nhánh buổi thường: ghi danh completed ⇒ null, không nhắc buổi còn lại của lớp cũ", async () => {
  const fixture = await seedReminderTarget("completed");
  try {
    assert.equal(await resolveReminder(fixture, "buoi_thuong"), null);
  } finally {
    await cleanupReminderTarget(fixture.marker);
  }
});

test("resolveSessionReminderTarget nhánh học bù: ghi danh gốc suspended/withdrawn/transferred/refunded hoặc lịch da_huy ⇒ null", async () => {
  for (const status of ["suspended", "withdrawn", "transferred", "refunded"]) {
    const fixture = await seedReminderTarget(status);
    try {
      assert.equal(await resolveReminder(fixture, "hoc_bu"), null, `ghi danh gốc ${status}`);
    } finally {
      await cleanupReminderTarget(fixture.marker);
    }
  }
  const cancelled = await seedReminderTarget("completed", "da_huy");
  try {
    assert.equal(await resolveReminder(cancelled, "hoc_bu"), null, "lịch da_huy");
  } finally {
    await cleanupReminderTarget(cancelled.marker);
  }
});

test("resolveSessionReminderTarget nhánh buổi thường: ghi danh active ⇒ vẫn trả học viên", async () => {
  const fixture = await seedReminderTarget("active");
  try {
    assert.deepEqual(await resolveReminder(fixture, "buoi_thuong"), { userId: fixture.userId });
    assert.deepEqual(await resolveReminder(fixture, "hoc_bu"), { userId: fixture.userId });
  } finally {
    await cleanupReminderTarget(fixture.marker);
  }
});
