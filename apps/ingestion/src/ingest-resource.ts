import { randomUUID } from "node:crypto";
import type { LessonResourceRow } from "./db.js";
import type { R2Downloader } from "./r2-downloader.js";
import type { TemplateNormalizer } from "./template-normalizer.js";
import { extractPdfPages } from "./pdf-extractor.js";
import { chunkPdfPages } from "./text-chunker.js";
import { contentHashHex, hashMultisetEqual } from "./content-hash.js";
import type { GeminiDocumentEmbeddingClient } from "./gemini-embedding.client.js";
import { QdrantWriter, type NewChunkRow } from "./qdrant-writer.js";
import type { IngestLessonContext } from "./ingestion.types.js";

/**
 * `release_policy_snapshot` (§3 SPEC-rag) KHÔNG có 1 giá trị duy nhất ý
 * nghĩa ở cấp lesson_resource — release policy là thuộc tính của
 * `cohort_sessions` (per-cohort, 1 lesson có thể gắn nhiều cohort với policy
 * khác nhau), còn ingestion chạy theo `curriculum_version` (không có cohort
 * context). Field này CHỈ để debug (§3: "KHÔNG dùng để authorize") nên giữ
 * placeholder tĩnh thay vì query thêm join phức tạp cho 1 field không ảnh
 * hưởng tính đúng đắn.
 */
const RELEASE_POLICY_SNAPSHOT_PLACEHOLDER = "not_tracked_per_resource (see cohort_sessions)";

export interface IngestResourceDeps {
  r2: R2Downloader;
  normalizer: TemplateNormalizer;
  embeddingClient: GeminiDocumentEmbeddingClient;
  qdrant: QdrantWriter;
}

export interface IngestResourceResult {
  status: "unchanged" | "reingested" | "empty";
  chunkCount: number;
  reusedEmbeddingCount: number;
  newEmbeddingCount: number;
}

/**
 * Ingest 1 `lesson_resources` row (`slide_pdf`/`template_file`) — idempotent
 * theo `content_hash` (`docs/spec/07. SPEC-rag.md` §4, `RAG-IMPL-03`/`RAG-IMPL-04`).
 */
export async function ingestLessonResource(
  resource: LessonResourceRow,
  lessonCtx: IngestLessonContext,
  deps: IngestResourceDeps,
): Promise<IngestResourceResult> {
  const rawBuffer = await deps.r2.downloadBuffer(resource.storageKey);
  const pdfBuffer = await deps.normalizer.normalizeToPdf(rawBuffer, resource.storageKey);
  const pages = await extractPdfPages(pdfBuffer);
  const chunks = chunkPdfPages(pages);

  if (chunks.length === 0) {
    // File tồn tại nhưng không trích được text (vd slide toàn hình ảnh,
    // không có text layer) — KHÔNG throw, chỉ báo `empty` để caller log
    // warning và tiếp tục resource khác (không chặn batch).
    await deps.qdrant.deleteChunksForResource(resource.id);
    return { status: "empty", chunkCount: 0, reusedEmbeddingCount: 0, newEmbeddingCount: 0 };
  }

  const newHashes = chunks.map((c) => contentHashHex(c.content));
  const existing = await deps.qdrant.findExistingChunksForResource(resource.id);

  // MULTISET equality (không phải Set) — [A,B,B] vs [A,A,B] KHÔNG được coi
  // là "unchanged" dù cùng size và cùng tập hash duy nhất. Xem docstring
  // `hashMultisetEqual` (bug bắt bởi panda-review, B18 vòng 1).
  const unchanged = hashMultisetEqual(
    newHashes,
    existing.map((e) => e.contentHash),
  );
  if (unchanged) {
    return { status: "unchanged", chunkCount: chunks.length, reusedEmbeddingCount: chunks.length, newEmbeddingCount: 0 };
  }

  const existingByHash = new Map(existing.map((e) => [e.contentHash, e]));
  let reusedCount = 0;
  let newCount = 0;
  const rows: NewChunkRow[] = [];
  const ingestedAt = new Date().toISOString();

  for (let i = 0; i < chunks.length; i += 1) {
    const chunk = chunks[i];
    const hash = newHashes[i];
    const cached = existingByHash.get(hash);
    let vector: number[];
    if (cached) {
      vector = cached.vector;
      reusedCount += 1;
    } else {
      vector = await deps.embeddingClient.embedDocument(chunk.content);
      newCount += 1;
    }
    rows.push({
      chunkId: randomUUID(),
      vector,
      curriculumVersionId: lessonCtx.curriculumVersionId,
      lessonId: lessonCtx.lessonId,
      lessonTitle: lessonCtx.lessonTitle,
      sessionNumber: lessonCtx.sessionNumber,
      resourceId: resource.id,
      resourceType: resource.resourceType,
      sectionTitle: chunk.sectionTitle,
      contentChunk: chunk.content,
      pageNumber: chunk.pageNumber,
      videoTimestampSeconds: null,
      releasePolicySnapshot: RELEASE_POLICY_SNAPSHOT_PLACEHOLDER,
      ingestedAt,
      contentHash: hash,
    });
  }

  // Xoá chunk cũ TRƯỚC khi insert lại (§4: "xoá chunk cũ trước khi ingest
  // lại") — số lượng chunk mới có thể khác số cũ (nội dung dài/ngắn thay
  // đổi), merge-by-key không phù hợp, delete-rồi-insert đơn giản và đúng.
  await deps.qdrant.deleteChunksForResource(resource.id);
  await deps.qdrant.insertChunks(rows);

  return {
    status: "reingested",
    chunkCount: rows.length,
    reusedEmbeddingCount: reusedCount,
    newEmbeddingCount: newCount,
  };
}
