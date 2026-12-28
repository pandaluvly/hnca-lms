import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import type { Request } from "express";
import { HncaException } from "../exceptions/hnca.exception";
import type { RawBotActorHeaders } from "../types/request-context.types";

const HEADER_NAMES = {
  telegramUserId: "x-bot-actor-telegram-user-id",
  telegramChatId: "x-bot-actor-telegram-chat-id",
  messageThreadId: "x-bot-actor-message-thread-id",
  telegramUpdateId: "x-bot-actor-telegram-update-id",
} as const;

/**
 * SPEC-api §8.2 bước 2 (TelegramRawActorMetadataParser) / cross-core
 * "Header Envelope". Chạy SAU BotServiceKeyGuard, TRƯỚC ingress class
 * dispatch — parse thô 4 header X-Bot-Actor-*, KHÔNG tra cứu DB, KHÔNG
 * quyết định actor có tồn tại hay không (đó là việc của Class C resolver).
 *
 * `message-thread-id` mặc định "0" nếu thiếu (root group / DM / non-topic —
 * đúng convention của telegram_contexts.message_thread_id, migration 007).
 */
@Injectable()
export class TelegramActorHeadersGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();

    const telegramUserId = req.header(HEADER_NAMES.telegramUserId);
    const telegramChatId = req.header(HEADER_NAMES.telegramChatId);
    const telegramUpdateId = req.header(HEADER_NAMES.telegramUpdateId);
    const messageThreadId =
      req.header(HEADER_NAMES.messageThreadId) ?? "0";

    if (!telegramUserId || !telegramChatId || !telegramUpdateId) {
      throw new HncaException({
        code: "BAD_REQUEST",
        message:
          "Missing required X-Bot-Actor-* header envelope (Telegram-User-Id / Telegram-Chat-Id / Telegram-Update-Id).",
      });
    }

    const parsed: RawBotActorHeaders = {
      telegramUserId,
      telegramChatId,
      messageThreadId,
      telegramUpdateId,
    };

    req.botActorHeaders = parsed;
    return true;
  }
}
