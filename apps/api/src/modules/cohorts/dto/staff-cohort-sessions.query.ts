import { z } from "zod";
import { positiveBigintId } from "../../../common/utils/pg-bigint-id";

export const staffCohortSessionsQuerySchema = z
  .object({
    limit: z.coerce.number().int().positive().optional(),
    cursor: z.string().min(1).optional(),
  })
  .strict();

export type StaffCohortSessionsQuery = z.infer<
  typeof staffCohortSessionsQuerySchema
>;

export const staffCohortIdParamSchema = z
  .object({
    id: positiveBigintId(),
  })
  .strict();

export type StaffCohortIdParams = z.infer<typeof staffCohortIdParamSchema>;
