import { randomUUID } from "node:crypto";
import type { KnowledgeDocumentRow } from "./db.js";
import type { R2Downloader } from "./r2-downloader.js";
import type { TemplateNormalizer } from "./template-normalizer.js";
import { extractPdfPages } from "./pdf-extractor.js";
import { chunkPdfPages, type PageText } from "./text-chunker.js";
import { chunkMarkdown } from "./markdown-chunker.js";
import { contentHashHex } from "./content-hash.js";
import type { GeminiDocumentEmbeddingClient } from "./gemini-embedding.client.js";
import type { NewKnowledgeDocumentChunkRow, QdrantWriter } from "./qdrant-writer.js";

/**
 * Định dạng nhận (`.ai/DC-be-thong-tai-lieu-khoa-lop.md` H6): PDF, DOCX (chuẩn
 * hoá sang PDF qua LibreOffice), TXT/MD (đọc thẳng chữ, không có trang; MD cắt theo mục ở `markdown-chunker.ts`).
 * Giá trị là đuôi tệp `TemplateNormalizer` dùng để chọn bộ lọc của soffice.
 */
const PDF_LIKE_MIME_EXTENSIONS: Readonly<Record<string, string>> = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
};
const TEXT_MIME_TYPES: ReadonlySet<string> = new Set(["text/plain", "text/markdown"]);

export interface IngestKnowledgeDocumentDeps {
  r2: Pick<R2Downloader, "downloadBuffer">;
  normalizer: Pick<TemplateNormalizer, "normalizeToPdf">;
  embeddingClient: Pick<GeminiDocumentEmbeddingClient, "embedDocument">;
  qdrant: Pick<
    QdrantWriter,
    "findExistingChunksForKnowledgeDocument" | "deleteChunksForKnowledgeDocument" | "insertKnowledgeDocumentChunks"
  >;
}

export interface IngestKnowledgeDocumentResult {
  /** `empty`: tệp không trích được chữ nào — caller ghi `failed`. */
  status: "ingested" | "empty";
  chunkCount: number;
  reusedEmbeddingCount: number;
  newEmbeddingCount: number;
}

async function extractPages(
  document: KnowledgeDocumentRow,
  deps: IngestKnowledgeDocumentDeps,
): Promise<{ pages: PageText[]; hasPages: boolean }> {
  // Bài nguồn repo và bài viết của mục Tài liệu mang toàn văn ở `noi_dung`: không có tệp trên R2 để tải.
  if (document.nguon === "repo" || document.nguon === "bai_viet") {
    if (document.noiDung === null) {
      throw new Error(`knowledge_document id=${document.id}: dòng nguồn ${document.nguon} thiếu noi_dung`);
    }
    return { pages: [{ pageNumber: 1, text: document.noiDung }], hasPages: false };
  }
  if (document.storageKey === null) {
    throw new Error(`knowledge_document id=${document.id}: dòng upload thiếu storage_key`);
  }
  const raw = await deps.r2.downloadBuffer(document.storageKey);
  if (TEXT_MIME_TYPES.has(document.mimeType)) {
    return { pages: [{ pageNumber: 1, text: raw.toString("utf8") }], hasPages: false };
  }
  const extension = PDF_LIKE_MIME_EXTENSIONS[document.mimeType];
  if (!extension) {
    throw new Error(`knowledge_document id=${document.id}: mime_type không được nhận`);
  }
  const pdf = await deps.normalizer.normalizeToPdf(raw, `document.${extension}`);
  return { pages: await extractPdfPages(pdf), hasPages: true };
}

/**
 * Nạp 1 tài liệu khoá/lớp vào Qdrant: lấy chữ (tải R2 với bài tải lên, đọc `noi_dung` với bài nguồn repo và bài viết), chunk như slide, embed (dùng lại
 * vector của chunk cùng `content_hash` đã có), xoá chunk cũ của tài liệu rồi
 * ghi chunk mới với payload phạm vi (`scope`, `course_id`, `cohort_id`).
 */
export async function ingestKnowledgeDocument(
  document: KnowledgeDocumentRow,
  deps: IngestKnowledgeDocumentDeps,
): Promise<IngestKnowledgeDocumentResult> {
  const { pages, hasPages } = await extractPages(document, deps);
  // Markdown cắt theo mục (tên mục vào `section_title`); PDF/DOCX/TXT giữ cách cắt theo trang.
  const chunks =
    document.mimeType === "text/markdown"
      ? chunkMarkdown(pages.map((p) => p.text).join("\n\n"), document.title).map((c) => ({
          pageNumber: null,
          sectionTitle: c.sectionTitle,
          content: c.content,
        }))
      : chunkPdfPages(pages).map((c) => ({
          pageNumber: hasPages ? c.pageNumber : null,
          sectionTitle: hasPages ? c.sectionTitle : document.title,
          content: c.content,
        }));

  if (chunks.length === 0) {
    await deps.qdrant.deleteChunksForKnowledgeDocument(document.id);
    return { status: "empty", chunkCount: 0, reusedEmbeddingCount: 0, newEmbeddingCount: 0 };
  }

  const existing = await deps.qdrant.findExistingChunksForKnowledgeDocument(document.id);
  const existingByHash = new Map(existing.map((e) => [e.contentHash, e]));
  const ingestedAt = new Date().toISOString();
  const rows: NewKnowledgeDocumentChunkRow[] = [];
  let reused = 0;
  let fresh = 0;

  for (const chunk of chunks) {
    const hash = contentHashHex(chunk.content);
    const cached = existingByHash.get(hash);
    let vector: number[];
    if (cached) {
      vector = cached.vector;
      reused += 1;
    } else {
      vector = await deps.embeddingClient.embedDocument(chunk.content);
      fresh += 1;
    }
    rows.push({
      chunkId: randomUUID(),
      vector,
      knowledgeDocumentId: document.id,
      scope: document.scope,
      courseId: document.scope === "course" ? document.courseId : null,
      cohortId: document.scope === "cohort" ? document.cohortId : null,
      title: document.title,
      sectionTitle: chunk.sectionTitle,
      contentChunk: chunk.content,
      page: chunk.pageNumber,
      ingestedAt,
      contentHash: hash,
    });
  }

  await deps.qdrant.deleteChunksForKnowledgeDocument(document.id);
  await deps.qdrant.insertKnowledgeDocumentChunks(rows);

  return { status: "ingested", chunkCount: rows.length, reusedEmbeddingCount: reused, newEmbeddingCount: fresh };
}
