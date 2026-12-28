import { z } from "zod";

/** Body của `POST /v1/bot/escalations/staff-reply` — SPEC-api §13.2 API-BOT-13 literal. */
export const staffReplyEscalationBodySchema = z
  .object({
    staff_telegram_chat_id: z.number().int(),
    staff_message_thread_id: z.number().int(),
    reply_to_telegram_message_id: z.number().int(),
    reply_text: z.string().min(1),
    staff_telegram_user_id: z.number().int(),
  })
  .strict();

export type StaffReplyEscalationBody = z.infer<typeof staffReplyEscalationBodySchema>;
