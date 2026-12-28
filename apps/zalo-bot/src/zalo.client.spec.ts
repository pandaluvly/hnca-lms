import assert from "node:assert/strict";
import http from "node:http";
import { describe, it } from "node:test";
import { verifySecretToken } from "./auth.js";
import { createWebhookServer } from "./server.js";
import type { ZaloBotApi, ZaloParsedEvent } from "./types.js";
import type pg from "pg";
import { bootstrap } from "./bootstrap.js";
import { escapeHtml, formatEchoMessage, resolveBotDisplayName, ZaloClient } from "./zalo.client.js";
import { parseZaloWebhookPayload } from "./parser.js";

/** Mock client để đếm số lời gọi sendMessage và kiểm tra tham số */
class MockZaloClient implements ZaloBotApi {
  sendMessageCalls: Array<{ chat_id: string; text: string; parse_mode?: "html" | "markdown" }> = [];
  getMeCalls = 0;
  shouldThrowOnSend = false;
  mockDisplayName = "Bot Bé Thông - Hưng Nghiệp Cùng AI";

  async getMe() {
    this.getMeCalls++;
    return {
      ok: true,
      result: {
        id: "bot_123456",
        display_name: this.mockDisplayName,
      },
    };
  }

  async sendMessage(params: { chat_id: string; text: string; parse_mode?: "html" | "markdown" }) {
    this.sendMessageCalls.push(params);
    if (this.shouldThrowOnSend) {
      throw new Error("Network error during sendMessage (Zalo 500 / timeout)");
    }
    return {
      ok: true,
      result: { message_id: "msg_echo_response_1" },
    };
  }
}

/** Helper gửi request HTTP tới server test */
function sendRequest(
  server: http.Server,
  path: string,
  headers: Record<string, string>,
  body: string
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const address = server.address();
    if (!address || typeof address === "string") {
      return reject(new Error("Server not listening"));
    }
    const req = http.request(
      {
        host: "127.0.0.1",
        port: address.port,
        path,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...headers,
        },
      },
      (res) => {
        let responseBody = "";
        res.on("data", (chunk) => (responseBody += chunk));
        res.on("end", () => resolve({ status: res.statusCode || 0, body: responseBody }));
      }
    );
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

