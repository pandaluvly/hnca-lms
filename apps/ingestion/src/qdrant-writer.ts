import { randomUUID } from "node:crypto";
import { QdrantClient } from "@qdrant/js-client-rest";

const COLLECTION_NAME = "curriculum_chunks";

/** Giá trị `source` của chunk sinh từ `lop_hoc.knowledge_documents`. Chunk bài học không có field này. */
export const KNOWLEDGE_DOCUMENT_SOURCE = "knowledge_document";

/** Số point mỗi trang khi scroll dọn orphan. */
const SCROLL_PAGE_SIZE = 1_000;

/** Mọi field dùng trong `filter` (đọc lẫn xoá) của collection này. */
const PAYLOAD_INDEXES: ReadonlyArray<{ field: string; schema: "integer" | "keyword" }> = [
  { field: "curriculum_version_id", schema: "integer" },
  { field: "lesson_id", schema: "integer" },
  { field: "resource_id", schema: "integer" },
  { field: "resource_type", schema: "keyword" },
  { field: "source", schema: "keyword" },
  { field: "scope", schema: "keyword" },
  { field: "course_id", schema: "integer" },
  { field: "cohort_id", schema: "integer" },
  { field: "knowledge_document_id", schema: "integer" },
];

/**
 * Ghi vào Qdrant collection `curriculum_chunks` — ĐỔI TỪ `lancedb-writer.ts`
 * 2026-08-22 (`docs/spec/07. SPEC-rag.md` §13 Q6 mở lại, xem `TECHNICAL_NOTES.md`
 * cùng ngày: LanceDB embedded/file-based không share được filesystem giữa
 * `apps/ingestion` — container Coolify riêng — và `hnca-api`; Qdrant là
 * server thật qua HTTP, cả 2 bên chỉ cần trỏ cùng `QDRANT_URL`).
 *
 * Khớp NGUYÊN VĂN method signature với `LanceDbWriter` cũ (§4 SPEC-rag) —
 * `ingest-resource.ts`/`ingest-video.ts` không đổi logic gọi, chỉ đổi type
 * import + tên field `deps.lancedb` -> `deps.qdrant`. Đây là NƠI DUY NHẤT
 * trong toàn hệ thống được phép GHI collection này — `RagModule` phía
 * `apps/api` chỉ đọc (§2 SPEC-rag: "RagModule là consumer READ-ONLY tại
 * runtime").
 *
 * Point ID Qdrant PHẢI là unsigned integer hoặc UUID (không nhận string tuỳ
 * ý) — dùng `randomUUID()` làm point id, `chunk_id` gốc (string bất kỳ do
 * caller sinh) lưu trong payload để observability/debug, KHÔNG dùng để
 * filter/xoá (mọi xoá đều qua `resource_id`/`lesson_id`/`resource_type`
 * trong payload, giữ đúng hành vi `LanceDbWriter` cũ).
 *
 * `curriculum_version_id`/`lesson_id`/`resource_id` lưu payload dạng
 * `number` (JSON không có kiểu bigint) — an toàn cho quy mô ID hiện tại
 * (sequential int nhỏ, không gần `Number.MAX_SAFE_INTEGER`); đọc lại ở
 * `qdrant-vector-store.adapter.ts` (`apps/api`) qua `BigInt(Number(...))`.
 *
 * Orphan cleanup scroll phân trang theo `next_page_offset` tới hết
 * (`collectPayloadValues`). `scrollExisting` (chunk của MỘT nguồn) dùng
 * `limit: 10_000` một lần — một nguồn không gần ngưỡng đó.
 */
export class QdrantWriter {
  private readonly client: QdrantClient;
  private collectionEnsured = false;

  /**
   * Overload thứ 2 (nhận thẳng `QdrantClient` đã dựng sẵn) CHỈ để test
   * (`qdrant-writer.spec.ts`) tiêm mock client — không dùng thư viện mock
   * module nào (apps/ingestion là ESM chạy `tsx --test`, không có jest).
   * Call site thật (`run-ingestion.ts`) luôn dùng overload 2 string, hành vi
   * production không đổi.
   */
  constructor(qdrantUrlOrClient: string | QdrantClient, qdrantApiKey?: string) {
    this.client =
      typeof qdrantUrlOrClient === "string"
        ? new QdrantClient({ url: qdrantUrlOrClient, apiKey: qdrantApiKey || undefined })
        : qdrantUrlOrClient;
  }

  private async collectionExists(): Promise<boolean> {
    if (this.collectionEnsured) return true;
    const { exists } = await this.client.collectionExists(COLLECTION_NAME);
    if (exists) this.collectionEnsured = true;
    return exists;
  }

