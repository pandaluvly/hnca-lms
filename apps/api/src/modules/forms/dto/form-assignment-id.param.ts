import { z } from "zod";
import { positiveIdString } from "../../../common/utils/pg-bigint-id";

/** Path param `:id` của `POST /v1/forms/:id/responses` — `:id` = `form_assignments.id`, xem docstring `form.types.ts`. */
export const formAssignmentIdParamSchema = z
  .object({
    id: positiveIdString("id must be a positive integer"),
  })
  .strict();

export type FormAssignmentIdParam = z.infer<typeof formAssignmentIdParamSchema>;
