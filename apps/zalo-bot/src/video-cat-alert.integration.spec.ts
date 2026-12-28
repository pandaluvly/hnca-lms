import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import pg from "pg";
import { createOutboundSender, type OutboundSendResult } from "./outbound.js";
import { runVideoCatAlertTick } from "./video-cat-alert.js";
import type { ZaloBotApi } from "./types.js";

const { Pool } = pg;
const WEB = "https://app.hnca.test";
const runId = randomUUID().slice(0, 8);
const GRANT_LOCK_KEY = 7_250_924_001;
const ZALOBOT_GRANT_MIGRATIONS = [
  "022_zalo_group_cohorts_outbound.sql",
  "081_zoom_video_cat.sql",
].map((name) => readFileSync(
  new URL(`../../../db/migrations/${name}`, import.meta.url),
  "utf8",
).replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, ""));

interface SentMessage { chatId: string; text: string }

function fakeZalo(failChats: Set<string> = new Set()) {
  const sent: SentMessage[] = [];
  const client: ZaloBotApi = {
    async getMe() { return { ok: true }; },
    async sendMessage(params) {
      if (failChats.has(params.chat_id)) return { ok: false };
      sent.push({ chatId: params.chat_id, text: params.text });
      return { ok: true, result: { message_id: randomUUID() } };
    },
  };
  return { sent, client };
}

