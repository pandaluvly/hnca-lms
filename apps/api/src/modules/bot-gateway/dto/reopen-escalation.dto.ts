import { z } from "zod";

/** Body của `POST /v1/bot/escalations/:id/reopen` — SPEC-api §13.2 API-BOT-14 literal. */
export const reopenEscalationBodySchema = z
  .object({
    follow_up_text: z.string().min(1),
  })
  .strict();

export type ReopenEscalationBody = z.infer<typeof reopenEscalationBodySchema>;
