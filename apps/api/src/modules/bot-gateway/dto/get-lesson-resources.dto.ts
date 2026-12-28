import { z } from "zod";

export const getLessonResourcesQuerySchema = z
  .object({
    cohort_id: z.coerce.number().int().optional(),
    session_order: z.coerce.number().int().min(1),
  })
  .strict();

export type GetLessonResourcesQuery = z.infer<
  typeof getLessonResourcesQuerySchema
>;
