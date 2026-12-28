import type { ToolSet } from "ai";
import type { StaffCohortScope } from "./assistant-staff-tools.repository";

/**
 * `AssistantModel` — seam DI cho lời gọi LLM của endpoint trợ lý web (mục 3+5,
 * `.ai/DC-be-thong-web-muc-3-5.md` §4). `AssistantService` phụ thuộc vào interface này, KHÔNG
 * phụ thuộc trực tiếp `ai`/`@ai-sdk/anthropic` — cùng nguyên tắc `VectorStoreAdapter`/
 * `EmbeddingClient` của `RagModule` (`../rag/rag.types.ts`). Test dùng stub qua interface này,
 * CI không gọi Anthropic thật (Hard boundaries: "Never call the real Anthropic API").
 */

/** Một lượt hội thoại đưa cho model: `user` là học viên, `assistant` là Bé Thông. */
export type AssistantMessagePart = { type: "text"; text: string } | { type: "image"; image: Uint8Array; mediaType: string };

export interface AssistantConversationMessage {
  role: "user" | "assistant";
  content: string;
}

export interface AssistantModelMessage {
  role: "user" | "assistant";
  content: string | AssistantMessagePart[];
}

export interface AssistantGenerateInput {
  systemPrompt: string;
  /** Các lượt trước trong phiên hiện tại (cũ → mới) rồi tới câu hỏi hiện tại ở cuối. Luôn bắt đầu
   * bằng `user` và luôn kết thúc bằng câu hỏi hiện tại. */
  messages: AssistantModelMessage[];
  /** Trần lượt gọi model (§8.1 "6 lượt/câu") — SDK thật truyền nguyên giá trị này vào `stopWhen: stepCountIs(n)`. */
  maxSteps: number;
  /** Bộ tool đã dựng SẴN cho ĐÚNG actor của request này (mục 4, `.ai/DC-be-thong-web-muc-4.md`
   * §2) — `AssistantService` dựng qua `ASSISTANT_TOOL_FACTORY` rồi truyền xuống đây; mỗi request
   * có một bộ tool riêng vì tool đọc dữ liệu cá nhân của actor (lịch học/bài tập/tài liệu). */
  tools: ToolSet;
}

/**
 * `"ok"` — model trả lời xong bình thường trong hạn `maxSteps`.
 * `"step_limit"` — model còn muốn tiếp tục (gọi tool) khi đã chạm `maxSteps` (contract §2: hàng
 * "chạm 6 lượt").
 */
export type AssistantGenerateOutcome = "ok" | "step_limit";

export interface AssistantGenerateResult {
  text: string;
  steps: number;
  inputTokens: number;
  outputTokens: number;
  outcome: AssistantGenerateOutcome;
  provider?: AssistantProvider;
  providerReason?: AssistantProviderReason;
}

export type AssistantProvider = "agy" | "claude";
export type AssistantProviderReason =
  | "cap"
  | "cap_error"
  | "cooldown"
  | "error_429"
  | "error_4xx"
  | "error_5xx"
  | "network"
  | "timeout"
  | "unknown"
  | "ok";

export const ASSISTANT_MODEL = Symbol("ASSISTANT_MODEL");

export interface AssistantModel {
  /**
   * `false` khi model không sẵn sàng gọi được (ví dụ thiếu `ANTHROPIC_API_KEY` — biến này
   * optional ở `env.schema.ts` để process boot được mà không cần secret, xem docstring ở đó).
   * `AssistantService` PHẢI kiểm cờ này TRƯỚC khi mở transaction giữ chỗ — một cấu hình thiếu
   * không được phép tốn một trong 30 câu/ngày của học viên.
   */
  isAvailable(): boolean;
  generate(input: AssistantGenerateInput, timeoutMs?: number): Promise<AssistantGenerateResult>;
}

/** `LanguageModel` (từ `ai`) đã dựng sẵn cho `AnthropicAssistantModel`, hoặc `undefined` khi
 * thiếu `ANTHROPIC_API_KEY` — factory ở `assistant.module.ts` quyết định giá trị này, KHÔNG bao
 * giờ gọi `createAnthropic()` khi thiếu key. */
export const ASSISTANT_LANGUAGE_MODEL = Symbol("ASSISTANT_LANGUAGE_MODEL");
export const ASSISTANT_AGY_LANGUAGE_MODEL = Symbol("ASSISTANT_AGY_LANGUAGE_MODEL");

