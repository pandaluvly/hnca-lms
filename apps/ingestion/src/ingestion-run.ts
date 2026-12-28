import type { IngestionEnvConfig } from "./env.js";
import { IngestionDb } from "./db.js";
import { R2Downloader } from "./r2-downloader.js";
import { R2ImageStore } from "./r2-image-store.js";
import { TemplateNormalizer, ensureScratchDir } from "./template-normalizer.js";
import { GeminiDocumentEmbeddingClient } from "./gemini-embedding.client.js";
import { VideoTranscriber } from "./video-transcriber.js";
import { QdrantWriter } from "./qdrant-writer.js";
import { ingestLessonResource } from "./ingest-resource.js";
import { ingestLessonVideo } from "./ingest-video.js";
import { runKnowledgePhase } from "./knowledge-phase.js";

export interface IngestionRunResult {
  /** Số lỗi từng phần (resource/video/tài liệu) trong lượt. 0 = lượt sạch. */
  errorCount: number;
}

/**
 * Một lượt nạp đầy đủ (`docs/spec/07. SPEC-rag.md` §2, §10): quét TOÀN BỘ
 * `curriculum_versions.status = 'published'` → `lessons` → `lesson_resources`
 * (slide/template) + video transcript mỗi lesson, ingest idempotent theo
 * `content_hash`; đồng bộ bài nguồn repo (`KHO_REPO_DIR`, nếu có đặt) vào
 * `lop_hoc.knowledge_documents` rồi nạp tài liệu chưa nạp (pha
 * `runKnowledgePhase`); rồi dọn orphan chunk (nguồn đã bị xoá khỏi Postgres hoặc xoá mềm).
 *
 * Lỗi của từng resource/video/tài liệu được gom vào `errorCount`, không ném.
 * Lỗi cấp lượt (Postgres/Qdrant không tới được) thì ném ra cho người gọi.
 * Hai người gọi: `run-ingestion.ts` (CLI chạy một lần) và `run-loop.ts`
 * (tiến trình Coolify chạy lặp theo `INGESTION_INTERVAL_SECONDS`).
 */
