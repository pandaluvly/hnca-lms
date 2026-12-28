import { SetMetadata } from "@nestjs/common";
import type { TelegramContextType } from "../types/request-context.types";

export const ALLOWED_CONTEXTS_KEY = "hnca:allowedContexts";

/**
 * Class C Context Check (§8.2 bước cuối "Đối chiếu he_thong.telegram_contexts
 * để validate Chat & Thread" + §8.3 Route Authorization Class Matrix, cột
 * "Context Check"). Route Class C khai đúng tập `context_type` được phép —
 * `TelegramContextGuard` fail-closed (`CONTEXT_FORBIDDEN`) nếu route Class C
 * KHÔNG khai decorator này (§8.4 Context-Policy Safety Rule: route chưa có
 * evidence rõ về exact allowed-context set thì từ chối, không tự mở rộng —
 * CONTRA-15 "24/24 exact context policy" chưa freeze hết).
 */
export const AllowedContexts = (...types: TelegramContextType[]) =>
  SetMetadata(ALLOWED_CONTEXTS_KEY, types);
