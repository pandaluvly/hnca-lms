import { z } from "zod";
import { positiveIdString } from "../../common/utils/pg-bigint-id";

const answerSchema = z.object({
  questionId: positiveIdString("questionId must be a positive integer"),
  value: z.unknown().optional(),
  otherText: z.string().trim().min(1).max(5000).optional(),
}).strict();

export const cohortIdParamSchema = z.object({ cohortId: positiveIdString("cohortId must be a positive integer") }).strict();
export const lienHeIdParamSchema = z.object({ cohortId: positiveIdString("cohortId must be a positive integer"), id: positiveIdString("id must be a positive integer") }).strict();

export const submitKhaoSatSchema = z.object({
  nameChoice: z.enum(["Kèm họ tên", "Không kèm tên"]),
  answers: z.array(answerSchema).min(1),
  tuVan: z.string().nullable().optional(),
  trichDan: z.string().nullable().optional(),
}).strict();

export type SubmitKhaoSatBody = z.infer<typeof submitKhaoSatSchema>;
