import { test } from "node:test";
import assert from "node:assert/strict";
import { createEscalateMentorTool, ESCALATIONS_PATH } from "./escalate.js";
import { ApiError, type BotActorContext } from "../apiClient.js";
import type { FlexibleSchema } from "ai";
import type { ZodType } from "zod";

/**
 * Test cho `createEscalateMentorTool` (`escalate_mentor`) — VIẾT LẠI sau
 * PLAN §4.3: route đổi từ `POST /escalate` sang `POST /v1/bot/escalations`,
 * field đổi tên (`cau_hoi_goc`→`question`, thêm `cohort_id` bắt buộc), bỏ
 * `hoc_vien_id`, enum `ly_do_chuyen` GIỮ NGUYÊN 3 giá trị cũ cho LLM nhưng
 * `"tranh_chap"` MAP sang `"khieu_nai"` khi gửi server (Panda chốt §5.4).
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

test("ESCALATE-SCHEMA-01: input hợp lệ parse thành công, cần cohort_id", () => {
  const tool = createEscalateMentorTool(actorCtx);
  const parsed = parseInput(tool.inputSchema, {
    cohort_id: 7,
    cau_hoi_goc: "Sao code này lỗi vậy ạ?",
    ly_do_chuyen: "cau_kho",
  });
  assert.equal(parsed.cohort_id, 7);
  assert.equal(parsed.ly_do_chuyen, "cau_kho");
});

test("ESCALATE-SCHEMA-02: ly_do_chuyen ngoài 3 giá trị bề mặt cũ (cau_kho|tranh_chap|nhay_cam) bị từ chối", () => {
  const tool = createEscalateMentorTool(actorCtx);
  assert.throws(() =>
    parseInput(tool.inputSchema, { cohort_id: 7, cau_hoi_goc: "x sao vậy", ly_do_chuyen: "khieu_nai" }),
  );
});

test("ESCALATE-SCHEMA-03: thiếu cohort_id bị từ chối", () => {
  const tool = createEscalateMentorTool(actorCtx);
  assert.throws(() =>
    parseInput(tool.inputSchema, { cau_hoi_goc: "câu hỏi", ly_do_chuyen: "nhay_cam" }),
  );
});

test("ESCALATE-SCHEMA-04: cau_hoi_goc dưới 5 ký tự bị từ chối (min(5), khớp create-escalation.dto.ts)", () => {
  const tool = createEscalateMentorTool(actorCtx);
  assert.throws(() => parseInput(tool.inputSchema, { cohort_id: 7, cau_hoi_goc: "hi", ly_do_chuyen: "cau_kho" }));
});

test("ESCALATE-EXEC-01: execute() gọi POST /v1/bot/escalations với body đã đổi tên field + map reason", async (t) => {
  let capturedUrl: string | undefined;
  let capturedInit: RequestInit | undefined;
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    capturedUrl = url;
    capturedInit = init;
    return new Response(
      JSON.stringify({
        ticket_id: 99,
        status: "open",
        created_at: "2026-08-29T00:00:00.000Z",
        staff_context: { telegram_chat_id: 1, message_thread_id: 0 },
      }),
      { status: 201, headers: { "content-type": "application/json" } },
    );
  });

  const tool = createEscalateMentorTool(actorCtx);
  const result = (await tool.execute!(
    { cohort_id: 7, cau_hoi_goc: "Chấm điểm bài này sao vậy ạ?", ly_do_chuyen: "tranh_chap" },
    toolOptions,
  )) as ExecResult<typeof tool>;

  assert.equal(capturedUrl, `${process.env.HNCA_API_URL ?? "http://localhost:3001"}${ESCALATIONS_PATH}`);
  assert.equal(capturedInit?.method, "POST");
  const body = JSON.parse(capturedInit?.body as string);
  assert.deepEqual(body, { cohort_id: 7, question: "Chấm điểm bài này sao vậy ạ?", reason: "khieu_nai" });
  assert.equal(result.ticket_id, 99);
});

test("ESCALATE-EXEC-02: 2 lần gọi liên tiếp cùng 1 execute() closure (cùng Update) dùng Idempotency-Key KHÁC nhau (2 hành động logic khác nhau trong cùng update)", async (t) => {
  const captured: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
    captured.push((init?.headers as Record<string, string>)["Idempotency-Key"]);
    return new Response(JSON.stringify({ ticket_id: 1, status: "open", created_at: "x", staff_context: { telegram_chat_id: 1, message_thread_id: 0 } }), { status: 201 });
  });

  const tool = createEscalateMentorTool(actorCtx);
  await tool.execute!({ cohort_id: 7, cau_hoi_goc: "câu hỏi 1", ly_do_chuyen: "cau_kho" }, toolOptions);
  await tool.execute!({ cohort_id: 7, cau_hoi_goc: "câu hỏi 2", ly_do_chuyen: "nhay_cam" }, toolOptions);

  assert.notEqual(captured[0], captured[1]);
});

test("ESCALATE-EXEC-03: execute() ném ApiError rõ ràng khi hnca-api trả lỗi (không nuốt lỗi im lặng)", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(JSON.stringify({ success: false, error: { code: "UNAUTHORIZED", message: "chưa link" } }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
  );

  const tool = createEscalateMentorTool(actorCtx);
  await assert.rejects(
    async () =>
      tool.execute!({ cohort_id: 7, cau_hoi_goc: "câu hỏi test", ly_do_chuyen: "nhay_cam" }, toolOptions),
    (err: unknown) => err instanceof ApiError && err.code === "UNAUTHORIZED",
  );
});

test("ESCALATE-DOC-01 (documentation lock): mô tả tool ghi rõ BẮT BUỘC dùng khi tranh chấp/nhạy cảm — agent không tự trả lời thay giảng viên", () => {
  const tool = createEscalateMentorTool(actorCtx);
  const desc = descriptionOf(tool);
  assert.match(desc, /BẮT BUỘC/);
  assert.match(desc, /tranh chấp/);
});
