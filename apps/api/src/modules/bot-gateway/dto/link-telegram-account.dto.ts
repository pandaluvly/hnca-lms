import { z } from "zod";

/**
 * Body của `POST /v1/bot/telegram/link` — SPEC-api §13.2 API-BOT-01 /
 * SPEC-cross-core-bot.md §"API-BOT-01" (literal request schema, khớp shape
 * Telegram Bot API `User` object cho `telegram_user`).
 */
export const linkTelegramAccountBodySchema = z
  .object({
    link_token: z.string().min(16),
    telegram_user: z
      .object({
        id: z.number().int(),
        username: z.string().optional(),
        first_name: z.string().optional(),
        last_name: z.string().optional(),
      })
      .strict(),
  })
  .strict();

export type LinkTelegramAccountBody = z.infer<
  typeof linkTelegramAccountBodySchema
>;
