import { z } from "zod";

/** Body của `POST /v1/bot/assignments/presigned-upload` — SPEC-api §13.2 API-BOT-09 literal. */
export const requestPresignedUploadBodySchema = z
  .object({
    assignment_id: z.number().int(),
    cohort_id: z.number().int(),
    file_name: z.string(),
    file_size_bytes: z.number().int().max(26214400),
    mime_type: z.string(),
  })
  .strict();

export type RequestPresignedUploadBody = z.infer<
  typeof requestPresignedUploadBodySchema
>;
