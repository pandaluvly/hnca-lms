import type { IngestionDb } from "./db.js";
import { ingestKnowledgeDocument, type IngestKnowledgeDocumentDeps } from "./ingest-knowledge-document.js";
import type { RepoImageStore } from "./r2-image-store.js";
import { syncBaiVietFromRepo, type BaiVietSyncDb } from "./repo-bai-viet-sync.js";
import { retireSupersededRepoVersions, syncRepoKnowledge } from "./repo-sync.js";

export type KnowledgePhaseDb = BaiVietSyncDb &
  Pick<
    IngestionDb,
    | "withRepoSyncLock"
    | "findLiveRepoDocuments"
    | "addRepoDocument"
    | "retireRepoDocument"
    | "findKnowledgeDocumentsToIngest"
    | "markKnowledgeDocumentIngest"
  >;

/** Bộ đếm và danh sách lỗi mà pha tài liệu kho cộng dồn vào tóm tắt của lượt nạp. */
export interface KnowledgePhaseSummary {
  knowledgeDocumentsIngested: number;
  knowledgeDocumentsFailed: number;
  embeddingCallsSaved: number;
  embeddingCallsMade: number;
  repoAdded: number;
  repoReplaced: number;
  repoRemoved: number;
  repoRetired: number;
  repoSyncSkipped: number;
  baiVietCreated: number;
  baiVietUpdated: number;
  baiVietRemoved: number;
  baiVietImagesUploaded: number;
  baiVietImagesPresent: number;
  errors: string[];
}

function errorText(err: unknown, fromRepo: boolean): string {
  if (!fromRepo) return err instanceof Error ? err.message : String(err);
  // Lỗi của bài nguồn repo chỉ ghi tên lỗi, mã, mã HTTP và tên/mã của lỗi gốc: thông điệp của
  // Postgres/SDK có thể kèm nguyên văn dòng đang xử lý.
  const parts = [safeErrorFields(err)];
  const cause = err instanceof Error ? err.cause : undefined;
  if (cause !== undefined) parts.push(`cause=(${safeErrorFields(cause)})`);
  return parts.join(" ");
}

function safeErrorFields(err: unknown): string {
  if (!(err instanceof Error)) return "non_error";
  const { code, status } = err as { code?: unknown; status?: unknown };
  let text = err.name;
  if (typeof code === "string" && code !== "") text += ` code=${code}`;
  if (typeof status === "number") text += ` status=${status}`;
  return text;
}

/**
 * Pha tài liệu kho của một lượt nạp (`.ai/DC-kho-tu-nap-tu-repo.md` D4):
 * 1. đồng bộ thư mục bài nguồn repo vào `knowledge_documents` (`repoDir` không có ⇒ bỏ bước này và bước 3);
 * 2. nạp mọi tài liệu chưa nạp hoặc nạp lỗi (bài tải lên đọc R2, bài nguồn repo và bài viết đọc `noi_dung`);
 * 3. xoá mềm các dòng sống khác của một bài, chỉ khi dòng ứng với nội dung hiện tại của bài đó đã nạp xong.
 *
 * Có `baiViet` và bước 1 không bị bỏ qua (khoá advisory không bị tiến trình khác giữ) thì sau bước 1, cùng ảnh chụp thư mục,
 * đồng bộ thêm thư mục bài vào `lop_hoc.bai_viet` (bài đội); lỗi ở bước này không chặn bước 2 và 3.
 */
