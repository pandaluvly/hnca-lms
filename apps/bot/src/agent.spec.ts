import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { generateText, tool, type LanguageModel } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { createAnthropic } from "@ai-sdk/anthropic";
import { z } from "zod";
import { TELEGRAM_API_ERROR_COPY, TELEGRAM_DEFAULT_API_ERROR_COPY, TELEGRAM_UNKNOWN_ERROR_COPY } from "@hnca/assistant";
import { replyAsAgent, SYSTEM_PROMPT, describeApiErrorForStudent } from "./agent.js";
import { createTools } from "./tools/index.js";
import { ApiError, type BotActorContext } from "./apiClient.js";

/**
 * Test cho `agent.ts` — VIẾT LẠI sau PLAN §3.3: `replyAsAgent(hocVienId, ...)`
 * → `replyAsAgent(actorCtx: BotActorContext, ...)`, `tools` import tĩnh →
 * `createTools(actorCtx)` gọi BÊN TRONG hàm, prompt KHÔNG còn nhúng
 * `[hoc_vien_id=...]`. `AGENT-CALL-02`/`03` cũ (khoá `[hoc_vien_id=42]` và
 * tham chiếu y hệt object `tools` tĩnh) KHÔNG còn áp dụng được — viết lại
 * theo chữ ký mới, CÙNG LÚC với sửa `agent.ts` (PLAN §6 mục 5).
 *
 * Kỹ thuật mock: tiêm `generateFn` qua tham số thứ 3 — xem giải thích đầy đủ
 * ở bản trước, không đổi.
 */

function fakeGenerateText(text: string): typeof generateText {
  return (async () => ({ text, steps: [] })) as unknown as typeof generateText;
}

const actorCtx: BotActorContext = {
  telegramUserId: 111,
  telegramChatId: 222,
  telegramUpdateId: 333,
  messageThreadId: 0,
  correlationId: "11111111-1111-4111-8111-111111111111",
};

test("AGENT-CALL-01: replyAsAgent trả đúng result.text từ generateFn được tiêm", async () => {
  const reply = await replyAsAgent(actorCtx, "Buổi 3 học gì?", fakeGenerateText("Buổi 3 học prompt engineering."));
  assert.equal(reply, "Buổi 3 học prompt engineering.");
});

test("AGENT-CALL-02: prompt gửi đi là NGUYÊN VĂN tin nhắn học viên, KHÔNG còn nhúng [hoc_vien_id=...] (actor tự resolve server-side qua header)", async () => {
  // Chỉ khai những field test này THẬT SỰ đọc, không mô tả lại cả API của
  // `generateText`. `Record<string, unknown>` giữ được kiểm tra ở chỗ dùng
  // (phải ép kiểu tường minh khi cần), khác `any` — thứ tắt kiểm tra im lặng.
  let capturedOptions: Record<string, unknown> = {};
  const capture = (async (options: Record<string, unknown>) => {
    capturedOptions = options;
    return { text: "ok", steps: [] };
  }) as unknown as typeof generateText;

  await replyAsAgent(actorCtx, "Nộp bài chưa?", capture);

  assert.equal(capturedOptions.prompt, "Nộp bài chưa?");
  assert.doesNotMatch(String(capturedOptions.prompt), /hoc_vien_id/);
});

test("AGENT-CALL-03: cả 4 tool (get_lich_hoc/ghi_nhan_nop_bai/escalate_mentor/tra_cuu_kien_thuc) được wiring, system=SYSTEM_PROMPT (trần lượt: xem AGENT-REAL-02)", async () => {
  // Chỉ khai những field test này THẬT SỰ đọc, không mô tả lại cả API của
  // `generateText`. `Record<string, unknown>` giữ được kiểm tra ở chỗ dùng
  // (phải ép kiểu tường minh khi cần), khác `any` — thứ tắt kiểm tra im lặng.
  let capturedOptions: Record<string, unknown> = {};
  const capture = (async (options: Record<string, unknown>) => {
    capturedOptions = options;
    return { text: "ok", steps: [] };
  }) as unknown as typeof generateText;

  await replyAsAgent(actorCtx, "hi", capture);

  assert.deepEqual(
    Object.keys(capturedOptions.tools as Record<string, unknown>).sort(),
    ["escalate_mentor", "get_lich_hoc", "ghi_nhan_nop_bai", "tra_cuu_kien_thuc"],
  );
  assert.equal(capturedOptions.system, SYSTEM_PROMPT);
});

