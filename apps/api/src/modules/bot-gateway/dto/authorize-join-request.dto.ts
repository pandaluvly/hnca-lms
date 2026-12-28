import { z } from "zod";

/** Body của `POST /v1/bot/join-requests/authorize` — SPEC-api §13.2 API-BOT-06. */
export const authorizeJoinRequestBodySchema = z
  .object({
    telegram_chat_id: z.number().int(),
    telegram_user_id: z.number().int(),
  })
  .strict();

export type AuthorizeJoinRequestBody = z.infer<
  typeof authorizeJoinRequestBodySchema
>;
