import { z } from "zod";
import { positiveIdString } from "../../../common/utils/pg-bigint-id";

/** Path param `:id` chung cho `/v1/bot/escalations/:id/reopen|resolve|messages`. */
export const escalationIdParamSchema = z
  .object({
    id: positiveIdString("id must be a positive integer"),
  })
  .strict();

export type EscalationIdParam = z.infer<typeof escalationIdParamSchema>;
