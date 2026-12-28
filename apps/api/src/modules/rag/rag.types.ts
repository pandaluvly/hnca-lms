/**
 * Types cho `RagModule` — API-BOT-24 (`POST /v1/bot/rag/query`), triển khai
 * `docs/spec/07. SPEC-rag.md` v1.1 (FREEZE 2026-08-21) trên nền request/response
 * đã đóng băng ở `04. SPEC-api-v2.5.md` §13.2. Ownership Matrix §11
 * SPEC-rag: `RagModule` sở hữu 0 bảng Postgres ("Vector Store Adapter
 * Interface") — mọi đọc `enrollments`/`cohort_sessions`/`lessons` đi qua
 * facade `EnrollmentService`/`CurriculumService`, KHÔNG tự query bảng ngoài.
 */

// ---------------------------------------------------------------------------
// App Service input/output (App Service: `RagQueryService.queryKnowledge`)
// ---------------------------------------------------------------------------

export interface QueryKnowledgeInput {
  actorUserId: bigint;
  cohortId: bigint;
  queryText: string;
}

/** Group ingress already authorizes the actor against this cohort; this read must retain the
 * curriculum release lock but intentionally has no per-student identity. */
export interface QueryCohortKnowledgeInput {
  cohortId: bigint;
  queryText: string;
}

/** Tra tài liệu khoá/lớp theo phạm vi của chính học viên (`.ai/DC-be-thong-tai-lieu-khoa-lop.md` H2). */
export interface QueryKnowledgeDocumentsInput {
  actorUserId: bigint;
  queryText: string;
}

/** Tra tài liệu khoá/lớp của một lớp đã được kênh gọi xác thực (nhóm lớp, staff — H4). */
export interface QueryCohortKnowledgeDocumentsInput {
  cohortId: bigint;
  queryText: string;
}

/** Phạm vi tài liệu được tra. Rỗng cả hai ⇒ không gọi Qdrant. `cohortCodes` chỉ để ghi nguồn. */
export interface KnowledgeScopes {
  courseIds: bigint[];
  cohortIds: bigint[];
  cohortCodes: ReadonlyMap<string, string>;
}

export interface KnowledgeDocumentResultRow {
  /** `lop_hoc.knowledge_documents.id` của tài liệu chứa đoạn này (chuỗi — id BIGINT). */
  document_id: string;
  document_title: string;
  section_title: string;
  content_chunk: string;
  citation: string;
  similarity_score: number;
}

export interface KnowledgeDocumentQueryResult {
  results: KnowledgeDocumentResultRow[];
}

/** Response 200 §13.2 API-BOT-24 — literal, KHÔNG đổi shape/tên field. */
export interface QueryKnowledgeResultRow {
  lesson_id: number;
  lesson_title: string;
  section_title: string;
  content_chunk: string;
  citation: string;
  similarity_score: number;
}

export interface QueryKnowledgeResult {
  results: QueryKnowledgeResultRow[];
}

// ---------------------------------------------------------------------------
// Qdrant collection schema (`docs/spec/07. SPEC-rag.md` §3, đổi từ LanceDB
// 2026-08-22 — §13 Q6 mở lại) — 1 point = 1 chunk đã embed. Ingest
// (offline, ngoài phạm vi API-BOT-24) chịu trách nhiệm ghi đúng payload này;
// `RagModule` tại runtime CHỈ ĐỌC (§2: "RagModule là consumer READ-ONLY").
// ---------------------------------------------------------------------------

export type RagResourceType = "slide_pdf" | "video_transcript" | "template_file";

/**
 * Một row trả về từ `VectorStoreAdapter.search` — đã gồm `similarityScore`
 * lấy TRỰC TIẾP từ `score` của Qdrant (metric Cosine, xem docstring
 * `QdrantVectorStoreAdapter.search`), KHÔNG bao gồm field `vector` thô (chỉ
 * dùng để search, không cần trả ngược cho caller).
 */
export interface RagChunkSearchResult {
  chunkId: string;
  curriculumVersionId: bigint;
  lessonId: bigint;
  lessonTitle: string;
  sessionNumber: number;
  resourceId: bigint | null;
  resourceType: RagResourceType | null;
  sectionTitle: string;
  contentChunk: string;
  pageNumber: number | null;
  videoTimestampSeconds: number | null;
  similarityScore: number;
}

// ---------------------------------------------------------------------------
// Vector Store Adapter Interface (§2: "Vector Store Adapter Interface —
// §12.1 SPEC-api ownership matrix") — `RagQueryService` phụ thuộc vào
// interface này, KHÔNG phụ thuộc trực tiếp SDK vector store cụ thể — cho
// phép đổi implementation (vd test double, hoặc đổi hạ tầng vector store sau
// này, như đã xảy ra thật: LanceDB -> Qdrant 2026-08-22) không đụng business
// logic. Interface này chính là lý do đổi hạ tầng chỉ tốn 1 file mới +
// swap DI, không phải viết lại `RagQueryService`.
// ---------------------------------------------------------------------------

export interface VectorSearchParams {
  /** Vector embedding của `query_text` — đã gọi `EmbeddingClient.embedQuery` trước. */
  queryEmbedding: number[];
  /** Pre-filter §5 bước 3 — PHẢI nằm TRONG lệnh Qdrant `filter`, không lọc JS sau khi có kết quả (RAG-IMPL-02). */
  curriculumVersionId: bigint;
  allowedLessonIds: bigint[];
  topK: number;
}

/** Tìm chunk tài liệu khoá/lớp/kiến thức chung. Phải có ít nhất một nhánh phạm vi; lọc phạm vi
 * nằm TRONG lệnh Qdrant, không lọc JS sau khi có kết quả. */
export interface KnowledgeDocumentSearchParams {
  queryEmbedding: number[];
  courseIds: bigint[];
  cohortIds: bigint[];
  /** Kèm tài liệu `scope=global` (`.ai/DC-tai-lieu-kien-thuc-chung.md` Q2). */
  includeGlobal: boolean;
  topK: number;
}

export interface KnowledgeDocumentChunkResult {
  knowledgeDocumentId: bigint;
  scope: "course" | "cohort" | "global";
  courseId: bigint | null;
  cohortId: bigint | null;
  title: string;
  sectionTitle: string;
  contentChunk: string;
  page: number | null;
  similarityScore: number;
}

export const VECTOR_STORE_ADAPTER = Symbol("VECTOR_STORE_ADAPTER");

export interface VectorStoreAdapter {
  search(params: VectorSearchParams): Promise<RagChunkSearchResult[]>;
  searchKnowledgeDocuments(params: KnowledgeDocumentSearchParams): Promise<KnowledgeDocumentChunkResult[]>;
}

// ---------------------------------------------------------------------------
// Embedding Client — tách khỏi Vector Store Adapter (§13 Q1: model đã chốt
// `gemini-embedding-2`, nhưng có thể đổi provider sau — interface hẹp
// giúp RagQueryService không phụ thuộc trực tiếp Gemini REST shape).
// ---------------------------------------------------------------------------

export const EMBEDDING_CLIENT = Symbol("EMBEDDING_CLIENT");

export interface EmbeddingClient {
  embedQuery(text: string): Promise<number[]>;
}
