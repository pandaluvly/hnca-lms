import { tool } from "ai";
import { z } from "zod";
import { apiCall, type BotActorContext } from "../apiClient.js";

/** `POST /v1/bot/escalations` — API-BOT-12, `@AllowedContexts("dm")`, `@IdempotentCommand("bot")`. */
export const ESCALATIONS_PATH = "/v1/bot/escalations";

/** `create-escalation.dto.ts` — 4 giá trị thật server chấp nhận (KHÔNG có `tranh_chap`). */
type ServerEscalationReason = "cau_kho" | "nhay_cam" | "khieu_nai" | "ngoai_pham_vi";

/**
 * Giữ NGUYÊN 3 giá trị `ly_do_chuyen` cũ cho LLM (không đổi bề mặt tool) —
 * `"tranh_chap"` map sang `"khieu_nai"` (Panda chốt §5.4, PLAN §4.3: gần
 * nghĩa nhất, tranh chấp thường là khiếu nại về điểm/đánh giá).
 */
const REASON_MAP: Record<"cau_kho" | "tranh_chap" | "nhay_cam", ServerEscalationReason> = {
  cau_kho: "cau_kho",
  tranh_chap: "khieu_nai",
  nhay_cam: "nhay_cam",
};

interface CreateEscalationResult {
  ticket_id: number;
  status: "open";
  created_at: string;
  staff_context: { telegram_chat_id: number; message_thread_id: number };
}

// Giới hạn #1 (đã chốt, KHÔNG được bỏ qua): câu khó / tranh chấp / nhạy cảm
// → chuyển mentor, agent tuyệt đối không tự trả lời thay giảng viên.
//
// KHÔNG còn `hoc_vien_id` (§1 điểm 1) — server tự resolve actor. `cohort_id`
// BẮT BUỘC (`create-escalation.dto.ts`) — agent PHẢI gọi `get_lich_hoc`
// TRƯỚC để biết `cohort_id` thật (PLAN §4.5), tool này không tự đoán.
export function createEscalateMentorTool(actorCtx: BotActorContext) {
  let callCount = 0;

  return tool({
    description:
      "Chuyển câu hỏi cho mentor phụ trách thay vì agent tự trả lời. BẮT BUỘC dùng tool " +
      "này khi câu hỏi liên quan chấm điểm/tranh chấp, dữ liệu nhạy cảm của công ty học viên, " +
      "hoặc agent không đủ tự tin để trả lời đúng. CẦN cohort_id thật — gọi get_lich_hoc trước " +
      "nếu chưa biết cohort_id của học viên (không tự đoán, nếu học viên học nhiều khoá cùng lúc " +
      "phải hỏi lại học viên muốn chuyển mentor của khoá nào).",
    inputSchema: z
      .object({
        cohort_id: z.number().int().describe("cohort_id thật, lấy từ kết quả get_lich_hoc — không tự đoán"),
        cau_hoi_goc: z.string().min(5),
        ly_do_chuyen: z.enum(["cau_kho", "tranh_chap", "nhay_cam"]),
      })
      .strict(),
    execute: async ({ cohort_id, cau_hoi_goc, ly_do_chuyen }) => {
      const idempotencyKey = `${actorCtx.telegramUpdateId}:escalations:${callCount++}`;
      return apiCall<CreateEscalationResult>(ESCALATIONS_PATH, actorCtx, {
        method: "POST",
        idempotencyKey,
        body: JSON.stringify({
          cohort_id,
          question: cau_hoi_goc,
          reason: REASON_MAP[ly_do_chuyen],
        }),
      });
    },
  });
}
