import { createAnthropic } from "@ai-sdk/anthropic";
import { MockLanguageModelV4 } from "ai/test";
import { tool, type ToolSet } from "ai";
import { z } from "zod";
import { AnthropicAssistantModel } from "./assistant-model.anthropic";

/**
 * Test này chạm THẬT `generateText`/`stopWhen`/phát hiện `step_limit`/`abortSignal` của
 * `assistant-model.anthropic.ts` — một `AssistantModel` stub tự trả `outcome: "step_limit"`
 * sẽ không chạy qua logic đó. Dùng `MockLanguageModelV4` (`ai/test`, `ai@7`, KHÔNG mạng)
 * làm `LanguageModel` — Hard boundaries vẫn giữ nguyên: không gọi Anthropic thật.
 *
 * `timeoutMs` là tham số constructor thứ 2 (seam DI, xem `assistant.types.ts`) — production nhận
 * hằng số 30s thật (`assistant.module.ts`); ở đây test tiêm một timeout ngắn (không đợi 30s
 * thật). Bộ tool truyền qua `input.tools` của `generate()`, không phải tham số constructor; test
 * dưới đây tiêm một tool giả (để thực sự lặp được nhiều lượt mà không bị `NoSuchToolError` —
 * model KHÔNG khai `tools` thì bất kỳ tool call nào cũng ném lỗi đó ngay ở lượt 1, xem ghi chú tại
 * chỗ dùng).
 */

/** Một tool giả LUÔN được model "muốn" gọi lại — mô phỏng đúng ca "model giả trả tool-call vô hạn". */
function makeLoopingTool(): ToolSet {
  return {
    loop_tool: tool({
      description: "Test-only tool that always succeeds — used to keep the agent loop going.",
      inputSchema: z.object({}).strict(),
      execute: async () => ({ ok: true }),
    }),
  };
}

/** Usage dạng `LanguageModelV4` — chỉ điền `total`, phần chi tiết không dùng tới. */
function usage(input: number | undefined, output: number | undefined) {
  return {
    inputTokens: { total: input, noCache: input, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: output, text: output, reasoning: undefined },
  };
}

function toolCallResult(toolCallId: string, input: number | undefined, output: number | undefined) {
  return {
    content: [{ type: "tool-call" as const, toolCallId, toolName: "loop_tool", input: "{}" }],
    finishReason: { unified: "tool-calls" as const, raw: undefined },
    usage: usage(input, output),
    warnings: [],
  };
}

function stopResult(text: string, input: number | undefined, output: number | undefined) {
  return {
    content: [{ type: "text" as const, text }],
    finishReason: { unified: "stop" as const, raw: undefined },
    usage: usage(input, output),
    warnings: [],
  };
}

describe("AnthropicAssistantModel.isAvailable()", () => {
  it("false khi không có LanguageModel (ANTHROPIC_API_KEY thiếu — factory trả undefined)", () => {
    const model = new AnthropicAssistantModel(undefined, 30_000);
    expect(model.isAvailable()).toBe(false);
  });

  it("true khi có LanguageModel", () => {
    const languageModel = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("không được gọi trong test này");
      },
    });
    const model = new AnthropicAssistantModel(languageModel, 30_000);
    expect(model.isAvailable()).toBe(true);
  });
});

describe("AnthropicAssistantModel.generate() — câu trả lời bình thường (0 tool, đúng V1)", () => {
  it("finishReason 'stop' ⇒ outcome ok, đúng 1 lượt gọi model, token lấy nguyên từ usage", async () => {
    let calls = 0;
    const languageModel = new MockLanguageModelV4({
      doGenerate: async () => {
        calls += 1;
        return stopResult("chào bạn", 20, 8);
      },
    });
    const model = new AnthropicAssistantModel(languageModel, 30_000);

    const result = await model.generate({ systemPrompt: "sys", messages: [{ role: "user", content: "hi" }], maxSteps: 6, tools: {} });

    expect(calls).toBe(1);
    expect(result).toEqual({ text: "chào bạn", steps: 1, inputTokens: 20, outputTokens: 8, outcome: "ok" });
  });
});