describe("apps/zalo-bot: Unit Tests", () => {
  describe("Row 9: Escape HTML đúng thứ tự & < >", () => {
    it("escape đúng thứ tự: & trước, sau đó tới < và >", () => {
      const rawText = "5 < 10 & 3 > 1 <chua escape>";
      const escaped = escapeHtml(rawText);
      // Kỳ vọng: & thành &amp;, < thành &lt;, > thành &gt;
      assert.strictEqual(escaped, "5 &lt; 10 &amp; 3 &gt; 1 &lt;chua escape&gt;");

      // Đảm bảo không còn ký tự HTML thô
      assert.strictEqual(escaped.includes("<"), false);
      assert.strictEqual(escaped.includes(">"), false);
      assert.strictEqual(escaped.includes(" & "), false);
    });

    it("formatEchoMessage escape toàn bộ dữ liệu người dùng", () => {
      const event: ZaloParsedEvent = {
        chatId: "0a0b0c0d0e0f10111213",
        messageId: "msg_<hex>&test",
        chatType: "PRIVATE",
        fromDisplayName: "Học Viên <A&B>",
        text: "Hỏi: 5 < 10 & 3 > 1",
        isBot: false,
        rawPayload: {},
      };
      const formatted = formatEchoMessage(event, "Bot Bé Thông");
      assert.ok(formatted.includes("&lt;hex&gt;&amp;test"));
      assert.ok(formatted.includes("&lt;A&amp;B&gt;"));
      assert.ok(formatted.includes("5 &lt; 10 &amp; 3 &gt; 1"));
      assert.ok(!formatted.includes("<hex>"));
    });

    it("bắt payload THẬT gửi tới sendMessage: chuỗi text gửi qua sendMessage bắt buộc đã escape, không phải chuỗi thô (đếm lời gọi = 1)", async () => {
      const mockClient = new MockZaloClient();
      const rawText = "5 < 10 & 3 > 1 <chua escape>";
      const fakePool = {
        query: async (sql: string) => {
          if (sql.includes("SELECT count(*)::int AS count FROM he_thong.zalo_outbound_messages")) {
            return { rows: [{ count: 0 }], rowCount: 1 };
          }
          throw new Error("pool giả chỉ phục vụ bộ đếm outbound trong test echo");
        },
      } as unknown as pg.Pool;

      const server = createWebhookServer({
        pool: fakePool,
        secretToken: "secret_row9",
        zaloClient: mockClient,
        echoConfirmEnabled: true,
        // Test này soi ECHO. Tắt thông báo N9 tường minh để không phụ thuộc thứ tự hai bước —
        // pool ở đây là object rỗng, bước N9 sẽ ném rồi bị nuốt, chỉ tổ gây nhiễu (2026-09-05).
        privacyNoticeEnabled: false,
        botDisplayName: "Bot Bé Thông",
        insertEventFn: async () => ({ inserted: true }),
      });

      try {
        await new Promise<void>((resolve) => server.listen(0, resolve));

        const payload = JSON.stringify({
          chat_id: "0a0b0c0d0e0f10111213",
          message_id: "msg_escape_real",
          chat_type: "PRIVATE",
          from_display_name: "Học Viên <A&B>",
          text: rawText,
        });

        const res = await sendRequest(server, "/webhook", { "x-secret-token": "secret_row9" }, payload);
        assert.strictEqual(res.status, 200);

        // Chờ echo bất đồng bộ gửi tới mockClient
        await new Promise((r) => setTimeout(r, 50));

        // Bắt buộc đếm lời gọi sendMessage = 1
        assert.strictEqual(mockClient.sendMessageCalls.length, 1);

        const sentCall = mockClient.sendMessageCalls[0];
        assert.strictEqual(sentCall.chat_id, "0a0b0c0d0e0f10111213");
        assert.strictEqual(sentCall.parse_mode, "html");

        // Assert chuỗi text trong sendMessage ĐÃ ĐƯỢC ESCAPE hoàn toàn
        assert.ok(sentCall.text.includes("5 &lt; 10 &amp; 3 &gt; 1 &lt;chua escape&gt;"));
        assert.ok(sentCall.text.includes("&lt;A&amp;B&gt;"));

        // Tuyệt đối KHÔNG chứa chuỗi thô chưa escape
        assert.strictEqual(sentCall.text.includes("5 < 10"), false);
        assert.strictEqual(sentCall.text.includes("<chua escape>"), false);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });

  describe("Row 10: Tên bot đọc động từ getMe", () => {
    it("resolveBotDisplayName đọc tên bot động từ getMe: đổi getMe đổi tên bot trả về (không hardcode)", async () => {
      const mockClient = new MockZaloClient();

      // Bước 1: getMe trả Alpha => resolveBotDisplayName trả Alpha
      mockClient.mockDisplayName = "Bot Kỹ Thuật Viên Alpha";
      const name1 = await resolveBotDisplayName(mockClient);
      assert.strictEqual(name1, "Bot Kỹ Thuật Viên Alpha");

      // Bước 2: getMe trả Beta => resolveBotDisplayName trả Beta
      mockClient.mockDisplayName = "Bot Tư Vấn Viên Beta";
      const name2 = await resolveBotDisplayName(mockClient);
      assert.strictEqual(name2, "Bot Tư Vấn Viên Beta");
      assert.strictEqual(mockClient.getMeCalls, 2);
    });

    it("resolveBotDisplayName trả undefined khi getMe lỗi hoặc ok:false (không crash app)", async () => {
      // getMe trả ok: false
      const clientOkFalse = {
        getMe: async () => ({ ok: false }),
      };
      const res1 = await resolveBotDisplayName(clientOkFalse);
      assert.strictEqual(res1, undefined);

      // getMe ném exception
      const clientThrow = {
        getMe: async () => {
          throw new Error("Zalo API getMe timeout");
        },
      };
      const res2 = await resolveBotDisplayName(clientThrow);
      assert.strictEqual(res2, undefined);

      // client là undefined
      const res3 = await resolveBotDisplayName(undefined);
      assert.strictEqual(res3, undefined);
    });

    it("dây nối getMe -> resolveBotDisplayName -> echo: tên bot trong tin nhắn echo đến TỪ getMe qua resolveBotDisplayName, đổi getMe đổi echo", async () => {
      const mockClient = new MockZaloClient();
      const fakePool = {} as unknown as pg.Pool;

      // Bước 1: getMe trả tên A => resolveBotDisplayName lấy tên A => echo chứa tên A
      mockClient.mockDisplayName = "Bot Kỹ Thuật Viên Alpha";
      const name1 = await resolveBotDisplayName(mockClient);
      assert.strictEqual(name1, "Bot Kỹ Thuật Viên Alpha");

      const server1 = createWebhookServer({
        pool: fakePool,
        secretToken: "secret_row10",
        zaloClient: mockClient,
        echoConfirmEnabled: true,
        // Test này soi ECHO. Tắt thông báo N9 tường minh để không phụ thuộc thứ tự hai bước —
        // pool ở đây là object rỗng, bước N9 sẽ ném rồi bị nuốt, chỉ tổ gây nhiễu (2026-09-05).
        privacyNoticeEnabled: false,
        botDisplayName: name1,
        insertEventFn: async () => ({ inserted: true }),
      });

      try {
        await new Promise<void>((resolve) => server1.listen(0, resolve));
        await sendRequest(
          server1,
          "/webhook",
          { "x-secret-token": "secret_row10" },
          JSON.stringify({
            chat_id: "c1",
            message_id: "m1",
            chat_type: "PRIVATE",
            text: "Tin nhắn 1",
          })
        );
        await new Promise((r) => setTimeout(r, 50));

        assert.strictEqual(mockClient.sendMessageCalls.length, 1);
        assert.ok(mockClient.sendMessageCalls[0].text.includes("[Bot Kỹ Thuật Viên Alpha]"));
      } finally {
        await new Promise<void>((resolve) => server1.close(() => resolve()));
      }

      // Bước 2: Đổi getMe trả tên B => resolveBotDisplayName lấy tên B => echo chứa tên B
      mockClient.mockDisplayName = "Bot Tư Vấn Viên Beta";
      const name2 = await resolveBotDisplayName(mockClient);
      assert.strictEqual(name2, "Bot Tư Vấn Viên Beta");

      const server2 = createWebhookServer({
        pool: fakePool,
        secretToken: "secret_row10",
        zaloClient: mockClient,
        echoConfirmEnabled: true,
        // Test này soi ECHO. Tắt thông báo N9 tường minh để không phụ thuộc thứ tự hai bước —
        // pool ở đây là object rỗng, bước N9 sẽ ném rồi bị nuốt, chỉ tổ gây nhiễu (2026-09-05).
        privacyNoticeEnabled: false,
        botDisplayName: name2,
        insertEventFn: async () => ({ inserted: true }),
      });

      try {
        await new Promise<void>((resolve) => server2.listen(0, resolve));
        await sendRequest(
          server2,
          "/webhook",
          { "x-secret-token": "secret_row10" },
          JSON.stringify({
            chat_id: "c2",
            message_id: "m2",
            chat_type: "PRIVATE",
            text: "Tin nhắn 2",
          })
        );
        await new Promise((r) => setTimeout(r, 50));

        assert.strictEqual(mockClient.sendMessageCalls.length, 2);
        assert.ok(mockClient.sendMessageCalls[1].text.includes("[Bot Tư Vấn Viên Beta]"));
        assert.strictEqual(mockClient.sendMessageCalls[1].text.includes("[Bot Kỹ Thuật Viên Alpha]"), false);
      } finally {
        await new Promise<void>((resolve) => server2.close(() => resolve()));
      }
    });

    it("bootstrap(deps) dựng toàn bộ ứng dụng: tên bot trong config và echo đến TỪ getMe, đổi getMe đổi cả hai", async () => {
      const mockClient = new MockZaloClient();
      const fakePool = {
        query: async (sql: string) => {
          if (sql.includes("SELECT count(*)::int AS count FROM he_thong.zalo_outbound_messages")) {
            return { rows: [{ count: 0 }], rowCount: 1 };
          }
          throw new Error("pool giả chỉ phục vụ bộ đếm outbound trong test echo");
        },
      } as unknown as pg.Pool;

      // Bước 1: getMe trả Alpha => bootstrap đọc Alpha, echo chứa [Alpha]
      mockClient.mockDisplayName = "Bot Kỹ Thuật Viên Alpha";
      const app1 = await bootstrap({
        env: {
          ZALO_WEBHOOK_SECRET: "sec_boot",
          DATABASE_URL: "postgres://fake:5432/fake",
          ZALO_BOT_TOKEN: "fake_token",
          ZALO_ECHO_CONFIRM: "true",
        },
        pool: fakePool,
        zaloClient: mockClient,
        insertEventFn: async () => ({ inserted: true }),
        listen: false,
      });

      assert.strictEqual(app1.botDisplayName, "Bot Kỹ Thuật Viên Alpha");

      await new Promise<void>((resolve) => app1.server.listen(0, resolve));
      try {
        const res1 = await sendRequest(
          app1.server,
          "/webhook",
          { "x-secret-token": "sec_boot" },
          JSON.stringify({
            chat_id: "c1",
            message_id: "m1",
            chat_type: "PRIVATE",
            text: "Test boot 1",
          })
        );
        assert.strictEqual(res1.status, 200);
        await new Promise((r) => setTimeout(r, 50));

        assert.strictEqual(mockClient.sendMessageCalls.length, 1);
        assert.ok(mockClient.sendMessageCalls[0].text.includes("[Bot Kỹ Thuật Viên Alpha]"));
      } finally {
        await new Promise<void>((resolve) => app1.server.close(() => resolve()));
      }

      // Bước 2: Đổi getMe trả Beta => bootstrap đọc Beta, echo chứa [Beta], KHÔNG chứa [Alpha]
      mockClient.mockDisplayName = "Bot Tư Vấn Viên Beta";
      const app2 = await bootstrap({
        env: {
          ZALO_WEBHOOK_SECRET: "sec_boot",
          DATABASE_URL: "postgres://fake:5432/fake",
          ZALO_BOT_TOKEN: "fake_token",
          ZALO_ECHO_CONFIRM: "true",
        },
        pool: fakePool,
        zaloClient: mockClient,
        insertEventFn: async () => ({ inserted: true }),
        listen: false,
      });

      assert.strictEqual(app2.botDisplayName, "Bot Tư Vấn Viên Beta");

      await new Promise<void>((resolve) => app2.server.listen(0, resolve));
      try {
        const res2 = await sendRequest(
          app2.server,
          "/webhook",
          { "x-secret-token": "sec_boot" },
          JSON.stringify({
            chat_id: "c2",
            message_id: "m2",
            chat_type: "PRIVATE",
            text: "Test boot 2",
          })
        );
        assert.strictEqual(res2.status, 200);
        await new Promise((r) => setTimeout(r, 50));

        assert.strictEqual(mockClient.sendMessageCalls.length, 2);
        assert.ok(mockClient.sendMessageCalls[1].text.includes("[Bot Tư Vấn Viên Beta]"));
        assert.strictEqual(mockClient.sendMessageCalls[1].text.includes("[Bot Kỹ Thuật Viên Alpha]"), false);
      } finally {
        await new Promise<void>((resolve) => app2.server.close(() => resolve()));
      }
    });

    it("bootstrap(deps) trả botDisplayName undefined khi không có botToken hoặc getMe lỗi", async () => {
      const fakePool = {} as unknown as pg.Pool;
      const appNoToken = await bootstrap({
        env: {
          ZALO_WEBHOOK_SECRET: "sec_boot",
          DATABASE_URL: "postgres://fake:5432/fake",
        },
        pool: fakePool,
        listen: false,
      });
      assert.strictEqual(appNoToken.botDisplayName, undefined);

      const clientThrow = {
        getMe: async () => {
          throw new Error("Timeout");
        },
      };
      const appThrow = await bootstrap({
        env: {
          ZALO_WEBHOOK_SECRET: "sec_boot",
          DATABASE_URL: "postgres://fake:5432/fake",
          ZALO_BOT_TOKEN: "fake_token",
        },
        pool: fakePool,
        zaloClient: clientThrow as unknown as ZaloBotApi,
        listen: false,
      });
      assert.strictEqual(appThrow.botDisplayName, undefined);
    });

    it("ZaloClient.getMe gọi đúng endpoint getMe qua fetch", async () => {
      let calledUrl = "";
      const fakeFetch: typeof fetch = async (url) => {
        calledUrl = String(url);
        return {
          ok: true,
          json: async () => ({ ok: true, result: { id: "123", display_name: "Bot Test" } }),
        } as unknown as Response;
      };

      const client = new ZaloClient({
        botToken: "test_token_xyz",
        baseUrl: "https://test.zapps.me",
        fetchFn: fakeFetch,
      });

      const me = await client.getMe();
      assert.strictEqual(calledUrl, "https://test.zapps.me/bottest_token_xyz/getMe");
      assert.strictEqual(me.result?.display_name, "Bot Test");
    });
  });

  describe("Row 8: ZALO_ECHO_CONFIRM=false ⇒ 0 lời gọi sendMessage", () => {
    it("khi echoConfirmEnabled=false: ghi DB thành công, trả 200, nhưng 0 lời gọi sendMessage", async () => {
      const mockClient = new MockZaloClient();
      let insertCalls = 0;

      const server = createWebhookServer({
        pool: {} as unknown as pg.Pool,
        secretToken: "secret_123",
        zaloClient: mockClient,
        echoConfirmEnabled: false, // Cờ tắt
        insertEventFn: async () => {
          insertCalls++;
          return { inserted: true, id: "1" };
        },
      });

      await new Promise<void>((resolve) => server.listen(0, resolve));

      try {
        const payload = JSON.stringify({
          chat_id: "0a0b0c0d0e0f10111213",
          message_id: "msg_test_001",
          chat_type: "PRIVATE",
          text: "Xin chao",
          from: { is_bot: false },
        });

        const res = await sendRequest(server, "/webhook", { "x-secret-token": "secret_123" }, payload);

        assert.strictEqual(res.status, 200);
        assert.strictEqual(insertCalls, 1);
        // Khẳng định: 0 lời gọi sendMessage
        assert.strictEqual(mockClient.sendMessageCalls.length, 0);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });

  describe("Row 7: is_bot: true ⇒ bỏ qua, 0 lời gọi sendMessage", () => {
    it("khi payload có is_bot=true: ghi DB thành công, trả 200, nhưng 0 lời gọi sendMessage", async () => {
      const mockClient = new MockZaloClient();
      let insertCalls = 0;

      const server = createWebhookServer({
        pool: {} as unknown as pg.Pool,
        secretToken: "secret_123",
        zaloClient: mockClient,
        echoConfirmEnabled: true, // Cờ BẬT
        // Test này soi ECHO. Tắt thông báo N9 tường minh để không phụ thuộc thứ tự hai bước —
        // pool ở đây là object rỗng, bước N9 sẽ ném rồi bị nuốt, chỉ tổ gây nhiễu (2026-09-05).
        privacyNoticeEnabled: false,
        insertEventFn: async () => {
          insertCalls++;
          return { inserted: true, id: "2" };
        },
      });

      await new Promise<void>((resolve) => server.listen(0, resolve));

      try {
        const payload = JSON.stringify({
          chat_id: "0a0b0c0d0e0f10111213",
          message_id: "msg_bot_001",
          chat_type: "PRIVATE",
          text: "Tin nhắn từ bot khác",
          from: { is_bot: true }, // BOT gửi
        });

        const res = await sendRequest(server, "/webhook", { "x-secret-token": "secret_123" }, payload);

        assert.strictEqual(res.status, 200);
        assert.strictEqual(insertCalls, 1);
        // Khẳng định: 0 lời gọi sendMessage vì là bot
        assert.strictEqual(mockClient.sendMessageCalls.length, 0);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });

  describe("Row 6: Echo lỗi ⇒ vẫn 200", () => {
    it("khi echo sendMessage ném ngoại lệ: server vẫn trả HTTP 200 cho Zalo", async () => {
      const mockClient = new MockZaloClient();
      mockClient.shouldThrowOnSend = true; // Ép echo lỗi
      let insertCalls = 0;

      const server = createWebhookServer({
        pool: {} as unknown as pg.Pool,
        secretToken: "secret_123",
        zaloClient: mockClient,
        echoConfirmEnabled: true,
        // Test này soi ECHO. Tắt thông báo N9 tường minh để không phụ thuộc thứ tự hai bước —
        // pool ở đây là object rỗng, bước N9 sẽ ném rồi bị nuốt, chỉ tổ gây nhiễu (2026-09-05).
        privacyNoticeEnabled: false,
        insertEventFn: async () => {
          insertCalls++;
          return { inserted: true, id: "3" };
        },
      });

      await new Promise<void>((resolve) => server.listen(0, resolve));

      try {
        const payload = JSON.stringify({
          chat_id: "0a0b0c0d0e0f10111213",
          message_id: "msg_echo_fail_001",
          chat_type: "PRIVATE",
          text: "Tin nhan test echo fail",
          from: { is_bot: false },
        });

        const res = await sendRequest(server, "/webhook", { "x-secret-token": "secret_123" }, payload);

        // Khẳng định: ĐÃ ghi DB, ĐÃ gọi echo (và lỗi), nhưng response VẪN là 200
        assert.strictEqual(res.status, 200);
        assert.strictEqual(insertCalls, 1);
        assert.strictEqual(mockClient.sendMessageCalls.length, 1);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });

  describe("Row timingSafeEqual: So sánh secret bằng timingSafeEqual", () => {
    it("verifySecretToken trả true khi token khớp, false khi sai hoặc thiếu", () => {
      assert.strictEqual(verifySecretToken("secret_token_123", "secret_token_123"), true);
      assert.strictEqual(verifySecretToken("wrong_token", "secret_token_123"), false);
      assert.strictEqual(verifySecretToken("", "secret_token_123"), false);
      assert.strictEqual(verifySecretToken(undefined, "secret_token_123"), false);
      assert.strictEqual(verifySecretToken("secret_token_1234", "secret_token_123"), false);
    });
  });
});

describe("parseZaloWebhookPayload — hình dạng payload webhook", () => {
// ─────────────────────────────────────────────────────────────────────────────
// HÌNH DẠNG WEBHOOK THẬT — đo trên PRODUCTION 2026-09-03
//
// Payload dưới đây KHÔNG phải bịa: nó dựng đúng theo hình dạng thu được từ log
// production khi Panda tag bot thật (log chỉ in tên khoá + kiểu, không in giá trị):
//   {"event_name":"string","message":{"date":"number",
//    "chat":{"chat_type":"string","id":"string"},"message_id":"string",
//    "from":{"id":"string","is_bot":"boolean","display_name":"string"},"text":"string"}}
//
// Bản parser đầu chỉ tìm `chat` ở TOP LEVEL nên trượt 100% lưu lượng thật -> 400.
// 400 là lỗi client => Zalo KHÔNG retry => tin mất im lặng.
// 21 test + 9 vòng review + CI xanh đều không bắt được, vì mọi test đều dựng payload
// theo đúng hình dạng parser mong đợi. Không lưới nào kiểm được giả định
// "payload trông ra sao" — chỉ chạm thực tế mới phá được nó.
// ─────────────────────────────────────────────────────────────────────────────
it("HÌNH DẠNG THẬT (đo production): payload lồng trong `message` phải parse được", () => {
  const payloadThat = {
    event_name: "message.text.received",
    message: {
      date: 1788400000000,
      chat: { chat_type: "GROUP", id: "zgr-662a92a5bfc856960fd9" },
      message_id: "08e8b438aeec3eb567fa",
      from: { id: "0a0b0c0d0e0f10111213", is_bot: false, display_name: "Gấu Con" },
      text: "@Bot Bé Thông - Hưng Nghiệp Cùng AI xin chao",
    },
  };

  const parsed = parseZaloWebhookPayload(payloadThat);

  assert.ok(parsed, "payload hình dạng THẬT phải parse được — không được trả null (=> 400)");
  assert.equal(parsed.chatId, "zgr-662a92a5bfc856960fd9", "chat_id lấy từ message.chat.id");
  assert.equal(parsed.chatType, "GROUP");
  assert.equal(parsed.messageId, "08e8b438aeec3eb567fa", "message_id lấy từ message.message_id");
  assert.equal(parsed.fromId, "0a0b0c0d0e0f10111213", "from_id lấy từ message.from.id");
  assert.equal(parsed.fromDisplayName, "Gấu Con");
  assert.equal(parsed.isBot, false, "is_bot lấy từ message.from.is_bot");
  assert.equal(parsed.zaloDateMs, 1788400000000n, "date lấy từ message.date");
  assert.equal(parsed.eventName, "message.text.received", "event_name ở TOP LEVEL, không trong message");
  assert.equal(typeof parsed.chatId, "string", "CẤM Number() — id là chuỗi hex/zgr-");
});

it("HÌNH DẠNG PHẲNG (cũ) vẫn phải parse được — nhận CẢ HAI, không đánh đổi", () => {
  const parsed = parseZaloWebhookPayload({
    chat: { id: "0a0b0c0d0e0f10111213", chat_type: "PRIVATE" },
    message_id: "d1033d271ff38faad6e5",
    text: "test ca nhan",
    from: { id: "0a0b0c0d0e0f10111213", is_bot: false, display_name: "Gấu Con" },
  });

  assert.ok(parsed, "dạng phẳng vẫn phải parse được");
  assert.equal(parsed.chatId, "0a0b0c0d0e0f10111213");
  assert.equal(parsed.chatType, "PRIVATE");
  assert.equal(parsed.messageId, "d1033d271ff38faad6e5");
});

  // Reviewer 4d79858b6b67 chỉ ra: TÀI LIỆU Zalo (docs.zaloplatforms.com/docs/BOT/webhook)
  // mô tả payload CÓ BỌC {"ok":true,"result":{...}}, trong khi PRODUCTION đo thật gửi
  // KHÔNG bọc. Lệch giữa tài liệu và thực tế => phải nhận CẢ HAI, nếu không dạng theo
  // tài liệu sẽ -> null -> 400 -> Zalo không retry -> mất tin im lặng.
  it("HÌNH DẠNG THEO TÀI LIỆU: có bọc {ok, result} phải parse được", () => {
    const parsed = parseZaloWebhookPayload({
      ok: true,
      result: {
        message: {
          from: { id: "u-doc", display_name: "Ted", is_bot: false },
          chat: { id: "chat-doc-123", chat_type: "PRIVATE" },
          text: "Xin chào",
          message_id: "msg-doc-1",
          date: 1750316131602,
        },
        event_name: "message.text.received",
      },
    });

    assert.ok(parsed, "dạng CÓ BỌC theo tài liệu phải parse được — không được trả null (=> 400)");
    assert.equal(parsed.chatId, "chat-doc-123");
    assert.equal(parsed.chatType, "PRIVATE");
    assert.equal(parsed.messageId, "msg-doc-1");
    assert.equal(parsed.fromId, "u-doc");
    assert.equal(parsed.fromDisplayName, "Ted");
    assert.equal(parsed.eventName, "message.text.received", "event_name nằm trong result, không ở ngoài");
    assert.equal(parsed.zaloDateMs, 1750316131602n);
    // rawPayload phải giữ payload GỐC kể cả phần bọc — lớp cứu cuối nếu hiểu sai cột
    assert.equal(
      (parsed.rawPayload as Record<string, unknown>).ok,
      true,
      "rawPayload phải giữ nguyên payload gốc, gồm cả lớp bọc {ok,result}"
    );
  });

  it("event KHÔNG có text (ảnh/sticker/voice) vẫn phải parse được, text = undefined", () => {
    const parsed = parseZaloWebhookPayload({
      event_name: "message.image.received",
      message: {
        date: 1788400000000,
        chat: { chat_type: "GROUP", id: "zgr-anh" },
        message_id: "img-1",
        from: { id: "u-anh", is_bot: false, display_name: "Ai Do" },
      },
    });

    assert.ok(parsed, "event không có text vẫn phải parse được — không được 400");
    assert.equal(parsed.chatId, "zgr-anh");
    assert.equal(parsed.messageId, "img-1");
    assert.equal(parsed.text, undefined, "không có text thì để undefined, không phải chuỗi rỗng");
    assert.equal((parsed as unknown as Record<string, unknown>).caption, undefined);
    assert.equal((parsed as unknown as Record<string, unknown>).photoUrl, undefined);
    assert.equal(parsed.eventName, "message.image.received");
  });

  it("exposes an image caption and photo URL without placing either in text", () => {
    const parsed = parseZaloWebhookPayload({
      event_name: "message.image.received",
      message: {
        date: 1788400000000,
        chat: { chat_type: "PRIVATE", id: "photo-user" },
        message_id: "img-caption-1",
        from: { id: "photo-user", is_bot: false },
        message_type: "CHAT_PHOTO",
        caption: "UNIQUE_IMAGE_CAPTION",
        photo_url: "https://photo-stal-test.zdn.vn/UNIQUE_IMAGE_URL",
      },
    });

    assert.ok(parsed);
    assert.equal(parsed.text, undefined);
    assert.equal((parsed as unknown as Record<string, unknown>).caption, "UNIQUE_IMAGE_CAPTION");
    assert.equal((parsed as unknown as Record<string, unknown>).photoUrl, "https://photo-stal-test.zdn.vn/UNIQUE_IMAGE_URL");
  });
});

describe("ZaloClient.sendChatAction", () => {
  it("posts chat_id and action to sendChatAction with a timeout signal and returns the body's ok", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown>; hasSignal: boolean }> = [];
    const client = new ZaloClient({
      botToken: "tok",
      baseUrl: "https://zalo.test/",
      fetchFn: (async (url: URL | RequestInfo, init?: RequestInit) => {
        calls.push({ url: String(url), body: JSON.parse(String(init?.body)), hasSignal: init?.signal instanceof AbortSignal });
        return Response.json({ ok: true });
      }) as typeof fetch,
    });

    assert.deepEqual(await client.sendChatAction({ chat_id: "c1", action: "typing" }), { ok: true });
    assert.deepEqual(calls, [{ url: "https://zalo.test/bottok/sendChatAction", body: { chat_id: "c1", action: "typing" }, hasSignal: true }]);
  });

  it("reports ok:false for an HTTP error, an ok:false body and a body that is not JSON", async () => {
    const responses = [new Response("{}", { status: 500 }), Response.json({ ok: false }), new Response("<html>", { status: 200 })];
    const client = new ZaloClient({
      botToken: "tok",
      fetchFn: (async () => responses.shift()) as typeof fetch,
    });
    for (let i = 0; i < 3; i += 1) {
      assert.deepEqual(await client.sendChatAction({ chat_id: "c1", action: "typing" }), { ok: false });
    }
  });
});

describe("ZaloClient.sendMessage", () => {
  it("a Zalo server that never answers makes sendMessage reject after the timeout instead of hanging", { timeout: 5_000 }, async () => {
    const pending: http.ServerResponse[] = [];
    const server = http.createServer((_req, res) => {
      pending.push(res);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    const client = new ZaloClient({ botToken: "tok", baseUrl: `http://127.0.0.1:${port}`, sendMessageTimeoutMs: 100 });
    const started = Date.now();
    try {
      await assert.rejects(client.sendMessage({ chat_id: "c1", text: "x" }));
      assert.ok(Date.now() - started < 2_000, "sendMessage must give up close to its timeout");
    } finally {
      for (const res of pending) res.destroy();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
