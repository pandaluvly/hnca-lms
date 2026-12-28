import { z } from "zod";
import { positiveIdString } from "../../../common/utils/pg-bigint-id";

/**
 * Path param `:id` cho cả `/publish` và `/clone` — BigInt encode dạng string
 * thập phân. `.strict()` theo tinh thần `READ-IMPL-01` (§19.6b) dù đây là
 * Command route, không phải Read-model — không có lý do khác cho phép field lạ.
 */
export const curriculumVersionIdParamSchema = z
  .object({
    id: positiveIdString("id must be a positive integer"),
  })
  .strict();

export type CurriculumVersionIdParam = z.infer<
  typeof curriculumVersionIdParamSchema
>;
