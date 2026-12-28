import { z } from "zod";
import { positiveBigintId, positiveIdString } from "../../../common/utils/pg-bigint-id";
import { SESSION_STAFF_ROLES } from "../cohorts.types";

export const sessionStaffRoleParamSchema = z.object({
  id: positiveIdString("id must be a positive integer"),
  role: z.enum(SESSION_STAFF_ROLES),
});
export type SessionStaffRoleParam = z.infer<typeof sessionStaffRoleParamSchema>;

export const setSessionStaffBodySchema = z.object({
  user_id: positiveBigintId({ allowJsonNumber: true }).nullable(),
}).strict();
export type SetSessionStaffBody = z.infer<typeof setSessionStaffBodySchema>;
