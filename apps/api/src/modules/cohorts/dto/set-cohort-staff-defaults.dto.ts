import { z } from "zod";
import { positiveBigintId } from "../../../common/utils/pg-bigint-id";

const nullableId = positiveBigintId({ allowJsonNumber: true }).nullable();

export const setCohortStaffDefaultsBodySchema = z.object({
  lead_id: nullableId,
  assistant_id: nullableId,
  technician_id: nullableId,
}).strict();

export type SetCohortStaffDefaultsBody = z.infer<typeof setCohortStaffDefaultsBodySchema>;
