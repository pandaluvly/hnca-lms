import { Inject, Injectable } from "@nestjs/common";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { CurriculumService } from "../curriculum/curriculum.service";
import { EnrollmentService } from "../enrollment/enrollment.service";
import { baiVietCuaTaiLieu } from "./bai-viet-cua-tai-lieu";
import { formatCitation } from "./citation-generator.util";
import { RAG_MIN_SIMILARITY_SCORE, RAG_TOP_K } from "./rag.constants";
import {
  EMBEDDING_CLIENT,
  VECTOR_STORE_ADAPTER,
  type EmbeddingClient,
  type KnowledgeDocumentChunkResult,
  type KnowledgeDocumentQueryResult,
  type KnowledgeScopes,
  type QueryCohortKnowledgeDocumentsInput,
  type QueryKnowledgeDocumentsInput,
  type QueryKnowledgeInput,
  type QueryCohortKnowledgeInput,
  type QueryKnowledgeResult,
  type VectorStoreAdapter,
} from "./rag.types";

/**
 * App Service duy nhất của `RagModule` — SPEC-api §13.2 API-BOT-24:
 * `App Service: RagQueryService.queryKnowledge | Tx: Read-only (INV-RAG-001)`.
 * Đúng "Read-only Query Dispatch" (§7.1: header requirement ≠ generic
 * idempotency store usage) — KHÔNG `@IdempotentCommand`, KHÔNG mở
 * `prisma.$transaction`, cùng pattern `getOpenAssignments`/`getStudentProgress`
 * (API-BOT-11/19).
 *
 * Thứ tự thực thi BẮT BUỘC theo `docs/spec/07. SPEC-rag.md` §5 (KHÔNG đảo, KHÔNG
 * gộp 2 bước 1-2 thành 1 query — xem docstring
 * `CurriculumService.resolveAllowedLessonsForRag` cho lý do tách):
 *   1. `EnrollmentService.hasActiveEnrollment` — 0 active enrollment ->
 *      `403 NOT_ENROLLED`, KHÔNG gọi bước 2/3.
 *   2. `CurriculumService.resolveAllowedLessonsForRag` — `allowedLessonIds`
 *      rỗng (mọi session locked/chưa release) -> `403 LOCKED_CURRICULUM_ACCESS`,
 *      KHÔNG gọi Qdrant (RAG-EMPTY-01: "0 allowed lessons → 0 vector
 *      results; không fallback broad search" — nghĩa là không được gọi
 *      Qdrant với filter rỗng, phải chặn TRƯỚC khi gọi).
 *   3. Embed `query_text` (`EmbeddingClient.embedQuery`) rồi gọi
 *      `VectorStoreAdapter.search` với pre-filter `curriculumVersionId`/
 *      `allowedLessonIds` NẰM TRONG lệnh vector search (RAG-IMPL-02).
 *   4. Lọc `similarity_score` dưới ngưỡng `RAG_MIN_SIMILARITY_SCORE`
 *      (RAG-IMPL-05) — KHÔNG hạ ngưỡng để tránh trả rỗng (§6 Hallucination
 *      Defense).
 */