test("AGENT-CALL-04: createTools(actorCtx) trong replyAsAgent tạo bộ tool MỚI mỗi lần gọi (không tái dùng object tĩnh giữa các Update khác nhau)", async () => {
  const capturedToolsA: unknown[] = [];
  const capturedToolsB: unknown[] = [];
  const captureA = (async (options: Record<string, unknown>) => {
    capturedToolsA.push(options.tools);
    return { text: "ok", steps: [] };
  }) as unknown as typeof generateText;
  const captureB = (async (options: Record<string, unknown>) => {
    capturedToolsB.push(options.tools);
    return { text: "ok", steps: [] };
  }) as unknown as typeof generateText;

  await replyAsAgent(actorCtx, "hi", captureA);
  await replyAsAgent({ ...actorCtx, telegramUpdateId: 999 }, "hi", captureB);

  assert.notEqual(capturedToolsA[0], capturedToolsB[0]);
  // Cùng shape (createTools cùng logic), khác reference (factory mới mỗi lần).
  assert.deepEqual(Object.keys(capturedToolsA[0] as object).sort(), Object.keys(capturedToolsB[0] as object).sort());
});

test("AGENT-CALL-05: generateFn ném ApiError TRỰC TIẾP -> replyAsAgent BẮT lỗi, trả lời thân thiện thay vì để lỗi nổi lên làm crash handler", async () => {
  const throwing = (async () => {
    throw new ApiError({ code: "UNAUTHORIZED", status: 401, message: "chưa link" });
  }) as unknown as typeof generateText;

  const reply = await replyAsAgent(actorCtx, "hi", throwing);

  assert.match(reply, /\/start/);
});

test("AGENT-CALL-06: generateFn ném lỗi BỌC (ApiError nằm ở Error.cause) -> vẫn phải UNWRAP đúng, KHÔNG rơi vào nhánh mặc định chung chung", async () => {
  const wrapped = (async () => {
    const apiError = new ApiError({ code: "NOT_ENROLLED", status: 403, message: "chưa ghi danh" });
    // Lỗi bọc theo `Error` cause chain chuẩn — `err instanceof ApiError` trực tiếp KHÔNG khớp.
    throw new Error("Error executing tool escalate_mentor: chưa ghi danh", { cause: apiError });
  }) as unknown as typeof generateText;

  const reply = await replyAsAgent(actorCtx, "hi", wrapped);

  assert.match(reply, /lớp học/);
  assert.doesNotMatch(reply, /không rõ nguyên nhân/, "phải nhận diện đúng NOT_ENROLLED, không rơi vào nhánh mặc định");
});

test("AGENT-PROMPT-01 (documentation lock): SYSTEM_PROMPT còn đủ 4 giới hạn an toàn theo THIẾT KẾ MỚI (pivot nộp bài §4.2) — không được xoá nhầm lúc refactor", () => {
  // Giới hạn 1: không tự trả lời câu khó, luôn escalate_mentor.
  assert.match(SYSTEM_PROMPT, /escalate_mentor/);
  // Giới hạn 2 (MỚI): dùng ghi_nhan_nop_bai để lấy LINK, không còn nhận nội dung BTVN qua chat.
  assert.match(SYSTEM_PROMPT, /ghi_nhan_nop_bai/);
  assert.match(SYSTEM_PROMPT, /KHÔNG còn nhận nội dung BTVN/);
  // Giới hạn 2 CŨ đã bị xoá đúng ý (không còn nói "ghi nhận/tóm tắt nội dung BTVN").
  assert.doesNotMatch(SYSTEM_PROMPT, /KHÔNG lưu hoặc nhắc lại nguyên văn/);
  // Giới hạn 3: không thay được người thật.
  assert.match(SYSTEM_PROMPT, /không thay được người thật/);
  // Giới hạn 4: không tự đăng công khai (giữ nguyên câu chữ, chỉ đổi ngữ cảnh áp dụng).
  assert.match(SYSTEM_PROMPT, /không tự đăng công khai/);
  // Hướng dẫn resolve cohort_id qua get_lich_hoc trước khi gọi tool cần cohort_id (PLAN §4.5).
  assert.match(SYSTEM_PROMPT, /get_lich_hoc/);
  assert.match(SYSTEM_PROMPT, /nhiều khoá cùng/);
});

