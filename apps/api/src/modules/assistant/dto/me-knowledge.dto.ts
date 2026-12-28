import { z } from "zod";
import { positiveIdString } from "../../../common/utils/pg-bigint-id";

/** `.ai/DR-mcp-kho-kien-thuc.md` D3: `q` 1–1.000 ký tự sau trim; `lop` (mã/tên/id lớp) chỉ có nghĩa với nhân sự. */
export const knowledgeSearchQuerySchema = z
  .object({
    q: z.string().trim().min(1).max(1000),
    lop: z.string().trim().min(1).max(100).optional(),
  })
  .strict();

export type KnowledgeSearchQuery = z.infer<typeof knowledgeSearchQuerySchema>;

/** D4: tên tài liệu khớp với `lop_hoc.knowledge_documents.title` (CHECK 1–200 ký tự). */
export const knowledgeDocumentTitleSchema = z.string().trim().min(1).max(200);

export const knowledgeDocumentTitleQuerySchema = z.object({ title: knowledgeDocumentTitleSchema }).strict();

export const knowledgeDocumentIdParamSchema = positiveIdString();
