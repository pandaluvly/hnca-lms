import assert from "node:assert/strict";
import type http from "node:http";
import { afterEach, describe, it } from "node:test";
import { createWebhookServer } from "./server.js";
import type { AssistantApiClient } from "./assistant-api.js";
import type { ZaloBotApi, ZaloParsedEvent } from "./types.js";

const SECRET = "webhook-verification-secret";

// Hình dạng tin Zalo gửi khi xác minh webhook (setWebhook), đo từ log PROD: không có `chat`, `from`.
const VERIFICATION_PAYLOAD = {
  event_name: "message.text.received",
  message: { date: 1788400000000, message_id: "verify-1", text: "ping" },
};

describe("Zalo webhook verification", () => {
  let server: http.Server | undefined;
  afterEach(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    server = undefined;
  });

  async function start(inserted: ZaloParsedEvent[], assistantCalls: unknown[]) {
    const zaloClient: ZaloBotApi = {
      getMe: async () => ({ ok: true, result: { display_name: "Bot HNCA" } }),
      sendMessage: async () => ({ ok: true }),
    };
    const assistantApiClient = {
      ask: async (...args: unknown[]) => {
        assistantCalls.push(args);
        throw new Error("assistant must not be called");
      },
    } as unknown as AssistantApiClient;
    server = createWebhookServer({
      pool: {} as never,
      secretToken: SECRET,
      zaloClient,
      botDisplayName: "Bot HNCA",
      privacyNoticeEnabled: false,
      insertEventFn: async (_pool, event: ZaloParsedEvent) => {
        inserted.push(event);
        return { inserted: true };
      },
      assistantApiClient,
      sendOutbound: async () => ({ ok: true }),
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
  }

  it("trả 2xx cho tin xác minh không có chat và không ghi DB", async () => {
    const inserted: ZaloParsedEvent[] = [];
    const assistantCalls: unknown[] = [];
    const url = await start(inserted, assistantCalls);
    const response = await fetch(`${url}/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Secret-Token": SECRET },
      body: JSON.stringify(VERIFICATION_PAYLOAD),
    });
    assert.equal(response.status, 200);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(inserted.length, 0);
    assert.equal(assistantCalls.length, 0);
  });

  it("vẫn trả 401 khi thiếu khoá bí mật", async () => {
    const url = await start([], []);
    const response = await fetch(`${url}/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(VERIFICATION_PAYLOAD),
    });
    assert.equal(response.status, 401);
  });
});