  /**
   * Tạo collection nếu chưa tồn tại (lần ingest đầu tiên trong đời hệ
   * thống), suy `size` từ `vectorDim` của batch đầu tiên — KHÔNG hardcode
   * số chiều cứng (§13 Q1 SPEC-rag: kích thước rút gọn CHƯA chốt, "cần đo
   * thật"). `distance: "Cosine"` khớp `distanceType("cosine")` LanceDB cũ.
   *
   * Tạo payload index cho mọi field trong `PAYLOAD_INDEXES` (các field dùng
   * trong `filter` đọc lẫn xoá — §5 SPEC-rag bước 3, và các method xoá ở dưới): không có index,
   * Qdrant vẫn trả đúng kết quả (full scan payload) nhưng chậm dần theo số
   * điểm — với quy mô nhiều khoá học/nhiều video, full scan mỗi lần search
   * là chi phí không cần thiết. Collection đã có sẵn thì `ensurePayloadIndexes`
   * bổ sung field còn thiếu.
   */
  private async ensureCollection(vectorDim: number): Promise<void> {
    if (await this.collectionExists()) return;
    await this.client.createCollection(COLLECTION_NAME, {
      vectors: { size: vectorDim, distance: "Cosine" },
    });
    await Promise.all(
      PAYLOAD_INDEXES.map((index) =>
        this.client.createPayloadIndex(COLLECTION_NAME, {
          field_name: index.field,
          field_schema: index.schema,
        }),
      ),
    );
    this.collectionEnsured = true;
  }

  /**
   * Tạo payload index còn thiếu trên collection ĐÃ tồn tại — gọi một lần lúc
   * khởi động ingestion. Collection tạo trước khi có tài liệu khoá/lớp thiếu
   * index `source`/`scope`/`course_id`/`cohort_id`/`knowledge_document_id`;
   * đọc `payload_schema` hiện có và chỉ tạo field chưa có nên chạy lại không
   * đổi gì. Collection chưa tồn tại ⇒ không làm gì (`ensureCollection` tạo
   * đủ index lúc sinh collection).
   */
  async ensurePayloadIndexes(): Promise<string[]> {
    if (!(await this.collectionExists())) return [];
    const info = await this.client.getCollection(COLLECTION_NAME);
    const existing = new Set(Object.keys(info.payload_schema ?? {}));
    const missing = PAYLOAD_INDEXES.filter((index) => !existing.has(index.field));
    for (const index of missing) {
      await this.client.createPayloadIndex(COLLECTION_NAME, {
        field_name: index.field,
        field_schema: index.schema,
        wait: true,
      });
    }
    return missing.map((index) => index.field);
  }

  /** `[]` nếu collection chưa từng được tạo (chưa ingest lần nào) — không phải lỗi, coi như "0 chunk hiện có". */
  async findExistingChunksForResource(resourceId: bigint): Promise<ExistingChunkRow[]> {
    return this.scrollExisting({
      must: [{ key: "resource_id", match: { value: Number(resourceId) } }],
    });
  }

  async findExistingVideoChunksForLesson(lessonId: bigint): Promise<ExistingChunkRow[]> {
    return this.scrollExisting({
      must: [
        { key: "lesson_id", match: { value: Number(lessonId) } },
        { key: "resource_type", match: { value: "video_transcript" } },
      ],
    });
  }

  private async scrollExisting(filter: QdrantFilter): Promise<ExistingChunkRow[]> {
    if (!(await this.collectionExists())) return [];
    const result = await this.client.scroll(COLLECTION_NAME, {
      filter,
      with_payload: true,
      with_vector: true,
      limit: 10_000,
    });
    return (result.points ?? []).map((point) =>
      mapExistingChunkRow(point as unknown as QdrantScrollPoint),
    );
  }

  /**
   * Tập giá trị (dạng chuỗi) của một field payload trên MỌI point khớp `filter`
   * — scroll theo `next_page_offset` tới khi hết trang, để orphan cleanup
   * thấy đủ point dù collection lớn hơn một trang.
   */
  private async collectPayloadValues(filter: QdrantFilter, field: string): Promise<Set<string>> {
    const values = new Set<string>();
    let offset: string | number | undefined;
    do {
      const page = await this.client.scroll(COLLECTION_NAME, {
        filter,
        with_payload: { include: [field] },
        with_vector: false,
        limit: SCROLL_PAGE_SIZE,
        ...(offset === undefined ? {} : { offset }),
      });
      for (const point of page.points ?? []) {
        const value = point.payload?.[field];
        if (value != null) values.add(String(value));
      }
      const next = page.next_page_offset;
      offset = typeof next === "string" || typeof next === "number" ? next : undefined;
    } while (offset !== undefined);
    return values;
  }

