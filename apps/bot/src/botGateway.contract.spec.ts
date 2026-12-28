import { test } from "node:test";
import assert from "node:assert/strict";
import { createGetLichHocTool, UPCOMING_SESSIONS_PATH } from "./tools/lichHoc.js";
import { createGhiNhanNopBaiTool, OPEN_ASSIGNMENTS_PATH } from "./tools/nopBai.js";
import { createEscalateMentorTool, ESCALATIONS_PATH } from "./tools/escalate.js";
import { createTraCuuKienThucTool, RAG_QUERY_PATH } from "./tools/ragQuery.js";
import { TELEGRAM_LINK_PATH } from "./handlers.js";
import type { BotActorContext } from "./apiClient.js";

/**
 * Contract test — PLAN-bot-gateway-reconnect.md §6 mục 2: copy NGUYÊN VĂN
 * path string + tên header + field body từ chính DTO/Controller THẬT của
 * `apps/api` (không phải từ tài liệu SPEC) làm hằng số so sánh, đóng gap
 * "đèn xanh giả" mà unit test mock-fetch một mình không bắt được (path đổi
 * tên hoàn toàn vẫn xanh 100% vì mock tự nó không biết route có tồn tại).
 *
 * GIỚI HẠN ĐÃ BIẾT, KHÔNG CHE GIẤU (PLAN §6 mục 2): đây là copy TAY 2 phía —
 * vẫn có thể lệch nếu `apps/api` đổi mà không ai cập nhật bản copy ở đây.
 * Bịt gap "đèn xanh giả" ở mức TEST, không bịt được ở mức QUY TRÌNH. Phương
 * án bền hơn (tách hằng số path/field vào `packages/shared`, cả 2 phía import
 * chung) là quyết định kiến trúc lớn hơn phạm vi PLAN này, KHÔNG làm ở đây.
 *
 * Nguồn đối chiếu (copy tay 2026-08-29, đối chiếu trực tiếp code thật):
 *  - `apps/api/src/modules/bot-gateway/bot-gateway.controller.ts` (route decorators)
 *  - `apps/api/src/common/guards/bot-service-key.guard.ts` (X-Service-Key)
 *  - `apps/api/src/common/guards/telegram-actor-headers.guard.ts` (4 X-Bot-Actor-*)
 *  - `apps/api/src/modules/bot-gateway/guards/bot-header-format.guard.ts` (Idempotency-Key, X-Correlation-ID)
 *  - `apps/api/src/modules/bot-gateway/dto/{link-telegram-account,create-escalation,get-open-assignments,get-upcoming-sessions,query-rag-knowledge}.dto.ts`
 */

// --- Path literal (Controller `@Controller("bot")` + `app.setGlobalPrefix("v1")`) ---
const API_ROUTES = {
  telegramLink: "/v1/bot/telegram/link",
  escalations: "/v1/bot/escalations",
  upcomingSessions: "/v1/bot/students/upcoming-sessions",
  assignmentsOpen: "/v1/bot/assignments/open",
  ragQuery: "/v1/bot/rag/query",
} as const;

// --- Header literal (case-insensitive theo HTTP, so sánh lowercase cả 2 vế) ---
const API_HEADERS = {
  serviceKey: "x-service-key",
  actorTelegramUserId: "x-bot-actor-telegram-user-id",
  actorTelegramChatId: "x-bot-actor-telegram-chat-id",
  actorTelegramUpdateId: "x-bot-actor-telegram-update-id",
  actorMessageThreadId: "x-bot-actor-message-thread-id",
  idempotencyKey: "idempotency-key",
  correlationId: "x-correlation-id",
} as const;

// --- Body field literal, đúng `.strict()` shape từng DTO thật ---
const ESCALATION_REASONS = ["cau_kho", "nhay_cam", "khieu_nai", "ngoai_pham_vi"] as const;

const actorCtx: BotActorContext = {
  telegramUserId: 111,
  telegramChatId: 222,
  telegramUpdateId: 333,
  messageThreadId: 0,
  correlationId: "11111111-1111-4111-8111-111111111111",
};

function lowerHeaderKeys(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
}

test("CONTRACT-01: 5 hằng số path export từ apps/bot khớp NGUYÊN VĂN route thật apps/api", () => {
  assert.equal(TELEGRAM_LINK_PATH, API_ROUTES.telegramLink);
  assert.equal(ESCALATIONS_PATH, API_ROUTES.escalations);
  assert.equal(UPCOMING_SESSIONS_PATH, API_ROUTES.upcomingSessions);
  assert.equal(OPEN_ASSIGNMENTS_PATH, API_ROUTES.assignmentsOpen);
  assert.equal(RAG_QUERY_PATH, API_ROUTES.ragQuery);
});

