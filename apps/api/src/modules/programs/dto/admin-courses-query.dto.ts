import { z } from "zod";

export const adminCoursesQuerySchema = z
  .object({
    limit: z.coerce.number().int().positive().optional(),
    cursor: z.string().optional(),
  })
  .strict();

export type AdminCoursesQuery = z.infer<typeof adminCoursesQuerySchema>;
