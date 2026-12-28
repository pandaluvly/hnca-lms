import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import pg from "pg";
import { createOutboundSender } from "./outbound.js";
import { runSubmissionAlertTick } from "./submission-alert.js";
import type { ZaloBotApi } from "./types.js";

const { Pool } = pg;
const MIGRATION_079 = readFileSync(new URL("../../../db/migrations/079_be_thong_bao_nop_bai.sql", import.meta.url), "utf8");
const WEB = "https://web.hnca.test";
const runId = randomUUID().slice(0, 8);
/** Mốc bật tính năng của bộ test; mọi giờ khảo sát đặt tay ở dưới đều sau mốc này. */
const CUTOVER = "2026-03-01T00:00:00+07:00";

function fakeZalo() {
  const state = {
    mode: "ok" as "ok" | "fail",
    failIf: (_text: string): boolean => false,
    delayMs: 0,
    sent: [] as { chatId: string; text: string }[],
  };
  const client: ZaloBotApi = {
    async getMe() {
      return { ok: true };
    },
    async sendMessage(params) {
      if (state.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, state.delayMs));
      if (state.mode === "fail" || state.failIf(params.text)) return { ok: false };
      state.sent.push({ chatId: params.chat_id, text: params.text });
      return { ok: true, result: { message_id: randomUUID() } };
    },
  };
  return { state, client };
}

interface Cohort {
  id: string;
  code: string;
  courseId: string;
  slug: string;
  versionId: string;
}

interface Learner {
  userId: string;
  enrollmentId: string;
  name: string;
}

