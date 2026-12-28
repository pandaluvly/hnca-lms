import { z } from "zod";

/** Body của `POST /v1/bot/escalations/:id/messages` — SPEC-api §13.2 API-BOT-16 literal. */
export const appendEscalationMessageBodySchema = z
  .object({
    message_text: z.string().min(1),
    attachment_keys: z.array(z.string()).default([]),
  })
  .strict();

export type AppendEscalationMessageBody = z.infer<typeof appendEscalationMessageBodySchema>;
