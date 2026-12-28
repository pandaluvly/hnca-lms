import { test } from "node:test";
import assert from "node:assert/strict";
import type { Context } from "grammy";
import { buildActorContext, handleStart, handleMessage, TELEGRAM_LINK_PATH } from "./handlers.js";

/**
 * Test cho `handlers.ts` (`/start` mới + hành vi nhóm im lặng) — PLAN §3.4,
 * §6 mục 4 ("Test /start command mới"). `handleMessage` cho chat RIÊNG với
 * tin nhắn thường KHÔNG được test end-to-end ở đây (sẽ gọi `replyAsAgent` →
 * `generateText` thật, cần network/API key thật) — logic đó đã phủ đủ ở
 * `agent.spec.ts` qua `generateFn` tiêm được; `handleMessage` chỉ là wrapper
 * mỏng (build actorCtx + gọi `replyAsAgent` + `ctx.reply`), rủi ro thấp.
 *
 * `Context` grammY là class thật khó dựng tay đầy đủ — test dùng object giả
 * chỉ implement đúng field `handlers.ts` thật sự đọc (`ctx.from`, `ctx.chat`,
 * `ctx.update.update_id`, `ctx.message`, `ctx.match`, `ctx.reply()`), ép kiểu
 * `as unknown as Context` — cùng kỹ thuật DI/mock đã dùng ở `agent.spec.ts`.
 */

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function makeCtx(overrides: Record<string, unknown> = {}) {
  const replies: string[] = [];
  const ctx = {
    from: { id: 111, username: "hocvien1", first_name: "An", last_name: "Nguyễn" },
    chat: { id: 222, type: "private" },
    update: { update_id: 333 },
    message: { text: "hello", message_thread_id: undefined },
    match: "",
    reply: async (text: string) => {
      replies.push(text);
    },
    ...overrides,
  };
  return { ctx: ctx as unknown as Context, replies };
}

test("HANDLERS-CTX-01: buildActorContext map đúng từ ctx.from/chat/update, message_thread_id mặc định 0, correlationId là UUIDv4", () => {
  const { ctx } = makeCtx();
  const actorCtx = buildActorContext(ctx);

  assert.equal(actorCtx.telegramUserId, 111);
  assert.equal(actorCtx.telegramChatId, 222);
  assert.equal(actorCtx.telegramUpdateId, 333);
  assert.equal(actorCtx.messageThreadId, 0);
  assert.match(actorCtx.correlationId, UUID_V4);
});

test("HANDLERS-CTX-02: buildActorContext throw rõ ràng nếu thiếu ctx.from/ctx.chat (phòng vệ kiểu)", () => {
  const { ctx } = makeCtx({ from: undefined });
  assert.throws(() => buildActorContext(ctx));
});

test("HANDLERS-GROUP-01: handleMessage với chat nhóm (!isPrivate) -> return sớm, KHÔNG gọi ctx.reply, KHÔNG gọi fetch (giữ nguyên hành vi im lặng, PLAN §4.1)", async (t) => {
  let fetchCalled = false;
  t.mock.method(globalThis, "fetch", async () => {
    fetchCalled = true;
    return new Response("{}", { status: 200 });
  });

  const { ctx, replies } = makeCtx({ chat: { id: 999, type: "group" } });
  await handleMessage(ctx);

  assert.equal(replies.length, 0);
  assert.equal(fetchCalled, false);
});

test("HANDLERS-GROUP-02: handleMessage không có ctx.message.text -> return sớm, không lỗi", async () => {
  const { ctx, replies } = makeCtx({ message: undefined });
  await handleMessage(ctx);
  assert.equal(replies.length, 0);
});

test("HANDLERS-START-01: /start không có payload link_ -> hướng dẫn dùng đúng link kích hoạt, KHÔNG gọi fetch", async (t) => {
  let fetchCalled = false;
  t.mock.method(globalThis, "fetch", async () => {
    fetchCalled = true;
    return new Response("{}", { status: 200 });
  });

  const { ctx, replies } = makeCtx({ match: "" });
  await handleStart(ctx);

  assert.equal(fetchCalled, false);
  assert.match(replies[0]!, /link_/);
});

test("HANDLERS-START-02: /start link_<token> hợp lệ -> POST đúng path/body đầy đủ {link_token, telegram_user:{id,username,first_name,last_name}}, trả lời chào mừng", async (t) => {
  let capturedUrl: string | undefined;
  let capturedBody: unknown;
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    capturedUrl = url;
    capturedBody = JSON.parse(init?.body as string);
    return new Response(
      JSON.stringify({
        success: true,
        user_id: 1,
        ho_ten: "An Nguyễn",
        email: "an@example.com",
        allowed_contexts: [],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  });

  const { ctx, replies } = makeCtx({ match: "link_abc123def456" });
  await handleStart(ctx);

  assert.equal(capturedUrl, `${process.env.HNCA_API_URL ?? "http://localhost:3001"}${TELEGRAM_LINK_PATH}`);
  assert.deepEqual(capturedBody, {
    link_token: "abc123def456",
    telegram_user: { id: 111, username: "hocvien1", first_name: "An", last_name: "Nguyễn" },
  });
  assert.match(replies[0]!, /An Nguyễn/);
});

test("HANDLERS-START-03: /start link_<token> hết hạn (400) -> báo link không hợp lệ/hết hạn", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(
        JSON.stringify({ success: false, error: { code: "BAD_REQUEST", message: "invalid or expired token" } }),
        { status: 400, headers: { "content-type": "application/json" } },
      ),
  );

  const { ctx, replies } = makeCtx({ match: "link_expired" });
  await handleStart(ctx);

  assert.match(replies[0]!, /không hợp lệ|hết hạn/);
});

test("HANDLERS-START-05: /start link_<token> TRONG NHÓM -> return sớm, KHÔNG gọi fetch, KHÔNG reply (chống lộ PII họ tên trong group — bug thật, review độc lập 2026-08-29)", async (t) => {
  let fetchCalled = false;
  t.mock.method(globalThis, "fetch", async () => {
    fetchCalled = true;
    return new Response(
      JSON.stringify({ success: true, user_id: 1, ho_ten: "An Nguyễn", email: "x", allowed_contexts: [] }),
      { status: 200 },
    );
  });

  const { ctx, replies } = makeCtx({ chat: { id: 999, type: "group" }, match: "link_abc123" });
  await handleStart(ctx);

  assert.equal(fetchCalled, false);
  assert.equal(replies.length, 0);
});

test("HANDLERS-START-04: /start link_<token> đã dùng bởi user khác (409) -> báo rõ, không nhầm sang lỗi khác", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(
        JSON.stringify({ success: false, error: { code: "CONFLICT", message: "token already used" } }),
        { status: 409, headers: { "content-type": "application/json" } },
      ),
  );

  const { ctx, replies } = makeCtx({ match: "link_used" });
  await handleStart(ctx);

  assert.match(replies[0]!, /đã được|khác/);
});
