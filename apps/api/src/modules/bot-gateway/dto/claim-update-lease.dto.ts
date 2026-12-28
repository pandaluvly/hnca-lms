import { z } from "zod";

/** Body của `POST /v1/bot/updates/claim` — SPEC-api §13.2 API-BOT-02, nguyên văn Zod shape. */
export const claimUpdateLeaseBodySchema = z
  .object({
    update_id: z.number().int(),
    update_type: z.string(),
    telegram_user_id: z.number().int(),
    telegram_chat_id: z.number().int(),
    lease_ttl_ms: z.number().int().min(1000).max(60000).default(30000),
  })
  .strict();

export type ClaimUpdateLeaseBody = z.infer<typeof claimUpdateLeaseBodySchema>;
