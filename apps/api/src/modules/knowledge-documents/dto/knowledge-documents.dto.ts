import { z } from "zod";
import { positiveBigintId } from "../../../common/utils/pg-bigint-id";
import { MAX_KNOWLEDGE_DOCUMENT_BYTES } from "../knowledge-documents.types";

export const knowledgeFormatSchema = z.enum(["pdf", "docx", "txt", "md"]);

export const createKnowledgeUploadBodySchema = z
  .object({
    file_name: z.string().trim().min(1).max(255),
    size_bytes: z.number().int().positive(),
  })
  .strict();
export type CreateKnowledgeUploadBody = z.infer<typeof createKnowledgeUploadBodySchema>;

export const confirmKnowledgeUploadBodySchema = z
  .object({
    upload_id: z.string().uuid(),
    format: knowledgeFormatSchema,
    title: z.string().trim().min(1).max(200),
  })
  .strict();
export type ConfirmKnowledgeUploadBody = z.infer<typeof confirmKnowledgeUploadBodySchema>;

export const courseKnowledgeParamsSchema = z
  .object({ courseId: positiveBigintId() })
  .strict();
export type CourseKnowledgeParams = z.infer<typeof courseKnowledgeParamsSchema>;

export const courseKnowledgeDocParamsSchema = z
  .object({ courseId: positiveBigintId(), docId: positiveBigintId() })
  .strict();
export type CourseKnowledgeDocParams = z.infer<typeof courseKnowledgeDocParamsSchema>;

export const cohortKnowledgeParamsSchema = z
  .object({ id: positiveBigintId() })
  .strict();
export type CohortKnowledgeParams = z.infer<typeof cohortKnowledgeParamsSchema>;

export const cohortKnowledgeDocParamsSchema = z
  .object({ id: positiveBigintId(), docId: positiveBigintId() })
  .strict();
export type CohortKnowledgeDocParams = z.infer<typeof cohortKnowledgeDocParamsSchema>;

export const globalKnowledgeDocParamsSchema = z
  .object({ docId: positiveBigintId() })
  .strict();
export type GlobalKnowledgeDocParams = z.infer<typeof globalKnowledgeDocParamsSchema>;

export { MAX_KNOWLEDGE_DOCUMENT_BYTES };
