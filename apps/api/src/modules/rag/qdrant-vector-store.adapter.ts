import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { QdrantClient } from "@qdrant/js-client-rest";
import type { EnvConfig } from "../../common/config/env.schema";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type {
  KnowledgeDocumentChunkResult,
  KnowledgeDocumentSearchParams,
  RagChunkSearchResult,
  RagResourceType,
  VectorSearchParams,
  VectorStoreAdapter,
} from "./rag.types";

export const CURRICULUM_CHUNKS_COLLECTION = "curriculum_chunks";

/** Giá trị `source` apps/ingestion ghi cho chunk sinh từ `lop_hoc.knowledge_documents`. */
export const KNOWLEDGE_DOCUMENT_SOURCE = "knowledge_document";

/**
 * Filter phạm vi tài liệu: `source = knowledge_document` VÀ ít nhất một nhánh
 * `(scope = course VÀ course_id ∈ C)`, `(scope = cohort VÀ cohort_id ∈ K)` hoặc `(scope = global)`
 * khi `includeGlobal`. Nhánh có danh sách rỗng bị bỏ; không còn nhánh nào là lỗi của caller (không
 * bao giờ gửi filter chỉ có `source`).
 */
export function buildKnowledgeDocumentFilter(courseIds: bigint[], cohortIds: bigint[], includeGlobal: boolean) {
  const should: Array<{ must: Array<{ key: string; match: { value: string } | { any: number[] } }> }> = [];
  if (courseIds.length > 0) {
    should.push({
      must: [
        { key: "scope", match: { value: "course" } },
        { key: "course_id", match: { any: courseIds.map((id) => Number(id)) } },
      ],
    });
  }
  if (cohortIds.length > 0) {
    should.push({
      must: [
        { key: "scope", match: { value: "cohort" } },
        { key: "cohort_id", match: { any: cohortIds.map((id) => Number(id)) } },
      ],
    });
  }
  if (includeGlobal) {
    should.push({ must: [{ key: "scope", match: { value: "global" } }] });
  }
  if (should.length === 0) {
    throw new Error("buildKnowledgeDocumentFilter: phạm vi rỗng");
  }
  return {
    must: [{ key: "source", match: { value: KNOWLEDGE_DOCUMENT_SOURCE } }, { should }],
  };
}

const RAG_RESOURCE_TYPES: readonly RagResourceType[] = [
  "slide_pdf",
  "video_transcript",
  "template_file",
];

interface QdrantQueryPoint {
  id: string | number;
  score: number;
  payload?: Record<string, unknown> | null;
}

/** Payload Qdrant lưu số nguyên JS thường (không có kiểu bigint trong JSON) — `curriculum_version_id`/`lesson_id`/`resource_id` được ghi dạng `number` lúc ingest (`qdrant-writer.ts`), đọc lại qua `BigInt(Number)`. An toàn cho quy mô ID hiện tại (sequential int, không gần Number.MAX_SAFE_INTEGER). */
function toBigIntFromPayload(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") return BigInt(value);
  if (typeof value === "string") return BigInt(value);
  throw new Error(`toBigIntFromPayload: unexpected value type ${typeof value}`);
}

function toNullableInt(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  return Number(value);
}

/**
 * `VectorStoreAdapter` implementation cho Qdrant — ĐỔI TỪ LanceDB
 * (`docs/spec/07. SPEC-rag.md` §13 Q6 MỞ LẠI 2026-08-22, xem `TECHNICAL_NOTES.md`
 * cùng ngày). Lý do đổi: LanceDB là embedded/file-based (giống SQLite) —
 * `apps/ingestion` (ghi) và `RagModule` (đọc) phải share ĐÚNG CÙNG 1
 * filesystem, không khả thi khi 2 tiến trình chạy 2 container Coolify tách
 * biệt (không có cơ chế share Docker volume chắc chắn giữa 2 Application
 * resource). Qdrant là server thật qua HTTP — cả 2 bên chỉ cần trỏ cùng
 * `QDRANT_URL`, hết vấn đề share storage.
 *
 * "RagModule là consumer READ-ONLY tại runtime" (§2 SPEC-rag) — adapter này
 * KHÔNG có method ghi nào; ingest là tiến trình offline riêng (`qdrant-writer.ts`
 * ở `apps/ingestion`, ngoài phạm vi `hnca-api`).
 */
@Injectable()
export class QdrantVectorStoreAdapter implements VectorStoreAdapter {
  private readonly logger = new Logger(QdrantVectorStoreAdapter.name);
  private readonly client: QdrantClient;

  constructor(private readonly configService: ConfigService<EnvConfig, true>) {
    this.client = new QdrantClient({
      url: this.configService.get("QDRANT_URL", { infer: true }),
      apiKey: this.configService.get("QDRANT_API_KEY", { infer: true }) || undefined,
    });
  }

