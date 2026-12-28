import { z } from "zod";

export const botCohortIdParamSchema = z
  .object({ cohort_id: z.coerce.number().int().positive() })
  .strict();

export type BotCohortIdParam = z.infer<typeof botCohortIdParamSchema>;