@Injectable()
export class RagQueryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly enrollmentService: EnrollmentService,
    private readonly curriculumService: CurriculumService,
    @Inject(VECTOR_STORE_ADAPTER) private readonly vectorStore: VectorStoreAdapter,
    @Inject(EMBEDDING_CLIENT) private readonly embeddingClient: EmbeddingClient,
  ) {}

  async queryKnowledge(input: QueryKnowledgeInput): Promise<QueryKnowledgeResult> {
    // Bước 1 — §5: PHẢI query LIVE Postgres (KHÔNG đọc
    // `release_policy_snapshot` cache trong Qdrant — RAG-IMPL-01). Truyền
    // `this.prisma` làm `tx` (facade này yêu cầu `PrismaTransactionClient`
    // bắt buộc cho các caller đang GHI trong 1 transaction — route này
    // KHÔNG mở transaction, `PrismaService` thoả cấu trúc type đó cho một
    // lệnh `SELECT ... FOR UPDATE` độc lập, an toàn vì không có write nào
    // khác trong cùng request cần giữ lock chung). Bước 3 dùng
    // `release_policy_snapshot` cache trong Qdrant CHỈ để debug — KHÔNG BAO
    // GIỜ đọc lại từ đó để authorize (RAG-IMPL-01), luôn query LIVE Postgres.
    const hasActive = await this.enrollmentService.hasActiveEnrollment(
      this.prisma,
      input.actorUserId,
      input.cohortId,
    );
    if (!hasActive) {
      throw new HncaException({
        code: "NOT_ENROLLED",
        message: "No active enrollment found for this cohort.",
      });
    }

    return this.queryAllowedKnowledge(input.cohortId, input.queryText);
  }

  /** Cohort-only query for an already-authorized class group.  It must preserve the live lesson
   * lock; only the actor-specific enrollment check in `queryKnowledge` is intentionally skipped. */
  async queryCohortKnowledge(input: QueryCohortKnowledgeInput): Promise<QueryKnowledgeResult> {
    return this.queryAllowedKnowledge(input.cohortId, input.queryText);
  }

  /**
   * Phạm vi tài liệu khoá/lớp học viên được tra (`.ai/DC-be-thong-tai-lieu-khoa-lop.md` H2): các
   * lớp đang ghi danh `active` + khoá của các lớp đó, đọc LIVE Postgres mỗi lần gọi.
   */
  async findAllowedKnowledgeScopes(userId: bigint): Promise<KnowledgeScopes> {
    const rows = await this.enrollmentService.listActiveKnowledgeScopes(this.prisma, userId);
    return toKnowledgeScopes(rows);
  }

  /** Tài liệu khoá/lớp theo phạm vi của chính học viên. Không có ghi danh `active` ⇒ `[]`, không
   * embed, không gọi Qdrant. */
  async queryKnowledgeDocuments(input: QueryKnowledgeDocumentsInput): Promise<KnowledgeDocumentQueryResult> {
    const scopes = await this.findAllowedKnowledgeScopes(input.actorUserId);
    return this.searchKnowledgeDocuments(scopes, input.queryText);
  }

  /**
   * Mọi tài liệu kho: kiến thức chung + mọi khoá + mọi lớp, đọc LIVE Postgres mỗi lần gọi. Chỉ cho
   * người có vai nhân sự (`.ai/DC-be-thong-staff-tra-moi-tai-lieu.md`); caller tự kiểm vai.
   */
  async queryAllKnowledgeDocuments(input: { queryText: string }): Promise<KnowledgeDocumentQueryResult> {
    const [cohorts, courses] = await Promise.all([
      this.prisma.$queryRaw<Array<{ cohortId: bigint; cohortCode: string; courseId: bigint }>>`
        SELECT id AS "cohortId", code AS "cohortCode", course_id AS "courseId" FROM lop_hoc.cohorts`,
      this.prisma.$queryRaw<Array<{ id: bigint }>>`SELECT id FROM lop_hoc.courses`,
    ]);
    const scopes = toKnowledgeScopes(cohorts);
    const courseIds = new Map(scopes.courseIds.map((id) => [id.toString(), id]));
    for (const { id } of courses) courseIds.set(id.toString(), id);
    return this.searchKnowledgeDocuments({ ...scopes, courseIds: [...courseIds.values()] }, input.queryText, true);
  }

  /** Tài liệu khoá/lớp của một lớp mà kênh gọi đã xác thực (nhóm lớp, staff — H4). */
  async queryCohortKnowledgeDocuments(
    input: QueryCohortKnowledgeDocumentsInput,
  ): Promise<KnowledgeDocumentQueryResult> {
    const scope = await this.curriculumService.resolveKnowledgeScopeForCohort(input.cohortId);
    return this.searchKnowledgeDocuments(toKnowledgeScopes(scope ? [scope] : []), input.queryText);
  }

  private async searchKnowledgeDocuments(
    scopes: KnowledgeScopes,
    queryText: string,
    globalWithoutScope = false,
  ): Promise<KnowledgeDocumentQueryResult> {
    if (!globalWithoutScope && scopes.courseIds.length === 0 && scopes.cohortIds.length === 0) return { results: [] };
    const queryEmbedding = await this.embeddingClient.embedQuery(queryText);
    const chunks = await this.vectorStore.searchKnowledgeDocuments({
      queryEmbedding,
      courseIds: scopes.courseIds,
      cohortIds: scopes.cohortIds,
      // Q2: có ít nhất một phạm vi khoá/lớp (học viên có ghi danh active, hoặc lớp kênh gọi đã xác
      // thực), hoặc caller là nhân sự (`globalWithoutScope`) ⇒ được tra cả kiến thức chung.
      includeGlobal: true,
      topK: RAG_TOP_K,
    });
    const dat = chunks.filter((chunk) => chunk.similarityScore >= RAG_MIN_SIMILARITY_SCORE);
    const baiViet = await baiVietCuaTaiLieu(this.prisma, dat.map((chunk) => chunk.knowledgeDocumentId));
    return {
      results: dat
        // Đoạn của bài viết đã gỡ, đã tắt cờ Bé Thông hoặc bản kho đã xoá mềm (máy nạp chưa kịp xoá đoạn) không được trả.
        .filter((chunk) => baiViet.get(chunk.knowledgeDocumentId.toString())?.song !== false)
        .map((chunk) => ({
          document_id: chunk.knowledgeDocumentId.toString(),
          document_title: chunk.title,
          section_title: chunk.sectionTitle,
          content_chunk: chunk.contentChunk,
          citation: formatKnowledgeDocumentCitation(
            chunk,
            scopes.cohortCodes,
            baiViet.get(chunk.knowledgeDocumentId.toString())?.duongDan,
            process.env.HNCA_WEB_BASE_URL,
          ),
          similarity_score: chunk.similarityScore,
        })),
    };
  }

  private async queryAllowedKnowledge(cohortId: bigint, queryText: string): Promise<QueryKnowledgeResult> {
    // Bước 2 — §5/§6: actor CÓ active enrollment nhưng mọi session liên quan
    // đều locked/chưa release -> LOCKED_CURRICULUM_ACCESS (ưu tiên
    // NOT_ENROLLED đã kiểm ở trên trước, theo đúng thứ tự §6 đã quyết).
    const allowed = await this.curriculumService.resolveAllowedLessonsForRag(
      cohortId,
    );
    if (!allowed || allowed.allowedLessonIds.length === 0) {
      throw new HncaException({
        code: "LOCKED_CURRICULUM_ACCESS",
        message: "Curriculum knowledge is unavailable.",
      });
    }

    // Bước 3.
    const queryEmbedding = await this.embeddingClient.embedQuery(queryText);
    const chunks = await this.vectorStore.search({
      queryEmbedding,
      curriculumVersionId: allowed.curriculumVersionId,
      allowedLessonIds: allowed.allowedLessonIds,
      topK: RAG_TOP_K,
    });

    // Bước 4 — RAG-IMPL-05.
    const results = chunks
      .filter((chunk) => chunk.similarityScore >= RAG_MIN_SIMILARITY_SCORE)
      .map((chunk) => ({
        lesson_id: Number(chunk.lessonId),
        lesson_title: chunk.lessonTitle,
        section_title: chunk.sectionTitle,
        content_chunk: chunk.contentChunk,
        citation: formatCitation(chunk),
        similarity_score: chunk.similarityScore,
      }));

    return { results };
  }
}

