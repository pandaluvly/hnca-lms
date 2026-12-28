import assert from "node:assert/strict";
import http from "node:http";
import { afterEach, describe, it } from "node:test";
import { createWebhookServer } from "./server.js";
import type { AssistantApiClient } from "./assistant-api.js";
import type { ZaloBotApi, ZaloParsedEvent } from "./types.js";

const SECRET = "image-routing-secret";

async function startServer(assistantApiClient: AssistantApiClient, outbound: Array<{ chatId: string; text: string; kind: string }>) {
  const zaloClient: ZaloBotApi = {
    getMe: async () => ({ ok: true, result: { display_name: "Bot HNCA" } }),
    sendMessage: async () => ({ ok: true }),
  };
  const server = createWebhookServer({
    pool: {} as never,
    secretToken: SECRET,
    zaloClient,
    botDisplayName: "Bot HNCA",
    privacyNoticeEnabled: false,
    insertEventFn: async (_pool, _event: ZaloParsedEvent) => ({ inserted: true }),
    assistantApiClient,
    sendOutbound: async (chatId, text, kind) => {
      outbound.push({ chatId, text, kind });
      return { ok: true };
    },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return { server, url: `http://127.0.0.1:${port}` };
}

async function post(url: string, payload: Record<string, unknown>) {
  const response = await fetch(`${url}/webhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Secret-Token": SECRET },
    body: JSON.stringify(payload),
  });
  assert.equal(response.status, 200);
}

async function waitFor(condition: () => boolean, label: string) {
  const deadline = Date.now() + 500;
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function imageEvent(input: {
  id: string;
  type?: "PRIVATE" | "GROUP";
  caption?: string;
  text?: string;
  eventName?: "message.image.received" | "message.unsupported.received";
  photoUrl?: string;
}) {
  return {
    event_name: input.eventName ?? "message.image.received",
    message: {
      message_id: input.id,
      chat: { id: `chat-${input.id}`, chat_type: input.type ?? "PRIVATE" },
      from: { id: `user-${input.id}`, is_bot: false },
      ...(input.text === undefined ? {} : { text: input.text }),
      ...(input.caption === undefined ? {} : { caption: input.caption }),
      ...(input.photoUrl === undefined ? {} : { photo_url: input.photoUrl }),
    },
  };
}

describe("image and unsupported-file routing", () => {
  const servers: http.Server[] = [];

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    })));
  });

  it("forwards a private empty-caption photo with image_url and no message", async () => {
    const asks: Parameters<AssistantApiClient["ask"]>[0][] = [];
    const outbound: Array<{ chatId: string; text: string; kind: string }> = [];
    const assistantApiClient: AssistantApiClient = {
      ask: async (input) => {
        asks.push(input);
        return { kind: "reply", text: "photo reply" };
      },
      unsupportedFile: async () => ({ kind: "reply", text: "fixed" }),
      linkByPhone: async () => "error",
    };
    const app = await startServer(assistantApiClient, outbound);
    servers.push(app.server);

    await post(app.url, imageEvent({ id: "private", caption: "", photoUrl: "https://photo-stal-test.zdn.vn/private" }));
    await waitFor(() => asks.length === 1 && outbound.length === 2, "private photo routing");
    assert.deepEqual(asks, [{
      zaloUserId: "user-private",
      zaloChatId: "chat-private",
      chatType: "PRIVATE",
      imageUrl: "https://photo-stal-test.zdn.vn/private",
      message: undefined,
      zaloDisplayName: undefined,
    }]);
    assert.deepEqual(outbound.map((item) => item.kind), ["typing", "reply"]);
  });

  it("ignores an unmentioned group photo", async () => {
    let asks = 0;
    const assistantApiClient: AssistantApiClient = {
      ask: async () => {
        asks += 1;
        return { kind: "reply", text: "must not send" };
      },
      unsupportedFile: async () => ({ kind: "reply", text: "fixed" }),
      linkByPhone: async () => "error",
    };
    const app = await startServer(assistantApiClient, []);
    servers.push(app.server);

    await post(app.url, imageEvent({
      id: "group-no-mention",
      type: "GROUP",
      caption: "em gửi bài tập",
      photoUrl: "https://photo-stal-test.zdn.vn/group-no-mention",
    }));
    await post(app.url, imageEvent({
      id: "group-prefix-only",
      type: "GROUP",
      caption: "@Bot HNCAx em gửi bài tập",
      photoUrl: "https://photo-stal-test.zdn.vn/group-prefix-only",
    }));
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(asks, 0);
  });

  it("strips the exact bot mention from a group photo caption", async () => {
    const asks: Parameters<AssistantApiClient["ask"]>[0][] = [];
    const assistantApiClient: AssistantApiClient = {
      ask: async (input) => {
        asks.push(input);
        return { kind: "reply", text: "photo reply" };
      },
      unsupportedFile: async () => ({ kind: "reply", text: "fixed" }),
      linkByPhone: async () => "error",
    };
    const app = await startServer(assistantApiClient, []);
    servers.push(app.server);

    await post(app.url, imageEvent({
      id: "group-mentioned",
      type: "GROUP",
      caption: "@Bot HNCA đọc ảnh này",
      photoUrl: "https://photo-stal-test.zdn.vn/group-mentioned",
    }));
    await waitFor(() => asks.length === 1, "mentioned group photo routing");
    assert.equal(asks[0]?.message, "đọc ảnh này");
    assert.equal(asks[0]?.imageUrl, "https://photo-stal-test.zdn.vn/group-mentioned");
  });

  it("sends the fixed unsupported-file reply privately and ignores it in groups", async () => {
    let asks = 0;
    const unsupported: Parameters<AssistantApiClient["unsupportedFile"]>[0][] = [];
    const outbound: Array<{ chatId: string; text: string; kind: string }> = [];
    const assistantApiClient: AssistantApiClient = {
      ask: async () => {
        asks += 1;
        return { kind: "reply", text: "unused" };
      },
      unsupportedFile: async (input) => {
        unsupported.push(input);
        return { kind: "reply", text: "fixed unsupported-file reply" };
      },
      linkByPhone: async () => "error",
    };
    const app = await startServer(assistantApiClient, outbound);
    servers.push(app.server);

    await post(app.url, imageEvent({ id: "unsupported-private", eventName: "message.unsupported.received" }));
    await waitFor(() => unsupported.length === 1 && outbound.length === 2, "private unsupported file routing");
    assert.deepEqual(unsupported, [{ zaloUserId: "user-unsupported-private" }]);
    assert.deepEqual(outbound.map((item) => item.kind), ["typing", "reply"]);
    assert.equal(outbound[1]?.text, "fixed unsupported-file reply");

    await post(app.url, imageEvent({
      id: "unsupported-group",
      type: "GROUP",
      eventName: "message.unsupported.received",
      text: "@Bot HNCA vẫn phải bỏ qua",
    }));
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(unsupported.length, 1);
    assert.equal(asks, 0);
  });

  it("logs enum-only failure for a photo API error", async () => {
    const photoUrl = "https://photo-stal-test.zdn.vn/UNIQUE_LOG_PHOTO_URL";
    const caption = "UNIQUE_LOG_CAPTION";
    const reply = "UNIQUE_LOG_REPLY";
    const warnings: string[] = [];
    const warn = console.warn;
    console.warn = (value: unknown) => warnings.push(String(value));
    try {
      const assistantApiClient: AssistantApiClient = {
        ask: async () => {
          throw new Error(`${photoUrl} ${caption} ${reply}`);
        },
        unsupportedFile: async () => ({ kind: "reply", text: "fixed" }),
        linkByPhone: async () => "error",
      };
      const app = await startServer(assistantApiClient, []);
      servers.push(app.server);
      await post(app.url, imageEvent({ id: "log-error", caption, photoUrl }));
      await waitFor(() => warnings.length === 1, "photo failure log");
    } finally {
      console.warn = warn;
    }
    assert.deepEqual(warnings, ["[zalo-bot] assistant_reply_failed"]);
    assert.equal(warnings.some((line) => line.includes(photoUrl) || line.includes(caption) || line.includes(reply)), false);
  });
});
