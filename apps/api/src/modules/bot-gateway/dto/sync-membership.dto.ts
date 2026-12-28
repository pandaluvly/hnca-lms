import { z } from "zod";

/** Body của `POST /v1/bot/memberships/sync` — SPEC-api §13.2 API-BOT-08. */
export const syncMembershipBodySchema = z
  .object({
    telegram_chat_id: z.number().int(),
    telegram_user_id: z.number().int(),
    new_status: z.enum(["member", "left", "kicked", "restricted"]),
    raw_telegram_status: z.string(),
  })
  .strict();

export type SyncMembershipBody = z.infer<typeof syncMembershipBodySchema>;
