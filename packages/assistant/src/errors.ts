import { HNCA_HOTLINE, moiLienHe } from "./copy.js";

export { buildAssistantErrorCopy, HNCA_HOTLINE } from "./copy.js";
export type { AssistantErrorCopyCode } from "./copy.js";

// Ánh xạ mã lỗi hnca-api sang câu trả lời tiếng Việt cho học viên trên Telegram (`apps/bot`).
// Câu lỗi web và Zalo nằm ở `buildAssistantErrorCopy` (`copy.ts`).
//
// `ApiError`/`unwrapApiError`/logging vận hành (`console.error`) KHÔNG nằm ở đây — đó là
// hành vi của `apps/bot`, không phải copy tiếng Việt. Package này chỉ giữ chuỗi.

export type TelegramApiErrorCode =
  | "UNAUTHORIZED"
  | "ACCOUNT_DEACTIVATED"
  | "FORBIDDEN"
  | "CONTEXT_FORBIDDEN"
  | "NOT_ENROLLED"
  | "INVALID_SERVICE_KEY";

export const TELEGRAM_API_ERROR_COPY: Record<TelegramApiErrorCode, string> = {
  UNAUTHORIZED:
    "Tài khoản Telegram của anh/chị chưa liên kết với hệ thống. Anh/chị gõ lệnh /start kèm đường link được cấp để bắt đầu nhé.",
  // Mã riêng, không gộp vào `UNAUTHORIZED`: bảo người bị dừng tài khoản gõ `/start` là một vòng
  // lặp không bao giờ xong. Câu này nói đúng lý do và chỉ tới hotline, vì bot không mở lại được tài khoản.
  ACCOUNT_DEACTIVATED: `Tài khoản của anh/chị đang tạm dừng nên em chưa hỗ trợ được. Anh/chị ${moiLienHe(HNCA_HOTLINE)} để mở lại nhé.`,
  FORBIDDEN: `Tài khoản của anh/chị không có quyền làm thao tác này. Nếu thấy có nhầm lẫn, anh/chị ${moiLienHe(HNCA_HOTLINE)} nhé.`,
  CONTEXT_FORBIDDEN:
    "Thao tác này chưa làm được ở đây. Anh/chị nhắn riêng cho Bé Thông (chat 1-1) thay vì trong nhóm nhé.",
  NOT_ENROLLED: `Em không tìm thấy lớp học đang hoạt động gắn với tài khoản này. Anh/chị ${moiLienHe(HNCA_HOTLINE)} để kiểm tra lại nhé.`,
  INVALID_SERVICE_KEY: "Em đang gặp sự cố kỹ thuật, đội vận hành đã được báo. Anh/chị thử lại sau ít phút nhé.",
};

/** Mã lỗi hnca-api không nằm trong `TELEGRAM_API_ERROR_COPY` (chưa xử lý riêng). */
export const TELEGRAM_DEFAULT_API_ERROR_COPY = `Em gặp sự cố khi xử lý yêu cầu này. Anh/chị thử lại sau, nếu vẫn lỗi thì ${moiLienHe(HNCA_HOTLINE)} nhé.`;

/** Lỗi không phải `ApiError` (không xác định được nguyên nhân). */
export const TELEGRAM_UNKNOWN_ERROR_COPY = "Em gặp sự cố chưa rõ nguyên nhân. Anh/chị thử lại sau nhé.";
