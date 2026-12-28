import { z } from "zod";

/** Body của `POST /v1/bot/rag/query` — SPEC-api §13.2 API-BOT-24 literal. */
export const queryRagKnowledgeBodySchema = z
  .object({
    cohort_id: z.number().int(),
    query_text: z.string().min(2),
  })
  .strict();

export type QueryRagKnowledgeBody = z.infer<typeof queryRagKnowledgeBodySchema>;
