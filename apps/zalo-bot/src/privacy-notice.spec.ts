import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type pg from "pg";
import { bootstrap, type BootstrapResult } from "./bootstrap.js";
import { buildPrivacyNotice } from "./privacy-notice.js";
import type { ZaloBotApi } from "./types.js";

/**
 * Nợ N9 — học viên phải được báo là tin nhắn được lưu.
 *
 * Đi qua ĐÚNG `bootstrap()` mà `main.ts` gọi (bài học vòng review 2 của N8: test
 * tự lắp tay chứng minh một cái dây KHÁC với dây chạy thật). Chỉ giả lập 2 biên
 * thật sự ngoài tầm kiểm soát: pool Postgres và Zalo Bot API.
 *
 * SQL của `db.ts` và `privacy-notice.ts` chạy THẬT qua pool giả — pool giả tự
 * giữ danh sách row và tự thực thi khoá kép (chat_id, message_id) của inbox lẫn
 * PRIMARY KEY (chat_id) của bảng chốt `zalo_privacy_notices`, nên đổi câu SQL sai
 * chỗ là test đỏ, không phải xanh giả.
 */
describe("Thông báo lưu dữ liệu cho học viên (N9) — qua bootstrap", () => {
  let app: BootstrapResult | undefined;

  afterEach(async () => {
    await app?.stopHeartbeat?.();
    if (app?.server) {
      const server = app.server;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    app = undefined;
    process.removeAllListeners("SIGTERM");
    process.removeAllListeners("SIGINT");
  });

  const SECRET = "secret-n9";

  interface FakeDb {
    pool: pg.Pool;
    rows: Array<{ chatId: string; messageId: string }>;
    /** Chốt "đã gửi thông báo" — mô phỏng he_thong.zalo_privacy_notices (PK chat_id). */
    notices: Map<string, { sent: boolean; token: string }>;
    failClaim: boolean;
  }

  function makePool(): FakeDb {
    const state: FakeDb = {
      rows: [],
      notices: new Map<string, { sent: boolean; token: string }>(),
      failClaim: false,
      pool: undefined as unknown as pg.Pool,
    };
    state.pool = {
      query: async (sql: string, values?: unknown[]) => {
        const text = String(sql);
        if (text.trim() === "select 1") return { rows: [{ ok: 1 }], rowCount: 1 };
        if (text.includes("SELECT count(*)::int AS count FROM he_thong.zalo_outbound_messages")) {
          return { rows: [{ count: 0 }], rowCount: 1 };
        }
        if (text.includes("INSERT INTO he_thong.zalo_outbound_messages")) {
          return { rows: [], rowCount: 1 };
        }

        if (text.includes("INSERT INTO he_thong.zalo_inbox_events")) {
          const [chatId, messageId] = values as string[];
          const trung = state.rows.some((r) => r.chatId === chatId && r.messageId === messageId);
          if (trung) return { rows: [], rowCount: 0 }; // ON CONFLICT DO NOTHING
          state.rows.push({ chatId, messageId });
          return { rows: [{ id: String(state.rows.length) }], rowCount: 1 };
        }

        if (text.includes("INSERT INTO he_thong.zalo_privacy_notices")) {
          if (state.failClaim) throw new Error("DB chap — co y trong test");
          const [chatId] = values as string[];
          // Mô phỏng ON CONFLICT DO UPDATE ... WHERE: chốt đang giữ (chưa quá hạn) hoặc đã
          // xác nhận thì KHÔNG giành được. Ngưỡng quá hạn không mô phỏng ở đây — ca đó do
          // integration test trên Postgres thật phủ.
          if (state.notices.has(chatId)) return { rows: [], rowCount: 0 };
          const token = `tok-${chatId}-${state.notices.size}`;
          state.notices.set(chatId, { sent: false, token });
          return { rows: [{ claim_token: token }], rowCount: 1 };
        }

        if (text.includes("UPDATE he_thong.zalo_privacy_notices")) {
          const [chatId2, token2] = values as [string, string];
          const chot = state.notices.get(chatId2);
          if (!chot || chot.sent || chot.token !== token2) {
            return { rows: [], rowCount: 0 };
          }
          chot.sent = true;
          return { rows: [], rowCount: 1 };
        }

        if (text.includes("DELETE FROM he_thong.zalo_privacy_notices")) {
          const [chatId3, token3] = values as [string, string];
          const chot3 = state.notices.get(chatId3);
          if (!chot3 || chot3.sent || chot3.token !== token3) {
            return { rows: [], rowCount: 0 }; // chỉ xoá chốt chưa xác nhận và đúng chủ
          }
          state.notices.delete(chatId3);
          return { rows: [], rowCount: 1 };
        }

        throw new Error(`SQL ngoai du kien trong test: ${text.slice(0, 60)}`);
      },
      end: async () => {},
    } as unknown as pg.Pool;
    return state;
  }

  interface Sent {
    chat_id: string;
    text: string;
  }

  function makeZaloClient(sent: Sent[], throwOnSend = false): ZaloBotApi {
    return {
      getMe: async () => ({ ok: true, result: { display_name: "Bot HNCA" } }),
      sendMessage: async (params) => {
        if (throwOnSend) throw new Error("Zalo API chet — co y trong test");
        sent.push({ chat_id: params.chat_id, text: params.text });
        return { ok: true, result: { message_id: "x" } };
      },
    };
  }

  async function start(
    db: FakeDb,
    zaloClient: ZaloBotApi,
    extraEnv: NodeJS.ProcessEnv = {},
  ): Promise<string> {
    app = await bootstrap({
      pool: db.pool,
      zaloClient,
      listen: true,
      env: { PORT: "0", ZALO_WEBHOOK_SECRET: SECRET, ...extraEnv },
    });
    const server = app.server;
    if (!server.listening) {
      await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    }
    const port = (server.address() as { port: number }).port;
    return `http://127.0.0.1:${port}`;
  }

  function payload(
    chatId: string,
    messageId: string,
    opts: { isBot?: boolean } = {},
  ): string {
    return JSON.stringify({
      event_name: "message.text.received",
      message: {
        message_id: messageId,
        chat: { id: chatId, chat_type: "PRIVATE" },
        from: { id: "u1", is_bot: opts.isBot ?? false, display_name: "Hoc vien" },
        text: "xin chao",
      },
    });
  }

  async function post(baseUrl: string, body: string): Promise<number> {
    const res = await fetch(`${baseUrl}/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Secret-Token": SECRET },
      body,
    });
    return res.status;
  }

  it("tin ĐẦU TIÊN của một cuộc trò chuyện ⇒ gửi đúng 1 thông báo, đúng nội dung", async () => {
    const db = makePool();
    const sent: Sent[] = [];
    const baseUrl = await start(db, makeZaloClient(sent));

    assert.equal(await post(baseUrl, payload("c1", "m1")), 200);

    assert.equal(sent.length, 1);
    assert.equal(sent[0].chat_id, "c1");
    assert.equal(sent[0].text, buildPrivacyNotice("Hoc vien"));
    assert.match(sent[0].text, /^Chào anh\/chị Hoc vien 👋/, "phải chào đích danh, có anh/chị");
    // Câu chữ PHẢI nói được hai điều, nếu không thì thông báo vô nghĩa:
    assert.match(sent[0].text, /LƯU LẠI/, "phải nói rõ tin nhắn được lưu");
    assert.match(sent[0].text, /nhạy cảm/, "phải dặn đừng gửi thông tin nhạy cảm");
    // Panda chốt sau lần diễn tập thật 2026-09-05, sau khi ĐỌC tin trong Zalo:
    assert.match(sent[0].text, /giảng viên HNCA/, "gọi đúng tên: đội ngũ giảng viên HNCA");
    // Giọng Bé Thông (`.ai/VOICE-be-thong.md`): bot LUÔN tự xưng bằng tên, không "tôi"/"chúng tôi".
    assert.match(sent[0].text, /Bé Thông/, "bot phải tự xưng là Bé Thông");
    assert.match(sent[0].text, /anh\/chị/, "xưng hô anh/chị, không 'bạn'");
    assert.doesNotMatch(sent[0].text, /\b(tôi|chúng tôi)\b/, "không xưng 'tôi'/'chúng tôi'");
    assert.match(sent[0].text, /học viên khác KHÔNG đọc được/, "phải trấn an rõ: bạn cùng lớp không đọc được");
    assert.doesNotMatch(sent[0].text, /ban điều hành/, "không dùng 'ban điều hành' — không phải cách HNCA tự xưng");
    // KHÔNG được hứa mốc xoá — chính sách đang là giữ vô thời hạn, không có cron dọn.
    assert.doesNotMatch(sent[0].text, /\d+\s*ngày/, "cấm hứa mốc xoá khi chưa có cron xoá");
  });

  it("tên có ký tự HTML ⇒ phải escape (sendMessage mặc định parse_mode=html)", async () => {
    const db = makePool();
    const sent: Sent[] = [];
    const baseUrl = await start(db, makeZaloClient(sent));

    const doc = JSON.stringify({
      event_name: "message.text.received",
      message: {
        message_id: "m1",
        chat: { id: "c1", chat_type: "PRIVATE" },
        from: { id: "u1", is_bot: false, display_name: "<b>Ku&Tí</b>" },
        text: "xin chao",
      },
    });
    await post(baseUrl, doc);

    assert.equal(sent.length, 1);
    assert.match(sent[0].text, /&lt;b&gt;Ku&amp;Tí&lt;\/b&gt;/, "tên phải được escape");
    assert.doesNotMatch(sent[0].text, /<b>/, "không được để lọt thẻ HTML thô vào tin nhắn");
  });

  it("payload KHÔNG có display_name ⇒ chào trống, không in 'undefined'", async () => {
    const db = makePool();
    const sent: Sent[] = [];
    const baseUrl = await start(db, makeZaloClient(sent));

    const khongTen = JSON.stringify({
      event_name: "message.text.received",
      message: {
        message_id: "m1",
        chat: { id: "c1", chat_type: "PRIVATE" },
        from: { id: "u1", is_bot: false },
        text: "xin chao",
      },
    });
    await post(baseUrl, khongTen);

    assert.equal(sent.length, 1);
    assert.match(sent[0].text, /^Chào anh\/chị 👋/);
    assert.doesNotMatch(sent[0].text, /undefined/);
  });

  it("tin THỨ HAI cùng chat ⇒ KHÔNG báo lại (không spam học viên)", async () => {
    const db = makePool();
    const sent: Sent[] = [];
    const baseUrl = await start(db, makeZaloClient(sent));

    await post(baseUrl, payload("c1", "m1"));
    await post(baseUrl, payload("c1", "m2"));

    assert.equal(sent.length, 1);
  });

  it("Zalo RETRY đúng tin đầu ⇒ vẫn chỉ 1 thông báo (chốt là bảng notices)", async () => {
    const db = makePool();
    const sent: Sent[] = [];
    const baseUrl = await start(db, makeZaloClient(sent));

    await post(baseUrl, payload("c1", "m1"));
    await post(baseUrl, payload("c1", "m1")); // trùng khoá kép ⇒ DO NOTHING
    await post(baseUrl, payload("c1", "m1"));

    // Chốt nằm ở `zalo_privacy_notices`: lần giành thứ 2/3 trả false ⇒ không gửi lại.
    assert.equal(sent.length, 1);
    assert.equal(db.rows.length, 1);
  });

  it("chat KHÁC ⇒ được báo riêng (thông báo theo từng cuộc trò chuyện)", async () => {
    const db = makePool();
    const sent: Sent[] = [];
    const baseUrl = await start(db, makeZaloClient(sent));

    await post(baseUrl, payload("c1", "m1"));
    await post(baseUrl, payload("c2", "m1"));

    assert.deepEqual(
      sent.map((s) => s.chat_id),
      ["c1", "c2"],
    );
  });

  it("tin do BOT gửi ⇒ không báo", async () => {
    const db = makePool();
    const sent: Sent[] = [];
    const baseUrl = await start(db, makeZaloClient(sent));

    await post(baseUrl, payload("c1", "m1", { isBot: true }));

    assert.equal(sent.length, 0);
  });

  it("ZALO_PRIVACY_NOTICE=false ⇒ tắt được, nhưng phải TẮT CÓ CHỦ Ý", async () => {
    const db = makePool();
    const sent: Sent[] = [];
    const baseUrl = await start(db, makeZaloClient(sent), { ZALO_PRIVACY_NOTICE: "false" });

    await post(baseUrl, payload("c1", "m1"));
    assert.equal(sent.length, 0);
  });

  it("biến môi trường VẮNG ⇒ vẫn BẬT (mặc định an toàn cho học viên)", async () => {
    const db = makePool();
    const sent: Sent[] = [];
    // Chuỗi rỗng / giá trị lạ đều không được vô tình tắt tính năng.
    const baseUrl = await start(db, makeZaloClient(sent), { ZALO_PRIVACY_NOTICE: "" });

    await post(baseUrl, payload("c1", "m1"));
    assert.equal(sent.length, 1);
  });

  it("Zalo API chết lúc gửi thông báo ⇒ webhook VẪN 200 (tin đã ghi bền)", async () => {
    const db = makePool();
    const baseUrl = await start(db, makeZaloClient([], true));

    assert.equal(await post(baseUrl, payload("c1", "m1")), 200);
    assert.equal(db.rows.length, 1);
  });

  it("GỬI HỎNG rồi tin sau ⇒ THỬ LẠI được (đây là lý do có bảng chốt riêng)", async () => {
    // Ca review độc lập 2026-09-05 bắt: bản đầu suy ra "tin đầu tiên?" từ chính bảng
    // inbox, nên Zalo chết đúng lúc gửi tin đầu là học viên KHÔNG BAO GIỜ được báo.
    const db = makePool();
    const sent: Sent[] = [];
    let zaloDead = true;
    const client: ZaloBotApi = {
      getMe: async () => ({ ok: true, result: { display_name: "Bot HNCA" } }),
      sendMessage: async (params) => {
        if (zaloDead) throw new Error("Zalo API chet — co y trong test");
        sent.push({ chat_id: params.chat_id, text: params.text });
        return { ok: true, result: { message_id: "x" } };
      },
    };
    const baseUrl = await start(db, client);

    assert.equal(await post(baseUrl, payload("c1", "m1")), 200);
    assert.equal(sent.length, 0);
    // Chốt PHẢI được trả lại, nếu không thì lần sau không ai gửi nữa.
    assert.equal(db.notices.size, 0, "gửi hỏng thì phải trả chỗ để còn thử lại");

    zaloDead = false;
    assert.equal(await post(baseUrl, payload("c1", "m2")), 200);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].text, buildPrivacyNotice("Hoc vien"));
    assert.match(sent[0].text, /^Chào anh\/chị Hoc vien 👋/, "phải chào đích danh, có anh/chị");
  });

  it("Zalo trả {ok:false} (KHÔNG ném) ⇒ vẫn phải trả chỗ để thử lại", async () => {
    // Ca thật hay gặp hơn cả exception: HTTP 200 nhưng thân trả ok:false, hoặc HTTP lỗi —
    // `ZaloClient.sendMessage` nuốt cả hai thành `{ok:false}` (zalo.client.ts).
    const db = makePool();
    const sent: Sent[] = [];
    let tuChoi = true;
    const client: ZaloBotApi = {
      getMe: async () => ({ ok: true, result: { display_name: "Bot HNCA" } }),
      sendMessage: async (params) => {
        if (tuChoi) return { ok: false };
        sent.push({ chat_id: params.chat_id, text: params.text });
        return { ok: true, result: { message_id: "x" } };
      },
    };
    const baseUrl = await start(db, client);

    assert.equal(await post(baseUrl, payload("c1", "m1")), 200);
    assert.equal(sent.length, 0);
    assert.equal(db.notices.size, 0, "ok:false cũng là gửi hỏng — phải trả chỗ");

    tuChoi = false;
    assert.equal(await post(baseUrl, payload("c1", "m2")), 200);
    assert.equal(sent.length, 1);
  });

  it("gửi ĐƯỢC rồi mà bước xác nhận lỗi ⇒ KHÔNG trả chỗ (không gửi trùng ngay tin sau)", async () => {
    // Review độc lập 2026-09-05 bắt: bản trước trả chỗ cho MỌI lỗi, kể cả lỗi xảy ra SAU khi
    // học viên đã nhận tin ⇒ tin kế tiếp báo lại ngay. Nay chỉ trả chỗ khi CHƯA gửi được.
    const db = makePool();
    const sent: Sent[] = [];
    const goc = db.pool.query.bind(db.pool);
    let choXacNhanHong = true;
    (db.pool as unknown as { query: unknown }).query = async (sql: string, values?: unknown[]) => {
      if (choXacNhanHong && String(sql).includes("UPDATE he_thong.zalo_privacy_notices")) {
        throw new Error("DB chap dung luc xac nhan — co y trong test");
      }
      return goc(sql, values);
    };
    const baseUrl = await start(db, makeZaloClient(sent));

    assert.equal(await post(baseUrl, payload("c1", "m1")), 200);
    assert.equal(sent.length, 1, "tin thứ nhất PHẢI được gửi");
    assert.equal(db.notices.size, 1, "chốt phải còn (treo), không bị trả lại");

    choXacNhanHong = false;
    assert.equal(await post(baseUrl, payload("c1", "m2")), 200);
    assert.equal(sent.length, 1, "tin thứ hai KHÔNG được báo lại");
  });

  it("hai tin đầu đến ĐỒNG THỜI ⇒ vẫn chỉ 1 thông báo (giành chỗ nguyên tử)", async () => {
    const db = makePool();
    const sent: Sent[] = [];
    const baseUrl = await start(db, makeZaloClient(sent));

    await Promise.all([post(baseUrl, payload("c1", "m1")), post(baseUrl, payload("c1", "m2"))]);

    assert.equal(sent.length, 1);
  });

  it("giành chỗ lỗi (DB chập) ⇒ webhook VẪN 200, không nuốt tin, không gửi", async () => {
    const db = makePool();
    db.failClaim = true;
    const sent: Sent[] = [];
    const baseUrl = await start(db, makeZaloClient(sent));

    assert.equal(await post(baseUrl, payload("c1", "m1")), 200);
    assert.equal(sent.length, 0);
    assert.equal(db.rows.length, 1);
  });
});
