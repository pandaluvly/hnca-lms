import { generateText, stepCountIs, type StepResult, type StopCondition, type ToolSet } from "ai";
import { getModel } from "./llm.js";
import { createTools } from "./tools/index.js";
import { ApiError, type BotActorContext } from "./apiClient.js";
import {
  buildSystemPrompt,
  TELEGRAM_API_ERROR_COPY,
  TELEGRAM_DEFAULT_API_ERROR_COPY,
  TELEGRAM_UNKNOWN_ERROR_COPY,
} from "@hnca/assistant";

// Export (không còn private) để test khoá lại nội dung — xem `agent.spec.ts`
// (`10. SPEC-testing.md §7`, test AGENT-PROMPT-01) — thay đổi thuần thêm
// `export`, KHÔNG đổi nội dung/hành vi.
//
// Nguyên văn nằm ở `@hnca/assistant` (`packages/assistant/src/prompt.ts`) — MỘT nguồn
// duy nhất cho persona + 4 giới hạn, `apps/api` sau này compose cùng hàm cho web. Đây chỉ
// là một re-export binding của giá trị đã compose, không khai lại chuỗi.
export const SYSTEM_PROMPT = buildSystemPrompt("telegram");

/**
 * Lỗi của một tool đi vào `describeApiErrorForStudent` qua `Error.cause` chuẩn: lần theo chuỗi
 * `.cause` tới khi gặp `ApiError` hoặc hết chuỗi. Không so `instanceof` với lớp lỗi của `ai`
 * (phụ thuộc bản cài đặt, dễ vỡ khi bump) — chỉ `ApiError` của chính bot mới được nhận diện.
 */
function unwrapApiError(err: unknown): ApiError | undefined {
  let current: unknown = err;
  for (let depth = 0; depth < 5 && current != null; depth += 1) {
    if (current instanceof ApiError) return current;
    if (!(current instanceof Error)) return undefined;
    current = current.cause;
  }
  return undefined;
}

/**
 * Ánh xạ mã lỗi hnca-api (PLAN §0.2) sang câu trả lời tiếng Việt phù hợp cho học viên —
 * chuỗi câu trả lời nằm ở `@hnca/assistant` (MỘT nguồn, dùng chung với web sau này),
 * `ApiError` detection + `console.error` vận hành vẫn ở đây (bot-specific). KHÔNG được gộp
 * chung "mọi lỗi = chưa link" — mỗi mã lỗi hnca-api phải map đúng câu trả lời riêng của nó.
 * `INVALID_SERVICE_KEY` là lỗi CẤU HÌNH BOT (không phải lỗi học viên) — log cảnh báo vận
 * hành, không giải thích kỹ thuật cho học viên.
 */
export function describeApiErrorForStudent(err: unknown): string {
  const apiError = unwrapApiError(err);
  if (apiError) {
    if (apiError.code === "INVALID_SERVICE_KEY") {
      console.error("[hnca-bot] INVALID_SERVICE_KEY — lỗi cấu hình bot, cần vận hành kiểm tra HNCA_API_KEY.");
    }
    // `Object.hasOwn`, KHÔNG index trực tiếp: `apiError.code` là chuỗi tự do từ hnca-api, một
    // giá trị trùng tên thuộc tính có sẵn trên `Object.prototype` (`"constructor"`,
    // `"toString"`, `"__proto__"`...) sẽ đọc xuyên qua prototype chain và trả về một hàm/object
    // thay vì `undefined`, khiến nhánh `if (copy)` sai đọc thành có bản dịch thay vì rơi đúng
    // câu mặc định. Bất biến bắt buộc: mã lỗi lạ (không có trong `TELEGRAM_API_ERROR_COPY`)
    // luôn phải rơi về câu mặc định.
    const errorCopy = TELEGRAM_API_ERROR_COPY as Record<string, string>;
    if (Object.hasOwn(errorCopy, apiError.code)) return errorCopy[apiError.code];
    console.error(`[hnca-bot] lỗi hnca-api chưa xử lý riêng: code=${apiError.code} status=${apiError.status}`);
    return TELEGRAM_DEFAULT_API_ERROR_COPY;
  }
  console.error("[hnca-bot] lỗi không xác định trong replyAsAgent:", err);
  return TELEGRAM_UNKNOWN_ERROR_COPY;
}

/**
 * `generateText` KHÔNG ném lỗi ra khỏi `execute()` của tool, cũng không ném khi model gọi tool lạ
 * hoặc sai schema: mỗi trường hợp thành một phần `tool-error` của lượt đó, rồi (nếu chưa gặp điều
 * kiện dừng) SDK đưa lỗi lại cho model ở lượt sau. Bot không cho model tự diễn giải lỗi — câu trả
 * lời cho học viên phải là câu theo mã lỗi (`describeApiErrorForStudent`) — nên dừng vòng ngay ở
 * lượt có `tool-error` và `throwFirstToolFailure` ném lại đúng lỗi gốc của tool.
 */
const stopOnToolError: StopCondition<ToolSet, never> = ({ steps }) =>
  steps.at(-1)?.content.some((part) => part.type === "tool-error") ?? false;

function throwFirstToolFailure(steps: ReadonlyArray<StepResult<ToolSet, never>>): void {
  for (const step of steps) {
    for (const part of step.content) {
      if (part.type === "tool-error") throw part.error;
    }
  }
}

/**
 * `generateFn` (tham số thứ 3, optional) cho phép tiêm mock `generateText`
 * trong test mà không cần `node:test`'s `mock.module()` (cờ thực nghiệm
 * `--experimental-test-module-mocks` chưa verify được qua `tsx` trên
 * sandbox này — esbuild lệch platform darwin/linux, xem `KNOWN_ISSUES.md`).
 * Default = `generateText` thật — hành vi production KHÔNG đổi.
 *
 * [SỬA 2026-08-29] Chữ ký đổi hẳn — nhận `actorCtx: BotActorContext` thay
 * `hocVienId: number` (PLAN §3.3). `tools` không còn import tĩnh, gọi
 * `createTools(actorCtx)` BÊN TRONG hàm này — mỗi Update có bộ tool riêng
 * mang đúng actor context của Update đó. Prompt KHÔNG còn nhúng
 * `[hoc_vien_id=...]` — server tự biết actor qua header, nhúng vào prompt
 * cho LLM đọc là thừa và có rủi ro prompt injection nhẹ (dọn code rác, route
 * mới không tin body/prompt nữa nên không còn là lỗ hổng bảo mật thật).
 */
export async function replyAsAgent(
  actorCtx: BotActorContext,
  userMessage: string,
  generateFn: typeof generateText = generateText,
): Promise<string> {
  try {
    const result = await generateFn({
      model: getModel(),
      system: SYSTEM_PROMPT,
      prompt: userMessage,
      tools: createTools(actorCtx),
      stopWhen: [stepCountIs(4), stopOnToolError],
    });
    throwFirstToolFailure(result.steps);
    return result.text;
  } catch (err) {
    return describeApiErrorForStudent(err);
  }
}
