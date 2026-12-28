import { z } from "zod";

export const getUpcomingSessionsQuerySchema = z
  .object({
    cohort_id: z.coerce.number().int().optional(),
    limit: z.coerce.number().int().min(1).max(5).default(2),
  })
  .strict();

export type GetUpcomingSessionsQuery = z.infer<
  typeof getUpcomingSessionsQuerySchema
>;
