import { z } from "zod";

export const staffCohortSubmissionsQuerySchema = z
  .object({
    status: z.enum(["submitted", "needs_revision", "passed"]).optional(),
    limit: z.coerce.number().int().positive().optional(),
    cursor: z.string().min(1).optional(),
  })
  .strict();

export type StaffCohortSubmissionsQuery = z.infer<
  typeof staffCohortSubmissionsQuerySchema
>;
