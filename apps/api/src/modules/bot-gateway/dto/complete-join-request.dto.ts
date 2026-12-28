import { z } from "zod";

/** Body của `POST /v1/bot/join-requests/complete` — SPEC-api §13.2 API-BOT-07. */
export const completeJoinRequestBodySchema = z
  .object({
    join_request_id: z.number().int(),
    decision_nonce: z.string().uuid(),
    action_executed: z.enum(["approve", "decline"]),
    execution_status: z.enum(["executed_success", "executed_failed"]),
    telegram_error: z.string().nullable().optional(),
  })
  .strict();

export type CompleteJoinRequestBody = z.infer<
  typeof completeJoinRequestBodySchema
>;
