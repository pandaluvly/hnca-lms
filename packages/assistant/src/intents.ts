// Ánh xạ ý định học viên → hành động đề xuất (mục 3+5, `.ai/DR-be-thong-web-v1.md` §4/§5,
// `.ai/DC-be-thong-web-muc-3-5.md` §5). V1 KHÔNG nối tool nào — đây chỉ là bộ từ vựng dùng chung cho bước sau (mục 4: tool phía
// API) để chọn tên ý định thống nhất, và cho `SENSITIVE_INTENTS` (DR §4: "LLM KHÔNG BAO GIỜ tự
// thực hiện hành động ghi" — ý định nhạy cảm luôn cần một bước xác nhận tường minh của học viên
// trước khi giao diện gọi tới endpoint ghi CŨ, không có đường ghi mới nào ở đây).

export type AssistantIntent =
  | "ask_knowledge"
  | "view_schedule"
  | "view_assignments"
  | "escalate_mentor";

/**
 * Ý định nào cần thẻ xác nhận trước khi giao diện thực hiện (DR §4.1: rút về ĐÚNG MỘT hành động
 * ghi ở V1 — gửi tin cho mentor). Ba ý định còn lại đều là ĐỌC, không cần xác nhận.
 */
export const SENSITIVE_INTENTS: readonly AssistantIntent[] = ["escalate_mentor"];