test("AGENT-PROMPT-02: prompt gửi cho generateFn (`system`) khớp BYTE-IDENTICAL với SYSTEM_PROMPT (sha256 khoá cứng)", async () => {
  let capturedOptions: Record<string, unknown> = {};
  const capture = (async (options: Record<string, unknown>) => {
    capturedOptions = options;
    return { text: "ok", steps: [] };
  }) as unknown as typeof generateText;

  await replyAsAgent(actorCtx, "hi", capture);

  const sha256 = createHash("sha256").update(String(capturedOptions.system)).digest("hex");
  assert.equal(sha256, "1da4fd25a8f176db3e3f9259d1335f7aa9073e1ebc5a326c194d21f5c843481f");
  assert.equal(String(capturedOptions.system).length, 1390);
});

test("AGENT-ERR-01..06: describeApiErrorForStudent ánh xạ đủ 6 mã lỗi hnca-api sang câu trả lời khác nhau (PLAN §0.2; +ACCOUNT_DEACTIVATED 07/09/2026)", () => {
  const unauthorized = describeApiErrorForStudent(new ApiError({ code: "UNAUTHORIZED", status: 401, message: "x" }));
  const forbidden = describeApiErrorForStudent(new ApiError({ code: "FORBIDDEN", status: 403, message: "x" }));
  const deactivated = describeApiErrorForStudent(
    new ApiError({ code: "ACCOUNT_DEACTIVATED", status: 403, message: "x" }),
  );
  const contextForbidden = describeApiErrorForStudent(
    new ApiError({ code: "CONTEXT_FORBIDDEN", status: 403, message: "x" }),
  );
  const notEnrolled = describeApiErrorForStudent(new ApiError({ code: "NOT_ENROLLED", status: 403, message: "x" }));
  const invalidServiceKey = describeApiErrorForStudent(
    new ApiError({ code: "INVALID_SERVICE_KEY", status: 401, message: "x" }),
  );

  assert.match(unauthorized, /\/start/);
  assert.match(forbidden, /quyền/);
  // Câu cho tài khoản bị dừng phải nói ĐÚNG chuyện và KHÔNG được bảo đi gõ `/start` — với người
  // vừa bị dừng thì đó là vòng lặp không bao giờ xong (lỗ hổng `is_active`, đóng 07/09/2026).
  assert.match(deactivated, /t\u1ea1m d\u1eebng/);
  assert.doesNotMatch(deactivated, /\/start/);
  assert.match(contextForbidden, /riêng/);
  assert.match(notEnrolled, /lớp học/);
  assert.match(invalidServiceKey, /sự cố kỹ thuật/);

  const messages = [
    unauthorized,
    forbidden,
    deactivated,
    contextForbidden,
    notEnrolled,
    invalidServiceKey,
  ];
  assert.equal(new Set(messages).size, messages.length, "6 mã lỗi phải có 6 câu trả lời KHÁC NHAU");
});

test("AGENT-ERR-06: describeApiErrorForStudent trả lời chung chung an toàn cho lỗi không xác định (không leak chi tiết kỹ thuật)", () => {
  const msg = describeApiErrorForStudent(new Error("random crash"));
  assert.ok(msg.length > 0);
  assert.doesNotMatch(msg, /random crash/);
});

