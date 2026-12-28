import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import { after, before, describe, it } from "node:test";
import pg from "pg";
import { bootstrap, type BootstrapResult } from "./bootstrap.js";
import { buildLinkResultReply, buildPhoneQuestion, ERROR_COPY } from "./copy.js";
import { ZaloClient } from "./zalo.client.js";

const { Pool } = pg;
const SECRET = "zalo-link-flow-integration-secret";
const runId = randomUUID().slice(0, 8);
const PHONE_MARKER = "0977001122";

interface RequestRecord {
  path: string;
  body: Record<string, unknown>;
}

type ApiHandler = (request: RequestRecord) => { status?: number; body: unknown };

function startServer(handler: ApiHandler): Promise<{ server: http.Server; url: string; calls: RequestRecord[] }> {
  const calls: RequestRecord[] = [];
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const request = { path: req.url ?? "/", body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {} };
    calls.push(request);
    const response = handler(request);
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

const NOT_LINKED = { status: 403, body: { success: false, error: { code: "ZALO_NOT_LINKED" } } };
const NOT_MEMBER = { status: 403, body: { success: false, error: { code: "ZALO_GROUP_NOT_MEMBER" } } };

describe("Task 5: unlinked private chat -> phone question / link route (Postgres thật, api và Zalo giả)", () => {
  let pool: pg.Pool;
  let api: Awaited<ReturnType<typeof startServer>>;
  let zalo: Awaited<ReturnType<typeof startServer>>;
  let app: BootstrapResult | undefined;
  let linkResult: ApiHandler = () => ({ body: { success: true, data: { result: "linked" } } });
  let askHandler: ApiHandler = () => NOT_LINKED;

  before(async () => {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) throw new Error("DATABASE_URL is required for Task 5 integration");
    pool = new Pool({ connectionString: databaseUrl });
    const database = await pool.query<{ db: string }>("SELECT current_database() AS db");
    if (!database.rows[0].db.endsWith("_test")) throw new Error("refusing non-test database");
    api = await startServer((request) => request.path.includes("/link/by-phone") ? linkResult(request) : askHandler(request));
    zalo = await startServer((request) => request.path.endsWith("/getMe")
      ? { body: { ok: true, result: { display_name: "Bot HNCA" } } }
      : { body: { ok: true, result: { message_id: "fake-zalo-message" } } });
  });

  after(async () => {
    if (app?.server.listening) await closeServer(app.server);
    await pool.query("DELETE FROM he_thong.zalo_outbound_messages WHERE chat_id LIKE $1", [`task5-${runId}-%`]);
    await pool.query("DELETE FROM he_thong.zalo_inbox_events WHERE message_id LIKE $1", [`task5-${runId}-%`]);
    await closeServer(api.server);
    await closeServer(zalo.server);
    await pool.end();
  });

  async function start(): Promise<string> {
    if (app?.server.listening) return `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
    app = await bootstrap({
      pool,
      zaloClient: new ZaloClient({ botToken: "fake-token", baseUrl: zalo.url }),
      listen: true,
      env: {
        PORT: "0",
        ZALO_WEBHOOK_SECRET: SECRET,
        ZALO_PRIVACY_NOTICE: "false",
        ZALO_ECHO_CONFIRM: "false",
        HNCA_API_URL: api.url,
        ZALO_BOT_SERVICE_SECRET: "service-secret",
        ZALO_API_TIMEOUT_MS: "500",
      },
    });
    const server = app.server;
    if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
    return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  }

  /** Gửi một tin vào webhook thật rồi đợi câu trả lời cuối cùng của bot cho chat đó. */
  async function say(suffix: string, text: string, chatType: "PRIVATE" | "GROUP" = "PRIVATE"): Promise<string> {
    const url = await start();
    const chatId = `task5-${runId}-${suffix}`;
    const response = await fetch(`${url}/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Secret-Token": SECRET },
      body: JSON.stringify({
        event_name: "message.text.received",
        message: {
          message_id: chatId,
          chat: { id: chatId, chat_type: chatType },
          from: { id: `user-${suffix}`, is_bot: false, display_name: "Hoc vien" },
          text,
        },
      }),
    });
    assert.equal(response.status, 200);
    const sent = await waitFor(() => zalo.calls.find((call) => call.path.endsWith("/sendMessage") && call.body.chat_id === chatId), `reply for ${suffix}`);
    return String(sent.body.text);
  }

  function linkCalls(suffix: string): RequestRecord[] {
    return api.calls.filter((call) => call.path.includes("/link/by-phone") && call.body.zalo_user_id === `user-${suffix}`);
  }

  it("unlinked private text that is not a phone number gets the phone question and no link call", async () => {
    askHandler = () => NOT_LINKED;
    const reply = await say("question", "lịch học tuần này là gì");
    assert.equal(reply, buildPhoneQuestion("Hoc vien"));
    assert.equal(linkCalls("question").length, 0);
  });

  it("a phone number calls the link route once with the normalised body, and each result maps to its sentence", async () => {
    askHandler = () => NOT_LINKED;
    for (const result of ["linked", "pending", "invalid_phone", "ineligible"] as const) {
      linkResult = () => ({ body: { success: true, data: { result } } });
      const suffix = `phone-${result}`;
      const reply = await say(suffix, "090 123.4567");
      assert.equal(reply, buildLinkResultReply(result, "Hoc vien"));
      const calls = linkCalls(suffix);
      assert.equal(calls.length, 1, "exactly one link call");
      assert.deepEqual(calls[0].body, { zalo_user_id: `user-${suffix}`, sdt: "0901234567", zalo_display_name: "Hoc vien" });
    }
  });

  it("an ineligible result gets the hotline reply and never the linked copy", async () => {
    askHandler = () => NOT_LINKED;
    linkResult = () => ({ body: { success: true, data: { result: "ineligible" } } });
    const reply = await say("ineligible", "0901234567");
    assert.equal(reply, buildLinkResultReply("ineligible", "Hoc vien"));
    assert.match(reply, /hotline HNCA 0900 000 000/);
    assert.notEqual(reply, buildLinkResultReply("linked", "Hoc vien"));
    assert.doesNotMatch(reply, /email|liên kết Zalo này/);
  });

  it("an unknown link result falls back to the generic apology, not to the linked copy", async () => {
    askHandler = () => NOT_LINKED;
    linkResult = () => ({ body: { success: true, data: { result: "surprise" } } });
    const reply = await say("unknown-result", "0901234567");
    assert.equal(reply, ERROR_COPY.NETWORK_ERROR);
    assert.notEqual(reply, buildLinkResultReply("linked", "Hoc vien"));
  });

  it("+84 numbers are normalised to the domestic 0… form before the link call", async () => {
    askHandler = () => NOT_LINKED;
    linkResult = () => ({ body: { success: true, data: { result: "pending" } } });
    await say("plus84", "+84 901 234 567");
    assert.equal(linkCalls("plus84")[0].body.sdt, "0901234567");
  });

  it("a failing link route sends the generic apology and does not retry", async () => {
    askHandler = () => NOT_LINKED;
    linkResult = () => ({ status: 500, body: { error: { code: "INTERNAL_SERVER_ERROR" } } });
    const reply = await say("link-500", "0901234567");
    assert.equal(reply, ERROR_COPY.NETWORK_ERROR);
    assert.equal(linkCalls("link-500").length, 1);
  });

  it("an already-linked student who sends a phone-like question never reaches the link route", async () => {
    askHandler = () => ({ body: { success: true, data: { reply: "trả lời thật" } } });
    const reply = await say("linked-student", "0901234567");
    assert.equal(reply, "trả lời thật");
    assert.equal(linkCalls("linked-student").length, 0);
  });

  it("an unlinked user in a group gets the fixed refusal, never the phone question and never the link route", async () => {
    askHandler = (request) => request.path.includes("group-messages") ? NOT_MEMBER : NOT_LINKED;
    const reply = await say("group", "0901234567", "GROUP");
    assert.equal(reply, ERROR_COPY.ZALO_GROUP_NOT_MEMBER);
    assert.equal(linkCalls("group").length, 0);

    askHandler = () => NOT_LINKED;
    const odd = await say("group-odd", "0901234567", "GROUP");
    assert.equal(odd, ERROR_COPY.ZALO_NOT_LINKED);
    assert.doesNotMatch(odd, /số điện thoại/);
    assert.equal(linkCalls("group-odd").length, 0);
  });

  it("no console output on any link path contains the phone number", async () => {
    const captured: string[] = [];
    const originals = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
    for (const level of Object.keys(originals) as Array<keyof typeof originals>) {
      console[level] = (...args: unknown[]) => {
        captured.push(args.map((arg) => (arg instanceof Error ? `${arg.message}\n${arg.stack}` : typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "));
      };
    }
    try {
      askHandler = () => NOT_LINKED;
      for (const [index, result] of (["linked", "pending", "invalid_phone", "ineligible"] as const).entries()) {
        linkResult = () => ({ body: { success: true, data: { result } } });
        await say(`console-${index}`, PHONE_MARKER);
      }
      linkResult = () => ({ status: 500, body: { error: { code: "X", message: PHONE_MARKER } } });
      await say("console-500", PHONE_MARKER);
      linkResult = () => ({ body: { success: true, data: { result: "surprise" } } });
      await say("console-bad", PHONE_MARKER);
    } finally {
      Object.assign(console, originals);
    }
    assert.ok(captured.length > 0, "the capture must have seen the warnings it is supposed to police");
    assert.equal(captured.some((line) => line.includes(PHONE_MARKER.slice(1))), false, `a log line carried the number:\n${captured.join("\n")}`);
  });
});
