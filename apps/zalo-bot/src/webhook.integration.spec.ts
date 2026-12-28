import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import { after, before, describe, it } from "node:test";
import dotenv from "dotenv";
dotenv.config();
dotenv.config({ path: ".env.b2test" });
dotenv.config({ path: "../../.env.b2test" });
import pg from "pg";
import { bootstrap } from "./bootstrap.js";
import { createWebhookServer } from "./server.js";
import type { ZaloBotApi } from "./types.js";

const { Pool } = pg;

const TEST_SECRET = "zalo_webhook_test_secret_32chars_long_token";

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
        agent: false, // Không dùng connection pooling để 2 request thật sự đồng thời qua 2 socket riêng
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

describe("apps/zalo-bot: Integration Tests (Postgres thật)", () => {
  let pool: pg.Pool;
  let server: http.Server;
  const testRunId = randomUUID().slice(0, 8);

  before(async () => {
    const dbUrl = process.env.DATABASE_URL;
    if (!dbUrl) {
      throw new Error("DATABASE_URL is missing. Please provide .env.b2test");
    }

    pool = new Pool({ connectionString: dbUrl });

    // Guard an toàn: chỉ cho phép chạy trên DB test
    const res = await pool.query("SELECT current_database() as db");
    const currentDb = res.rows[0].db;
    if (currentDb !== "hnca_b2_test" && !currentDb.endsWith("_test")) {
      throw new Error(`REFUSING to run integration tests on non-test DB: "${currentDb}"`);
    }

    server = createWebhookServer({
      pool,
      secretToken: TEST_SECRET,
      // Test này soi ECHO, không soi thông báo N9. Tắt tường minh để bot không gửi
      // thêm tin và làm lệch số lời gọi sendMessage (nợ N9, xem privacy-notice.spec.ts).
      privacyNoticeEnabled: false,
      echoConfirmEnabled: false,
    });

    await new Promise<void>((resolve) => server.listen(0, resolve));
  });

  after(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    if (pool) {
      // Dọn sạch các row sinh ra trong phiên test
      await pool.query("DELETE FROM he_thong.zalo_inbox_events WHERE message_id LIKE $1", [`test_${testRunId}_%`]);
      await pool.end();
    }
  });

  describe("Row 1: Secret sai/thiếu ⇒ 401 và 0 row", () => {
    it("khi không gửi secret header: trả 401 và 0 row được ghi vào DB", async () => {
      const msgId = `test_${testRunId}_no_secret`;
      const payload = JSON.stringify({
        chat_id: "0a0b0c0d0e0f10111213",
        message_id: msgId,
        chat_type: "PRIVATE",
        text: "Không có header secret",
      });

      const res = await sendRequest(server, "/webhook", {}, payload);

      assert.strictEqual(res.status, 401);

      // Kiểm tra DB: phải 0 row
      const dbRes = await pool.query(
        "SELECT COUNT(*)::int as cnt FROM he_thong.zalo_inbox_events WHERE message_id = $1",
        [msgId]
      );
      assert.strictEqual(dbRes.rows[0].cnt, 0);
    });

    it("khi gửi secret header sai: trả 401 và 0 row được ghi vào DB", async () => {
      const msgId = `test_${testRunId}_wrong_secret`;
      const payload = JSON.stringify({
        chat_id: "0a0b0c0d0e0f10111213",
        message_id: msgId,
        chat_type: "PRIVATE",
        text: "Header secret sai",
      });

      const res = await sendRequest(
        server,
        "/webhook",
        { "x-bot-api-secret-token": "completely_wrong_secret" },
        payload
      );

      assert.strictEqual(res.status, 401);

      // Kiểm tra DB: phải 0 row
      const dbRes = await pool.query(
        "SELECT COUNT(*)::int as cnt FROM he_thong.zalo_inbox_events WHERE message_id = $1",
        [msgId]
      );
      assert.strictEqual(dbRes.rows[0].cnt, 0);
    });
  });

  describe("Row 2: Secret đúng ⇒ 200 + đúng 1 row, raw_payload tương đương JSON sau parse", () => {
    it("secret đúng: trả 200, ghi đúng 1 row, raw_payload tương đương JSON sau parse", async () => {
      const msgId = `test_${testRunId}_valid_secret`;
      const rawObject = {
        chat_id: "0a0b0c0d0e0f10111213",
        message_id: msgId,
        chat_type: "PRIVATE",
        event_name: "message.text.received",
        text: "Nội dung học viên gửi kèm ký tự lạ: 5 < 10 & 3 > 1",
        from: {
          id: "0a0b0c0d0e0f10111213",
          display_name: "Nguyen Van Test",
          is_bot: false,
        },
        date: 1788346403616,
        extra_unmapped_field: { foo: "bar", array: [1, 2, 3] },
      };

      const res = await sendRequest(
        server,
        "/webhook",
        { "x-bot-api-secret-token": TEST_SECRET },
        JSON.stringify(rawObject)
      );

      assert.strictEqual(res.status, 200);

      // Kiểm tra DB
      const dbRes = await pool.query(
        "SELECT * FROM he_thong.zalo_inbox_events WHERE message_id = $1",
        [msgId]
      );
      assert.strictEqual(dbRes.rows.length, 1);
      const row = dbRes.rows[0];

      assert.strictEqual(row.chat_id, "0a0b0c0d0e0f10111213");
      assert.strictEqual(row.message_id, msgId);
      assert.strictEqual(row.chat_type, "PRIVATE");
      assert.strictEqual(row.from_display_name, "Nguyen Van Test");
      assert.strictEqual(row.is_bot, false);
      assert.strictEqual(row.zalo_date_ms, "1788346403616");

      // raw_payload PHẢI tương đương JSON sau parse, kể cả field lạ extra_unmapped_field.
      // KHÔNG phải nguyên văn BYTE: JSONB chuẩn hoá thứ tự khoá và khoảng trắng (nợ N4).
      assert.deepStrictEqual(row.raw_payload, rawObject);
    });
  });

  describe("Row 3: Cùng (chat_id, message_id) 2 lần ⇒ 1 row, vẫn 200", () => {
    it("2 request đồng thời cùng (chat_id, message_id): cả 2 đều trả 200 nhưng chỉ có đúng 1 row trong DB", async () => {
      const msgId = `test_${testRunId}_concurrent_dup`;
      const payload = JSON.stringify({
        chat_id: "0a0b0c0d0e0f10111213",
        message_id: msgId,
        chat_type: "PRIVATE",
        text: "Tin nhắn gửi lặp đồng thời",
      });

      // Bắn 2 request song song (race condition)
      const [res1, res2] = await Promise.all([
        sendRequest(server, "/webhook", { "x-secret-token": TEST_SECRET }, payload),
        sendRequest(server, "/webhook", { "x-secret-token": TEST_SECRET }, payload),
      ]);

      assert.strictEqual(res1.status, 200);
      assert.strictEqual(res2.status, 200);

      // DB chỉ được phép có đúng 1 row duy nhất
      const dbRes = await pool.query(
        "SELECT COUNT(*)::int as cnt FROM he_thong.zalo_inbox_events WHERE message_id = $1",
        [msgId]
      );
      assert.strictEqual(dbRes.rows[0].cnt, 1);
    });
  });

  describe("Row 4: Ghi lỗi ⇒ 5xx, KHÔNG 200", () => {
    it("khi DB ghi lỗi: server trả 500, KHÔNG trả 200", async () => {
      const errorServer = createWebhookServer({
        pool,
        secretToken: TEST_SECRET,
      // Test này soi ECHO, không soi thông báo N9. Tắt tường minh để bot không gửi
      // thêm tin và làm lệch số lời gọi sendMessage (nợ N9, xem privacy-notice.spec.ts).
      privacyNoticeEnabled: false,
        insertEventFn: async () => {
          throw new Error("Simulated DB connection failure / disk full");
        },
      });

      await new Promise<void>((resolve) => errorServer.listen(0, resolve));

      try {
        const payload = JSON.stringify({
          chat_id: "0a0b0c0d0e0f10111213",
          message_id: `test_${testRunId}_error_500`,
          chat_type: "PRIVATE",
          text: "Tin nhắn test lỗi DB",
        });

        const res = await sendRequest(
          errorServer,
          "/webhook",
          { "x-secret-token": TEST_SECRET },
          payload
        );

        // KHÔNG ĐƯỢC LÀ 200! Phải là 500 (fail-closed)
        assert.strictEqual(res.status, 500);
      } finally {
        await new Promise<void>((resolve) => errorServer.close(() => resolve()));
      }
    });
  });

  describe("Row 5: chat_id nhóm zgr-… lưu nguyên chuỗi", () => {
    it("chat_id dạng nhóm zgr-... được lưu nguyên chuỗi, không bị NaN hoặc Number() ép kiểu", async () => {
      const msgId = `test_${testRunId}_zgr_group`;
      const groupChatId = "zgr-662a92a5bfc856960fd9";

      const payload = JSON.stringify({
        chat_id: groupChatId,
        message_id: msgId,
        chat_type: "GROUP",
        text: "Tin nhắn từ nhóm lớp",
      });

      const res = await sendRequest(
        server,
        "/webhook",
        { "x-secret-token": TEST_SECRET },
        payload
      );

      assert.strictEqual(res.status, 200);

      // Kiểm tra DB: chat_id lưu đúng nguyên chuỗi zgr-662a92a5bfc856960fd9
      const dbRes = await pool.query(
        "SELECT chat_id, chat_type FROM he_thong.zalo_inbox_events WHERE message_id = $1",
        [msgId]
      );
      assert.strictEqual(dbRes.rows.length, 1);
      assert.strictEqual(dbRes.rows[0].chat_id, groupChatId);
      assert.strictEqual(dbRes.rows[0].chat_type, "GROUP");
      assert.strictEqual(typeof dbRes.rows[0].chat_id, "string");
    });

    it("from_id được lưu nguyên chuỗi, không bị Number() ép kiểu hoặc mất độ chính xác", async () => {
      const msgId = `test_${testRunId}_from_id_string`;
      const stringFromId = "user_zaloid_9876543210123456789";

      const payload = JSON.stringify({
        chat_id: "0a0b0c0d0e0f10111213",
        message_id: msgId,
        chat_type: "PRIVATE",
        from_id: stringFromId,
        from_display_name: "Học Viên Chuỗi ID",
        text: "Kiểm tra from_id nguyên chuỗi",
      });

      const res = await sendRequest(
        server,
        "/webhook",
        { "x-secret-token": TEST_SECRET },
        payload
      );

      assert.strictEqual(res.status, 200);

      // Kiểm tra DB: from_id lưu đúng nguyên chuỗi user_zaloid_9876543210123456789
      const dbRes = await pool.query(
        "SELECT from_id FROM he_thong.zalo_inbox_events WHERE message_id = $1",
        [msgId]
      );
      assert.strictEqual(dbRes.rows.length, 1);
      assert.strictEqual(dbRes.rows[0].from_id, stringFromId);
      assert.strictEqual(typeof dbRes.rows[0].from_id, "string");
    });
  });

  describe("Row 10: Tên bot đọc động từ getMe qua resolveBotDisplayName (Integration DB thật)", () => {
    class IntegrationMockZaloClient implements ZaloBotApi {
      sendMessageCalls: Array<{ chat_id: string; text: string; parse_mode?: "html" | "markdown" }> = [];
      mockDisplayName = "Bot Postgres Integration Alpha";

      async getMe() {
        return {
          ok: true,
          result: {
            id: "bot_pg_test",
            display_name: this.mockDisplayName,
          },
        };
      }

      async sendMessage(params: { chat_id: string; text: string; parse_mode?: "html" | "markdown" }) {
        this.sendMessageCalls.push(params);
        return { ok: true, result: { message_id: `echo_${Date.now()}` } };
      }
    }

    it("dây nối bootstrap(deps) với DB thật: getMe -> resolveBotDisplayName -> botDisplayName -> server echo: đổi getMe đổi echo", async () => {
      const mockClient = new IntegrationMockZaloClient();

      // Bước 1: getMe trả tên Alpha => bootstrap lấy Alpha
      mockClient.mockDisplayName = "Bot Postgres Integration Alpha";
      const app1 = await bootstrap({
        env: {
          ZALO_WEBHOOK_SECRET: TEST_SECRET,
          ZALO_ECHO_CONFIRM: "true",
          ZALO_PRIVACY_NOTICE: "false",
        },
        pool,
        zaloClient: mockClient,
        listen: false,
      });
      assert.strictEqual(app1.botDisplayName, "Bot Postgres Integration Alpha");

      try {
        await new Promise<void>((resolve) => app1.server.listen(0, resolve));
        const msgId1 = `test_${testRunId}_bot_name_alpha`;
        const res1 = await sendRequest(
          app1.server,
          "/webhook",
          { "x-secret-token": TEST_SECRET },
          JSON.stringify({
            chat_id: "0a0b0c0d0e0f10111213",
            message_id: msgId1,
            chat_type: "PRIVATE",
            text: "Kiểm tra bot name Alpha trên DB thật",
          })
        );
        assert.strictEqual(res1.status, 200);

        // Chờ echo
        await new Promise((r) => setTimeout(r, 50));

        assert.strictEqual(mockClient.sendMessageCalls.length, 1);
        assert.ok(mockClient.sendMessageCalls[0].text.includes("[Bot Postgres Integration Alpha]"));
      } finally {
        await new Promise<void>((resolve) => app1.server.close(() => resolve()));
      }

      // Bước 2: Đổi getMe trả tên Beta => bootstrap lấy Beta
      mockClient.mockDisplayName = "Bot Postgres Integration Beta";
      const app2 = await bootstrap({
        env: {
          ZALO_WEBHOOK_SECRET: TEST_SECRET,
          ZALO_ECHO_CONFIRM: "true",
          ZALO_PRIVACY_NOTICE: "false",
        },
        pool,
        zaloClient: mockClient,
        listen: false,
      });
      assert.strictEqual(app2.botDisplayName, "Bot Postgres Integration Beta");

      try {
        await new Promise<void>((resolve) => app2.server.listen(0, resolve));
        const msgId2 = `test_${testRunId}_bot_name_beta`;
        const res2 = await sendRequest(
          app2.server,
          "/webhook",
          { "x-secret-token": TEST_SECRET },
          JSON.stringify({
            chat_id: "0a0b0c0d0e0f10111213",
            message_id: msgId2,
            chat_type: "PRIVATE",
            text: "Kiểm tra bot name Beta trên DB thật",
          })
        );
        assert.strictEqual(res2.status, 200);

        // Chờ echo
        await new Promise((r) => setTimeout(r, 50));

        assert.strictEqual(mockClient.sendMessageCalls.length, 2);
        assert.ok(mockClient.sendMessageCalls[1].text.includes("[Bot Postgres Integration Beta]"));
        assert.strictEqual(
          mockClient.sendMessageCalls[1].text.includes("[Bot Postgres Integration Alpha]"),
          false
        );
      } finally {
        await new Promise<void>((resolve) => app2.server.close(() => resolve()));
      }
    });
  });
});
