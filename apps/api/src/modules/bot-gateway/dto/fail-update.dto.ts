import { z } from "zod";

/** Body của `POST /v1/bot/updates/fail` — SPEC-api §13.2 API-BOT-05. */
export const failUpdateBodySchema = z
  .object({
    update_id: z.number().int(),
    lease_token: z.string().uuid(),
    lease_generation: z.number().int(),
    failure_mode: z.enum(["dead_letter", "retry"]),
    error_message: z.string(),
  })
  .strict();

export type FailUpdateBody = z.infer<typeof failUpdateBodySchema>;
