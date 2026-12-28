import { z } from "zod";

export const LEARNERS_WITHOUT_CLASS_DEFAULT_LIMIT = 50;

/** Query của `GET /v1/admin/learners-without-class`: `limit` 1..100 (mặc định 50), `cursor` mờ. */
export const learnersWithoutClassQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).optional(),
    cursor: z.string().min(1).optional(),
  })
  .strict();

export type LearnersWithoutClassQuery = z.infer<typeof learnersWithoutClassQuerySchema>;
