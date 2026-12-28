import { z } from "zod";

/** Body của `POST /v1/bot/updates/renew-lease` — SPEC-api §13.2 API-BOT-03. */
export const renewUpdateLeaseBodySchema = z
  .object({
    update_id: z.number().int(),
    lease_token: z.string().uuid(),
    lease_generation: z.number().int(),
    extend_ttl_ms: z.number().int().min(1000).max(60000).default(30000),
  })
  .strict();

export type RenewUpdateLeaseBody = z.infer<typeof renewUpdateLeaseBodySchema>;