function toKnowledgeScopes(
  rows: ReadonlyArray<{ cohortId: bigint; cohortCode: string; courseId: bigint }>,
): KnowledgeScopes {
  const courseIds = new Map<string, bigint>();
  const cohortIds = new Map<string, bigint>();
  const cohortCodes = new Map<string, string>();
  for (const row of rows) {
    courseIds.set(row.courseId.toString(), row.courseId);
    cohortIds.set(row.cohortId.toString(), row.cohortId);
    cohortCodes.set(row.cohortId.toString(), row.cohortCode);
  }
  return { courseIds: [...courseIds.values()], cohortIds: [...cohortIds.values()], cohortCodes };
}

/**
 * H7: `<tên tài liệu> (tài liệu khoá|lớp <mã>|kiến thức chung) — tr. N`; tệp chữ thuần không có trang.
 * Bài viết của mục Tài liệu (`baiVietDuongDan` có giá trị — mã bài viết thường hoặc slug): tên bài, xuống dòng, link đủ tên
 * miền `<HNCA_WEB_BASE_URL>/tai-lieu/<đường dẫn>` để bấm được cả trên Zalo (`.ai/DC-tach-bai-doi-khoi-repo.md`). Thiếu tên
 * miền ⇒ `/tai-lieu/<đường dẫn>`.
 */
export function formatKnowledgeDocumentCitation(
  chunk: KnowledgeDocumentChunkResult,
  cohortCodes: ReadonlyMap<string, string>,
  baiVietDuongDan?: string,
  webBaseUrl?: string,
): string {
  if (baiVietDuongDan !== undefined) return `${chunk.title}\n${linkBaiViet(baiVietDuongDan, webBaseUrl)}`;
  const code = chunk.cohortId == null ? undefined : cohortCodes.get(chunk.cohortId.toString());
  const kind =
    chunk.scope === "global"
      ? "kiến thức chung"
      : chunk.scope === "course"
        ? "tài liệu khoá"
        : code
          ? `tài liệu lớp ${code}`
          : "tài liệu lớp";
  const page = chunk.page == null ? "" : ` — tr. ${chunk.page}`;
  return `${chunk.title} (${kind})${page}`;
}

function linkBaiViet(duongDan: string, webBaseUrl: string | undefined): string {
  const path = `tai-lieu/${encodeURIComponent(duongDan)}`;
  if (webBaseUrl === undefined || webBaseUrl.trim() === "") return `/${path}`;
  const base = webBaseUrl.endsWith("/") ? webBaseUrl : `${webBaseUrl}/`;
  return new URL(path, base).toString();
}
