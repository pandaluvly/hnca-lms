import { z } from "zod";
import { positiveIdString } from "../../../common/utils/pg-bigint-id";

export const removeCohortStaffParamSchema = z.object({
  id: positiveIdString("id must be a positive integer"),
  trainerId: positiveIdString("trainerId must be a positive integer"),
}).strict();

export type RemoveCohortStaffParams = z.infer<typeof removeCohortStaffParamSchema>;
