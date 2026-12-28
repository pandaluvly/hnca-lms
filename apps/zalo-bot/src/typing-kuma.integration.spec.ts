import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import { after, before, describe, it } from "node:test";
import pg from "pg";
import { bootstrap, type BootstrapResult } from "./bootstrap.js";
import { ZaloClient } from "./zalo.client.js";

const { Pool } = pg;
const SECRET = "zalo-typing-kuma-integration-secret";
const runId = randomUUID().slice(0, 8);

interface RequestRecord {
  path: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
}

function startServer(handler: (request: RequestRecord) => { status?: number; body: unknown } | Promise<{ status?: number; body: unknown }>): Promise<{ server: http.Server; url: string; calls: RequestRecord[] }> {
  const calls: RequestRecord[] = [];
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const request = { path: req.url ?? "/", headers: req.headers, body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {} };
    calls.push(request);
    const response = await handler(request);
    res.writeHead(response.status ?? 200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(response.body));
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

async function waitFor<T>(read: () => T | undefined, label: string, timeoutMs = 3_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const MONTH_SQL = "to_char(now() AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM')";

describe("Task 6: typing một lần + Kuma định kỳ (Postgres thật, api/Zalo/Kuma giả)", () => {
  let pool: pg.Pool;
  let api: Awaited<ReturnType<typeof startServer>>;
  let zalo: Awaited<ReturnType<typeof startServer>>;
  let kuma: Awaited<ReturnType<typeof startServer>>;
  let app: BootstrapResult | undefined;
  let typingResponse: { status?: number; body: unknown } = { body: { ok: true } };
  let apiMode: "reply" | "not_linked" = "reply";
  let apiDelayMs = 0;

  before(async () => {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) throw new Error("DATABASE_URL is required for Task 6 integration");
    pool = new Pool({ connectionString: databaseUrl });
    const database = await pool.query<{ db: string }>("SELECT current_database() AS db");
    if (!database.rows[0].db.endsWith("_test")) throw new Error("refusing non-test database");
    api = await startServer(async (request) => {
      if (apiDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, apiDelayMs));
      if (request.path.includes("/link/by-phone")) return { body: { success: true, data: { result: "linked" } } };
      if (apiMode === "not_linked") return { status: 403, body: { success: false, error: { code: "ZALO_NOT_LINKED" } } };
      return { body: { success: true, data: { reply: "phan hoi tu api" } } };
    });
    zalo = await startServer((request) => {
      if (request.path.endsWith("/getMe")) return { body: { ok: true, result: { display_name: "Bot HNCA" } } };
      if (request.path.endsWith("/sendChatAction")) return typingResponse;
      return { body: { ok: true, result: { message_id: "fake-zalo-message" } } };
    });
    kuma = await startServer(() => ({ body: { ok: true } }));
  });

  after(async () => {
    if (app?.server.listening) await app.shutdown();
    await pool.query("DELETE FROM he_thong.zalo_outbound_messages WHERE chat_id LIKE $1", [`task6-${runId}-%`]);
    await pool.query("DELETE FROM he_thong.zalo_inbox_events WHERE message_id LIKE $1", [`task6-${runId}-%`]);
    await closeServer(api.server);
    await closeServer(zalo.server);
    await closeServer(kuma.server);
    await pool.end();
  });

  async function start(extraEnv: NodeJS.ProcessEnv = {}): Promise<string> {
    if (app) await app.shutdown();
    app = await bootstrap({
      pool: new Pool({ connectionString: process.env.DATABASE_URL }),
      zaloClient: new ZaloClient({ botToken: "fake-token", baseUrl: zalo.url }),
      listen: true,
      env: {
        PORT: "0",
        ZALO_WEBHOOK_SECRET: SECRET,
        ZALO_PRIVACY_NOTICE: "false",
        ZALO_ECHO_CONFIRM: "false",
        HNCA_API_URL: api.url,
        ZALO_BOT_SERVICE_SECRET: "service-secret",
        ...extraEnv,
      },
    });
    const server = app.server;
    if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
    return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  }

  async function ask(url: string, suffix: string, text = "cau hoi"): Promise<string> {
    const chatId = `task6-${runId}-${suffix}`;
    const response = await fetch(`${url}/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Secret-Token": SECRET },
      body: JSON.stringify({
        event_name: "message.text.received",
        message: {
          message_id: chatId,
          chat: { id: chatId, chat_type: "PRIVATE" },
          from: { id: `user-${suffix}`, is_bot: false, display_name: "Hoc vien" },
          text,
        },
      }),
    });
    assert.equal(response.status, 200);
    return chatId;
  }

  const typingCalls = (chatId: string) => zalo.calls.filter((call) => call.path.endsWith("/sendChatAction") && call.body.chat_id === chatId);
  const replyCalls = (chatId: string) => zalo.calls.filter((call) => call.path.endsWith("/sendMessage") && call.body.chat_id === chatId);
  const rows = async (chatId: string) => (await pool.query<{ loai: string }>("SELECT loai FROM he_thong.zalo_outbound_messages WHERE chat_id = $1 ORDER BY id", [chatId])).rows.map((row) => row.loai);

  /** Dòng đếm gửi được ghi sau khi Zalo trả lời, nên chờ tới khi đủ dòng mong muốn; hết giờ thì để assert báo dòng thật. */
  async function waitForRows(chatId: string, expected: string[]): Promise<void> {
    const deadline = Date.now() + 3_000;
    for (;;) {
      const actual = await rows(chatId);
      if (actual.length === expected.length && actual.every((loai, index) => loai === expected[index])) return;
      if (Date.now() >= deadline) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  async function monthCount(): Promise<number> {
    return (await pool.query<{ count: number }>(`SELECT count(*)::int AS count FROM he_thong.zalo_outbound_messages WHERE thang = ${MONTH_SQL}`)).rows[0].count;
  }

  async function seedMonthTo(target: number, chatId: string): Promise<void> {
    const missing = target - await monthCount();
    if (missing < 0) throw new Error(`test DB already has more than ${target} sends this month`);
    if (missing === 0) return;
    await pool.query(
      `INSERT INTO he_thong.zalo_outbound_messages (thang, chat_id, loai) SELECT ${MONTH_SQL}, $1, 'notification' FROM generate_series(1, $2)`,
      [chatId, missing],
    );
  }

  it("one question sends exactly one typing call and one reply, and counts two rows (typing, reply)", async () => {
    const url = await start();
    const chatId = await ask(url, "one");
    await waitFor(() => replyCalls(chatId).length === 1 ? true : undefined, "the reply");
    await waitForRows(chatId, ["typing", "reply"]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(typingCalls(chatId).length, 1);
    assert.equal(replyCalls(chatId).length, 1);
    assert.deepEqual(await rows(chatId), ["typing", "reply"]);
    assert.deepEqual(typingCalls(chatId)[0].body, { chat_id: chatId, action: "typing" });
  });

  it("at 2400 sends there is no typing call and the reply still goes", async () => {
    const seed = `task6-${runId}-seed-2400`;
    await seedMonthTo(2_400, seed);
    try {
      const url = await start();
      const chatId = await ask(url, "at-threshold");
      await waitFor(() => replyCalls(chatId).length === 1 ? true : undefined, "the reply at 80 percent");
      await waitForRows(chatId, ["reply"]);
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(typingCalls(chatId).length, 0);
      assert.deepEqual(await rows(chatId), ["reply"]);
    } finally {
      await pool.query("DELETE FROM he_thong.zalo_outbound_messages WHERE chat_id = $1", [seed]);
    }
  });

  it("a rejected typing call (ok:false) never blocks the reply and leaves one counter row", async () => {
    typingResponse = { body: { ok: false } };
    try {
      const url = await start();
      const chatId = await ask(url, "typing-rejected");
      await waitFor(() => replyCalls(chatId).length === 1 ? true : undefined, "the reply after a rejected typing");
      await waitForRows(chatId, ["reply"]);
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(typingCalls(chatId).length, 1);
      assert.deepEqual(await rows(chatId), ["reply"]);
    } finally {
      typingResponse = { body: { ok: true } };
    }
  });

  it("a typing HTTP failure (500) also never blocks the reply", async () => {
    typingResponse = { status: 500, body: { ok: false } };
    try {
      const url = await start();
      const chatId = await ask(url, "typing-500");
      await waitFor(() => replyCalls(chatId).length === 1 ? true : undefined, "the reply after a typing 500");
      await waitForRows(chatId, ["reply"]);
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(typingCalls(chatId).length, 1);
      assert.deepEqual(await rows(chatId), ["reply"]);
    } finally {
      typingResponse = { body: { ok: true } };
    }
  });

  it("typing stays a single call while a slow api holds the question past a realistic 8 s re-send", async () => {
    apiDelayMs = 9_500;
    try {
      const url = await start({ ZALO_API_TIMEOUT_MS: "20000" });
      const chatId = await ask(url, "slow-api");
      await waitFor(() => replyCalls(chatId).length === 1 ? true : undefined, "the reply after a slow api", 15_000);
      await waitForRows(chatId, ["typing", "reply"]);
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(typingCalls(chatId).length, 1, "exactly one sendChatAction, no re-send while the api is slow");
      assert.deepEqual(await rows(chatId), ["typing", "reply"]);
    } finally {
      apiDelayMs = 0;
    }
  });

  it("the phone -> link path sends exactly one typing and counts one typing row", async () => {
    apiMode = "not_linked";
    try {
      const url = await start();
      const chatId = await ask(url, "link-path", "0901234567");
      await waitFor(() => replyCalls(chatId).length === 1 ? true : undefined, "the link result reply");
      await waitForRows(chatId, ["typing", "reply"]);
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(api.calls.filter((call) => call.path.includes("/link/by-phone") && call.body.zalo_user_id === "user-link-path").length, 1, "the link route ran once");
      assert.equal(typingCalls(chatId).length, 1);
      assert.deepEqual(await rows(chatId), ["typing", "reply"]);
    } finally {
      apiMode = "reply";
    }
  });

  it("the Kuma monitor gets up with 0 bot sends, down after crossing 2400, both with Cloudflare Access headers", async () => {
    const seed = `task6-${runId}-seed-kuma`;
    await pool.query("DELETE FROM he_thong.zalo_outbound_messages WHERE chat_id LIKE $1", [`task6-${runId}-%`]);
    const baseline = await monthCount();
    assert.ok(baseline < 2_400, "test DB month count must be below the threshold before the Kuma check");
    const beforePushes = kuma.calls.length;
    await start({
      KUMA_ZALO_OUTBOUND_PUSH_URL: `${kuma.url}/api/push/token`,
      KUMA_ZALO_OUTBOUND_PUSH_INTERVAL_MS: "30",
      CF_ACCESS_CLIENT_ID: "cf-id",
      CF_ACCESS_CLIENT_SECRET: "cf-secret",
    });
    const statusOf = (call: RequestRecord) => new URL(call.path, "http://x").searchParams.get("status");
    const up = await waitFor(() => kuma.calls.slice(beforePushes).find((call) => statusOf(call) === "up"), "an up push");
    assert.equal(new URL(up.path, "http://x").searchParams.get("msg"), `OK (${baseline}/3000)`);
    assert.equal(up.headers["cf-access-client-id"], "cf-id");
    assert.equal(up.headers["cf-access-client-secret"], "cf-secret");

    await seedMonthTo(2_400, seed);
    const afterSeed = kuma.calls.length;
    const down = await waitFor(() => kuma.calls.slice(afterSeed).find((call) => statusOf(call) === "down"), "a down push");
    assert.match(new URL(down.path, "http://x").searchParams.get("msg") ?? "", /2400\/3000/);
    assert.equal(down.headers["cf-access-client-id"], "cf-id");
    assert.equal(down.headers["cf-access-client-secret"], "cf-secret");
    const beats = kuma.calls.length;
    await waitFor(() => kuma.calls.length >= beats + 2 ? true : undefined, "the beats to repeat while still above the threshold");
    await pool.query("DELETE FROM he_thong.zalo_outbound_messages WHERE chat_id = $1", [seed]);
  });
});