describe("AnthropicAssistantModel.generate() — acceptance row 5 (trần 6 lượt)", () => {
  /**
   * Model giả LUÔN muốn gọi `loop_tool` lại (finishReason 'tool-calls' mỗi lượt) ⇒ đúng ca "model
   * giả trả tool-call vô hạn" của contract §1. Với `maxSteps: 6`: dừng đúng ở lượt 6, outcome
   * `step_limit`, token cộng dồn qua các lượt (1000/100 mỗi lượt × 6 = 6000/600).
   */
  it("model liên tục muốn gọi tool ⇒ dừng đúng ở 6 lượt gọi, outcome step_limit, token cộng dồn", async () => {
    let calls = 0;
    const languageModel = new MockLanguageModelV4({
      doGenerate: async () => {
        calls += 1;
        return toolCallResult(`call-${calls}`, 1000, 100);
      },
    });
    const model = new AnthropicAssistantModel(languageModel, 30_000);

    const result = await model.generate({
      systemPrompt: "sys",
      messages: [{ role: "user", content: "hi" }],
      maxSteps: 6,
      tools: makeLoopingTool(),
    });

    expect(calls).toBe(6);
    expect(result.outcome).toBe("step_limit");
    expect(result.steps).toBe(6);
    expect(result.inputTokens).toBe(6000);
    expect(result.outputTokens).toBe(600);
  });

  it("model dừng gọi tool TRƯỚC khi chạm maxSteps ⇒ outcome ok, không phải step_limit", async () => {
    let calls = 0;
    const languageModel = new MockLanguageModelV4({
      doGenerate: async () => {
        calls += 1;
        if (calls < 3) {
          return toolCallResult(`call-${calls}`, 100, 10);
        }
        return stopResult("xong rồi", 50, 5);
      },
    });
    const model = new AnthropicAssistantModel(languageModel, 30_000);

    const result = await model.generate({
      systemPrompt: "sys",
      messages: [{ role: "user", content: "hi" }],
      maxSteps: 6,
      tools: makeLoopingTool(),
    });

    expect(calls).toBe(3);
    expect(result.outcome).toBe("ok");
    expect(result.steps).toBe(3);
  });
});

describe("AnthropicAssistantModel.generate() — token là số thật từ SDK (DR 4)", () => {
  it("usage khác nhau ở mỗi lượt ⇒ inputTokens/outputTokens là TỔNG mọi lượt, không phải lượt cuối", async () => {
    const perStep: Array<[number, number]> = [
      [1000, 100],
      [2000, 200],
      [300, 30],
    ];
    let calls = 0;
    const languageModel = new MockLanguageModelV4({
      doGenerate: async () => {
        const [input, output] = perStep[calls] as [number, number];
        calls += 1;
        return calls < perStep.length
          ? toolCallResult(`call-${calls}`, input, output)
          : stopResult("xong", input, output);
      },
    });
    const model = new AnthropicAssistantModel(languageModel, 30_000);

    const result = await model.generate({
      systemPrompt: "sys",
      messages: [{ role: "user", content: "hi" }],
      maxSteps: 6,
      tools: makeLoopingTool(),
    });

    expect(result.steps).toBe(3);
    expect(result.inputTokens).toBe(3300);
    expect(result.outputTokens).toBe(330);
  });

  it("provider không báo usage (undefined) ⇒ ghi 0, không ném và không thành NaN", async () => {
    const languageModel = new MockLanguageModelV4({
      doGenerate: async () => stopResult("ok", undefined, undefined),
    });
    const model = new AnthropicAssistantModel(languageModel, 30_000);

    const result = await model.generate({ systemPrompt: "sys", messages: [{ role: "user", content: "hi" }], maxSteps: 6, tools: {} });

    expect(result.inputTokens).toBe(0);
    expect(result.outputTokens).toBe(0);
  });
});

describe("AnthropicAssistantModel.generate() — ranh giới trần lượt (step_limit vs ok)", () => {
  it("model tự dừng (stop) đúng ở lượt thứ 6 = maxSteps ⇒ outcome ok, KHÔNG phải step_limit", async () => {
    let calls = 0;
    const languageModel = new MockLanguageModelV4({
      doGenerate: async () => {
        calls += 1;
        return calls < 6 ? toolCallResult(`call-${calls}`, 10, 1) : stopResult("đủ rồi", 10, 1);
      },
    });
    const model = new AnthropicAssistantModel(languageModel, 30_000);

    const result = await model.generate({
      systemPrompt: "sys",
      messages: [{ role: "user", content: "hi" }],
      maxSteps: 6,
      tools: makeLoopingTool(),
    });

    expect(calls).toBe(6);
    expect(result.steps).toBe(6);
    expect(result.outcome).toBe("ok");
  });
});

