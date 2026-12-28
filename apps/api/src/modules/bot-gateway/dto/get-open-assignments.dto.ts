import { z } from "zod";

/**
 * Query params của `GET /v1/bot/assignments/open` — SPEC-api §13.2
 * API-BOT-11 literal `{ cohort_id?: number }`. `z.coerce.number()` — query
 * string luôn là `string` thô trên HTTP, cần coerce (cùng convention Web
 * Read-Model §14b.3 mục 1, dù route này không thuộc nhóm đó).
 */
export const getOpenAssignmentsQuerySchema = z
  .object({
    cohort_id: z.coerce.number().int().optional(),
  })
  .strict();

export type GetOpenAssignmentsQuery = z.infer<
  typeof getOpenAssignmentsQuerySchema
>;
