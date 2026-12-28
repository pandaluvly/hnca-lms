import { z } from "zod";

export const getStudentProgressQuerySchema = z
  .object({ cohort_id: z.coerce.number().int().optional() })
  .strict();

export type GetStudentProgressQuery = z.infer<
  typeof getStudentProgressQuerySchema
>;