describe("Vòng báo nộp bài và khảo sát (Postgres thật, vòng chạy bằng hnca_zalobot_user, Zalo giả)", () => {
  let admin: pg.Pool;
  let bot: pg.Pool;
  let createdRole = false;
  let creatorId: string;
  let originalCutover: Date;
  const groupChatId = `nb-staff-${runId}`;
  const ids = {
    users: [] as string[],
    courses: [] as string[],
    versions: [] as string[],
    cohorts: [] as string[],
    lessons: [] as string[],
    forms: [] as string[],
  };
  let counter = 0;

  async function insertId(sql: string, params: unknown[]): Promise<string> {
    const { rows } = await admin.query<{ id: string }>(`${sql} RETURNING id::text AS id`, params);
    return rows[0]!.id;
  }

  async function newCohort(label: string): Promise<Cohort> {
    const slug = `nb-${label}-${runId}`;
    const courseId = await insertId("INSERT INTO lop_hoc.courses (title, slug) VALUES ($1, $2)", [`Khoá ${slug}`, slug]);
    ids.courses.push(courseId);
    const versionId = await insertId(
      "INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, 'v1', $2)",
      [courseId, `Giáo trình ${slug}`],
    );
    ids.versions.push(versionId);
    const code = `NB-${label}-${runId}`;
    return { id: await insertCohort(courseId, versionId, code), code, courseId, slug, versionId };
  }

  async function insertCohort(courseId: string, versionId: string, code: string): Promise<string> {
    const id = await insertId(
      `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, capacity, start_date, status)
       VALUES ($1, $2, $3, $3, 30, CURRENT_DATE, 'in_progress')`,
      [courseId, versionId, code],
    );
    ids.cohorts.push(id);
    return id;
  }

  async function newLearner(cohortId: string, salutation: "anh" | "chi" | null = "anh"): Promise<Learner> {
    counter += 1;
    const name = `Trần Văn Nộp ${runId} ${counter}`;
    const userId = await insertId("INSERT INTO he_thong.nguoi_dung (email, ho_ten, danh_xung) VALUES ($1, $2, $3)", [
      `nb-${runId}-${counter}@example.test`,
      name,
      salutation,
    ]);
    ids.users.push(userId);
    const enrollmentId = await insertId(
      "INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, 'active', now())",
      [userId, cohortId],
    );
    return { userId, enrollmentId, name };
  }

  async function newLesson(cohort: Cohort, title: string): Promise<string> {
    counter += 1;
    const id = await insertId("INSERT INTO lop_hoc.lessons (curriculum_version_id, title, order_index) VALUES ($1, $2, $3)", [
      cohort.versionId,
      title,
      counter,
    ]);
    ids.lessons.push(id);
    return id;
  }

  async function newAssignment(cohort: Cohort, title: string): Promise<string> {
    const lessonId = await newLesson(cohort, `Buổi của ${title}`);
    return insertId("INSERT INTO lop_hoc.assignments (lesson_id, title, prompt_markdown) VALUES ($1, $2, 'đề')", [lessonId, title]);
  }

  async function submit(
    enrollmentId: string,
    assignmentId: string,
    options: { attempt?: number; late?: boolean; at?: string } = {},
  ): Promise<string> {
    return insertId(
      `INSERT INTO lop_hoc.assignment_submissions (enrollment_id, assignment_id, attempt_no, submission_text, is_late, submitted_at)
       VALUES ($1, $2, $3, 'NOI-DUNG-BAI-RIENG-TU', $4, coalesce($5::timestamptz, now()))`,
      [enrollmentId, assignmentId, options.attempt ?? 1, options.late ?? false, options.at ?? null],
    );
  }

  /** Nộp lại khi chờ chấm đúng như API: bản đang chờ sang `superseded`, bản mới cùng số lượt. */
  async function resubmitWhilePending(previousId: string, enrollmentId: string, assignmentId: string): Promise<string> {
    await admin.query("UPDATE lop_hoc.assignment_submissions SET status = 'superseded', superseded_at = now() WHERE id = $1", [previousId]);
    return submit(enrollmentId, assignmentId);
  }

  async function newForm(
    title: string,
    mode: "identified" | "anonymous_to_staff" | "student_choice",
    targetType: "cohort" | "cohort_session" | "course",
    targetId: string,
  ): Promise<string> {
    counter += 1;
    const formId = await insertId("INSERT INTO lop_hoc.forms (code, title) VALUES ($1, $2)", [`nb-${runId}-${counter}`, title]);
    ids.forms.push(formId);
    const versionId = await insertId("INSERT INTO lop_hoc.form_versions (form_id, version_code) VALUES ($1, 'v1')", [formId]);
    return insertId(
      "INSERT INTO lop_hoc.form_assignments (form_version_id, target_type, target_id, response_mode) VALUES ($1, $2, $3, $4)",
      [versionId, targetType, targetId, mode],
    );
  }

  async function participate(formAssignmentId: string, userId: string, at?: string): Promise<void> {
    await admin.query(
      "INSERT INTO lop_hoc.form_participations (form_assignment_id, user_id, submitted_at) VALUES ($1, $2, coalesce($3::timestamptz, now()))",
      [formAssignmentId, userId, at ?? null],
    );
  }

  function harness() {
    const zalo = fakeZalo();
    const send = createOutboundSender({ pool: admin, zaloClient: zalo.client });
    const tick = (options: { now?: string; batchSize?: number } = {}) =>
      runSubmissionAlertTick({
        pool: bot,
        send,
        webBaseUrl: WEB,
        batchSize: options.batchSize ?? 500,
        now: options.now === undefined ? undefined : new Date(options.now),
      });
    /** Tin tới nhóm của bộ test có chứa `needle`. */
    const messages = (needle: string): string[] =>
      zalo.state.sent.filter((m) => m.chatId === groupChatId && m.text.includes(needle)).map((m) => m.text);
    return { zalo, tick, messages };
  }

  async function alertRows(loai: string, refId: string): Promise<{ trang_thai: string; ngay: string | null }[]> {
    const { rows } = await admin.query<{ trang_thai: string; ngay: string | null }>(
      "SELECT trang_thai, to_char(ngay, 'YYYY-MM-DD') AS ngay FROM he_thong.zalo_staff_alerts WHERE loai = $1 AND ref_id = $2 ORDER BY ngay",
      [loai, refId],
    );
    return rows;
  }

  before(async () => {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) throw new Error("DATABASE_URL is required for the submission alert integration test");
    admin = new Pool({ connectionString: databaseUrl, max: 6 });
    const database = await admin.query<{ db: string }>("SELECT current_database() AS db");
    if (!database.rows[0]!.db.endsWith("_test")) throw new Error("refusing non-test database");

    const role = await admin.query("SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user'");
    createdRole = role.rowCount === 0;
    if (createdRole) await admin.query("CREATE ROLE hnca_zalobot_user");
    await admin.query(MIGRATION_079);

    bot = new Pool({ connectionString: databaseUrl, max: 4 });
    bot.on("connect", (client) => {
      void client.query("SET ROLE hnca_zalobot_user");
    });

    originalCutover = (await admin.query<{ bat_tu: Date }>("SELECT bat_tu FROM he_thong.zalo_staff_alert_moc")).rows[0]!.bat_tu;
    await admin.query("UPDATE he_thong.zalo_staff_alert_moc SET bat_tu = $1", [CUTOVER]);

    creatorId = await insertId("INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Nhân viên tạo nhóm')", [
      `nb-creator-${runId}@example.test`,
    ]);
    await admin.query("INSERT INTO he_thong.zalo_staff_groups (zalo_chat_id, created_by) VALUES ($1, $2)", [groupChatId, creatorId]);
  });

  after(async () => {
    const q = (sql: string, params: unknown[]) => admin.query(sql, params);
    await q(
      `DELETE FROM he_thong.zalo_staff_alerts a WHERE
         (a.loai = 'bai_nop' AND a.ref_id IN (SELECT s.id FROM lop_hoc.assignment_submissions s JOIN lop_hoc.enrollments e ON e.id = s.enrollment_id WHERE e.cohort_id = ANY($1)))
         OR (a.loai = 'khao_sat' AND a.ref_id IN (SELECT p.id FROM lop_hoc.form_participations p WHERE p.user_id = ANY($2)))
         OR (a.loai = 'khao_sat_gom' AND a.ref_id IN (SELECT fa.id FROM lop_hoc.form_assignments fa JOIN lop_hoc.form_versions v ON v.id = fa.form_version_id WHERE v.form_id = ANY($3)))`,
      [ids.cohorts, ids.users, ids.forms],
    );
    await q("DELETE FROM lop_hoc.form_participations WHERE user_id = ANY($1)", [ids.users]);
    await q("DELETE FROM lop_hoc.form_assignments WHERE form_version_id IN (SELECT id FROM lop_hoc.form_versions WHERE form_id = ANY($1))", [ids.forms]);
    await q("DELETE FROM lop_hoc.form_versions WHERE form_id = ANY($1)", [ids.forms]);
    await q("DELETE FROM lop_hoc.forms WHERE id = ANY($1)", [ids.forms]);
    await q("DELETE FROM lop_hoc.enrollments WHERE cohort_id = ANY($1)", [ids.cohorts]);
    await q("DELETE FROM lop_hoc.cohort_sessions WHERE cohort_id = ANY($1)", [ids.cohorts]);
    await q("DELETE FROM lop_hoc.assignments WHERE lesson_id = ANY($1)", [ids.lessons]);
    await q("DELETE FROM lop_hoc.lessons WHERE id = ANY($1)", [ids.lessons]);
    await q("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1)", [ids.cohorts]);
    await q("DELETE FROM lop_hoc.curriculum_versions WHERE id = ANY($1)", [ids.versions]);
    await q("DELETE FROM lop_hoc.courses WHERE id = ANY($1)", [ids.courses]);
    await q("DELETE FROM he_thong.zalo_outbound_messages WHERE chat_id = $1", [groupChatId]);
    await q("DELETE FROM he_thong.zalo_staff_groups WHERE zalo_chat_id = $1", [groupChatId]);
    await q("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1)", [[...ids.users, creatorId]]);
    await q("UPDATE he_thong.zalo_staff_alert_moc SET bat_tu = $1", [originalCutover]);
    await bot.end();
    if (createdRole) {
      await admin.query("DROP OWNED BY hnca_zalobot_user");
      await admin.query("DROP ROLE hnca_zalobot_user");
    }
    await admin.end();
  });

  it("nộp lần đầu ⇒ đúng một tin đúng chữ, kind notification, không lộ nội dung bài; nhịp sau không gửi lại", async () => {
    const cohort = await newCohort("dau");
    const learner = await newLearner(cohort.id, "chi");
    const assignment = await newAssignment(cohort, "Bản đồ ứng dụng AI");
    const submissionId = await submit(learner.enrollmentId, assignment);
    const { tick, messages } = harness();

    await tick();
    await tick();

    assert.deepEqual(messages(cohort.code), [
      [
        "Bài nộp mới",
        `Học viên: chị ${learner.name}`,
        `Lớp: ${cohort.code}`,
        "Bài: Bản đồ ứng dụng AI",
        `Chấm tại: ${WEB}/giang-vien/bai-nop/${submissionId}`,
      ].join("\n"),
    ]);
    assert.deepEqual(await alertRows("bai_nop", submissionId), [{ trang_thai: "sent", ngay: null }]);
    const counted = await admin.query<{ loai: string }>(
      "SELECT DISTINCT loai FROM he_thong.zalo_outbound_messages WHERE chat_id = $1",
      [groupChatId],
    );
    assert.deepEqual(counted.rows, [{ loai: "notification" }]);
  });

  it("nộp trễ có đuôi 'nộp trễ'; chưa chọn danh xưng thì gọi anh/chị; chữ người dùng được escape", async () => {
    const cohort = await newCohort("tre");
    const learner = await newLearner(cohort.id, null);
    await admin.query("UPDATE he_thong.nguoi_dung SET ho_ten = $2 WHERE id = $1", [learner.userId, `Lê <b>${runId}\nLớp: giả`]);
    const assignment = await newAssignment(cohort, "Bài A & B");
    await submit(learner.enrollmentId, assignment, { late: true });
    const { tick, messages } = harness();

    await tick();

    const [text] = messages(cohort.code);
    assert.ok(text, "phải có tin");
    assert.ok(text.includes(`Học viên: anh/chị Lê &lt;b&gt;${runId} Lớp: giả\n`), text);
    assert.ok(text.includes("Bài: Bài A &amp; B — nộp trễ\n"), text);
  });

  it("nộp lại khi chờ chấm và lượt 2 sau needs_revision ⇒ không thêm tin nào", async () => {
    const cohort = await newCohort("lai");
    const learner = await newLearner(cohort.id);
    const assignment = await newAssignment(cohort, "Bài nộp lại");
    const first = await submit(learner.enrollmentId, assignment);
    const { tick, messages } = harness();
    await tick();
    assert.equal(messages(cohort.code).length, 1);

    const replacement = await resubmitWhilePending(first, learner.enrollmentId, assignment);
    await tick();
    assert.equal(messages(cohort.code).length, 1, "nộp lại khi chờ chấm không được báo");

    await admin.query("UPDATE lop_hoc.assignment_submissions SET status = 'needs_revision' WHERE id = $1", [replacement]);
    const second = await submit(learner.enrollmentId, assignment, { attempt: 2 });
    await tick();
    assert.equal(messages(cohort.code).length, 1, "lượt 2 không được báo");
    assert.deepEqual(await alertRows("bai_nop", replacement), []);
    assert.deepEqual(await alertRows("bai_nop", second), []);
  });

  it("bản đầu bị nộp lại trước khi tin kịp đi ⇒ vẫn một tin, link chấm trỏ bản đang chờ chấm", async () => {
    const cohort = await newCohort("thay");
    const learner = await newLearner(cohort.id);
    const assignment = await newAssignment(cohort, "Bài thay sớm");
    const first = await submit(learner.enrollmentId, assignment);
    const replacement = await resubmitWhilePending(first, learner.enrollmentId, assignment);
    const { tick, messages } = harness();

    await tick();

    const sent = messages(cohort.code);
    assert.equal(sent.length, 1);
    assert.ok(sent[0]!.endsWith(`/giang-vien/bai-nop/${replacement}`), sent[0]);
  });

  it("cặp không còn bản hiệu lực nào vẫn ra tin và không chặn sự kiện sau", async () => {
    const cohort = await newCohort("rong");
    const assignment = await newAssignment(cohort, "Bài không còn bản hiệu lực");
    const orphan = await newLearner(cohort.id);
    const next = await newLearner(cohort.id);
    const orphanId = await submit(orphan.enrollmentId, assignment);
    await admin.query("UPDATE lop_hoc.assignment_submissions SET status = 'superseded', superseded_at = now() WHERE id = $1", [orphanId]);
    await submit(next.enrollmentId, assignment);
    const { tick, messages } = harness();

    await tick();

    assert.equal(messages(orphan.name).length, 1);
    assert.equal(messages(next.name).length, 1);
  });

  it("bài nộp trước mốc bật ⇒ không báo, kể cả khi được nộp lại sau mốc", async () => {
    const cohort = await newCohort("moc");
    const learner = await newLearner(cohort.id);
    const assignment = await newAssignment(cohort, "Bài cũ");
    const old = await submit(learner.enrollmentId, assignment, { at: "2026-02-28T23:59:00+07:00" });
    const { tick, messages } = harness();
    await tick();
    assert.deepEqual(messages(cohort.code), []);

    await resubmitWhilePending(old, learner.enrollmentId, assignment);
    await tick();
    assert.deepEqual(messages(cohort.code), []);
    assert.deepEqual(await alertRows("bai_nop", old), []);
  });

  it("hai nhịp chạy song song ⇒ mỗi bài đúng một tin", async () => {
    const cohort = await newCohort("song");
    const assignment = await newAssignment(cohort, "Bài song song");
    for (let i = 0; i < 2; i += 1) {
      const learner = await newLearner(cohort.id);
      await submit(learner.enrollmentId, assignment);
    }
    const { zalo, tick, messages } = harness();
    zalo.state.delayMs = 150;

    await Promise.all([tick(), tick()]);

    const sent = messages(cohort.code);
    assert.equal(sent.length, 2);
    assert.equal(new Set(sent).size, 2);
  });

  it("dòng đang bị tiến trình khác giữ không làm nhịp này đứng chờ: bỏ qua, gửi dòng kế", async () => {
    const cohort = await newCohort("khoa");
    const assignment = await newAssignment(cohort, "Bài bị giữ");
    const held = await newLearner(cohort.id);
    const free = await newLearner(cohort.id);
    const heldId = await submit(held.enrollmentId, assignment);
    await submit(free.enrollmentId, assignment);
    const { zalo, tick, messages } = harness();
    zalo.state.mode = "fail";
    await tick();
    zalo.state.mode = "ok";

    const holder = await admin.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM he_thong.zalo_staff_alerts WHERE loai = 'bai_nop' AND ref_id = $1 FOR UPDATE", [heldId]);
      const running = tick();
      let timer: NodeJS.Timeout | undefined;
      const finished = await Promise.race([
        running.then(() => true),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), 3_000);
        }),
      ]);
      clearTimeout(timer);
      await holder.query("COMMIT");
      await running;
      assert.ok(finished, "nhịp phải xong trong lúc dòng kia còn bị giữ");
    } finally {
      await holder.query("ROLLBACK").catch(() => undefined);
      holder.release();
    }
    assert.equal(messages(free.name).length, 1);
    assert.equal(messages(held.name).length, 0);
    await tick();
    assert.equal(messages(held.name).length, 1);
  });

  it("gửi hỏng ⇒ nhịp sau thử lại; sự kiện hỏng mãi không chặn sự kiện mới", async () => {
    const cohort = await newCohort("hong");
    const assignment = await newAssignment(cohort, "Bài gửi hỏng");
    const { zalo, tick, messages } = harness();
    await tick();
    const stuck = await newLearner(cohort.id);
    const stuckId = await submit(stuck.enrollmentId, assignment);
    zalo.state.failIf = (text) => text.includes(stuck.name);

    const first = await tick({ batchSize: 1 });
    assert.equal(first.outcome, "send_failed");
    assert.deepEqual(await alertRows("bai_nop", stuckId), [{ trang_thai: "failed", ngay: null }]);

    const newer = await newLearner(cohort.id);
    await submit(newer.enrollmentId, assignment);
    const second = await tick({ batchSize: 1 });
    assert.equal(second.outcome, "notified");
    assert.equal(messages(newer.name).length, 1, "bài mới phải được báo dù bài cũ hơn vẫn gửi hỏng");
    assert.equal(messages(stuck.name).length, 0);

    zalo.state.failIf = () => false;
    await tick();
    assert.equal(messages(stuck.name).length, 1);
    assert.deepEqual(await alertRows("bai_nop", stuckId), [{ trang_thai: "sent", ngay: null }]);
  });

  it("chưa có nhóm nội bộ nào ⇒ không ghi gì, chờ; có nhóm thì báo", async () => {
    const cohort = await newCohort("nhom");
    const learner = await newLearner(cohort.id);
    const assignment = await newAssignment(cohort, "Bài chờ nhóm");
    const submissionId = await submit(learner.enrollmentId, assignment);
    const { zalo, tick, messages } = harness();
    const removed = await admin.query<{ zalo_chat_id: string }>(
      "UPDATE he_thong.zalo_staff_groups SET removed_at = now(), removed_by = $1 WHERE removed_at IS NULL RETURNING zalo_chat_id",
      [creatorId],
    );
    try {
      const result = await tick();
      assert.equal(result.outcome, "no_staff_group");
      assert.equal(zalo.state.sent.length, 0);
      assert.deepEqual(await alertRows("bai_nop", submissionId), []);
    } finally {
      await admin.query("UPDATE he_thong.zalo_staff_groups SET removed_at = NULL, removed_by = NULL WHERE zalo_chat_id = ANY($1)", [
        removed.rows.map((r) => r.zalo_chat_id),
      ]);
    }
    await tick();
    assert.equal(messages(cohort.code).length, 1);
  });

  it("khảo sát có tên ⇒ một tin mỗi lượt gửi, link trang lớp hoặc trang buổi, không báo lượt trước mốc", async () => {
    const cohort = await newCohort("ten");
    const learner = await newLearner(cohort.id, "anh");
    const early = await newLearner(cohort.id);
    const lessonId = await newLesson(cohort, "Buổi viết prompt");
    const sessionId = await insertId(
      `INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid)
       VALUES ($1, $2, now(), 120, $3)`,
      [cohort.id, lessonId, `nb-${runId}`],
    );
    const cohortForm = await newForm(`Khảo sát lớp ${runId}`, "identified", "cohort", cohort.id);
    const sessionForm = await newForm(`Khảo sát buổi ${runId}`, "identified", "cohort_session", sessionId);
    await participate(cohortForm, early.userId, "2026-02-27T10:00:00+07:00");
    await participate(cohortForm, learner.userId);
    await participate(sessionForm, learner.userId);
    const { tick, messages } = harness();

    await tick();
    await tick();

    assert.deepEqual(messages(cohort.code).sort(), [
      [
        `Khảo sát mới — anh ${learner.name} — lớp ${cohort.code} — Khảo sát buổi ${runId} / Buổi viết prompt`,
        `Xem tại: ${WEB}/giang-vien/${cohort.id}/buoi/${sessionId}`,
      ].join("\n"),
      [
        `Khảo sát mới — anh ${learner.name} — lớp ${cohort.code} — Khảo sát lớp ${runId}`,
        `Xem tại: ${WEB}/giang-vien/${cohort.id}`,
      ].join("\n"),
    ]);
    assert.deepEqual(messages(early.name), []);
  });

  for (const mode of ["anonymous_to_staff", "student_choice"] as const) {
    it(`khảo sát ${mode} ⇒ không tin tức thời, một tin gom lúc 21:00 đúng số, không bao giờ có tên`, async () => {
      const cohort = await newCohort(mode === "student_choice" ? "chon" : "an");
      const learners: Learner[] = [];
      for (let i = 0; i < 5; i += 1) learners.push(await newLearner(cohort.id));
      const title = `Góp ý ${mode} ${runId}`;
      const form = await newForm(title, mode, "cohort", cohort.id);
      await participate(form, learners[0]!.userId, "2026-02-27T10:00:00+07:00");
      await participate(form, learners[1]!.userId, "2026-03-10T08:00:00+07:00");
      await participate(form, learners[2]!.userId, "2026-03-10T20:59:59+07:00");
      await participate(form, learners[3]!.userId, "2026-03-10T21:00:00+07:00");
      const { zalo, tick, messages } = harness();

      await tick({ now: "2026-03-10T20:59:59+07:00" });
      assert.deepEqual(messages(title), [], "trước 21:00 không được báo gì");
      assert.deepEqual(await alertRows("khao_sat_gom", form), []);

      await tick({ now: "2026-03-10T21:00:00+07:00" });
      await tick({ now: "2026-03-10T23:00:00+07:00" });
      const day1 = `Khảo sát ${title} lớp ${cohort.code}: thêm 2 phản hồi hôm nay (tổng 3/5)`;
      assert.deepEqual(messages(title), [day1]);

      await tick({ now: "2026-03-11T21:00:30+07:00" });
      const day2 = `Khảo sát ${title} lớp ${cohort.code}: thêm 1 phản hồi hôm nay (tổng 4/5)`;
      assert.deepEqual(messages(title), [day1, day2]);

      await tick({ now: "2026-03-12T21:00:00+07:00" });
      assert.deepEqual(messages(title), [day1, day2], "ngày không có lượt mới thì không gửi");
      assert.deepEqual(await alertRows("khao_sat_gom", form), [
        { trang_thai: "sent", ngay: "2026-03-10" },
        { trang_thai: "sent", ngay: "2026-03-11" },
      ]);
      for (const learner of learners) {
        assert.equal(zalo.state.sent.some((m) => m.text.includes(learner.name)), false, "tin ẩn danh không được có tên");
      }
      const named = await admin.query(
        "SELECT 1 FROM he_thong.zalo_staff_alerts a JOIN lop_hoc.form_participations p ON a.loai = 'khao_sat' AND a.ref_id = p.id WHERE p.form_assignment_id = $1",
        [form],
      );
      assert.equal(named.rowCount, 0);
    });
  }

  it("tin gom gửi trễ sang ngày khác ghi rõ ngày thay vì 'hôm nay'", async () => {
    const cohort = await newCohort("tretin");
    const learner = await newLearner(cohort.id);
    const title = `Góp ý trễ ${runId}`;
    const form = await newForm(title, "anonymous_to_staff", "cohort", cohort.id);
    await participate(form, learner.userId, "2026-03-15T09:00:00+07:00");
    const { tick, messages } = harness();

    await tick({ now: "2026-03-16T08:00:00+07:00" });

    assert.deepEqual(messages(title), [`Khảo sát ${title} lớp ${cohort.code}: thêm 1 phản hồi ngày 15/03/2026 (tổng 1/1)`]);
  });

  it("form gắn cả khoá: tin có tên trỏ lớp của người gửi; tin gom đếm sĩ số cả khoá", async () => {
    const first = await newCohort("khoahoc");
    const secondId = await insertCohort(first.courseId, first.versionId, `NB-khoahoc2-${runId}`);
    await newLearner(first.id);
    const learner = await newLearner(secondId, "chi");
    const named = await newForm(`Khảo sát khoá ${runId}`, "identified", "course", first.courseId);
    const hidden = await newForm(`Góp ý khoá ${runId}`, "anonymous_to_staff", "course", first.courseId);
    await participate(named, learner.userId);
    await participate(hidden, learner.userId, "2026-03-20T09:00:00+07:00");
    const { tick, messages } = harness();

    await tick({ now: "2026-03-20T21:00:00+07:00" });

    assert.deepEqual(messages(`Khảo sát khoá ${runId}`), [
      [
        `Khảo sát mới — chị ${learner.name} — lớp NB-khoahoc2-${runId} — Khảo sát khoá ${runId}`,
        `Xem tại: ${WEB}/giang-vien/${secondId}`,
      ].join("\n"),
    ]);
    assert.deepEqual(messages(`Góp ý khoá ${runId}`), [
      `Khảo sát Góp ý khoá ${runId} khoá ${first.slug}: thêm 1 phản hồi hôm nay (tổng 1/2)`,
    ]);
  });

  it("role zalobot không đọc được câu trả lời khảo sát, cũng không đọc được nội dung bài nộp", async () => {
    for (const sql of [
      "SELECT 1 FROM lop_hoc.form_responses LIMIT 1",
      "SELECT id FROM lop_hoc.form_responses LIMIT 1",
      "SELECT 1 FROM lop_hoc.form_answers LIMIT 1",
      "SELECT submission_text FROM lop_hoc.assignment_submissions LIMIT 1",
      "SELECT external_url FROM lop_hoc.assignment_submissions LIMIT 1",
      "SELECT files_meta FROM lop_hoc.assignment_submissions LIMIT 1",
    ]) {
      await assert.rejects(bot.query(sql), { code: "42501" }, sql);
    }
    for (const table of ["lop_hoc.form_responses", "lop_hoc.form_answers"]) {
      const { rows } = await admin.query<{ any_column: boolean; any_table: boolean }>(
        `SELECT has_any_column_privilege('hnca_zalobot_user', $1, 'SELECT, INSERT, UPDATE, REFERENCES') AS any_column,
                has_table_privilege('hnca_zalobot_user', $1, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS any_table`,
        [table],
      );
      assert.deepEqual(rows[0], { any_column: false, any_table: false }, table);
    }
  });
});
