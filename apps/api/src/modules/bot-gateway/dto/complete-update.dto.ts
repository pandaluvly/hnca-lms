import { z } from "zod";

/** Body của `POST /v1/bot/updates/complete` — SPEC-api §13.2 API-BOT-04. */
export const completeUpdateBodySchema = z
  .object({
    update_id: z.number().int(),
    lease_token: z.string().uuid(),
    lease_generation: z.number().int(),
    execution_summary: z
      .object({
        action: z.string(),
        tokens_used: z.number().int().default(0),
        latency_ms: z.number().int().default(0),
      })
      .strict(),
  })
  .strict();

export type CompleteUpdateBody = z.infer<typeof completeUpdateBodySchema>;