describe("tin Zalo cắt video (Postgres thật, role hnca_zalobot_user)", () => {
  let admin: pg.Pool;
  let bot: pg.Pool;
  let grantLockClient: pg.PoolClient | undefined;
  const userIds: string[] = [];
  const chatIds: string[] = [];
  const sessionIds: string[] = [];
  const cohortIds: string[] = [];
  let courseId: string;
  let versionId: string;
  let lessonId: string;
  let seedCount = 0;

  async function seedUser(role: string | null, options: { linked?: boolean; unlinked?: boolean } = {}) {
    const index = userIds.length;
    const user = await admin.query<{ id: string }>(
      "INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, $2) RETURNING id",
      [`vc-${runId}-${index}@example.test`, `Người duyệt ${index}`],
    );
    const userId = user.rows[0]!.id;
    userIds.push(userId);
    if (role) await admin.query("INSERT INTO he_thong.user_roles (user_id, role) VALUES ($1, $2)", [userId, role]);
    const chatId = `vc-${runId}-${index}`;
    chatIds.push(chatId);
    if (options.linked !== false) {
      await admin.query(
        "INSERT INTO he_thong.zalo_links (user_id, zalo_user_id, linked_via, unlinked_at) VALUES ($1, $2, 'test', $3)",
        [userId, chatId, options.unlinked ? new Date() : null],
      );
    }
    return { userId, chatId };
  }

  async function seedVideo(fields: Record<string, unknown>) {
    const suffix = `${runId}-${seedCount++}`;
    const cohort = await admin.query<{ id: string }>(
      `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, capacity, start_date, status)
       VALUES ($1, $2, $3, $4, 30, CURRENT_DATE, 'upcoming') RETURNING id`,
      [courseId, versionId, `VC-${suffix}`, `Lớp VC ${suffix}`],
    );
    const cohortId = cohort.rows[0]!.id;
    cohortIds.push(cohortId);
    // 15/12/2026 19:30 giờ VN.
    const session = await admin.query<{ id: string }>(
      `INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, duration_minutes, calendar_event_uid, status)
       VALUES ($1, $2, '2026-12-15T12:30:00Z', 120, $3, 'completed') RETURNING id`,
      [cohortId, lessonId, `vc-${suffix}`],
    );
    const sessionId = session.rows[0]!.id;
    sessionIds.push(sessionId);
    const columns = ["cohort_session_id", ...Object.keys(fields)];
    const values = [sessionId, ...Object.values(fields)];
    await admin.query(
      `INSERT INTO lop_hoc.zoom_video_cat (${columns.join(", ")}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(", ")})`,
      values,
    );
    return { sessionId, cohortId, code: `VC-${suffix}` };
  }

  async function tins(sessionId: string) {
    const { rows } = await admin.query<{ loai: string; dot: number; zalo_chat_id: string; trang_thai: string; failure_reason: string | null }>(
      `SELECT loai, dot, zalo_chat_id, trang_thai, failure_reason FROM he_thong.zalo_video_cat_tin
       WHERE cohort_session_id = $1 ORDER BY zalo_chat_id, loai, dot`,
      [sessionId],
    );
    return rows;
  }

  async function tick(zalo = fakeZalo()) {
    const result = await runVideoCatAlertTick({ pool: bot, send: createOutboundSender({ pool: bot, zaloClient: zalo.client }), webBaseUrl: WEB });
    return { result, sent: zalo.sent.filter((message) => chatIds.includes(message.chatId)) };
  }

  const choDuyet = {
    trang_thai: "cho_duyet",
    so_doan_ghi: 1,
    de_xuat_dau_giay: 760,
    de_xuat_cuoi_giay: 10930,
    cau_dau: "Rồi, mình bắt đầu buổi hôm nay nhé",
    cau_cuoi: "Cảm ơn cả lớp, hẹn gặp buổi sau.",
    ly_do_khong_ro: ["che_do_luon_hoi"],
  };

  before(async () => {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) throw new Error("DATABASE_URL is required for video cat integration tests");
    admin = new Pool({ connectionString: databaseUrl, max: 6 });
    const { rows } = await admin.query<{ db: string }>("SELECT current_database() AS db");
    if (!rows[0]!.db.endsWith("_test")) throw new Error("refusing non-test database");
    grantLockClient = await admin.connect();
    await grantLockClient.query("SELECT pg_advisory_lock($1)", [GRANT_LOCK_KEY]);
    const role = await grantLockClient.query("SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user'");
    if (role.rowCount === 0) await grantLockClient.query("CREATE ROLE hnca_zalobot_user");
    for (const migration of ZALOBOT_GRANT_MIGRATIONS) await grantLockClient.query(migration);
    bot = new Pool({ connectionString: databaseUrl, max: 4, options: "-c role=hnca_zalobot_user" });

    const course = await admin.query<{ id: string }>("INSERT INTO lop_hoc.courses (title, slug) VALUES ($1, $2) RETURNING id", [`VC ${runId}`, `vc-${runId}`]);
    courseId = course.rows[0]!.id;
    const version = await admin.query<{ id: string }>(
      "INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, 'v1', 'GT') RETURNING id",
      [courseId],
    );
    versionId = version.rows[0]!.id;
    const lesson = await admin.query<{ id: string }>(
      "INSERT INTO lop_hoc.lessons (curriculum_version_id, title, order_index) VALUES ($1, 'Bài 5', 5) RETURNING id",
      [versionId],
    );
    lessonId = lesson.rows[0]!.id;
    await admin.query("UPDATE lop_hoc.curriculum_versions SET status = 'published' WHERE id = $1", [versionId]);
  });

  after(async () => {
    if (sessionIds.length) await admin.query("DELETE FROM he_thong.zalo_video_cat_tin WHERE cohort_session_id = ANY($1::bigint[])", [sessionIds]);
    if (chatIds.length) await admin.query("DELETE FROM he_thong.zalo_video_cat_tin WHERE zalo_chat_id = ANY($1)", [chatIds]);
    if (chatIds.length) await admin.query("DELETE FROM he_thong.zalo_outbound_messages WHERE chat_id = ANY($1)", [chatIds]);
    if (sessionIds.length) await admin.query("DELETE FROM lop_hoc.zoom_video_cat WHERE cohort_session_id = ANY($1::bigint[])", [sessionIds]);
    if (sessionIds.length) await admin.query("DELETE FROM lop_hoc.cohort_sessions WHERE id = ANY($1::bigint[])", [sessionIds]);
    if (cohortIds.length) await admin.query("DELETE FROM lop_hoc.cohorts WHERE id = ANY($1::bigint[])", [cohortIds]);
    if (lessonId) await admin.query("DELETE FROM lop_hoc.lessons WHERE id = $1", [lessonId]);
    if (versionId) await admin.query("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [versionId]);
    if (courseId) await admin.query("DELETE FROM lop_hoc.courses WHERE id = $1", [courseId]);
    if (userIds.length) await admin.query("DELETE FROM he_thong.zalo_links WHERE user_id = ANY($1::bigint[])", [userIds]);
    if (userIds.length) await admin.query("DELETE FROM he_thong.user_roles WHERE user_id = ANY($1::bigint[])", [userIds]);
    if (userIds.length) await admin.query("DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])", [userIds]);
    await bot?.end();
    await grantLockClient?.query("SELECT pg_advisory_unlock($1)", [GRANT_LOCK_KEY]).catch(() => undefined);
    grantLockClient?.release();
    await admin?.end();
  });

  it("không có người duyệt nào ⇒ không gửi, không ghi tin", async (t) => {
    const others = await admin.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM he_thong.zalo_links l JOIN he_thong.user_roles r ON r.user_id = l.user_id
       WHERE l.unlinked_at IS NULL AND r.role IN ('academic_admin', 'super_admin')`,
    );
    if (others.rows[0]!.count > 0) {
      t.skip("DB test đang có người duyệt khác");
      return;
    }
    await seedUser("student");
    await seedUser("academic_admin", { unlinked: true });
    const video = await seedVideo(choDuyet);
    const { result, sent } = await tick();
    assert.equal(result.coNguoiNhan, false);
    assert.equal(sent.length, 0);
    assert.deepEqual(await tins(video.sessionId), []);
  });

  it("xin duyệt: chỉ người có vai quản trị + liên kết còn hiệu lực; nhịp sau không gửi trùng; 24 giờ sau nhắc lại đợt +1", async () => {
    const academic = await seedUser("academic_admin");
    const superAdmin = await seedUser("super_admin");
    const student = await seedUser("student");
    const unlinkedAdmin = await seedUser("academic_admin", { unlinked: true });
    const noLinkAdmin = await seedUser("super_admin", { linked: false });
    const video = await seedVideo(choDuyet);

    const first = await tick();
    const toMine = first.sent.filter((message) => message.text.includes(`/buoi/${video.sessionId}#video`));
    assert.deepEqual(toMine.map((message) => message.chatId).sort(), [academic.chatId, superAdmin.chatId].sort());
    for (const other of [student, unlinkedAdmin, noLinkAdmin]) {
      assert.equal(first.sent.some((message) => message.chatId === other.chatId), false);
    }
    const text = toMine[0]!.text;
    assert.ok(text.startsWith(`Video Buổi 5 · ${video.code} (T3, 15/12/2026) đang chờ anh duyệt`), text);
    assert.ok(text.includes('Trả lời "ok"'), text);
    assert.ok(text.endsWith(`${WEB}/quan-tri/${video.cohortId}/buoi/${video.sessionId}#video`), text);
    assert.equal(/\p{Extended_Pictographic}/u.test(text), false);
    assert.deepEqual((await tins(video.sessionId)).map((row) => [row.loai, row.dot, row.trang_thai]), [
      ["xin_duyet", 0, "sent"], ["xin_duyet", 0, "sent"],
    ]);

    const second = await tick();
    assert.equal(second.sent.filter((message) => message.text.includes(`/buoi/${video.sessionId}#`)).length, 0);

    await admin.query(
      "UPDATE he_thong.zalo_video_cat_tin SET sent_at = now() - interval '25 hours', created_at = now() - interval '25 hours' WHERE cohort_session_id = $1 AND zalo_chat_id = $2",
      [video.sessionId, academic.chatId],
    );
    const third = await tick();
    const reminders = third.sent.filter((message) => message.text.includes(`/buoi/${video.sessionId}#`));
    assert.deepEqual(reminders.map((message) => message.chatId), [academic.chatId]);
    assert.ok(reminders[0]!.text.startsWith("Nhắc lại: Video Buổi 5"), reminders[0]!.text);
    assert.equal((await tick()).sent.filter((message) => message.text.includes(`/buoi/${video.sessionId}#`)).length, 0);

    await admin.query(
      "UPDATE he_thong.zalo_video_cat_tin SET sent_at = now() - interval '25 hours', created_at = now() - interval '25 hours' WHERE cohort_session_id = $1 AND zalo_chat_id = $2",
      [video.sessionId, academic.chatId],
    );
    await tick();
    assert.deepEqual(
      (await tins(video.sessionId)).filter((row) => row.zalo_chat_id === academic.chatId).map((row) => [row.loai, row.dot]),
      [["nhac_lai", 1], ["nhac_lai", 2], ["xin_duyet", 0]],
    );

    // Đã duyệt (rời cho_duyet) thì thôi nhắc.
    await admin.query("UPDATE lop_hoc.zoom_video_cat SET trang_thai = 'tim_moc' WHERE cohort_session_id = $1", [video.sessionId]);
    await admin.query("UPDATE he_thong.zalo_video_cat_tin SET sent_at = now() - interval '25 hours', created_at = now() - interval '25 hours' WHERE cohort_session_id = $1", [video.sessionId]);
    assert.equal((await tick()).sent.filter((message) => message.text.includes(`/buoi/${video.sessionId}#`)).length, 0);
  });

  it("thiếu mốc ⇒ không mời trả lời ok, chỉ đưa link", async () => {
    await seedUser("academic_admin");
    const video = await seedVideo({ ...choDuyet, de_xuat_cuoi_giay: null, cau_cuoi: null, ly_do_khong_ro: ["khong_thay_moc_cuoi"] });
    const { sent } = await tick();
    const mine = sent.filter((message) => message.text.includes(`/buoi/${video.sessionId}#`));
    assert.ok(mine.length > 0);
    for (const message of mine) {
      assert.equal(message.text.includes('"ok"'), false, message.text);
      assert.ok(message.text.includes("Chưa tìm thấy câu chào cuối buổi."), message.text);
    }
  });

  it("đã tự mở: chỉ báo buổi mở trong 7 ngày, một lần", async () => {
    await seedUser("super_admin");
    const recent = await seedVideo({ trang_thai: "da_mo", tu_dong: true, mo_luc: new Date(Date.now() - 24 * 3600_000), duyet_dau_giay: 760 });
    const old = await seedVideo({ trang_thai: "da_mo", tu_dong: true, mo_luc: new Date(Date.now() - 8 * 24 * 3600_000), duyet_dau_giay: 760 });
    const first = await tick();
    const recentSent = first.sent.filter((message) => message.text.includes(`/buoi/${recent.sessionId}#`));
    assert.ok(recentSent.length > 0);
    assert.ok(recentSent.every((message) => message.text.includes("đã tự cắt và mở cho học viên. Đầu: 00:12:40, cuối: không cắt.")));
    assert.equal(first.sent.some((message) => message.text.includes(`/buoi/${old.sessionId}#`)), false);
    assert.deepEqual(await tins(old.sessionId), []);
    assert.equal((await tick()).sent.some((message) => message.text.includes(`/buoi/${recent.sessionId}#`)), false);
  });

  it("cắt lỗi: một tin mỗi lượt duyệt; duyệt lại rồi lỗi lần nữa ⇒ tin mới", async () => {
    const reviewer = await seedUser("academic_admin");
    const video = await seedVideo({
      trang_thai: "loi_cat", attempts: 3, duyet_boi: reviewer.userId, duyet_qua: "web",
      duyet_luc: new Date("2026-12-15T15:00:00.400Z"),
    });
    const mine = (sent: SentMessage[]) => sent.filter((message) => message.chatId === reviewer.chatId && message.text.includes(`/buoi/${video.sessionId}#`));
    const first = mine((await tick()).sent);
    assert.equal(first.length, 1);
    assert.ok(first[0]!.text.includes("cắt lỗi 3 lần nên vẫn đang giữ"), first[0]!.text);
    // (a) cùng lượt duyệt: nhịp sau, kể cả số lần thử đổi, không gửi lại.
    await admin.query("UPDATE lop_hoc.zoom_video_cat SET attempts = 4 WHERE cohort_session_id = $1", [video.sessionId]);
    assert.equal(mine((await tick()).sent).length, 0);
    // (b) duyệt lại (duyet_luc mới), cắt lỗi lần nữa với CÙNG số lần thử ⇒ tin mới.
    await admin.query(
      "UPDATE lop_hoc.zoom_video_cat SET duyet_luc = '2026-12-16T08:00:00Z', attempts = 3 WHERE cohort_session_id = $1",
      [video.sessionId],
    );
    const again = mine((await tick()).sent);
    assert.equal(again.length, 1);
    assert.equal(mine((await tick()).sent).length, 0);
    const dots = (await tins(video.sessionId)).filter((row) => row.zalo_chat_id === reviewer.chatId).map((row) => [row.loai, row.dot]);
    assert.deepEqual(dots, [
      ["loi_cat", Math.floor(Date.parse("2026-12-15T15:00:00Z") / 1000)],
      ["loi_cat", Math.floor(Date.parse("2026-12-16T08:00:00Z") / 1000)],
    ]);
  });

  it("cắt lỗi ở lượt tự mở (duyet_luc NULL) ⇒ đợt 0", async () => {
    const reviewer = await seedUser("super_admin");
    const video = await seedVideo({ trang_thai: "loi_cat", tu_dong: true, attempts: 3 });
    await tick();
    assert.deepEqual(
      (await tins(video.sessionId)).filter((row) => row.zalo_chat_id === reviewer.chatId).map((row) => [row.loai, row.dot]),
      [["loi_cat", 0]],
    );
  });

  it("gửi hỏng ⇒ tin failed kèm lý do; trần tháng ⇒ cap", async () => {
    const failing = await seedUser("academic_admin");
    const video = await seedVideo(choDuyet);
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      await tick(fakeZalo(new Set([failing.chatId])));
      const rows = (await tins(video.sessionId)).filter((row) => row.zalo_chat_id === failing.chatId);
      assert.deepEqual(rows.map((row) => [row.loai, row.trang_thai, row.failure_reason]), [["xin_duyet", "failed", "send_failed"]]);

      const capped = await seedVideo(choDuyet);
      await runVideoCatAlertTick({
        pool: bot,
        send: async (): Promise<OutboundSendResult> => ({ ok: false, reason: "cap" }),
        webBaseUrl: WEB,
      });
      const cappedRows = (await tins(capped.sessionId)).filter((row) => row.zalo_chat_id === failing.chatId);
      assert.deepEqual(cappedRows.map((row) => [row.trang_thai, row.failure_reason]), [["failed", "cap"]]);
    } finally {
      console.warn = warn;
    }
  });

  it("hai nhịp đồng thời giành nguyên tử: mỗi (buổi, người) một tin", async () => {
    const reviewer = await seedUser("academic_admin");
    const video = await seedVideo(choDuyet);
    const zalo = fakeZalo();
    const send = createOutboundSender({ pool: bot, zaloClient: zalo.client });
    await Promise.all([
      runVideoCatAlertTick({ pool: bot, send, webBaseUrl: WEB }),
      runVideoCatAlertTick({ pool: bot, send, webBaseUrl: WEB }),
    ]);
    assert.equal(zalo.sent.filter((message) => message.chatId === reviewer.chatId && message.text.includes(`/buoi/${video.sessionId}#`)).length, 1);
  });
});