test('AGENT-ERR-07: mã lỗi trùng tên thuộc tính Object.prototype ("constructor") phải rơi vào câu trả lời mặc định, không đọc xuyên prototype chain', () => {
  const msg = describeApiErrorForStudent(new ApiError({ code: "constructor", status: 500, message: "x" }));
  assert.equal(typeof msg, "string");
  assert.doesNotMatch(msg, /function|\[object/);
});

test("createTools smoke test: import trực tiếp createTools trả đủ 4 tool (dùng để so sánh ở AGENT-CALL-03)", () => {
  assert.deepEqual(
    Object.keys(createTools(actorCtx)).sort(),
    ["escalate_mentor", "get_lich_hoc", "ghi_nhan_nop_bai", "tra_cuu_kien_thuc"],
  );
});

/**
 * AGENT-REAL-*: đi qua `generateText` THẬT của `ai@7` (không phải `generateFn` giả trả sẵn kết quả).
 * `withModel` chỉ thay `model` (và tuỳ ý `tools`) của lời gọi mà `replyAsAgent` dựng, mọi thứ còn
 * lại — `stopWhen`, cách SDK xử lý lỗi tool — là của `replyAsAgent` + SDK thật.
 */
function withModel(model: LanguageModel, tools?: Record<string, unknown>): typeof generateText {
  return ((options: Record<string, unknown>) =>
    generateText({ ...options, model, ...(tools ? { tools } : {}) } as never)) as unknown as typeof generateText;
}

function usage() {
  return {
    inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 1, text: 1, reasoning: undefined },
  };
}

function toolCallResult(toolName: string, input: string, callId: string) {
  return {
    content: [{ type: "tool-call" as const, toolCallId: callId, toolName, input }],
    finishReason: { unified: "tool-calls" as const, raw: undefined },
    usage: usage(),
    warnings: [],
  };
}

function textResult(text: string) {
  return {
    content: [{ type: "text" as const, text }],
    finishReason: { unified: "stop" as const, raw: undefined },
    usage: usage(),
    warnings: [],
  };
}

/** Model giả: lượt 1 gọi `toolName`; mọi lượt sau "tự viết" `MODEL_IMPROVISED` — thứ KHÔNG được lọt ra học viên. */
function callToolThenImprovise(toolName: string, input = "{}") {
  const state = { calls: 0 };
  const model = new MockLanguageModelV4({
    doGenerate: async () => {
      state.calls += 1;
      return state.calls === 1 ? toolCallResult(toolName, input, "call-1") : textResult("MODEL_IMPROVISED");
    },
  });
  return { model, state };
}

const API_ERROR_CASES: Array<[string, number]> = [
  ["UNAUTHORIZED", 401],
  ["FORBIDDEN", 403],
  ["ACCOUNT_DEACTIVATED", 403],
  ["CONTEXT_FORBIDDEN", 403],
  ["NOT_ENROLLED", 403],
  ["INVALID_SERVICE_KEY", 401],
];

for (const [code, status] of API_ERROR_CASES) {
  test(`AGENT-REAL-01 [${code}]: tool THẬT ném ApiError qua generateText thật ⇒ reply đúng câu theo mã, model KHÔNG có lượt tự diễn giải`, async (t) => {
    t.mock.method(console, "error", () => {});
    t.mock.method(
      globalThis,
      "fetch",
      async () =>
        new Response(JSON.stringify({ success: false, error: { code, message: "x" } }), {
          status,
          headers: { "content-type": "application/json" },
        }),
    );
    const { model, state } = callToolThenImprovise("get_lich_hoc");

    const reply = await replyAsAgent(actorCtx, "Lịch học?", withModel(model));

    assert.equal(reply, (TELEGRAM_API_ERROR_COPY as Record<string, string>)[code]);
    assert.equal(state.calls, 1, "lượt sau lỗi tool không được gọi model");
  });
}

test("AGENT-REAL-01b: mã lỗi hnca-api lạ ⇒ câu mặc định của ApiError, không phải chữ model tự viết", async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(JSON.stringify({ success: false, error: { code: "MA_LA_CHUA_BIET", message: "x" } }), {
        status: 500,
        headers: { "content-type": "application/json" },
      }),
  );
  const { model, state } = callToolThenImprovise("get_lich_hoc");

  const reply = await replyAsAgent(actorCtx, "Lịch học?", withModel(model));

  assert.equal(reply, TELEGRAM_DEFAULT_API_ERROR_COPY);
  assert.equal(state.calls, 1);
});