test("CONTRACT-02: header envelope thật gửi đi khớp đủ + đúng tên (case-insensitive) 6 header BotGatewayController đòi", async (t) => {
  let captured: Record<string, string> | undefined;
  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
    captured = lowerHeaderKeys(init?.headers as Record<string, string>);
    return new Response(JSON.stringify({ sessions: [] }), { status: 200 });
  });

  const tool = createGetLichHocTool(actorCtx);
  await tool.execute!({}, { toolCallId: "t", messages: [], context: {} });

  assert.ok(captured);
  for (const headerName of Object.values(API_HEADERS)) {
    assert.ok(headerName in captured!, `thiếu header ${headerName}`);
  }
});

test("CONTRACT-03: body POST /v1/bot/telegram/link khớp .strict() shape của linkTelegramAccountBodySchema (link_token + telegram_user{id,username,first_name,last_name})", async (t) => {
  let capturedBody: Record<string, unknown> | undefined;
  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
    capturedBody = JSON.parse(init?.body as string);
    return new Response(
      JSON.stringify({ success: true, user_id: 1, ho_ten: "x", email: "x", allowed_contexts: [] }),
      { status: 200 },
    );
  });

  const { handleStart } = await import("./handlers.js");
  const ctx = {
    from: { id: 111, username: "u", first_name: "f", last_name: "l" },
    chat: { id: 222, type: "private" },
    update: { update_id: 333 },
    match: "link_tok123",
    reply: async () => {},
  } as unknown as Parameters<typeof handleStart>[0];

  await handleStart(ctx);

  assert.deepEqual(Object.keys(capturedBody!).sort(), ["link_token", "telegram_user"]);
  const telegramUser = capturedBody!.telegram_user as Record<string, unknown>;
  assert.deepEqual(Object.keys(telegramUser).sort(), ["first_name", "id", "last_name", "username"]);
});

test("CONTRACT-04: body POST /v1/bot/escalations khớp .strict() shape createEscalationBodySchema (cohort_id, question, reason ∈ 4 giá trị thật)", async (t) => {
  let capturedBody: Record<string, unknown> | undefined;
  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
    capturedBody = JSON.parse(init?.body as string);
    return new Response(
      JSON.stringify({ ticket_id: 1, status: "open", created_at: "x", staff_context: { telegram_chat_id: 1, message_thread_id: 0 } }),
      { status: 201 },
    );
  });

  const tool = createEscalateMentorTool(actorCtx);
  await tool.execute!({ cohort_id: 7, cau_hoi_goc: "câu hỏi thật dài đủ 5 ký tự", ly_do_chuyen: "cau_kho" }, {
    toolCallId: "t",
    messages: [],
    context: {},
  });

  assert.deepEqual(Object.keys(capturedBody!).sort(), ["cohort_id", "question", "reason"]);
  assert.ok(ESCALATION_REASONS.includes(capturedBody!.reason as (typeof ESCALATION_REASONS)[number]));
});

test("CONTRACT-05: query GET /v1/bot/assignments/open không gửi field ngoài .strict() shape (chỉ cohort_id, optional)", async (t) => {
  let capturedUrl: string | undefined;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    capturedUrl = url;
    return new Response(JSON.stringify({ assignments: [] }), { status: 200 });
  });

  const tool = createGhiNhanNopBaiTool(actorCtx);
  await tool.execute!({}, { toolCallId: "t", messages: [], context: {} });

  const url = new URL(capturedUrl!);
  for (const key of url.searchParams.keys()) {
    assert.equal(key, "cohort_id", `query param "${key}" không nằm trong getOpenAssignmentsQuerySchema.strict()`);
  }
});

test("CONTRACT-06: body POST /v1/bot/rag/query khớp .strict() shape queryRagKnowledgeBodySchema (cohort_id, query_text)", async (t) => {
  let capturedBody: Record<string, unknown> | undefined;
  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
    capturedBody = JSON.parse(init?.body as string);
    return new Response(JSON.stringify({ results: [] }), { status: 200 });
  });

  const tool = createTraCuuKienThucTool(actorCtx);
  await tool.execute!({ cohort_id: 7, query_text: "câu hỏi" }, { toolCallId: "t", messages: [], context: {} });

  assert.deepEqual(Object.keys(capturedBody!).sort(), ["cohort_id", "query_text"]);
});
