import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import pg from "pg";
import { createOutboundSender } from "./outbound.js";
import type { ZaloBotApi } from "./types.js";
import { runWebsiteOrderAlertTick } from "./website-order-alert.js";

const { Pool } = pg;
const MIGRATION_045 = readFileSync(
  new URL("../../../db/migrations/045_website_order_inbox_review.sql", import.meta.url),
  "utf8",
);
const WEB = "https://web.hnca.test";
const runId = randomUUID().slice(0, 8);

interface SentMessage {
  chatId: string;
  text: string;
}

/**
 * Zalo giả: ghi mọi tin gửi đi; `mode` quyết định trả ok hay lỗi; `failIf` cho lỗi riêng những tin khớp;
 * `delayMs` giữ tin lại để hai nhịp chồng nhau.
 */
function fakeZalo() {
  const state = {
    mode: "ok" as "ok" | "fail",
    failIf: (_text: string): boolean => false,
    delayMs: 0,
    sent: [] as SentMessage[],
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

describe("Vòng báo đơn website cần xử lý (Postgres thật, vòng chạy bằng hnca_zalobot_user, Zalo giả)", () => {
  let admin: pg.Pool;
  let bot: pg.Pool;
  let createdRole = false;
  let creatorId: string;
  const groups = { activeA: `wo-alert-a-${runId}`, activeB: `wo-alert-b-${runId}`, removed: `wo-alert-removed-${runId}` };
  const orderCodes: string[] = [];

  async function insertParked(
    reason = "cohort_full",
    overrides: { code?: string; maLop?: string } = {},
  ): Promise<{ id: string; code: string }> {
    const code = overrides.code ?? `WO-ALERT-${runId}-${orderCodes.length}`;
    orderCodes.push(code);
    const payload = {
      ma_don_hang: code,
      ma_lop: overrides.maLop ?? " K-ALERT-01 ",
      ho_ten: "Nguyễn Thị Riêng Tư",
      email: `rieng.tu.${runId}@gmail.com`,
      sdt: "0987654321",
    };
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO dang_ky.website_order_inbox (ma_don_hang, payload, payload_hash, trang_thai, ly_do_review)
       VALUES ($1, $2::jsonb, 'h', 'needs_review', $3) RETURNING id`,
      [code, JSON.stringify(payload), reason],
    );
    return { id: rows[0].id, code };
  }

  async function notifiedAt(id: string): Promise<Date | null> {
    const { rows } = await admin.query<{ staff_notified_at: Date | null }>(
      "SELECT staff_notified_at FROM dang_ky.website_order_inbox WHERE id = $1",
      [id],
    );
    return rows[0].staff_notified_at;
  }

  function messagesFor(sent: SentMessage[], code: string): SentMessage[] {
    return sent.filter((m) => m.text.includes(`Mã đơn: ${code}\n`));
  }

  before(async () => {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) throw new Error("DATABASE_URL is required for the website order alert integration test");
    admin = new Pool({ connectionString: databaseUrl, max: 6 });
    const database = await admin.query<{ db: string }>("SELECT current_database() AS db");
    if (!database.rows[0].db.endsWith("_test")) throw new Error("refusing non-test database");

    const role = await admin.query("SELECT 1 FROM pg_roles WHERE rolname = 'hnca_zalobot_user'");
    createdRole = role.rowCount === 0;
    if (createdRole) await admin.query("CREATE ROLE hnca_zalobot_user");
    await admin.query(MIGRATION_045);

    bot = new Pool({ connectionString: databaseUrl, max: 4 });
    bot.on("connect", (client) => {
      void client.query("SET ROLE hnca_zalobot_user");
    });

    const creator = await admin.query<{ id: string }>(
      "INSERT INTO he_thong.nguoi_dung (email, ho_ten) VALUES ($1, 'Alert creator') RETURNING id",
      [`wo-alert-${runId}@example.test`],
    );
    creatorId = creator.rows[0].id;
    await admin.query(
      `INSERT INTO he_thong.zalo_staff_groups (zalo_chat_id, created_by, removed_at, removed_by)
       VALUES ($1, $4, NULL, NULL), ($2, $4, NULL, NULL), ($3, $4, now(), $4)`,
      [groups.activeA, groups.activeB, groups.removed, creatorId],
    );
  });

  after(async () => {
    await admin.query("DELETE FROM dang_ky.website_order_inbox WHERE ma_don_hang = ANY($1)", [orderCodes]);
    await admin.query("DELETE FROM he_thong.zalo_outbound_messages WHERE chat_id = ANY($1)", [Object.values(groups)]);
    await admin.query("DELETE FROM he_thong.zalo_staff_groups WHERE zalo_chat_id = ANY($1)", [Object.values(groups)]);
    await admin.query("DELETE FROM he_thong.nguoi_dung WHERE id = $1", [creatorId]);
    await bot.end();
    if (createdRole) {
      await admin.query("DROP OWNED BY hnca_zalobot_user");
      await admin.query("DROP ROLE hnca_zalobot_user");
    }
    await admin.end();
  });

  it("gửi mỗi nhóm đang hoạt động đúng một tin, bỏ qua nhóm đã gỡ, đánh dấu đã báo", async () => {
    const zalo = fakeZalo();
    const order = await insertParked("cohort_full");
    const send = createOutboundSender({ pool: admin, zaloClient: zalo.client });

    await runWebsiteOrderAlertTick({ pool: bot, send, webBaseUrl: WEB, batchSize: 50 });

    const mine = messagesFor(zalo.state.sent, order.code);
    assert.deepEqual(mine.map((m) => m.chatId).filter((id) => Object.values(groups).includes(id)).sort(), [groups.activeA, groups.activeB]);
    assert.equal(zalo.state.sent.filter((m) => m.chatId === groups.removed).length, 0);
    assert.notEqual(await notifiedAt(order.id), null);
    const counted = await admin.query(
      "SELECT count(*)::int AS n FROM he_thong.zalo_outbound_messages WHERE chat_id = ANY($1) AND loai = 'notification'",
      [[groups.activeA, groups.activeB]],
    );
    assert.ok(counted.rows[0].n >= 2);

    await runWebsiteOrderAlertTick({ pool: bot, send, webBaseUrl: WEB, batchSize: 50 });
    assert.equal(messagesFor(zalo.state.sent, order.code).length, mine.length, "đơn đã báo không được báo lại");
  });

  it("tin chỉ có mã đơn, mã lớp, lý do tiếng Việt và đường dẫn — không họ tên, email, số điện thoại", async () => {
    const zalo = fakeZalo();
    const order = await insertParked("phone_taken");
    const send = createOutboundSender({ pool: admin, zaloClient: zalo.client });

    await runWebsiteOrderAlertTick({ pool: bot, send, webBaseUrl: `${WEB}/`, batchSize: 50 });

    const text = messagesFor(zalo.state.sent, order.code).find((m) => m.chatId === groups.activeA)?.text;
    assert.ok(text, "nhóm A phải nhận tin");
    assert.equal(
      text,
      [
        "Đơn website đã thanh toán cần xử lý",
        `Mã đơn: ${order.code}`,
        "Mã lớp: K-ALERT-01",
        "Lý do: Số điện thoại đã thuộc tài khoản khác",
        `Xử lý tại: ${WEB}/quan-tri/don-website`,
      ].join("\n"),
    );
    for (const pii of ["Nguyễn Thị Riêng Tư", `rieng.tu.${runId}@gmail.com`, "0987654321", "987654321"]) {
      assert.equal(text.includes(pii), false, "tin không được chứa dữ liệu cá nhân");
    }
  });

  it("mọi lượt gửi hỏng ⇒ staff_notified_at vẫn NULL, nhịp sau gửi lại và đánh dấu", async () => {
    const zalo = fakeZalo();
    const order = await insertParked("already_enrolled");
    const send = createOutboundSender({ pool: admin, zaloClient: zalo.client });

    zalo.state.mode = "fail";
    const failed = await runWebsiteOrderAlertTick({ pool: bot, send, webBaseUrl: WEB, batchSize: 50 });
    assert.equal(failed.outcome, "send_failed");
    assert.equal(await notifiedAt(order.id), null);
    assert.equal(messagesFor(zalo.state.sent, order.code).length, 0);

    zalo.state.mode = "ok";
    await runWebsiteOrderAlertTick({ pool: bot, send, webBaseUrl: WEB, batchSize: 50 });
    assert.notEqual(await notifiedAt(order.id), null);
    const mine = messagesFor(zalo.state.sent, order.code).filter((m) => m.chatId === groups.activeA || m.chatId === groups.activeB);
    assert.equal(mine.length, 2);
  });

  it("hai vòng chạy song song ⇒ mỗi nhóm nhận mỗi đơn đúng một lần", async () => {
    const zalo = fakeZalo();
    zalo.state.delayMs = 150;
    const first = await insertParked("cohort_not_found");
    const second = await insertParked("cohort_not_enrollable");
    const send = createOutboundSender({ pool: admin, zaloClient: zalo.client });

    await Promise.all([
      runWebsiteOrderAlertTick({ pool: bot, send, webBaseUrl: WEB, batchSize: 50 }),
      runWebsiteOrderAlertTick({ pool: bot, send, webBaseUrl: WEB, batchSize: 50 }),
    ]);

    for (const order of [first, second]) {
      const perGroup = [groups.activeA, groups.activeB].map(
        (chatId) => messagesFor(zalo.state.sent, order.code).filter((m) => m.chatId === chatId).length,
      );
      assert.deepEqual(perGroup, [1, 1], `đơn ${order.code} phải đến mỗi nhóm đúng một lần`);
      assert.notEqual(await notifiedAt(order.id), null);
    }
  });

  it("mã đơn và mã lớp từ website đối tác được escape cho parse_mode html", async () => {
    const zalo = fakeZalo();
    const order = await insertParked("cohort_full", { code: `WO-ESC-${runId}-<b>&x`, maLop: "A<1>&B" });
    const send = createOutboundSender({ pool: admin, zaloClient: zalo.client });

    await runWebsiteOrderAlertTick({ pool: bot, send, webBaseUrl: WEB, batchSize: 50 });

    const text = zalo.state.sent.find((m) => m.chatId === groups.activeA && m.text.includes(`WO-ESC-${runId}`))?.text;
    assert.ok(text, "nhóm A phải nhận tin");
    assert.ok(text.includes(`Mã đơn: WO-ESC-${runId}-&lt;b&gt;&amp;x\n`), text);
    assert.ok(text.includes("Mã lớp: A&lt;1&gt;&amp;B\n"), text);
    assert.equal(text.includes("<b>"), false);
    assert.notEqual(await notifiedAt(order.id), null);
  });

  it("đơn gửi hỏng mãi không chặn đơn mới hơn ở nhịp sau", async () => {
    const zalo = fakeZalo();
    const send = createOutboundSender({ pool: admin, zaloClient: zalo.client });
    // Báo hết đơn chờ sẵn trong DB test để hai nhịp một-đơn dưới đây chỉ thấy hai đơn của ca này.
    await runWebsiteOrderAlertTick({ pool: bot, send, webBaseUrl: WEB, batchSize: 500 });
    const stuck = await insertParked("cohort_full");
    const newer = await insertParked("phone_taken");
    zalo.state.failIf = (text) => text.includes(`Mã đơn: ${stuck.code}\n`);

    const first = await runWebsiteOrderAlertTick({ pool: bot, send, webBaseUrl: WEB, batchSize: 1 });
    assert.equal(first.outcome, "send_failed");
    assert.equal(await notifiedAt(stuck.id), null);

    const second = await runWebsiteOrderAlertTick({ pool: bot, send, webBaseUrl: WEB, batchSize: 1 });
    assert.equal(second.outcome, "notified");
    assert.notEqual(await notifiedAt(newer.id), null, "đơn mới phải được báo dù đơn cũ hơn vẫn gửi hỏng");
    assert.equal(messagesFor(zalo.state.sent, newer.code).filter((m) => m.chatId === groups.activeA).length, 1);

    zalo.state.failIf = () => false;
    await runWebsiteOrderAlertTick({ pool: bot, send, webBaseUrl: WEB, batchSize: 1 });
    assert.notEqual(await notifiedAt(stuck.id), null, "đơn gửi hỏng vẫn được thử lại khi Zalo nhận");
  });
});