  /**
   * §5 bước 3 SPEC-rag: pre-filter `curriculum_version_id`/`lesson_id` PHẢI
   * nằm TRONG lệnh vector query (Qdrant `filter` áp dụng CÙNG lúc vector
   * search, tương đương pre-filter LanceDB `.where()` cũ — KHÔNG post-filter
   * JS sau khi có kết quả, khớp RAG-IMPL-02). `params.allowedLessonIds` LUÔN
   * non-empty khi hàm này được gọi (`RagQueryService` chặn 0 allowed lessons
   * ở bước trước — RAG-EMPTY-01, KHÔNG BAO GIỜ gọi Qdrant với filter rỗng).
   *
   * `distance: "Cosine"` khai lúc tạo collection (`qdrant-writer.ts`) — Qdrant
   * trả `score` = cosine similarity TRỰC TIẾP cho metric Cosine (KHÁC LanceDB
   * cũ: LanceDB trả `_distance` [0,2], phải đổi `1 - distance`). Dùng thẳng
   * `point.score`, KHÔNG áp lại công thức đổi đơn vị của adapter cũ — làm
   * vậy sẽ SAI ngữ nghĩa similarity_score (§6 SPEC-rag).
   */
  /**
   * `mapPoint` chạy TRONG cùng try/catch với `client.query` (không phải bước
   * riêng sau try/catch như bản đầu) — payload ingest hỏng (vd thiếu field,
   * `toBigIntFromPayload` gặp type lạ) throw `Error` thô ngay tại bước map,
   * nếu để ngoài try/catch sẽ rò message nội bộ ra ngoài route thay vì
   * `HncaException` chuẩn (panda-review bắt ở review độc lập 2026-08-22).
   */
  async search(params: VectorSearchParams): Promise<RagChunkSearchResult[]> {
    try {
      const result = await this.client.query(CURRICULUM_CHUNKS_COLLECTION, {
        query: params.queryEmbedding,
        filter: {
          must: [
            {
              key: "curriculum_version_id",
              match: { value: Number(params.curriculumVersionId) },
            },
            {
              key: "lesson_id",
              match: { any: params.allowedLessonIds.map((id) => Number(id)) },
            },
          ],
        },
        with_payload: true,
        limit: params.topK,
      });
      const points = (result?.points ?? []) as QdrantQueryPoint[];
      return points.map((point) => this.mapPoint(point));
    } catch (err) {
      this.logger.error(
        `search: Qdrant query/map failed — ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Vector search failed.",
      });
    }
  }

  async searchKnowledgeDocuments(
    params: KnowledgeDocumentSearchParams,
  ): Promise<KnowledgeDocumentChunkResult[]> {
    try {
      const result = await this.client.query(CURRICULUM_CHUNKS_COLLECTION, {
        query: params.queryEmbedding,
        filter: buildKnowledgeDocumentFilter(params.courseIds, params.cohortIds, params.includeGlobal),
        with_payload: true,
        limit: params.topK,
      });
      const points = (result?.points ?? []) as QdrantQueryPoint[];
      return points.map((point) => this.mapKnowledgeDocumentPoint(point));
    } catch (err) {
      this.logger.error(
        `searchKnowledgeDocuments: Qdrant query/map failed — ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Vector search failed.",
      });
    }
  }

  private mapKnowledgeDocumentPoint(point: QdrantQueryPoint): KnowledgeDocumentChunkResult {
    const payload = point.payload ?? {};
    const scope = payload.scope;
    if (scope !== "course" && scope !== "cohort" && scope !== "global") {
      throw new Error("mapKnowledgeDocumentPoint: scope không hợp lệ");
    }
    return {
      knowledgeDocumentId: toBigIntFromPayload(payload.knowledge_document_id),
      scope,
      courseId: payload.course_id == null ? null : toBigIntFromPayload(payload.course_id),
      cohortId: payload.cohort_id == null ? null : toBigIntFromPayload(payload.cohort_id),
      title: String(payload.title),
      sectionTitle: String(payload.section_title),
      contentChunk: String(payload.content_chunk),
      page: toNullableInt(payload.page),
      similarityScore: point.score,
    };
  }

  private mapPoint(point: QdrantQueryPoint): RagChunkSearchResult {
    const payload = point.payload ?? {};
    const resourceType =
      payload.resource_type != null &&
      RAG_RESOURCE_TYPES.includes(payload.resource_type as RagResourceType)
        ? (payload.resource_type as RagResourceType)
        : null;
    return {
      chunkId: String(payload.chunk_id),
      curriculumVersionId: toBigIntFromPayload(payload.curriculum_version_id),
      lessonId: toBigIntFromPayload(payload.lesson_id),
      lessonTitle: String(payload.lesson_title),
      sessionNumber: Number(payload.session_number),
      resourceId: payload.resource_id == null ? null : toBigIntFromPayload(payload.resource_id),
      resourceType,
      sectionTitle: String(payload.section_title),
      contentChunk: String(payload.content_chunk),
      pageNumber: toNullableInt(payload.page_number),
      videoTimestampSeconds: toNullableInt(payload.video_timestamp_seconds),
      similarityScore: point.score,
    };
  }
}
