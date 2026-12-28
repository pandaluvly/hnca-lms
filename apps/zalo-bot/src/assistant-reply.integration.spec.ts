import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import { after, before, describe, it } from "node:test";
import pg from "pg";
import { bootstrap, type BootstrapResult } from "./bootstrap.js";
import { createOutboundSender } from "./outbound.js";
import { ZaloClient } from "./zalo.client.js";

const { Pool } = pg;
const SECRET = "zalo-assistant-integration-secret";
const runId = randomUUID().slice(0, 8);

interface RequestRecord {
  path: string;
  body: Record<string, unknown>;
}

function startJsonServer(handler: (request: RequestRecord) => Record<string, unknown> | undefined): Promise<{ server: http.Server; url: string; calls: RequestRecord[] }> {
  const calls: RequestRecord[] = [];
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const request = { path: req.url ?? "/", body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {} };
    calls.push(request);
    const response = handler(request);
    if (response === undefined) return;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(response));
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => {
    const address = server.address() as { port: number };
    resolve({ server, url: `http://127.0.0.1:${address.port}`, calls });
  }));
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
}

async function waitFor<T>(read: () => Promise<T | undefined>, label: string, timeoutMs = 3_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function post(url: string, payload: Record<string, unknown>): Promise<number> {
  const response = await fetch(`${url}/webhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Secret-Token": SECRET },
    body: JSON.stringify(payload),
  });
  return response.status;
}

describe("Task 4: bootstrap -> assistant API -> Zalo outbound counter (Postgres thật)", () => {
  let pool: pg.Pool;
  let api: Awaited<ReturnType<typeof startJsonServer>>;
  let zalo: Awaited<ReturnType<typeof startJsonServer>>;
  let kuma: Awaited<ReturnType<typeof startJsonServer>>;
  let app: BootstrapResult | undefined;
  let hangAssistantApi = false;
  let disabledCalls = 0;

  before(async () => {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) throw new Error("DATABASE_URL is required for Task 4 integration");
    pool = new Pool({ connectionString: databaseUrl });
    const database = await pool.query<{ db: string }>("SELECT current_database() AS db");
    if (!database.rows[0].db.endsWith("_test")) throw new Error("refusing non-test database");
    api = await startJsonServer((request) => hangAssistantApi
      ? undefined
      : request.body.zalo_user_id === "user-disabled"
        ? { data: { reply: disabledCalls++ === 0 ? "Tính năng hỏi đáp với Bé Thông chỉ có ở khoá Nâng cao." : null, proposed_action: null, assistant_disabled: true } }
      : request.path.endsWith("/unsupported-file")
        ? { data: { reply: "Em chưa đọc được loại tin này trên Zalo (tệp, danh thiếp…). Anh/chị gõ nội dung bằng chữ, hoặc gửi tệp qua Bé Thông trên web giúp em nhé." } }
        : { data: { reply: "phan hoi tu api" } });
    zalo = await startJsonServer((request) => request.path.endsWith("/getMe")
      ? { ok: true, result: { display_name: "Bot HNCA" } }
      : { ok: true, result: { message_id: "fake-zalo-message" } });
    kuma = await startJsonServer(() => ({ ok: true }));
  });

  after(async () => {
    if (app?.server.listening) await closeServer(app.server);
    await pool.query("DELETE FROM he_thong.zalo_outbound_messages WHERE chat_id LIKE $1", [`task4-${runId}-%`]);
    await pool.query("DELETE FROM he_thong.zalo_privacy_notices WHERE chat_id LIKE $1", [`task4-${runId}-%`]);
    await pool.query("DELETE FROM he_thong.zalo_inbox_events WHERE message_id LIKE $1", [`task4-${runId}-%`]);
    await closeServer(api.server);
    await closeServer(zalo.server);
    await closeServer(kuma.server);
    await pool.end();
  });

  async function start(extraEnv: NodeJS.ProcessEnv = {}): Promise<string> {
    if (app?.server.listening) await closeServer(app.server);
    const client = new ZaloClient({ botToken: "fake-token", baseUrl: zalo.url });
    app = await bootstrap({
      pool,
      zaloClient: client,
      listen: true,
      env: {
        PORT: "0",
        ZALO_WEBHOOK_SECRET: SECRET,
        ZALO_ECHO_CONFIRM: "true",
        HNCA_API_URL: api.url,
        ZALO_BOT_SERVICE_SECRET: "service-secret",
        KUMA_ZALO_OUTBOUND_PUSH_URL: kuma.url,
        ...extraEnv,
      },
    });
    const server = app.server;
    if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
    return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  }

  function event(suffix: string, input: {
    type?: "PRIVATE" | "GROUP";
    eventName?: "message.text.received" | "message.image.received" | "message.unsupported.received";
    text?: string;
    caption?: string;
    photoUrl?: string;
    bot?: boolean;
  }): Record<string, unknown> {
    const chatId = `task4-${runId}-${suffix}`;
    return {
      event_name: input.eventName ?? "message.text.received",
      message: {
        message_id: `task4-${runId}-${suffix}`,
        chat: { id: chatId, chat_type: input.type ?? "PRIVATE" },
        from: { id: `user-${suffix}`, is_bot: input.bot ?? false, display_name: "Hoc vien" },
        ...(input.text === undefined ? {} : { text: input.text }),
        ...(input.caption === undefined ? {} : { caption: input.caption }),
        ...(input.photoUrl === undefined ? {} : { photo_url: input.photoUrl }),
      },
    };
  }

  async function seedMonthTo(target: number, chatId: string): Promise<void> {
    const current = await pool.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM he_thong.zalo_outbound_messages WHERE thang = to_char(now() AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM')",
    );
    const missing = target - current.rows[0].count;
    if (missing < 0) throw new Error(`test DB already has ${current.rows[0].count} sends, cannot exercise threshold ${target}`);
    if (missing === 0) return;
    await pool.query(
      "INSERT INTO he_thong.zalo_outbound_messages (thang, chat_id, loai) SELECT to_char(now() AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM'), $1, 'notification' FROM generate_series(1, $2)",
      [chatId, missing],
    );
  }

  it("private reply follows the real bootstrap wiring and counts echo, notice, typing, and reply", async () => {
    const url = await start();
    const suffix = "private";
    assert.equal(await post(url, event(suffix, { text: "cau hoi rieng" })), 200);

    const chatId = `task4-${runId}-${suffix}`;
    const kinds = await waitFor(async () => {
      const result = await pool.query<{ loai: string }>("SELECT loai FROM he_thong.zalo_outbound_messages WHERE chat_id = $1 ORDER BY id", [chatId]);
      return result.rows.length === 4 ? result.rows.map((row) => row.loai) : undefined;
    }, "four counted sends");
    assert.deepEqual(kinds, ["echo", "notice", "typing", "reply"]);
    const call = await waitFor(async () => api.calls.find((candidate) => candidate.path.endsWith("/messages")), "private API call");
    assert.deepEqual(call.body, { zalo_user_id: `user-${suffix}`, message: "cau hoi rieng" });
  });

  it("người không được hỏi gửi 2 tin 1-1 ⇒ đúng một câu báo, tin sau im (vẫn typing), log không có chữ tin", async () => {
    const url = await start({ ZALO_PRIVACY_NOTICE: "false", ZALO_ECHO_CONFIRM: "false" });
    const chatId = `task4-${runId}-disabled`;
    const logs: string[] = [];
    const realInfo = console.info;
    const realLog = console.log;
    console.info = (...args: unknown[]) => { logs.push(args.map(String).join(" ")); };
    console.log = (...args: unknown[]) => { logs.push(args.map(String).join(" ")); };
    try {
      const first = { ...event("disabled", { text: "cau hoi kin thu nhat" }) };
      assert.equal(await post(url, first), 200);
      await waitFor(async () => disabledCalls === 1 ? true : undefined, "first disabled call");
      const second = event("disabled", { text: "cau hoi kin thu hai" });
      (second.message as Record<string, unknown>).message_id = `task4-${runId}-disabled-2`;
      assert.equal(await post(url, second), 200);
      await waitFor(async () => disabledCalls === 2 ? true : undefined, "second disabled call");
      await new Promise((resolve) => setTimeout(resolve, 150));
    } finally {
      console.info = realInfo;
      console.log = realLog;
    }
    const kinds = (await pool.query<{ loai: string }>("SELECT loai FROM he_thong.zalo_outbound_messages WHERE chat_id = $1 ORDER BY id", [chatId])).rows.map((row) => row.loai);
    assert.equal(kinds.filter((kind) => kind === "reply").length, 1);
    const replies = zalo.calls.filter((call) => call.path.endsWith("/sendMessage") && call.body.chat_id === chatId);
    assert.deepEqual(replies.map((call) => call.body.text), ["Tính năng hỏi đáp với Bé Thông chỉ có ở khoá Nâng cao."]);
    assert.ok(logs.some((line) => line.includes("assistant_disabled_silenced")));
    assert.ok(!logs.some((line) => line.includes("cau hoi kin")), "log không chứa chữ tin nhắn");
  });

  it("group routing strips only the exact getMe name", async () => {
    const url = await start({ ZALO_PRIVACY_NOTICE: "false", ZALO_ECHO_CONFIRM: "false" });
    const suffix = "group";
    assert.equal(await post(url, event(suffix, { type: "GROUP", text: "@Bot HNCA bai tap nay" })), 200);

    const call = await waitFor(async () => api.calls.find((candidate) => candidate.path.endsWith("/group-messages") && candidate.body.zalo_chat_id === `task4-${runId}-${suffix}`), "group API call");
    assert.deepEqual(call.body, {
      zalo_user_id: `user-${suffix}`,
      zalo_chat_id: `task4-${runId}-${suffix}`,
      message: "bai tap nay",
    });
  });

  it("does not call the assistant API for no-text or bot events through bootstrap", async () => {
    const url = await start({ ZALO_PRIVACY_NOTICE: "false", ZALO_ECHO_CONFIRM: "false" });
    const before = api.calls.length;
    assert.equal(await post(url, event("no-text", {})), 200);
    assert.equal(await post(url, event("bot", { text: "ignore", bot: true })), 200);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(api.calls.length, before);
  });

  it("forwards a private photo with an empty caption as image_url only through bootstrap", async () => {
    const url = await start({ ZALO_PRIVACY_NOTICE: "false", ZALO_ECHO_CONFIRM: "false" });
    const suffix = "private-photo";
    const photoUrl = "https://photo-stal-test.zdn.vn/private-photo";
    assert.equal(await post(url, event(suffix, {
      eventName: "message.image.received",
      caption: "",
      photoUrl,
    })), 200);

    const call = await waitFor(
      async () => api.calls.find((candidate) => candidate.path.endsWith("/messages") && candidate.body.zalo_user_id === `user-${suffix}`),
      "private photo API call",
    );
    assert.deepEqual(call.body, { zalo_user_id: `user-${suffix}`, image_url: photoUrl });
    const kinds = await waitFor(async () => {
      const result = await pool.query<{ loai: string }>("SELECT loai FROM he_thong.zalo_outbound_messages WHERE chat_id = $1 ORDER BY id", [`task4-${runId}-${suffix}`]);
      return result.rows.length === 2 ? result.rows.map((row) => row.loai) : undefined;
    }, "private photo typing and reply");
    assert.deepEqual(kinds, ["typing", "reply"]);
  });

  it("ignores a group photo without a bot mention through bootstrap", async () => {
    const url = await start({ ZALO_PRIVACY_NOTICE: "false", ZALO_ECHO_CONFIRM: "false" });
    const before = api.calls.length;
    assert.equal(await post(url, event("group-photo-no-mention", {
      type: "GROUP",
      eventName: "message.image.received",
      caption: "em gửi ảnh bài tập",
      photoUrl: "https://photo-stal-test.zdn.vn/group-photo-no-mention",
    })), 200);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(api.calls.length, before);
  });

  it("strips the bot mention before forwarding a group photo through bootstrap", async () => {
    const url = await start({ ZALO_PRIVACY_NOTICE: "false", ZALO_ECHO_CONFIRM: "false" });
    const suffix = "group-photo-mentioned";
    const photoUrl = "https://photo-stal-test.zdn.vn/group-photo-mentioned";
    assert.equal(await post(url, event(suffix, {
      type: "GROUP",
      eventName: "message.image.received",
      caption: "@Bot HNCA giúp em đọc ảnh này",
      photoUrl,
    })), 200);
    const call = await waitFor(
      async () => api.calls.find((candidate) => candidate.path.endsWith("/group-messages") && candidate.body.zalo_chat_id === `task4-${runId}-${suffix}`),
      "mentioned group photo API call",
    );
    assert.deepEqual(call.body, {
      zalo_user_id: `user-${suffix}`,
      zalo_chat_id: `task4-${runId}-${suffix}`,
      message: "giúp em đọc ảnh này",
      image_url: photoUrl,
    });
  });

  it("sends the fixed unsupported-file reply only for a private event through bootstrap", async () => {
    const url = await start({ ZALO_PRIVACY_NOTICE: "false", ZALO_ECHO_CONFIRM: "false" });
    const privateSuffix = "unsupported-private";
    assert.equal(await post(url, event(privateSuffix, { eventName: "message.unsupported.received" })), 200);
    const privateCall = await waitFor(
      async () => api.calls.find((candidate) => candidate.path.endsWith("/unsupported-file") && candidate.body.zalo_user_id === `user-${privateSuffix}`),
      "private unsupported file API call",
    );
    assert.deepEqual(privateCall.body, { zalo_user_id: `user-${privateSuffix}` });
    const privateReply = await waitFor(
      async () => zalo.calls.find((candidate) => candidate.path.endsWith("/sendMessage") && candidate.body.chat_id === `task4-${runId}-${privateSuffix}`),
      "private unsupported file reply",
    );
    assert.equal(privateReply.body.text, "Em chưa đọc được loại tin này trên Zalo (tệp, danh thiếp…). Anh/chị gõ nội dung bằng chữ, hoặc gửi tệp qua Bé Thông trên web giúp em nhé.");

    const before = api.calls.length;
    assert.equal(await post(url, event("unsupported-group", { type: "GROUP", eventName: "message.unsupported.received" })), 200);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(api.calls.length, before, "a group unsupported-file event is ignored");
  });

  it("bounds a hanging assistant API request through bootstrap without retrying", async () => {
    const timeoutMs = 50;
    const url = await start({
      ZALO_PRIVACY_NOTICE: "false",
      ZALO_ECHO_CONFIRM: "false",
      ZALO_API_TIMEOUT_MS: String(timeoutMs),
    });
    const suffix = "timeout";
    const beforeApiCalls = api.calls.length;
    const beforeSends = zalo.calls.filter((call) => call.path.endsWith("/sendMessage")).length;
    hangAssistantApi = true;

    try {
      assert.equal(await post(url, event(suffix, { text: "api treo" })), 200);
      await waitFor(
        async () => api.calls.length === beforeApiCalls + 1 ? api.calls : undefined,
        "one hanging assistant API request",
        500,
      );
      const apology = await waitFor(
        async () => zalo.calls.find((call) => call.path.endsWith("/sendMessage") && call.body.chat_id === `task4-${runId}-${suffix}`),
        "one timeout apology",
        500,
      );
      assert.equal(apology.body.text, "Em chưa trả lời được, anh/chị Hoc vien thử lại sau nhé.");

      await new Promise((resolve) => setTimeout(resolve, timeoutMs * 3));
      assert.equal(api.calls.length, beforeApiCalls + 1, "no retry after a second timeout window");
      assert.equal(zalo.calls.filter((call) => call.path.endsWith("/sendMessage")).length, beforeSends + 1, "one apology only");
    } finally {
      hangAssistantApi = false;
    }
  });

  it("the cap stops all Zalo sends and crossing 80 percent turns the periodic Kuma push to down", async () => {
    const capChat = `task4-${runId}-cap-seed`;
    await seedMonthTo(3000, capChat);
    const beforeSends = zalo.calls.filter((call) => call.path.endsWith("/sendMessage") || call.path.endsWith("/sendChatAction")).length;
    const capUrl = await start({ ZALO_PRIVACY_NOTICE: "false" });
    assert.equal(await post(capUrl, event("capped", { text: "bi chan" })), 200);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(zalo.calls.filter((call) => call.path.endsWith("/sendMessage") || call.path.endsWith("/sendChatAction")).length, beforeSends, "the counter is checked before each send");
    await pool.query("DELETE FROM he_thong.zalo_outbound_messages WHERE chat_id = $1", [capChat]);

    await pool.query("DELETE FROM he_thong.zalo_outbound_messages WHERE chat_id LIKE $1", [`task4-${runId}-%`]);

    const alertChat = `task4-${runId}-alert-seed`;
    await seedMonthTo(2399, alertChat);
    const beforeAlerts = kuma.calls.length;
    const alertUrl = await start({ ZALO_PRIVACY_NOTICE: "false", ZALO_ECHO_CONFIRM: "false", KUMA_ZALO_OUTBOUND_PUSH_INTERVAL_MS: "30" });
    const statusOf = (call: RequestRecord) => new URL(call.path, "http://x").searchParams.get("status");
    await waitFor(async () => kuma.calls.slice(beforeAlerts).find((call) => statusOf(call) === "up"), "an up push below 80 percent");
    assert.equal(await post(alertUrl, event("alert", { text: "qua nguong" })), 200);
    const alertChatId = `task4-${runId}-alert`;
    await waitFor(async () => {
      const result = await pool.query<{ loai: string }>("SELECT loai FROM he_thong.zalo_outbound_messages WHERE chat_id = $1 ORDER BY id", [alertChatId]);
      return result.rows.length === 2 ? result.rows : undefined;
    }, "the crossing typing and reply");
    const afterCrossing = kuma.calls.length;
    await waitFor(async () => kuma.calls.slice(afterCrossing).find((call) => statusOf(call) === "down"), "a down push after crossing 80 percent");
    await app?.stopOutboundKuma?.();
  });

  it("serializes concurrent sends at cap minus one with the real Postgres counter", async () => {
    const seedChat = `task4-${runId}-concurrent-seed`;
    await pool.query("DELETE FROM he_thong.zalo_outbound_messages WHERE chat_id LIKE $1", [`task4-${runId}-%`]);
    await seedMonthTo(2_999, seedChat);
    let sends = 0;
    const sender = createOutboundSender({
      pool,
      zaloClient: {
        getMe: async () => ({ ok: true }),
        sendMessage: async () => {
          sends += 1;
          await new Promise((resolve) => setTimeout(resolve, 10));
          return { ok: true };
        },
      },
    });

    await Promise.all([
      sender(`task4-${runId}-concurrent-a`, "one", "reply"),
      sender(`task4-${runId}-concurrent-b`, "two", "reply"),
    ]);

    const count = await pool.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM he_thong.zalo_outbound_messages WHERE thang = to_char(now() AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM')",
    );
    assert.equal(sends, 1);
    assert.equal(count.rows[0]?.count, 3_000);
    await pool.query("DELETE FROM he_thong.zalo_outbound_messages WHERE chat_id LIKE $1", [`task4-${runId}-%`]);
  });
});
