import { tool } from "ai";
import { z } from "zod";
import { apiCall, ApiError, type BotActorContext } from "../apiClient.js";

/** `GET /v1/bot/students/upcoming-sessions` — API-BOT-18, `@AllowedContexts("dm", "cohort_group")`. */
export const UPCOMING_SESSIONS_PATH = "/v1/bot/students/upcoming-sessions";

export interface UpcomingSession {
  cohort_session_id: number;
  cohort_id: number;
  cohort_code: string;
  session_number: number;
  title: string;
  start_time: string;
  end_time: string;
  meeting_url?: string;
  is_rescheduled: boolean;
}

interface GetUpcomingSessionsResult {
  sessions: UpcomingSession[];
}

// Việc thuộc nhóm "SQL/API", KHÔNG phải RAG — dữ liệu lịch học là sự thật cứng,
// agent không được tự suy đoán, phải gọi tool lấy đúng dữ liệu thật.
//
// KHÔNG còn `hoc_vien_id` (PLAN §1 điểm 1, §3.2) — actor tự resolve server-side
// từ header `X-Bot-Actor-Telegram-User-Id`. Route trả MẢNG `sessions` (có
// `cohort_id` mỗi phần tử) — đây còn là NGUỒN DUY NHẤT để agent lấy `cohort_id`
// thật trước khi gọi `escalate_mentor`/`tra_cuu_kien_thuc` (PLAN §4.5): nếu
// nhiều session trả về thuộc >1 `cohort_id` khác nhau, agent PHẢI hỏi lại học
// viên chọn khoá nào, KHÔNG tự chọn đại.
export function createGetLichHocTool(actorCtx: BotActorContext) {
  return tool({
    description:
      "Lấy các buổi học sắp tới của học viên: mã buổi, tiêu đề, thời gian bắt đầu/kết thúc, link họp " +
      "(nếu có). Đây CŨNG LÀ tool để lấy `cohort_id` thật của học viên (mỗi buổi trả về kèm cohort_id) — " +
      "BẮT BUỘC gọi tool này TRƯỚC khi gọi escalate_mentor hoặc tra_cuu_kien_thuc để biết cohort_id. Nếu kết " +
      "quả trả về nhiều cohort_id khác nhau (học viên học song song >1 khoá), PHẢI hỏi lại học viên đang " +
      "hỏi về khoá nào trước khi gọi tool khác cần cohort_id — KHÔNG tự chọn đại 1 khoá.",
    inputSchema: z
      .object({
        cohort_id: z
          .number()
          .int()
          .optional()
          .describe("Chỉ truyền nếu đã biết chắc cohort_id cần lọc — bỏ trống để lấy theo mọi khoá đang active"),
      })
      .strict(),
    execute: async ({ cohort_id }) => {
      try {
        return await apiCall<GetUpcomingSessionsResult>(UPCOMING_SESSIONS_PATH, actorCtx, {
          method: "GET",
          query: { cohort_id },
        });
      } catch (err) {
        if (err instanceof ApiError) throw err; // lỗi actor/context/role — để agent.ts xử lý theo mã lỗi, không nuốt.
        // Lỗi mạng/DNS/timeout thật (KHÔNG phải "chưa có buổi nào xếp lịch")
        // — bug thật phát hiện ở review độc lập (2026-08-29): message cũ
        // "Chưa có buổi học sắp tới" NÓI DỐI khi hnca-api sập/không tới được,
        // học viên tưởng lịch trống thay vì hệ thống đang lỗi.
        console.error("[hnca-bot] lỗi mạng khi gọi students/upcoming-sessions:", err);
        return { error: "Không lấy được lịch học lúc này (lỗi kết nối), bạn thử lại sau nhé." };
      }
    },
  });
}
