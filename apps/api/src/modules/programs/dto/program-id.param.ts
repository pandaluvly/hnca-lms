import { z } from "zod";
import { positiveIdString } from "../../../common/utils/pg-bigint-id";

export const programIdParamSchema = z
  .object({
    id: positiveIdString("id must be a positive integer"),
  })
  .strict();

export type ProgramIdParam = z.infer<typeof programIdParamSchema>;
