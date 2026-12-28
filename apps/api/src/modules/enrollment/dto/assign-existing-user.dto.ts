import { z } from "zod";
import { positiveIdString } from "../../../common/utils/pg-bigint-id";

/**
 * Body của `POST /v1/cohorts/:cohortId/enrollments/existing-user`: chỉ nhận `user_id`.
 * `.strict()` biến `email`/`ho_ten`/`sdt` thành `400 VALIDATION_FAILED` — lệnh này không sửa hồ sơ khách.
 */
export const assignExistingUserBodySchema = z
  .object({
    user_id: positiveIdString("user_id must be a positive integer"),
  })
  .strict();

export type AssignExistingUserBody = z.infer<typeof assignExistingUserBodySchema>;

export const assignExistingUserParamSchema = z
  .object({
    cohortId: positiveIdString("cohortId must be a positive integer"),
  })
  .strict();

export type AssignExistingUserParam = z.infer<typeof assignExistingUserParamSchema>;