export async function runKnowledgePhase(
  db: KnowledgePhaseDb,
  deps: IngestKnowledgeDocumentDeps,
  repoDir: string | undefined,
  summary: KnowledgePhaseSummary,
  baiViet?: { images: RepoImageStore },
): Promise<void> {
  const current = repoDir === undefined ? null : await syncRepoDir(db, repoDir, summary, baiViet);
  if (repoDir === undefined) console.log("[ingestion] repo_sync tat (khong dat KHO_REPO_DIR)");

  const documents = await db.findKnowledgeDocumentsToIngest();
  for (const document of documents) {
    // Bài nguồn repo và bài viết mang chữ của người dùng: lỗi chỉ ghi tên lỗi, không ghi thông điệp gốc.
    const fromRepo = document.nguon !== "upload";
    try {
      const result = await ingestKnowledgeDocument(document, deps);
      summary.embeddingCallsSaved += result.reusedEmbeddingCount;
      summary.embeddingCallsMade += result.newEmbeddingCount;
      if (result.status === "ingested") {
        await db.markKnowledgeDocumentIngest(document.id, "ingested");
        summary.knowledgeDocumentsIngested += 1;
      } else {
        await db.markKnowledgeDocumentIngest(document.id, "failed");
        summary.knowledgeDocumentsFailed += 1;
        console.warn(`[ingestion] knowledge_document id=${document.id} status=empty (không trích được chữ)`);
      }
      console.log(`[ingestion] knowledge_document id=${document.id} status=${result.status} chunks=${result.chunkCount}`);
    } catch (err) {
      summary.knowledgeDocumentsFailed += 1;
      const msg = `knowledge_document id=${document.id}: ${errorText(err, fromRepo)}`;
      summary.errors.push(msg);
      console.error(`[ingestion] ERROR ${msg}`);
      try {
        await db.markKnowledgeDocumentIngest(document.id, "failed");
      } catch (markErr) {
        summary.errors.push(`knowledge_document id=${document.id} mark failed: ${errorText(markErr, fromRepo)}`);
      }
    }
  }

  if (current !== null) {
    const retire = await retireSupersededRepoVersions(db, current);
    summary.repoRetired += retire.retired;
    for (const message of retire.errors) {
      summary.errors.push(message);
      console.error(`[ingestion] ERROR ${message}`);
    }
    console.log(`[ingestion] repo_retire go_ban_cu=${retire.retired} loi=${retire.errors.length}`);
  }
}

/**
 * Bước 1 của pha kho: đồng bộ thư mục bài vào `knowledge_documents`, rồi (khi có `baiViet` và bước kho không bị bỏ qua)
 * đồng bộ cùng ảnh chụp thư mục vào `lop_hoc.bai_viet`. Trả bản đồ `repo_path` → sha256 của nội dung hiện tại cho bước 3.
 */
async function syncRepoDir(
  db: KnowledgePhaseDb,
  repoDir: string,
  summary: KnowledgePhaseSummary,
  baiViet: { images: RepoImageStore } | undefined,
): Promise<ReadonlyMap<string, string> | null> {
  const sync = await syncRepoKnowledge(db, repoDir);
  summary.repoAdded += sync.added;
  summary.repoReplaced += sync.replaced;
  summary.repoRemoved += sync.removed;
  if (sync.skipped) summary.repoSyncSkipped += 1;
  for (const message of sync.errors) {
    summary.errors.push(message);
    console.error(`[ingestion] ERROR ${message}`);
  }
  console.log(
    `[ingestion] repo_sync them=${sync.added} thay=${sync.replaced} go=${sync.removed} giu=${sync.unchanged} loi=${sync.errors.length} bo_qua=${sync.skipped ? 1 : 0}`,
  );

  // Khoá đồng bộ repo do tiến trình khác giữ ⇒ cả bước kho lẫn bước bài đội bỏ qua lượt này.
  if (baiViet !== undefined && !sync.skipped) {
    const bai = await syncBaiVietFromRepo(db, baiViet.images, repoDir, sync.snapshot);
    summary.baiVietCreated += bai.created;
    summary.baiVietUpdated += bai.updated;
    summary.baiVietRemoved += bai.removed;
    summary.baiVietImagesUploaded += bai.imagesUploaded;
    summary.baiVietImagesPresent += bai.imagesPresent;
    for (const message of bai.errors) {
      summary.errors.push(message);
      console.error(`[ingestion] ERROR ${message}`);
    }
    console.log(
      `[ingestion] bai_sync tao=${bai.created} cap_nhat=${bai.updated} khong_doi=${bai.unchanged} go=${bai.removed} anh_moi=${bai.imagesUploaded} anh_co_san=${bai.imagesPresent} loi=${bai.errors.length}`,
    );
  }
  return sync.current;
}