describe("AnthropicAssistantModel.generate() — tool-call sai (hợp đồng mục 4 §6 row 1)", () => {
  it("model gọi tool không tồn tại ⇒ generate() reject, KHÔNG cho model lượt thử lại", async () => {
    let calls = 0;
    const languageModel = new MockLanguageModelV4({
      doGenerate: async () => {
        calls += 1;
        return {
          content: [{ type: "tool-call" as const, toolCallId: "call-1", toolName: "khong_ton_tai", input: "{}" }],
          finishReason: { unified: "tool-calls" as const, raw: undefined },
          usage: usage(10, 1),
          warnings: [],
        };
      },
    });
    const model = new AnthropicAssistantModel(languageModel, 30_000);

    await expect(
      model.generate({ systemPrompt: "sys", messages: [{ role: "user", content: "hi" }], maxSteps: 6, tools: makeLoopingTool() }),
    ).rejects.toThrow();
    expect(calls).toBe(1);
  });
});

describe("AnthropicAssistantModel.generate() — request THẬT tới Anthropic (DR 2)", () => {
  /** Provider THẬT `@ai-sdk/anthropic` với `fetch` bắt request — không mạng. */
  async function captureRequestBody(modelId: string): Promise<Record<string, unknown>> {
    let captured: Record<string, unknown> | undefined;
    const fakeFetch: typeof fetch = async (_url, init) => {
      captured = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          id: "msg_test",
          type: "message",
          role: "assistant",
          model: modelId,
          content: [{ type: "text", text: "chào" }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 21, output_tokens: 7 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    const languageModel = createAnthropic({ apiKey: "test-key", fetch: fakeFetch })(modelId);
    const model = new AnthropicAssistantModel(languageModel, 30_000);

    const result = await model.generate({ systemPrompt: "sys", messages: [{ role: "user", content: "hi" }], maxSteps: 6, tools: {} });

    expect(result).toEqual({ text: "chào", steps: 1, inputTokens: 21, outputTokens: 7, outcome: "ok" });
    if (!captured) throw new Error("fetch không được gọi");
    return captured;
  }

  /**
   * `claude-sonnet-4-5` chấp nhận `temperature` nên provider KHÔNG tự gỡ nó — chỉ với model này
   * một `temperature: 0` đặt nhầm ở `generateText` mới lộ ra trong thân request. `claude-sonnet-5`
   * (model production) là ca gây sự cố thật.
   */
  it.each(["claude-sonnet-5", "claude-sonnet-4-5"])(
    "thân request tới %s KHÔNG có khoá temperature và đúng model",
    async (modelId) => {
      const body = await captureRequestBody(modelId);

      expect(body.model).toBe(modelId);
      expect(Object.keys(body)).not.toContain("temperature");
    },
  );
});

describe("AnthropicAssistantModel.generate() — timeout (trần 30s, tiêm ngắn để test)", () => {
  function delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /** `Promise.race` với một mốc thời gian — chứng minh promise ĐÃ SETTLE (resolved/rejected)
   * TRONG cửa sổ đó, không phải suy đoán từ việc chờ đủ lâu. */
  async function settledWithin(promise: Promise<unknown>, withinMs: number): Promise<"resolved" | "rejected" | "still-pending"> {
    const pending = Symbol("still-pending");
    const raced = await Promise.race([
      promise.then(
        () => "resolved" as const,
        () => "rejected" as const,
      ),
      delay(withinMs).then(() => pending),
    ]);
    return raced === pending ? "still-pending" : (raced as "resolved" | "rejected");
  }

  it("model không bao giờ trả lời (mô phỏng treo mạng) ⇒ generate() reject trong cửa sổ timeout đã tiêm", async () => {
    const languageModel = new MockLanguageModelV4({
      doGenerate: (options: { abortSignal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          options.abortSignal?.addEventListener("abort", () => reject(new Error("aborted by injected timeout")));
        }),
    });
    // Tiêm timeout NGẮN (50ms) — KHÔNG đợi hằng số production thật (30s, giữ nguyên ở
    // `ASSISTANT_REQUEST_TIMEOUT_MS`, chỉ dùng ở `assistant.module.ts`).
    const model = new AnthropicAssistantModel(languageModel, 50);

    const outcome = await settledWithin(
      model.generate({ systemPrompt: "sys", messages: [{ role: "user", content: "hi" }], maxSteps: 6, tools: {} }),
      500,
    );

    expect(outcome).toBe("rejected");
  });
});
