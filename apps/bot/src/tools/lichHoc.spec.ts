import { test } from "node:test";
import assert from "node:assert/strict";
import { createGetLichHocTool, UPCOMING_SESSIONS_PATH } from "./lichHoc.js";
import { ApiError, type BotActorContext } from "../apiClient.js";
import type { FlexibleSchema } from "ai";
import type { ZodType } from "zod";

/**
 * Test cho `createGetLichHocTool` (`get_lich_hoc`) — VIẾT LẠI sau
 * PLAN-bot-gateway-reconnect.md §3.2/§4.4: route đổi từ `GET /buoi-hoc/tiep-theo/{id}`
 * (object đơn) sang `GET /v1/bot/students/upcoming-sessions` (mảng `sessions`),
 * bỏ hẳn `hoc_vien_id` (actor tự resolve server-side), factory nhận `actorCtx`.
 *
 * Hành vi try/catch: CHỈ nuốt lỗi non-`ApiError` (fetch-level, network) thành
 * `{error}` thân thiện — `ApiError` (401/403/...) PHẢI re-throw để `agent.ts`
 * phân biệt đúng mã lỗi (PLAN §0.2), KHÁC hành vi "nuốt mọi lỗi" của bản cũ.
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
function descriptionOf(tool: { description?: unknown }): string {
  return String(tool.description ?? "");
}

const toolOptions = { toolCallId: "test-call", messages: [], context: {} };
const actorCtx: BotActorContext = {
  telegramUserId: 111,
  telegramChatId: 222,
  telegramUpdateId: 333,
  messageThreadId: 0,
  correlationId: "11111111-1111-4111-8111-111111111111",
};

test("LICHHOC-SCHEMA-01: input rỗng (không cohort_id) hợp lệ", () => {
  const tool = createGetLichHocTool(actorCtx);
  const parsed = parseInput(tool.inputSchema, {});
  assert.equal(parsed.cohort_id, undefined);
});

test("LICHHOC-SCHEMA-02: cohort_id không phải number bị từ chối", () => {
  const tool = createGetLichHocTool(actorCtx);
  assert.throws(() => parseInput(tool.inputSchema, { cohort_id: "1" }));
});

test("LICHHOC-SCHEMA-03: KHÔNG còn nhận hoc_vien_id (LLM Zero Authority — actor tự resolve server-side)", () => {
  const tool = createGetLichHocTool(actorCtx);
  assert.throws(() => parseInput(tool.inputSchema, { hoc_vien_id: 42 }));
});

test("LICHHOC-EXEC-01: execute() gọi GET /v1/bot/students/upcoming-sessions đúng path, trả nguyên vẹn mảng sessions", async (t) => {
  let capturedUrl: string | undefined;
  const sessionsPayload = {
    sessions: [
      {
        cohort_session_id: 1,
        cohort_id: 7,
        cohort_code: "B01",
        session_number: 3,
        title: "Buổi 3",
        start_time: "2026-08-30T12:00:00.000Z",
        end_time: "2026-08-30T13:30:00.000Z",
        is_rescheduled: false,
      },
    ],
  };
  t.mock.method(globalThis, "fetch", async (url: string) => {
    capturedUrl = url;
    return new Response(JSON.stringify(sessionsPayload), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });

  const tool = createGetLichHocTool(actorCtx);
  const result = (await tool.execute!({}, toolOptions)) as ExecResult<typeof tool>;

  assert.equal(capturedUrl, `${process.env.HNCA_API_URL ?? "http://localhost:3001"}${UPCOMING_SESSIONS_PATH}`);
  assert.deepEqual(result, sessionsPayload);
});

test("LICHHOC-EXEC-02: hnca-api trả ApiError (vd CONTEXT_FORBIDDEN) -> execute() RE-THROW, KHÔNG nuốt thành {error}", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(
        JSON.stringify({ success: false, error: { code: "CONTEXT_FORBIDDEN", message: "sai context" } }),
        { status: 403, headers: { "content-type": "application/json" } },
      ),
  );

  const tool = createGetLichHocTool(actorCtx);
  await assert.rejects(
    async () => tool.execute!({}, toolOptions),
    (err: unknown) => err instanceof ApiError && err.code === "CONTEXT_FORBIDDEN",
  );
});

test("LICHHOC-EXEC-03: lỗi mạng KHÔNG phải ApiError (vd fetch throw thẳng) -> execute() NUỐT lỗi, trả {error} THÀNH THẬT (không nói dối 'chưa có buổi nào')", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new TypeError("network down");
  });

  const tool = createGetLichHocTool(actorCtx);
  const result = (await tool.execute!({}, toolOptions)) as ExecResult<typeof tool>;

  // Bug thật đã sửa (review độc lập 2026-08-29): message CŨ "Chưa có buổi học
  // sắp tới nào được xếp lịch" nói dối khi hnca-api sập — học viên tưởng lịch
  // trống thay vì hệ thống đang lỗi kết nối.
  assert.match((result as { error: string }).error, /lỗi kết nối|thử lại sau/);
  assert.doesNotMatch((result as { error: string }).error, /Chưa có buổi học sắp tới/);
});

test("LICHHOC-DOC-01 (documentation lock): mô tả tool nhắc rõ đây cũng là nguồn lấy cohort_id cho tool khác", () => {
  const tool = createGetLichHocTool(actorCtx);
  const desc = descriptionOf(tool);
  assert.match(desc, /cohort_id/);
  assert.match(desc, /TRƯỚC khi gọi escalate_mentor/);
});