/** Actor của một request — CHỈ lấy từ session đã xác thực (`AssistantController`/`AuthGuard`),
 * KHÔNG BAO GIỜ từ tham số LLM (mục 4 §2/§3: "Zero Authority qua tool" — không tool nào có tham
 * số id người dùng hay cohort, actor luôn đóng gói sẵn trong closure của tool). */
export interface AssistantActor {
  userId: bigint;
}

/** Dựng bộ tool ĐÃ ĐÓNG GÓI actor — gọi lại mỗi request (`AssistantService.sendMessage`), vì tool
 * đọc dữ liệu cá nhân (lịch học/bài tập/tài liệu) phải biết actor là ai; không dùng chung một bộ
 * tool tĩnh cho mọi actor. Implementation thật ở `assistant.tools.ts` (`createAssistantToolFactory`),
 * tiêm qua `assistant.module.ts`. */
export type AssistantToolFactory = (actor: AssistantActor) => ToolSet;

export const ASSISTANT_TOOL_FACTORY = Symbol("ASSISTANT_TOOL_FACTORY");

/** `bai_tap_dang_mo` + `nop_bai_bang_anh` + `nop_bai_bang_link` — chỉ ghép vào bộ tool của học viên (không phải staff)
 * ở kênh `zalo` riêng (`AssistantService.toolsForRequest`). Web và nhóm Zalo không có hai tool này. */
export type AssistantZaloSubmitToolFactory = (actor: AssistantZaloSubmitActor) => ToolSet;

/** `luotXacNhan`: định danh lượt chat hiện tại (một request `sendMessage`) — khoá idempotency của
 * `nop_bai_bang_anh`/`nop_bai_bang_link`, để một lượt xác nhận chỉ tạo tối đa một bài nộp mỗi tool. */
export interface AssistantZaloSubmitActor extends AssistantActor {
  luotXacNhan: string;
}

export const ASSISTANT_ZALO_SUBMIT_TOOL_FACTORY = Symbol("ASSISTANT_ZALO_SUBMIT_TOOL_FACTORY");

/** A separately constructed, cohort-bound toolset for a class group.  It has no user id by
 * design: private data must be unrepresentable in this boundary. */
export interface AssistantGroupActor {
  cohortId: bigint;
}

export type AssistantGroupToolFactory = (actor: AssistantGroupActor) => ToolSet;

export const ASSISTANT_GROUP_TOOL_FACTORY = Symbol("ASSISTANT_GROUP_TOOL_FACTORY");

/** `webStaff`: workspace giảng viên trên web — `scope` do controller tính từ vai trò thật và
 * `trainer_assignments`; bộ tool chỉ thấy lớp và học viên (kể cả SĐT/email) trong scope. */
export type AssistantStaffGroupActor =
  | { zaloChatId: string }
  | { userId: bigint }
  | { webStaffUserId: bigint; scope: StaffCohortScope };

export type AssistantStaffGroupToolFactory = (actor: AssistantStaffGroupActor) => ToolSet;

export const ASSISTANT_STAFF_GROUP_TOOL_FACTORY = Symbol("ASSISTANT_STAFF_GROUP_TOOL_FACTORY");

/** Trần thời gian một lượt gọi model (contract §4: 30s) — seam DI để test tiêm được một trần
 * ngắn hơn (không đợi 30s thật) mà KHÔNG đổi hằng số production `ASSISTANT_REQUEST_TIMEOUT_MS`. */
export const ASSISTANT_MODEL_TIMEOUT_MS = Symbol("ASSISTANT_MODEL_TIMEOUT_MS");

/** Luồng lịch sử: chat riêng (web + Zalo riêng) của một học viên, hoặc một nhóm lớp Zalo. Hai luồng
 * không bao giờ đọc lượt của nhau. */
export type AssistantStream =
  | { phamVi: "rieng"; userId: bigint }
  | { phamVi: "giang_vien"; userId: bigint }
  | { phamVi: "nhom"; cohortId: bigint; nguoiHoiId: bigint }
  | { phamVi: "noi_bo"; zaloChatId: string; nguoiHoiId: bigint };

export type AssistantTurnRole = "hoc_vien" | "be_thong";

export interface AssistantStoredTurn {
  vai: AssistantTurnRole;
  noiDung: string;
  tepKey?: string | null;
  tepMime?: string | null;
  tepTen?: string | null;
}