export async function runIngestionOnce(env: IngestionEnvConfig): Promise<IngestionRunResult> {
  await ensureScratchDir(env.INGESTION_SCRATCH_DIR);

  const db = new IngestionDb(env);
  const r2 = new R2Downloader(env);
  const normalizer = new TemplateNormalizer(env);
  const embeddingClient = new GeminiDocumentEmbeddingClient(env);
  const transcriber = new VideoTranscriber(env);
  const qdrant = new QdrantWriter(env.QDRANT_URL, env.QDRANT_API_KEY);

  const summary = {
    lessonsScanned: 0,
    resourcesUnchanged: 0,
    resourcesReingested: 0,
    resourcesEmpty: 0,
    videosUnchanged: 0,
    videosReingested: 0,
    videosSkipped: 0,
    videosNoVideo: 0,
    knowledgeDocumentsIngested: 0,
    knowledgeDocumentsFailed: 0,
    repoAdded: 0,
    repoReplaced: 0,
    repoRemoved: 0,
    repoRetired: 0,
    repoSyncSkipped: 0,
    baiVietCreated: 0,
    baiVietUpdated: 0,
    baiVietRemoved: 0,
    baiVietImagesUploaded: 0,
    baiVietImagesPresent: 0,
    embeddingCallsSaved: 0,
    embeddingCallsMade: 0,
    errors: [] as string[],
  };

  try {
    const addedIndexes = await qdrant.ensurePayloadIndexes();
    if (addedIndexes.length > 0) {
      console.log(`[ingestion] payload index added: ${addedIndexes.join(", ")}`);
    }

    const versions = await db.findPublishedCurriculumVersions();
    console.log(`[ingestion] ${versions.length} published curriculum version(s) found.`);

    for (const version of versions) {
      const lessons = await db.findLessonsForVersion(version.id);
      for (const lesson of lessons) {
        summary.lessonsScanned += 1;
        const lessonCtx = {
          curriculumVersionId: version.id,
          lessonId: lesson.id,
          lessonTitle: lesson.title,
          sessionNumber: lesson.orderIndex,
        };

        const resources = await db.findIngestibleResourcesForLesson(lesson.id);
        for (const resource of resources) {
          try {
            const result = await ingestLessonResource(resource, lessonCtx, {
              r2,
              normalizer,
              embeddingClient,
              qdrant,
            });
            if (result.status === "unchanged") summary.resourcesUnchanged += 1;
            else if (result.status === "reingested") summary.resourcesReingested += 1;
            else summary.resourcesEmpty += 1;
            summary.embeddingCallsSaved += result.reusedEmbeddingCount;
            summary.embeddingCallsMade += result.newEmbeddingCount;
            console.log(
              `[ingestion] resource id=${resource.id} lesson="${lesson.title}" status=${result.status} chunks=${result.chunkCount}`,
            );
          } catch (err) {
            const msg = `resource id=${resource.id} lesson="${lesson.title}": ${err instanceof Error ? err.message : String(err)}`;
            summary.errors.push(msg);
            console.error(`[ingestion] ERROR ${msg}`);
          }
        }

        try {
          const videoResult = await ingestLessonVideo(lesson, lessonCtx, {
            transcriber,
            embeddingClient,
            qdrant,
          });
          if (videoResult.status === "unchanged") summary.videosUnchanged += 1;
          else if (videoResult.status === "reingested") summary.videosReingested += 1;
          else if (videoResult.status === "skipped") summary.videosSkipped += 1;
          else summary.videosNoVideo += 1;
          summary.embeddingCallsSaved += videoResult.reusedEmbeddingCount;
          summary.embeddingCallsMade += videoResult.newEmbeddingCount;
          if (videoResult.status === "skipped") {
            console.warn(`[ingestion] video SKIPPED lesson="${lesson.title}": ${videoResult.skipReason}`);
          } else {
            console.log(
              `[ingestion] video lesson="${lesson.title}" status=${videoResult.status} chunks=${videoResult.chunkCount}`,
            );
          }
        } catch (err) {
          const msg = `video lesson="${lesson.title}": ${err instanceof Error ? err.message : String(err)}`;
          summary.errors.push(msg);
          console.error(`[ingestion] ERROR ${msg}`);
        }
      }
    }

    await runKnowledgePhase(db, { r2, normalizer, embeddingClient, qdrant }, env.KHO_REPO_DIR, summary, {
      images: new R2ImageStore(env),
    });

    // Orphan cleanup — nguồn (resource/lesson) đã bị xoá hẳn khỏi Postgres
    // (RAG-IMPL-04). Chạy SAU khi quét xong toàn bộ để `liveIds` phản ánh
    // đúng trạng thái Postgres tại thời điểm chạy.
    const liveResourceIds = await db.findAllLiveIngestibleResourceIds();
    const liveLessonIds = await db.findAllLiveLessonIds();
    const orphanResourcesDeleted = await qdrant.deleteOrphanResourceChunks(liveResourceIds);
    const orphanVideosDeleted = await qdrant.deleteOrphanVideoChunks(liveLessonIds);
    const liveKnowledgeDocumentIds = await db.findAllLiveKnowledgeDocumentIds();
    const orphanKnowledgeDocumentsDeleted = await qdrant.deleteOrphanKnowledgeDocumentChunks(liveKnowledgeDocumentIds);

    console.log("[ingestion] === SUMMARY ===");
    console.log(JSON.stringify({ ...summary, orphanResourcesDeleted, orphanVideosDeleted, orphanKnowledgeDocumentsDeleted }, null, 2));

    if (summary.errors.length > 0) {
      console.error(`[ingestion] Completed WITH ${summary.errors.length} error(s) — see log above.`);
    }
    return { errorCount: summary.errors.length };
  } finally {
    await db.close();
  }
}