  /** Xoá toàn bộ chunk của 1 resource (slide/template) — gọi TRƯỚC khi insert lại (§4). */
  async deleteChunksForResource(resourceId: bigint): Promise<void> {
    if (!(await this.collectionExists())) return;
    await this.client.delete(COLLECTION_NAME, {
      filter: { must: [{ key: "resource_id", match: { value: Number(resourceId) } }] },
    });
  }

  /** Xoá toàn bộ chunk video của 1 lesson — gọi TRƯỚC khi insert lại (§4). */
  async deleteVideoChunksForLesson(lessonId: bigint): Promise<void> {
    if (!(await this.collectionExists())) return;
    await this.client.delete(COLLECTION_NAME, {
      filter: {
        must: [
          { key: "lesson_id", match: { value: Number(lessonId) } },
          { key: "resource_type", match: { value: "video_transcript" } },
        ],
      },
    });
  }

  /**
   * Xoá chunk orphan — nguồn (`resource_id`/`lesson_id`) không còn tồn tại
   * trong Postgres nữa (bị xoá hẳn, không phải chỉ đổi nội dung — RAG-IMPL-04).
   * `liveIds` là tập ID CÒN SỐNG lấy từ Postgres tại thời điểm quét.
   */
  async deleteOrphanResourceChunks(liveResourceIds: ReadonlySet<string>): Promise<number> {
    if (!(await this.collectionExists())) return 0;
    const seenResourceIds = await this.collectPayloadValues(
      { must: [{ key: "resource_type", match: { any: ["slide_pdf", "template_file"] } }] },
      "resource_id",
    );
    let deleted = 0;
    for (const resourceId of seenResourceIds) {
      if (!liveResourceIds.has(resourceId)) {
        await this.client.delete(COLLECTION_NAME, {
          filter: { must: [{ key: "resource_id", match: { value: Number(resourceId) } }] },
        });
        deleted += 1;
      }
    }
    return deleted;
  }

  async deleteOrphanVideoChunks(liveLessonIds: ReadonlySet<string>): Promise<number> {
    if (!(await this.collectionExists())) return 0;
    const seenLessonIds = await this.collectPayloadValues(
      { must: [{ key: "resource_type", match: { value: "video_transcript" } }] },
      "lesson_id",
    );
    let deleted = 0;
    for (const lessonId of seenLessonIds) {
      if (!liveLessonIds.has(lessonId)) {
        await this.client.delete(COLLECTION_NAME, {
          filter: {
            must: [
              { key: "lesson_id", match: { value: Number(lessonId) } },
              { key: "resource_type", match: { value: "video_transcript" } },
            ],
          },
        });
        deleted += 1;
      }
    }
    return deleted;
  }

  async findExistingChunksForKnowledgeDocument(documentId: bigint): Promise<ExistingChunkRow[]> {
    return this.scrollExisting({
      must: [
        { key: "source", match: { value: KNOWLEDGE_DOCUMENT_SOURCE } },
        { key: "knowledge_document_id", match: { value: Number(documentId) } },
      ],
    });
  }

  /** Xoá toàn bộ chunk của 1 tài liệu khoá/lớp — gọi TRƯỚC khi insert lại. */
  async deleteChunksForKnowledgeDocument(documentId: bigint): Promise<void> {
    if (!(await this.collectionExists())) return;
    await this.client.delete(COLLECTION_NAME, {
      filter: {
        must: [
          { key: "source", match: { value: KNOWLEDGE_DOCUMENT_SOURCE } },
          { key: "knowledge_document_id", match: { value: Number(documentId) } },
        ],
      },
    });
  }

  /**
   * Xoá chunk của tài liệu khoá/lớp đã xoá mềm hoặc không còn trong Postgres.
   * `liveDocumentIds` là tập `knowledge_documents.id` có `deleted_at IS NULL`.
   */
  async deleteOrphanKnowledgeDocumentChunks(liveDocumentIds: ReadonlySet<string>): Promise<number> {
    if (!(await this.collectionExists())) return 0;
    const seen = await this.collectPayloadValues(
      { must: [{ key: "source", match: { value: KNOWLEDGE_DOCUMENT_SOURCE } }] },
      "knowledge_document_id",
    );
    let deleted = 0;
    for (const documentId of seen) {
      if (!liveDocumentIds.has(documentId)) {
        await this.deleteChunksForKnowledgeDocument(BigInt(documentId));
        deleted += 1;
      }
    }
    return deleted;
  }

