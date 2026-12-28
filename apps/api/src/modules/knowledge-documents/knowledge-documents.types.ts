/**
 * Tài liệu cho Bé Thông theo khoá/lớp — phần quản trị tải lên (`.ai/DC-be-thong-tai-lieu-khoa-lop.md`
 * §2 H5, H6, H8 và §3.4). Bảng `lop_hoc.knowledge_documents` (migration 031).
 */

export type KnowledgeDocumentScope = "course" | "cohort" | "global";
/** `upload`: tệp trên R2 do quản trị tải lên. `repo`: bài trong thư mục `KHO_REPO_DIR` của máy nạp, toàn văn ở `noi_dung` (migration 075).
 * `bai_viet`: bài của mục Tài liệu, toàn văn ở `noi_dung` (`ThuVienKhoService.dongBoKho`, migration 076). */
export type KnowledgeDocumentSource = "upload" | "repo" | "bai_viet";
export type KnowledgeDocumentFormat = "pdf" | "docx" | "txt" | "md";

/** H6 — trần 20 MB/tệp, khớp CHECK `file_size_bytes <= 20971520` của migration 031. */
export const MAX_KNOWLEDGE_DOCUMENT_BYTES = 20 * 1024 * 1024;

/** Số byte đầu đọc từ R2 để kiểm chữ ký tệp. */
export const SIGNATURE_PREFIX_BYTES = 4096;

/** TTL link tải tài liệu gốc (presigned GET). */
export const DOWNLOAD_URL_TTL_SECONDS = 5 * 60;

/** MIME ghi vào DB — đúng tập `apps/ingestion/src/ingest-knowledge-document.ts` đọc được. */
export const KNOWLEDGE_FORMAT_MIME: Readonly<Record<KnowledgeDocumentFormat, string>> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain",
  md: "text/markdown",
};

/**
 * Phạm vi một tài liệu thuộc về. `targetId` là `course_id` khi scope=course, `cohort_id` khi
 * scope=cohort; `global` (kiến thức chung mọi khoá, migration 036) không gắn khoá hay lớp nào.
 */
export type KnowledgeTarget =
  | { scope: "course" | "cohort"; targetId: bigint }
  | { scope: "global" };

export interface KnowledgeDocumentRecord {
  id: bigint;
  title: string;
  mimeType: string;
  fileSizeBytes: bigint;
  ingestStatus: string;
  ingestedAt: Date | null;
  createdAt: Date;
  uploadedByName: string | null;
  nguon: KnowledgeDocumentSource;
  repoPath: string | null;
}

/** Không có `storage_key` — H8. */
export interface KnowledgeDocumentDto {
  id: string;
  title: string;
  format: KnowledgeDocumentFormat | null;
  mime_type: string;
  size_bytes: number;
  ingest_status: string;
  ingested_at: string | null;
  created_at: string;
  uploaded_by_name: string | null;
  /** `repo`: bài nạp tự động từ bộ tài liệu của Bé Thông, không xoá/tải được ở trang quản trị. */
  nguon: KnowledgeDocumentSource;
  /** Tên tệp bài trong bộ tài liệu (chỉ `nguon = 'repo'`). */
  repo_path: string | null;
}

export interface KnowledgeUploadUrlDto {
  upload_id: string;
  upload_url: string;
  content_type: string;
  expires_at: string;
  max_size_bytes: number;
}

export interface KnowledgeDownloadDto {
  url: string;
  expires_at: string;
}

/**
 * Phạm vi tài liệu một người ĐỌC được qua `me/knowledge` (`.ai/DR-mcp-kho-kien-thuc.md` D4):
 * `all` — mọi tài liệu còn sống (quản trị); `trainer` — kiến thức chung, tài liệu lớp được phân công,
 * tài liệu khoá của các lớp đó; `learner` — kiến thức chung, tài liệu khoá/lớp thuộc ghi danh `active`.
 */
export type KnowledgeReadScope =
  | { kind: "all" }
  | { kind: "trainer"; trainerId: bigint }
  | { kind: "learner"; courseIds: readonly bigint[]; cohortIds: readonly bigint[] };

/**
 * Một tài liệu còn sống nằm trong phạm vi đọc. `nguon='upload'`: đọc nội dung từ R2 theo `storageKey`.
 * `nguon='repo'`: `storageKey` là `null`, toàn văn nằm sẵn ở `noiDung`.
 */
export interface ReadableKnowledgeDocument {
  id: bigint;
  title: string;
  scope: KnowledgeDocumentScope;
  storageKey: string | null;
  mimeType: string;
  nguon: KnowledgeDocumentSource;
  noiDung: string | null;
  /** Mã lớp của tài liệu `cohort`; `null` cho `course`/`global`. */
  cohortCode: string | null;
}
