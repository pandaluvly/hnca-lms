import { tool } from "ai";
import { z } from "zod";
import { apiCall, type BotActorContext } from "../apiClient.js";

/** `GET /v1/bot/assignments/open` — API-BOT-11, `@AllowedContexts("dm")`. */
export const OPEN_ASSIGNMENTS_PATH = "/v1/bot/assignments/open";

export interface OpenAssignmentEntry {
  assignment_id: number;
  cohort_id: number;
  title: string;
  deadline: string | null;
  is_overdue: boolean;
  max_attempts: number;
  current_attempts: number;
  status: string;
}

interface GetOpenAssignmentsResult {
  assignments: OpenAssignmentEntry[];
}

function titleMatches(title: string, goiYBai: string): boolean {
  return title.toLowerCase().includes(goiYBai.trim().toLowerCase());
}

/** Link trang BTVN của lớp: `<base>/lop-cua-toi/<cohort_id>/bai-tap`. */
function buildSubmitLink(webBaseUrl: string, cohortId: number): string {
  const base = webBaseUrl.endsWith("/") ? webBaseUrl : `${webBaseUrl}/`;
  return new URL(`lop-cua-toi/${cohortId}/bai-tap`, base).toString();
}

function summarize(assignments: OpenAssignmentEntry[]): Array<{ title: string; deadline: string | null }> {
  return assignments.map((a) => ({ title: a.title, deadline: a.deadline }));
}

/**
 * `ghi_nhan_nop_bai` — ĐỔI HẲN MỤC ĐÍCH sau pivot 2026-08-29 (PLAN §4.2):
 * KHÔNG còn gọi `POST /v1/bot/assignments/submit` (bot không thu thập nội
 * dung BTVN qua chat nữa) — chỉ gọi `GET /v1/bot/assignments/open` (đọc) rồi
 * trả về LINK mở trang webapp cho học viên tự nộp. Tách hẳn nộp bài khỏi
 * Telegram để sau này đổi kênh (Zalo mini app/Discord) không cần sửa lõi.
 *
 * Quy tắc khớp `goi_y_bai` ↔ `title` xảy ra TRONG code (không giao LLM tự
 * chọn `assignment_id` bằng số — "LLM Zero Authority" áp dụng tương tự cho
 * việc chọn record, không chỉ actor identity):
 *  - 0 BTVN mở -> "không có bài mở", KHÔNG gửi link.
 *  - `goi_y_bai` rỗng, đúng 1 BTVN mở -> khớp, gửi link trang BTVN của lớp (`cohort_id`).
 *  - `goi_y_bai` khớp ĐÚNG 1 title -> khớp, gửi link trang BTVN của lớp (`cohort_id`).
 *  - `goi_y_bai` khớp 0 title (trong danh sách không rỗng), HOẶC `goi_y_bai`
 *    rỗng mà có ≥2 BTVN mở -> nhập nhằng/không khớp, trả danh sách rút gọn
 *    (title + deadline), hỏi lại học viên, KHÔNG gửi link.
 */
export function createGhiNhanNopBaiTool(actorCtx: BotActorContext) {
  return tool({
    description:
      "Khi học viên có ý định nộp bài (vd 'nộp bài B3', 'làm xong BTVN rồi', 'nộp bài ở đâu'), gọi tool " +
      "này để lấy LINK mở trang nộp bài trên web — bot KHÔNG còn nhận nội dung BTVN qua chat.",
    inputSchema: z
      .object({
        goi_y_bai: z
          .string()
          .optional()
          .describe(
            "Học viên nhắc tới buổi/bài nào (nếu có) — vd 'B3', 'bài tuần 2' — để tool khớp với title BTVN " +
              "mở, bỏ trống nếu học viên chỉ hỏi chung chung 'nộp bài ở đâu'",
          ),
      })
      .strict(),
    execute: async ({ goi_y_bai }) => {
      const { assignments } = await apiCall<GetOpenAssignmentsResult>(OPEN_ASSIGNMENTS_PATH, actorCtx, {
        method: "GET",
      });

      if (assignments.length === 0) {
        return { error: "Hiện không có bài tập nào đang mở để nộp." };
      }

      const candidates = goi_y_bai ? assignments.filter((a) => titleMatches(a.title, goi_y_bai)) : assignments;

      if (candidates.length !== 1) {
        return {
          error:
            candidates.length === 0
              ? `Không tìm thấy bài tập nào khớp với "${goi_y_bai}".`
              : "Có nhiều bài tập đang mở khớp với yêu cầu, cần học viên nói rõ bài nào.",
          open_assignments: summarize(candidates.length === 0 ? assignments : candidates),
        };
      }

      const webBaseUrl = process.env.HNCA_WEB_BASE_URL;
      if (!webBaseUrl) {
        // Lỗi cấu hình vận hành (biến env `HNCA_WEB_BASE_URL` chưa set trên
        // `hnca-bot`), KHÔNG PHẢI lỗi học viên — không được im lặng gửi link
        // rỗng/`undefined/lop-cua-toi/...` (PLAN §6 mục 7f). Log để vận hành thấy,
        // trả lời chung chung cho học viên.
        console.error("[hnca-bot] HNCA_WEB_BASE_URL chưa được cấu hình — không thể tạo link nộp bài.");
        return {
          error:
            "Trang nộp bài online chưa sẵn sàng (lỗi cấu hình hệ thống, đã báo đội vận hành). " +
            "Bạn liên hệ mentor để được hướng dẫn nộp bài tạm thời.",
        };
      }

      const assignment = candidates[0]!;
      return {
        link: buildSubmitLink(webBaseUrl, assignment.cohort_id),
        title: assignment.title,
        deadline: assignment.deadline,
      };
    },
  });
}
