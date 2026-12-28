import { tool } from "ai";
import { z } from "zod";
import { apiCall, type BotActorContext } from "../apiClient.js";

/**
 * `POST /v1/bot/rag/query` — API-BOT-24, `@AllowedContexts("dm", "cohort_group")`,
 * KHÔNG `@IdempotentCommand` (Read-only Query Dispatch, PLAN §2 dòng #6).
 * Route đã đóng băng cho phép trả lời cả trong `cohort_group` — nhưng lượt
 * sửa này (PLAN §4.1, Panda chốt) KHÔNG đưa tool này vào bộ tool khi xử lý
 * tin nhắn NHÓM, chỉ dùng trong chat riêng. Nhánh "trả lời trong group" để
 * dành phase sau.
 */
export const RAG_QUERY_PATH = "/v1/bot/rag/query";

interface RagQueryResultEntry {
  lesson_id: number;
  lesson_title: string;
  section_title: string;
  content_chunk: string;
  citation: string;
  similarity_score: number;
}

interface QueryRagKnowledgeResult {
  results: RagQueryResultEntry[];
}

// Route thay thế cho `/cau-hoi` cũ (PLAN §4.1 — SỬA LẠI kết luận sau review
// độc lập vòng 2: `/cau-hoi` CÓ route thay thế, không phải "bỏ khỏi thiết kế").
// KHÔNG log câu hỏi vào bảng nào (đúng tinh thần "bỏ log câu hỏi" của
// checkpoint cũ vẫn giữ). CẦN `cohort_id` thật — cùng cơ chế resolve ở
// `escalate.ts` (gọi get_lich_hoc trước).
export function createTraCuuKienThucTool(actorCtx: BotActorContext) {
  return tool({
    description:
      "Tra cứu nội dung bài học/curriculum để trả lời câu hỏi kiến thức của học viên (KHÔNG dùng cho câu " +
      "hỏi về BTVN/lịch học/chuyển mentor — 3 việc đó đã có tool riêng). CẦN cohort_id thật — gọi " +
      "get_lich_hoc trước nếu chưa biết cohort_id của học viên.",
    inputSchema: z
      .object({
        cohort_id: z.number().int().describe("cohort_id thật, lấy từ kết quả get_lich_hoc — không tự đoán"),
        query_text: z.string().min(2).describe("Câu hỏi của học viên, giữ nguyên ý chính"),
      })
      .strict(),
    execute: async ({ cohort_id, query_text }) =>
      apiCall<QueryRagKnowledgeResult>(RAG_QUERY_PATH, actorCtx, {
        method: "POST",
        // Read-only Query Dispatch — không chạm Generic Idempotency Store,
        // nhưng header vẫn bắt buộc có mặt (BotHeaderFormatGuard áp cho MỌI
        // route) — không truyền `idempotencyKey` logic, apiCall tự sinh 1
        // UUID dùng 1 lần, đúng vì không cần dedupe cho route đọc.
        body: JSON.stringify({ cohort_id, query_text }),
      }),
  });
}
