import { z } from "zod";
import { positiveIdString } from "../../../common/utils/pg-bigint-id";

const positiveId = positiveIdString();

export const grantCohortCurriculumAccessBodySchema = z
  .object({ curriculumVersionId: positiveId })
  .strict();

export type GrantCohortCurriculumAccessBody = z.infer<
  typeof grantCohortCurriculumAccessBodySchema
>;

export const cohortCurriculumAccessParamSchema = z
  .object({
    id: positiveId,
    curriculumVersionId: positiveId,
  })
  .strict();

export type CohortCurriculumAccessParam = z.infer<
  typeof cohortCurriculumAccessParamSchema
>;
