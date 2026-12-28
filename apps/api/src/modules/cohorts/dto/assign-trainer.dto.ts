import { z } from "zod";
import { positiveBigintId } from "../../../common/utils/pg-bigint-id";
import { ASSIGNABLE_TRAINER_ROLES } from "../cohorts.types";

/** Body của `POST /v1/cohorts/:id/trainers` (SPEC-web §8 v4.14). */
export const assignTrainerBodySchema = z
  .object({
    trainer_id: positiveBigintId(),
    role: z.enum(ASSIGNABLE_TRAINER_ROLES),
  })
  .strict();

export type AssignTrainerBody = z.infer<typeof assignTrainerBodySchema>;
