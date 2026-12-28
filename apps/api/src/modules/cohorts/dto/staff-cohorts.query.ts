import { z } from "zod";
import { COHORT_STATUSES } from "../cohorts.types";

export const staffCohortsQuerySchema = z
  .object({
    status: z.enum(COHORT_STATUSES).optional(),
    limit: z.coerce.number().int().positive().optional(),
    cursor: z.string().min(1).optional(),
  })
  .strict();

export type StaffCohortsQuery = z.infer<typeof staffCohortsQuerySchema>;
