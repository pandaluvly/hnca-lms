import { randomUUID } from "node:crypto";
import type { LessonRow } from "./db.js";
import type { VideoTranscriber } from "./video-transcriber.js";
import { chunkVideoSegments } from "./video-chunker.js";
import { contentHashHex, hashMultisetEqual } from "./content-hash.js";
import type { GeminiDocumentEmbeddingClient } from "./gemini-embedding.client.js";
import { QdrantWriter, type NewChunkRow } from "./qdrant-writer.js";
import type { IngestLessonContext } from "./ingestion.types.js";

const RELEASE_POLICY_SNAPSHOT_PLACEHOLDER = "not_tracked_per_resource (see cohort_sessions)";

export interface IngestVideoDeps {
  transcriber: VideoTranscriber;
  embeddingClient: GeminiDocumentEmbeddingClient;
  qdrant: QdrantWriter;
}

export interface IngestVideoResult {
  status: "unchanged" | "reingested" | "skipped" | "no_video";
  chunkCount: number;
  reusedEmbeddingCount: number;
  newEmbeddingCount: number;
  skipReason?: string;
}

/** `formatMmSs` — khớp cách format phía `apps/api/citation-generator.util.ts` để `section_title` nhất quán với citation cuối cùng học viên nhìn thấy. */
function formatMmSs(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = Math.floor(totalSeconds % 60);
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

/**
 * Ingest video transcript của 1 lesson (`docs/spec/07. SPEC-rag.md` §4 mục 2) —
 * cùng nguyên tắc idempotent theo `content_hash` như `ingest-resource.ts`.
 * Bỏ qua (không throw crash batch) nếu lesson không có `video_id`, hoặc
 * `video_provider` chưa được hỗ trợ (`cloudflare_stream` — xem
 * `VideoTranscriber`).
 */
export async function ingestLessonVideo(
  lesson: LessonRow,
  lessonCtx: IngestLessonContext,
  deps: IngestVideoDeps,
): Promise<IngestVideoResult> {
  if (!lesson.videoId) {
    return { status: "no_video", chunkCount: 0, reusedEmbeddingCount: 0, newEmbeddingCount: 0 };
  }

  let segments;
  try {
    segments = await deps.transcriber.transcribe(lesson.videoProvider, lesson.videoId);
  } catch (err) {
    return {
      status: "skipped",
      chunkCount: 0,
      reusedEmbeddingCount: 0,
      newEmbeddingCount: 0,
      skipReason: err instanceof Error ? err.message : String(err),
    };
  }

  const videoChunks = chunkVideoSegments(segments);
  if (videoChunks.length === 0) {
    // Transcript về rỗng (vd toàn silence/segment text trắng) — nếu trước
    // đó lesson này ĐÃ có chunk trong LanceDB thì đây là thay đổi thật
    // (nội dung bị xoá sạch), KHÔNG phải "unchanged". Chỉ báo `unchanged`
    // khi trước đó cũng đã rỗng (không có gì để xoá) — bug cũ luôn báo
    // `unchanged` dù vừa xoá dữ liệu, bị `panda-review` bắt ở B18 vòng 1.
    const hadExisting = (await deps.qdrant.findExistingVideoChunksForLesson(lesson.id)).length > 0;
    await deps.qdrant.deleteVideoChunksForLesson(lesson.id);
    return {
      status: hadExisting ? "reingested" : "unchanged",
      chunkCount: 0,
      reusedEmbeddingCount: 0,
      newEmbeddingCount: 0,
    };
  }

  const newHashes = videoChunks.map((c) => contentHashHex(c.content));
  const existing = await deps.qdrant.findExistingVideoChunksForLesson(lesson.id);

  // MULTISET equality — xem docstring `hashMultisetEqual` / ingest-resource.ts.
  const unchanged = hashMultisetEqual(
    newHashes,
    existing.map((e) => e.contentHash),
  );
  if (unchanged) {
    return {
      status: "unchanged",
      chunkCount: videoChunks.length,
      reusedEmbeddingCount: videoChunks.length,
      newEmbeddingCount: 0,
    };
  }

  const existingByHash = new Map(existing.map((e) => [e.contentHash, e]));
  let reusedCount = 0;
  let newCount = 0;
  const rows: NewChunkRow[] = [];
  const ingestedAt = new Date().toISOString();

  for (let i = 0; i < videoChunks.length; i += 1) {
    const chunk = videoChunks[i];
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
      resourceId: null,
      resourceType: "video_transcript",
      sectionTitle: `Phút ${formatMmSs(chunk.startSeconds)}`,
      contentChunk: chunk.content,
      pageNumber: null,
      videoTimestampSeconds: chunk.startSeconds,
      releasePolicySnapshot: RELEASE_POLICY_SNAPSHOT_PLACEHOLDER,
      ingestedAt,
      contentHash: hash,
    });
  }

  await deps.qdrant.deleteVideoChunksForLesson(lesson.id);
  await deps.qdrant.insertChunks(rows);

  return {
    status: "reingested",
    chunkCount: rows.length,
    reusedEmbeddingCount: reusedCount,
    newEmbeddingCount: newCount,
  };
}
