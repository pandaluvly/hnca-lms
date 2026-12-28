// Phân loại lỗi Telegram (SPEC-cross-core-bot §7.5, SPEC-worker-v2.0 §7.5)
import type { ErrorClassification } from "../types.js";
import { TelegramRateLimitError } from "./telegram-error.js";

// Danh sách lỗi fatal / terminal không retry (SPEC-worker-v2.0 §7.5)
const FATAL_DESCRIPTION_PATTERNS = [
  /bot was blocked by the user/i,
  /chat not found/i,
  /user not found/i,
  /bot is not a member/i,
  /bot was kicked/i,
  /message is not modified/i,
  /chat_id is empty/i,
  /group chat was upgraded/i,
  /user is an administrator/i,
  /not enough rights/i,
  /method is available only for supergroups/i,
  /have no rights to send a message/i,
];

export function classifyTelegramError(error: unknown): ErrorClassification {
  if (error instanceof TelegramRateLimitError) {
    return {
      type: "rate_limited",
      reason: error.message,
      retryAfterSeconds: error.retryAfterSeconds,
      statusCode: 429,
      telegramErrorCode: 429,
    };
  }

  if (typeof error === "object" && error !== null) {
    const err = error as Record<string, unknown>;
    const statusCode = typeof err.statusCode === "number" ? err.statusCode : undefined;
    const telegramErrorCode =
      typeof err.error_code === "number"
        ? err.error_code
        : typeof err.telegramErrorCode === "number"
          ? err.telegramErrorCode
          : undefined;
    const description =
      typeof err.description === "string"
        ? err.description
        : typeof err.message === "string"
          ? err.message
          : "";
    const params = err.parameters as { retry_after?: number } | undefined;
    const retryAfter =
      typeof params?.retry_after === "number"
        ? params.retry_after
        : typeof err.retryAfterSeconds === "number"
          ? err.retryAfterSeconds
          : undefined;

    // 1. Rate limited (M-3: điều kiện chặt chẽ, không bắt nhầm trường hợp khác)
    if (
      statusCode === 429 ||
      telegramErrorCode === 429 ||
      /too many requests/i.test(description) ||
      (typeof params?.retry_after === "number" && params.retry_after > 0)
    ) {
      return {
        type: "rate_limited",
        reason: description || "Telegram rate limit (429)",
        retryAfterSeconds: retryAfter || 1,
        statusCode: 429,
        telegramErrorCode: 429,
        telegramDescription: description,
      };
    }

    // 2. Fatal / Terminal errors
    if (statusCode === 403 || statusCode === 400 || telegramErrorCode === 403 || telegramErrorCode === 400) {
      for (const pattern of FATAL_DESCRIPTION_PATTERNS) {
        if (pattern.test(description)) {
          return {
            type: "fatal",
            reason: description,
            statusCode,
            telegramErrorCode,
            telegramDescription: description,
          };
        }
      }
      // Các lỗi 400/403 khác thường là cú pháp sai hoặc quyền sai -> fatal để không loop vô ích
      return {
        type: "fatal",
        reason: description || `Client error (${statusCode || telegramErrorCode})`,
        statusCode,
        telegramErrorCode,
        telegramDescription: description,
      };
    }

    // 3. Retryable server errors (5xx)
    if (statusCode && statusCode >= 500 && statusCode < 600) {
      return {
        type: "retryable",
        reason: description || `Telegram server error (${statusCode})`,
        statusCode,
        telegramErrorCode,
        telegramDescription: description,
      };
    }

    // 4. Retryable network errors
    const code = typeof err.code === "string" ? err.code : "";
    if (
      code === "ECONNRESET" ||
      code === "ETIMEDOUT" ||
      code === "ECONNREFUSED" ||
      code === "EAI_AGAIN" ||
      code === "UND_ERR_CONNECT_TIMEOUT" ||
      /fetch failed/i.test(description) ||
      /timeout/i.test(description) ||
      /network/i.test(description)
    ) {
      return {
        type: "retryable",
        reason: description || `Network error (${code || "transient"})`,
        statusCode,
        telegramErrorCode,
        telegramDescription: description,
      };
    }

    // M-2: Programming bugs (TypeError, ReferenceError...) không có HTTP/network flag -> fatal
    if (error instanceof TypeError || error instanceof ReferenceError || error instanceof SyntaxError) {
      return {
        type: "fatal",
        reason: `Programming error: ${description || error.name}`,
      };
    }
  }

  const message = error instanceof Error ? error.message : String(error);
  return {
    type: "fatal",
    reason: message,
  };
}
