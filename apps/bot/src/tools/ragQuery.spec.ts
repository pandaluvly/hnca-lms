import { test } from "node:test";
import assert from "node:assert/strict";
import { createTraCuuKienThucTool, RAG_QUERY_PATH } from "./ragQuery.js";
import { ApiError, type BotActorContext } from "../apiClient.js";
import type { FlexibleSchema } from "ai";
import type { ZodType } from "zod";

/**
 * Test cho `createTraCuuKienThucTool` (`tra_cuu_kien_thuc`) — tool MỚI thay
 * `/cau-hoi` cũ (PLAN §4.1, API-BOT-24 `POST /v1/bot/rag/query`).
 */

// `execute` của `ai@7` trả `T | AsyncIterable<T>`; các tool của bot chỉ trả `T`.
type ExecResult<Tool extends { execute?: (...args: never[]) => unknown }> = Exclude<
  Awaited<ReturnType<NonNullable<Tool["execute"]>>>,
  AsyncIterable<unknown>
>;

// `tool.inputSchema` là `FlexibleSchema` (zod | JSON Schema | lazy); các tool của bot luôn khai zod.
function parseInput(schema: FlexibleSchema<unknown> | undefined, value: unknown) {
  return (schema as unknown as ZodType<Record<string, unknown>>).parse(value);
}

const toolOptions = { toolCallId: "test-call", messages: [], context: {} };
const actorCtx: BotActorContext = {
  telegramUserId: 111,
  telegramChatId: 222,
  telegramUpdateId: 333,
  messageThreadId: 0,
  correlationId: "11111111-1111-4111-8111-111111111111",
};

test("RAGQUERY-SCHEMA-01: input hợp lệ cần cohort_id + query_text (min 2)", () => {
  const tool = createTraCuuKienThucTool(actorCtx);
  const parsed = parseInput(tool.inputSchema, { cohort_id: 7, query_text: "RAG là gì?" });
  assert.equal(parsed.cohort_id, 7);
});

test("RAGQUERY-SCHEMA-02: thiếu cohort_id bị từ chối", () => {
  const tool = createTraCuuKienThucTool(actorCtx);
  assert.throws(() => parseInput(tool.inputSchema, { query_text: "RAG là gì?" }));
});

test("RAGQUERY-SCHEMA-03: query_text dưới 2 ký tự bị từ chối", () => {
  const tool = createTraCuuKienThucTool(actorCtx);
  assert.throws(() => parseInput(tool.inputSchema, { cohort_id: 7, query_text: "x" }));
});

test("RAGQUERY-EXEC-01: execute() gọi POST /v1/bot/rag/query đúng path/body", async (t) => {
  let capturedUrl: string | undefined;
  let capturedInit: RequestInit | undefined;
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    capturedUrl = url;
    capturedInit = init;
    return new Response(JSON.stringify({ results: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });

  const tool = createTraCuuKienThucTool(actorCtx);
  const result = (await tool.execute!({ cohort_id: 7, query_text: "prompt engineering là gì?" }, toolOptions)) as ExecResult<typeof tool>;

  assert.equal(capturedUrl, `${process.env.HNCA_API_URL ?? "http://localhost:3001"}${RAG_QUERY_PATH}`);
  assert.equal(capturedInit?.method, "POST");
  assert.deepEqual(JSON.parse(capturedInit?.body as string), {
    cohort_id: 7,
    query_text: "prompt engineering là gì?",
  });
  assert.deepEqual(result, { results: [] });
});

test("RAGQUERY-EXEC-02: execute() ném ApiError rõ ràng khi hnca-api trả lỗi", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(JSON.stringify({ success: false, error: { code: "NOT_ENROLLED", message: "chưa ghi danh" } }), {
        status: 403,
        headers: { "content-type": "application/json" },
      }),
  );

  const tool = createTraCuuKienThucTool(actorCtx);
  await assert.rejects(
    async () => tool.execute!({ cohort_id: 7, query_text: "câu hỏi" }, toolOptions),
    (err: unknown) => err instanceof ApiError && err.code === "NOT_ENROLLED",
  );
});