test("AGENT-REAL-01c: tool ném lỗi KHÔNG phải ApiError ⇒ câu 'không xác định', không lộ message, model không có lượt tiếp", async (t) => {
  t.mock.method(console, "error", () => {});
  const boom = tool({
    description: "tool luôn ném",
    inputSchema: z.object({}).strict(),
    execute: async (): Promise<string> => {
      throw new Error("chi tiết nội bộ không được lộ");
    },
  });
  const { model, state } = callToolThenImprovise("boom");

  const reply = await replyAsAgent(actorCtx, "hi", withModel(model, { boom }));

  assert.equal(reply, TELEGRAM_UNKNOWN_ERROR_COPY);
  assert.doesNotMatch(reply, /chi tiết nội bộ/);
  assert.equal(state.calls, 1);
});

test("AGENT-REAL-01d: tool THÀNH CÔNG ⇒ model được gọi tiếp và chữ của model là câu trả lời (dừng-khi-lỗi không cắt nhầm ca bình thường)", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    new Response(JSON.stringify({ sessions: [] }), { status: 200, headers: { "content-type": "application/json" } }),
  );
  const { model, state } = callToolThenImprovise("get_lich_hoc");

  const reply = await replyAsAgent(actorCtx, "Lịch học?", withModel(model));

  assert.equal(reply, "MODEL_IMPROVISED");
  assert.equal(state.calls, 2);
});

test("AGENT-REAL-01e: model gọi tool không tồn tại ⇒ câu 'không xác định' và model không có lượt tiếp", async (t) => {
  t.mock.method(console, "error", () => {});
  const { model, state } = callToolThenImprovise("tool_khong_ton_tai");

  const reply = await replyAsAgent(actorCtx, "hi", withModel(model));

  assert.equal(reply, TELEGRAM_UNKNOWN_ERROR_COPY);
  assert.equal(state.calls, 1);
});

test("AGENT-REAL-01f: model gọi tool đúng tên nhưng sai schema ⇒ câu 'không xác định' và model không có lượt tiếp", async (t) => {
  t.mock.method(console, "error", () => {});
  const { model, state } = callToolThenImprovise("get_lich_hoc", '{"cohort_id":"khong-phai-so"}');

  const reply = await replyAsAgent(actorCtx, "hi", withModel(model));

  assert.equal(reply, TELEGRAM_UNKNOWN_ERROR_COPY);
  assert.equal(state.calls, 1);
});

test("AGENT-REAL-02: model luôn gọi tool ⇒ đúng 4 lượt gọi model (trần lượt của bot)", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    new Response(JSON.stringify({ sessions: [] }), { status: 200, headers: { "content-type": "application/json" } }),
  );
  let calls = 0;
  const model = new MockLanguageModelV4({
    doGenerate: async () => {
      calls += 1;
      return toolCallResult("get_lich_hoc", "{}", `call-${calls}`);
    },
  });

  const reply = await replyAsAgent(actorCtx, "hi", withModel(model));

  assert.equal(calls, 4);
  assert.equal(reply, "");
});

test("AGENT-REAL-03: request THẬT của @ai-sdk/anthropic (claude-sonnet-4-5) từ replyAsAgent KHÔNG có khoá temperature", async () => {
  let captured: Record<string, unknown> | undefined;
  const capturingFetch: typeof fetch = async (_url, init) => {
    captured = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(
      JSON.stringify({
        id: "msg_test",
        type: "message",
        role: "assistant",
        model: "claude-sonnet-4-5",
        content: [{ type: "text", text: "chào bạn" }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 5, output_tokens: 3 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  const model = createAnthropic({ apiKey: "test-key", fetch: capturingFetch })("claude-sonnet-4-5");

  const reply = await replyAsAgent(actorCtx, "hi", withModel(model));

  assert.equal(reply, "chào bạn");
  assert.ok(captured, "fetch phải được gọi");
  assert.equal(captured.model, "claude-sonnet-4-5");
  assert.ok(!("temperature" in captured), "body không được có temperature");
});
