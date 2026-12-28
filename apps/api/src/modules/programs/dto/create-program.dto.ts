import { z } from "zod";

export const createProgramBodySchema = z
  .object({
    slug: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .regex(
        /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
        "slug must be kebab-case (lowercase alphanumeric segments joined by single hyphens)",
      ),
    title: z.string().trim().min(1).max(200),
    description: z.string().trim().min(1).max(5000).nullish(),
  })
  .strict();

export type CreateProgramBody = z.infer<typeof createProgramBodySchema>;
