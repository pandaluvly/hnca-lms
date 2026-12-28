import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { buildAssistantErrorCopy } from "@hnca/assistant/copy";
import { createAssistantApiClient, stripGroupBotTag, ZALO_API_TIMEOUT_MS } from "./assistant-api.js";
import { ERROR_COPY } from "./copy.js";

describe("Zalo assistant API client", () => {
  const realFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("keeps the bot request timeout above the 55-second API question deadline", () => {
    assert.ok(ZALO_API_TIMEOUT_MS > 55_000);
    assert.equal(ZALO_API_TIMEOUT_MS, 60_000);
  });

  it("strips only the exact display name obtained from getMe and leaves an empty tag empty", () => {
    assert.equal(stripGroupBotTag("@Bé Thông câu hỏi", "Bé Thông"), "câu hỏi");
    assert.equal(stripGroupBotTag("@Other câu hỏi", "Bé Thông"), "@Other câu hỏi");
    assert.equal(stripGroupBotTag("@Bé Thông", "Bé Thông"), "");
    assert.equal(stripGroupBotTag("@Bé Thông ", "Bé Thông"), "");
    assert.equal(stripGroupBotTag("@Bé Thông\t", "Bé Thông"), "");
  });

  it("uses the private and group routes with the service key", async () => {
    const calls: Array<{ url: URL; body: Record<string, unknown>; serviceKey: string | null }> = [];
    globalThis.fetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
      calls.push({
        url: new URL(String(input)),
        body: JSON.parse(String(init?.body)),
        serviceKey: new Headers(init?.headers).get("X-Service-Key"),
      });
      return Response.json({ data: { reply: "đã trả lời" } });
    }) as typeof fetch;
    const client = createAssistantApiClient({ baseUrl: "http://api.test", serviceSecret: "service-secret" });

    assert.deepEqual(await client.ask({ zaloUserId: "u1", zaloChatId: "private-chat", chatType: "PRIVATE", message: "riêng" }), { kind: "reply", text: "đã trả lời" });
    assert.deepEqual(await client.ask({ zaloUserId: "u2", zaloChatId: "group-chat", chatType: "GROUP", message: "nhóm" }), { kind: "reply", text: "đã trả lời" });

    assert.deepEqual(calls.map((call) => ({ path: call.url.pathname, body: call.body, serviceKey: call.serviceKey })), [
      {
        path: "/v1/channels/zalo/assistant/messages",
        body: { zalo_user_id: "u1", message: "riêng" },
        serviceKey: "service-secret",
      },
      {
        path: "/v1/channels/zalo/assistant/group-messages",
        body: { zalo_user_id: "u2", zalo_chat_id: "group-chat", message: "nhóm" },
        serviceKey: "service-secret",
      },
    ]);
  });

  it("assistant_disabled: có câu báo ⇒ reply; reply null ⇒ silent; log không chứa chữ tin nhắn", async () => {
    const replies: unknown[] = ["Tính năng hỏi đáp với Bé Thông chỉ có ở khoá Nâng cao.", null];
    globalThis.fetch = (async () => Response.json({ data: { reply: replies.shift(), proposed_action: null, assistant_disabled: true } })) as typeof fetch;
    const logs: string[] = [];
    const realInfo = console.info;
    console.info = (...args: unknown[]) => { logs.push(args.map(String).join(" ")); };
    try {
      const client = createAssistantApiClient({ baseUrl: "http://api.test", serviceSecret: "s" });
      assert.deepEqual(
        await client.ask({ zaloUserId: "u1", zaloChatId: "c1", chatType: "PRIVATE", message: "bí mật học viên" }),
        { kind: "reply", text: "Tính năng hỏi đáp với Bé Thông chỉ có ở khoá Nâng cao." },
      );
      assert.deepEqual(
        await client.ask({ zaloUserId: "u1", zaloChatId: "c1", chatType: "PRIVATE", message: "bí mật học viên" }),
        { kind: "silent" },
      );
    } finally {
      console.info = realInfo;
    }
    assert.deepEqual(logs, ["[zalo-bot] assistant_disabled_notice_sent", "[zalo-bot] assistant_disabled_silenced"]);
  });

  it("sends a photo URL without a message and uses the unsupported-file route", async () => {
    const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
    globalThis.fetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
      calls.push({ path: new URL(String(input)).pathname, body: JSON.parse(String(init?.body)) });
      return Response.json({ data: { reply: "fixed reply" } });
    }) as typeof fetch;
    const client = createAssistantApiClient({ baseUrl: "http://api.test", serviceSecret: "service-secret" });

    assert.deepEqual(await client.ask({
      zaloUserId: "u1",
      zaloChatId: "c1",
      chatType: "PRIVATE",
      imageUrl: "https://photo-stal-test.zdn.vn/photo",
    }), { kind: "reply", text: "fixed reply" });
    assert.deepEqual(await client.unsupportedFile({ zaloUserId: "u2" }), { kind: "reply", text: "fixed reply" });
    assert.deepEqual(calls, [
      {
        path: "/v1/channels/zalo/assistant/messages",
        body: { zalo_user_id: "u1", image_url: "https://photo-stal-test.zdn.vn/photo" },
      },
      {
        path: "/v1/channels/zalo/assistant/unsupported-file",
        body: { zalo_user_id: "u2" },
      },
    ]);
  });

  it("keeps fixed API errors and builds shared resource errors from cach_goi", async () => {
    const fixed: Array<{ code: keyof typeof ERROR_COPY; chatType: "PRIVATE" | "GROUP"; copy: string }> = [
      { code: "ZALO_NOT_LINKED", chatType: "GROUP", copy: "Em chỉ trả lời cho học viên và giảng viên của lớp này thôi ạ." },
      { code: "ZALO_GROUP_NOT_ASSIGNED", chatType: "GROUP", copy: "Nhóm này chưa được gắn với một lớp học nên em chưa trả lời được ạ. Anh chị nhắn riêng cho em nhé." },
      { code: "ZALO_GROUP_NOT_MEMBER", chatType: "GROUP", copy: "Em chỉ trả lời cho học viên và giảng viên của lớp này thôi ạ." },
      { code: "NETWORK_ERROR", chatType: "PRIVATE", copy: "Em đang bận chút, anh/chị vui lòng thử lại sau nhé." },
    ];
    assert.deepEqual(Object.keys(ERROR_COPY).sort(), fixed.map((entry) => entry.code).sort(), "mọi mã lỗi cố định phải có một dòng trong bảng test");
    const warnings: string[] = [];
    const warn = console.warn;
    let responseIndex = 0;
    console.warn = (value: unknown) => warnings.push(String(value));
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: { code: fixed[responseIndex++]?.code } }), { status: 400 })) as typeof fetch;

    try {
      const client = createAssistantApiClient({ baseUrl: "http://api.test", serviceSecret: "service-secret" });
      for (const entry of fixed) {
        assert.deepEqual(await client.ask({ zaloUserId: "u1", zaloChatId: "c1", chatType: entry.chatType, message: "hoi" }), { kind: "reply", text: entry.copy });
        assert.equal(ERROR_COPY[entry.code], entry.copy);
      }
    } finally {
      console.warn = warn;
    }
    assert.deepEqual(warnings, fixed.map((entry) => `[zalo-bot] assistant_api_error=${entry.code}`));

    globalThis.fetch = (async () => new Response(JSON.stringify({ error: { code: "ASSISTANT_USER_DAILY_LIMIT", details: { cach_goi: "chị Lan" } } }), { status: 429 })) as typeof fetch;
    const client = createAssistantApiClient({ baseUrl: "http://api.test", serviceSecret: "service-secret" });
    assert.deepEqual(await client.ask({ zaloUserId: "u1", zaloChatId: "c1", chatType: "PRIVATE", message: "hoi", zaloDisplayName: "Tên Zalo" }), { kind: "reply", text: buildAssistantErrorCopy("ASSISTANT_USER_DAILY_LIMIT", "chị Lan") });
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: { code: "ASSISTANT_UPSTREAM_ERROR" } }), { status: 502 })) as typeof fetch;
    assert.deepEqual(await client.ask({ zaloUserId: "u1", zaloChatId: "c1", chatType: "PRIVATE", message: "hoi", zaloDisplayName: "Khang" }), { kind: "reply", text: buildAssistantErrorCopy("ASSISTANT_UPSTREAM_ERROR", "anh/chị Khang") });
  });

  it("private ZALO_NOT_LINKED is reported as not_linked so the caller can run the link flow", async () => {
    const warn = console.warn;
    console.warn = () => undefined;
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: { code: "ZALO_NOT_LINKED" } }), { status: 403 })) as typeof fetch;
    try {
      const client = createAssistantApiClient({ baseUrl: "http://api.test", serviceSecret: "service-secret" });
      assert.deepEqual(await client.ask({ zaloUserId: "u1", zaloChatId: "c1", chatType: "PRIVATE", message: "hoi" }), { kind: "not_linked" });
    } finally {
      console.warn = warn;
    }
  });

  it("linkByPhone posts the strict body with the service key and returns only the three known results", async () => {
    const calls: Array<{ path: string; body: Record<string, unknown>; serviceKey: string | null }> = [];
    const results = ["linked", "pending", "invalid_phone", "ineligible"];
    globalThis.fetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
      calls.push({ path: new URL(String(input)).pathname, body: JSON.parse(String(init?.body)), serviceKey: new Headers(init?.headers).get("X-Service-Key") });
      const result = results[calls.length - 1];
      return Response.json({ success: true, data: result === "linked" ? { result, cach_goi: "chị Lan" } : { result } });
    }) as typeof fetch;
    const client = createAssistantApiClient({ baseUrl: "http://api.test", serviceSecret: "service-secret" });

    for (const expected of results) {
      assert.deepEqual(
        await client.linkByPhone({ zaloUserId: "u1", sdt: "0901234567", zaloDisplayName: "Khang" }),
        expected === "linked" ? { result: expected, cach_goi: "chị Lan" } : { result: expected },
      );
    }
    assert.deepEqual(calls[0], {
      path: "/v1/channels/zalo/link/by-phone",
      body: { zalo_user_id: "u1", sdt: "0901234567", zalo_display_name: "Khang" },
      serviceKey: "service-secret",
    });
  });

  it("HTML-escapes cách gọi from the API and the Zalo display name before building an error reply", async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({
      error: { code: "ASSISTANT_USER_DAILY_LIMIT", details: { cach_goi: "chị <b>&Lan" } },
    }), { status: 429 })) as typeof fetch;
    const client = createAssistantApiClient({ baseUrl: "http://api.test", serviceSecret: "service-secret" });
    const reply = await client.ask({
      zaloUserId: "u1",
      zaloChatId: "c1",
      chatType: "PRIVATE",
      message: "hoi",
      zaloDisplayName: "<b>&Khang",
    });
    assert.deepEqual(reply, {
      kind: "reply",
      text: buildAssistantErrorCopy("ASSISTANT_USER_DAILY_LIMIT", "chị &lt;b&gt;&amp;Lan"),
    });
    assert.doesNotMatch(reply.text, /<b>/);
  });

  it("linkByPhone maps an unknown result, an HTTP error and a network failure to 'error' without retrying or logging the number", async () => {
    const marker = "0977001122";
    const warnings: string[] = [];
    const warn = console.warn;
    console.warn = (value: unknown) => warnings.push(String(value));
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls === 1) return Response.json({ success: true, data: { result: "no_match" } });
      if (calls === 2) return new Response(JSON.stringify({ error: { code: marker, message: marker } }), { status: 401 });
      throw new Error(marker);
    }) as typeof fetch;
    try {
      const client = createAssistantApiClient({ baseUrl: "http://api.test", serviceSecret: "service-secret" });
      for (let i = 0; i < 3; i += 1) {
        assert.equal(await client.linkByPhone({ zaloUserId: marker, sdt: marker, zaloDisplayName: marker }), "error");
      }
    } finally {
      console.warn = warn;
    }
    assert.equal(calls, 3, "no retry");
    assert.equal(warnings.some((line) => line.includes(marker)), false);
    assert.deepEqual(warnings, [
      "[zalo-bot] link_api_error=BAD_RESPONSE",
      "[zalo-bot] link_api_error=BAD_RESPONSE",
      "[zalo-bot] link_api_error=NETWORK_ERROR",
    ]);
  });

  it("aborts a hanging request once and sends the fixed generic apology without leaking the api body", async () => {
    let calls = 0;
    const marker = "UNIQUE_PRIVATE_MARKER";
    const warnings: string[] = [];
    const warn = console.warn;
    console.warn = (value: unknown) => warnings.push(String(value));
    globalThis.fetch = ((_: URL | RequestInfo, init?: RequestInit) => {
      calls += 1;
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error(marker))));
    }) as typeof fetch;
    try {
      const client = createAssistantApiClient({ baseUrl: "http://api.test", serviceSecret: "service-secret", timeoutMs: 10 });
      assert.deepEqual(await client.ask({ zaloUserId: "u1", zaloChatId: "c1", chatType: "PRIVATE", message: marker }), { kind: "reply", text: buildAssistantErrorCopy("ASSISTANT_UPSTREAM_ERROR", "anh/chị") });
    } finally {
      console.warn = warn;
    }

    assert.equal(calls, 1, "a timeout must not retry the API request");
    assert.equal(warnings.some((line) => line.includes(marker)), false, "logs must not carry user text or API body");
    assert.deepEqual(warnings, ["[zalo-bot] assistant_api_error=NETWORK_ERROR"]);
  });

  it("logs fixed codes only for HTTP bodies, timeouts, and network failures", async () => {
    const marker = "UNIQUE_API_BODY_MARKER";
    const warnings: string[] = [];
    const warn = console.warn;
    console.warn = (value: unknown) => warnings.push(String(value));
    let attempt = 0;
    globalThis.fetch = (async () => {
      attempt += 1;
      if (attempt <= 2) return new Response(JSON.stringify({ error: { code: marker, detail: marker } }), { status: attempt === 1 ? 400 : 500 });
      throw new Error(marker);
    }) as typeof fetch;
    try {
      const client = createAssistantApiClient({ baseUrl: "http://api.test", serviceSecret: "service-secret", timeoutMs: 10 });
      await client.ask({ zaloUserId: marker, zaloChatId: "c1", chatType: "PRIVATE", message: marker });
      await client.ask({ zaloUserId: marker, zaloChatId: "c1", chatType: "PRIVATE", message: marker });
      await client.ask({ zaloUserId: marker, zaloChatId: "c1", chatType: "PRIVATE", message: marker });
    } finally {
      console.warn = warn;
    }
    assert.equal(warnings.some((line) => line.includes(marker)), false);
    assert.deepEqual(warnings, [
      "[zalo-bot] assistant_api_error=NETWORK_ERROR",
      "[zalo-bot] assistant_api_error=NETWORK_ERROR",
      "[zalo-bot] assistant_api_error=NETWORK_ERROR",
    ]);
  });

  it("does not log a photo URL or caption when the assistant API fails", async () => {
    const photoUrl = "https://photo-stal-test.zdn.vn/UNIQUE_PHOTO_URL";
    const caption = "UNIQUE_PHOTO_CAPTION";
    const warnings: string[] = [];
    const warn = console.warn;
    console.warn = (value: unknown) => warnings.push(String(value));
    globalThis.fetch = (async () => {
      throw new Error(`${photoUrl} ${caption}`);
    }) as typeof fetch;
    try {
      const client = createAssistantApiClient({ baseUrl: "http://api.test", serviceSecret: "service-secret" });
      await client.ask({
        zaloUserId: "u1",
        zaloChatId: "c1",
        chatType: "PRIVATE",
        message: caption,
        imageUrl: photoUrl,
      });
    } finally {
      console.warn = warn;
    }
    assert.equal(warnings.some((line) => line.includes(photoUrl) || line.includes(caption)), false);
    assert.deepEqual(warnings, ["[zalo-bot] assistant_api_error=NETWORK_ERROR"]);
  });
});
