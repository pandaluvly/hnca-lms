import { z } from "zod";
import { PG_BIGINT_MAX, PG_BIGINT_MIN } from "../../../common/utils/pg-bigint-id";

/** Body của `POST /v1/bot/escalations/:id/assign` — SPEC-api §13.2 API-BOT-25 literal. */
export const assignEscalationBodySchema = z
  .object({
    assignee_user_id: z.coerce.bigint().min(PG_BIGINT_MIN).max(PG_BIGINT_MAX),
  })
  .strict();

export type AssignEscalationBody = z.infer<typeof assignEscalationBodySchema>;
