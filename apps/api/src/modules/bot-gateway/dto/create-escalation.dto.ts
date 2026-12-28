import { z } from "zod";

/** Body của `POST /v1/bot/escalations` — SPEC-api §13.2 API-BOT-12 literal. */
export const createEscalationBodySchema = z
  .object({
    cohort_id: z.number().int(),
    question: z.string().min(5),
    reason: z.enum(["cau_kho", "nhay_cam", "khieu_nai", "ngoai_pham_vi"]),
    context_summary: z.string().optional(),
  })
  .strict();

export type CreateEscalationBody = z.infer<typeof createEscalationBodySchema>;
