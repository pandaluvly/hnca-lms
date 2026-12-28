import { z } from "zod";

/** `:id` của `/v1/me/assistant/sessions/:id` — UUID của `assistant_turns.phien_id`. */
export const assistantSessionIdParamSchema = z.string().uuid();

export interface AssistantSessionSummaryDto {
  id: string;
  started_at: string;
  last_at: string;
  /** Phiên còn trong cửa sổ 24 giờ ⇒ câu hỏi tiếp theo sẽ nối vào phiên này. */
  is_current: boolean;
  first_question: string;
}

export interface AssistantSessionTurnDto {
  role: "user" | "assistant";
  content: string;
  channel: "web" | "zalo" | "zalo_group" | "web_staff";
  created_at: string;
  tep?: { ten: string; mime: string; url: string; expires_at: string };
}

export interface AssistantSessionDetailDto {
  id: string;
  started_at: string;
  last_at: string;
  is_current: boolean;
  turns: AssistantSessionTurnDto[];
}
