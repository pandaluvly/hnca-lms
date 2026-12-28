import { Inject, Injectable, Optional } from "@nestjs/common";
import { generateText, stepCountIs, type LanguageModel, type StopCondition, type ToolSet } from "ai";
import {
  ASSISTANT_LANGUAGE_MODEL,
  ASSISTANT_MODEL_TIMEOUT_MS,
  type AssistantGenerateInput,
  type AssistantGenerateOutcome,
  type AssistantGenerateResult,
  type AssistantModel,
} from "./assistant.types";

/**
 * `generateText` của `ai@7` không ném khi tool-call sai schema/sai tên — SDK đánh dấu lời gọi
 * `invalid` rồi đưa lỗi lại cho model ở lượt sau. Trợ lý web coi lời gọi như vậy là lỗi upstream
 * (mục 4 §6 row 1) và không cho model thử lại: điều kiện này dừng vòng ngay khi lượt vừa xong có
 * lời gọi `invalid` (không tốn thêm lượt model), rồi `generate()` ném lỗi gốc của SDK.
 */
const stopOnInvalidToolCall: StopCondition<ToolSet, never> = ({ steps }) =>
  steps.at(-1)?.toolCalls.some((call) => call.invalid === true) ?? false;

/**
 * Implementation THẬT của `AssistantModel` — cùng SDK `apps/bot/src/llm.ts` đã dùng
 * (`ai` + `@ai-sdk/anthropic`), KHÔNG viết wrapper riêng.
 *
 * Hai tham số constructor đều là seam DI (`assistant.module.ts` quyết định giá trị thật), để
 * `assistant-model.anthropic.spec.ts` dựng class này TRỰC TIẾP bằng `new` với
 * `MockLanguageModelV4` (`ai/test`, không mạng) — test đi qua lệnh `generateText` thật của file
 * này (`stopWhen`, phát hiện `step_limit`, `abortSignal`), không dừng ở việc thay thế toàn bộ
 * `AssistantModel` bằng một stub đứng ngoài SDK.
 *  - `languageModel`: `undefined` khi thiếu `ANTHROPIC_API_KEY` (`isAvailable()` đọc cờ này).
 *  - `timeoutMs`: production `ASSISTANT_REQUEST_TIMEOUT_MS` (30s), test tiêm một trần ngắn.
 *
 * Bộ tool KHÔNG phải tham số constructor — nó phụ thuộc actor của TỪNG request nên đến qua
 * `input.tools` của `generate()`, dựng mỗi lần gọi bởi `AssistantService` (`ASSISTANT_TOOL_FACTORY`).
 */
@Injectable()
export class AnthropicAssistantModel implements AssistantModel {
  constructor(
    @Inject(ASSISTANT_LANGUAGE_MODEL) @Optional() private readonly languageModel: LanguageModel | undefined,
    @Inject(ASSISTANT_MODEL_TIMEOUT_MS) private readonly timeoutMs: number,
    private readonly maxRetries?: number,
  ) {}

  isAvailable(): boolean {
    return this.languageModel !== undefined;
  }

  async generate(input: AssistantGenerateInput, timeoutMs = this.timeoutMs): Promise<AssistantGenerateResult> {
    if (!this.languageModel) {
      // Phòng vệ: `AssistantService` PHẢI gọi `isAvailable()` trước và không bao giờ tới đây khi
      // `false` — nhánh này chỉ lộ ra nếu wiring đó bị gỡ, giữ nguyên tắc "đừng để undefined chảy
      // xuống tầng dưới" (cùng kiểu `MeController`/`AssistantController` kiểm `!user`).
      throw new Error("AnthropicAssistantModel.generate() called while isAvailable() is false.");
    }

    const result = await generateText({
      model: this.languageModel,
      system: input.systemPrompt,
      messages: input.messages as never,
      tools: input.tools,
      // KHÔNG đặt `temperature`: `claude-sonnet-5` trả 400 khi request mang khoá này, và `ai@7`
      // chỉ gửi nó khi người gọi đặt.
      stopWhen: [stepCountIs(input.maxSteps), stopOnInvalidToolCall],
      abortSignal: AbortSignal.timeout(timeoutMs),
      maxRetries: this.maxRetries,
    });

    for (const step of result.steps) {
      for (const call of step.toolCalls) {
        if (call.invalid === true) {
          throw call.error instanceof Error ? call.error : new Error(`Invalid tool call: ${call.toolName}`);
        }
      }
    }

    const steps = result.steps.length;
    // Model vẫn còn muốn gọi tool ("tool-calls") mà đã hết hạn `stopWhen` — đây mới là ca
    // "chạm trần lượt gọi", KHÁC với việc model tự kết thúc bình thường ("stop") dù số bước
    // trùng khớp maxSteps.
    const outcome: AssistantGenerateOutcome =
      result.finishReason === "tool-calls" && steps >= input.maxSteps ? "step_limit" : "ok";

    return {
      text: result.text,
      steps,
      // `result.usage` cộng dồn MỌI lượt (không phải chỉ lượt cuối). Trường có thể `undefined`
      // khi provider không báo — khi đó ghi 0 (không có số nào để tính), còn số SDK đã báo thì
      // đi nguyên vẹn.
      inputTokens: result.usage.inputTokens ?? 0,
      outputTokens: result.usage.outputTokens ?? 0,
      outcome,
    };
  }
}