  /**
   * Insert chunk tài liệu khoá/lớp. Payload KHÔNG có `lesson_id`/
   * `curriculum_version_id`, nên filter tra bài học (bắt buộc hai field đó)
   * không bao giờ khớp chunk này; ngược lại chỉ filter `source =
   * knowledge_document` kèm phạm vi mới đọc được chúng.
   */
  async insertKnowledgeDocumentChunks(rows: NewKnowledgeDocumentChunkRow[]): Promise<void> {
    if (rows.length === 0) return;
    await this.ensureCollection(rows[0].vector.length);
    await this.client.upsert(COLLECTION_NAME, {
      wait: true,
      points: rows.map((row) => ({
        id: randomUUID(),
        vector: row.vector,
        payload: {
          chunk_id: row.chunkId,
          source: KNOWLEDGE_DOCUMENT_SOURCE,
          knowledge_document_id: Number(row.knowledgeDocumentId),
          scope: row.scope,
          course_id: row.courseId == null ? null : Number(row.courseId),
          cohort_id: row.cohortId == null ? null : Number(row.cohortId),
          title: row.title,
          section_title: row.sectionTitle,
          content_chunk: row.contentChunk,
          page: row.page,
          ingested_at: row.ingestedAt,
          content_hash: row.contentHash,
        },
      })),
    });
  }

  /** Insert batch mới — PHẢI xoá chunk cũ của cùng nguồn TRƯỚC (caller chịu trách nhiệm, xem `ingest-resource.ts`/`ingest-video.ts`). */
  async insertChunks(rows: NewChunkRow[]): Promise<void> {
    if (rows.length === 0) return;
    const vectorDim = rows[0].vector.length;
    await this.ensureCollection(vectorDim);
    await this.client.upsert(COLLECTION_NAME, {
      wait: true,
      points: rows.map((row) => ({
        id: randomUUID(),
        vector: row.vector,
        payload: {
          chunk_id: row.chunkId,
          curriculum_version_id: Number(row.curriculumVersionId),
          lesson_id: Number(row.lessonId),
          lesson_title: row.lessonTitle,
          session_number: row.sessionNumber,
          resource_id: row.resourceId == null ? null : Number(row.resourceId),
          resource_type: row.resourceType,
          section_title: row.sectionTitle,
          content_chunk: row.contentChunk,
          page_number: row.pageNumber,
          video_timestamp_seconds: row.videoTimestampSeconds,
          release_policy_snapshot: row.releasePolicySnapshot,
          ingested_at: row.ingestedAt,
          content_hash: row.contentHash,
        },
      })),
    });
  }
}

interface QdrantFilter {
  must: Array<{ key: string; match: { value?: string | number; any?: Array<string | number> } }>;
}

/**
 * Type hẹp hơn union thật của SDK (`@qdrant/js-client-rest` cho phép
 * `vector` là multi-vector `number[][]`/named-vector record) — collection
 * này CHỈ BAO GIỜ insert single dense vector (`insertChunks` luôn truyền
 * `vector: row.vector` kiểu `number[]`, không dùng named/multi-vector), nên
 * ép kiểu ở `scrollExisting` là an toàn thật, không phải đoán mù.
 */
interface QdrantScrollPoint {
  id: string | number;
  payload?: Record<string, unknown> | null;
  vector?: number[] | Record<string, unknown> | null;
}

export interface ExistingChunkRow {
  chunkId: string;
  contentHash: string;
  vector: number[];
}

export interface NewChunkRow {
  chunkId: string;
  vector: number[];
  curriculumVersionId: bigint;
  lessonId: bigint;
  lessonTitle: string;
  sessionNumber: number;
  resourceId: bigint | null;
  resourceType: "slide_pdf" | "template_file" | "video_transcript";
  sectionTitle: string;
  contentChunk: string;
  pageNumber: number | null;
  videoTimestampSeconds: number | null;
  /** §5 SPEC-rag: KHÔNG dùng để authorize, chỉ debug — ghi lại release_policy tại thời điểm ingest. */
  releasePolicySnapshot: string;
  ingestedAt: string;
  contentHash: string;
}

export interface NewKnowledgeDocumentChunkRow {
  chunkId: string;
  vector: number[];
  knowledgeDocumentId: bigint;
  scope: "course" | "cohort" | "global";
  courseId: bigint | null;
  cohortId: bigint | null;
  title: string;
  sectionTitle: string;
  contentChunk: string;
  /** Trang PDF (sau chuẩn hoá); `null` với tệp chữ thuần không có trang. */
  page: number | null;
  ingestedAt: string;
  contentHash: string;
}

function mapExistingChunkRow(point: QdrantScrollPoint): ExistingChunkRow {
  const payload = point.payload ?? {};
  const rawVector = point.vector;
  const vector = Array.isArray(rawVector) ? rawVector : [];
  return {
    chunkId: String(payload.chunk_id),
    contentHash: String(payload.content_hash),
    vector,
  };
}
