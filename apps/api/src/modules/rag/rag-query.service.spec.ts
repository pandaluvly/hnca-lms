import type { PrismaService } from "../../common/database/prisma.service";
import type { HncaException } from "../../common/exceptions/hnca.exception";
import type { CurriculumService } from "../curriculum/curriculum.service";
import type { RagAllowedLessonsRecord } from "../curriculum/curriculum.types";
import type { EnrollmentService } from "../enrollment/enrollment.service";
import { RAG_MIN_SIMILARITY_SCORE, RAG_TOP_K } from "./rag.constants";
import { formatKnowledgeDocumentCitation, RagQueryService } from "./rag-query.service";
import type {
  EmbeddingClient,
  KnowledgeDocumentChunkResult,
  RagChunkSearchResult,
  VectorStoreAdapter,
} from "./rag.types";

/**
 * `RagQueryService` KHÔNG mở `prisma.$transaction` (Read-only Query
 * Dispatch, §7.1) — mock `PrismaService` chỉ cần thoả structural type cho
 * `EnrollmentService.hasActiveEnrollment(tx, ...)` và có `$queryRaw` (tra đường dẫn bài viết của tài liệu kho), không cần `$transaction`.
 */
function makePrisma(baiViet: Array<{ id: string; duong_dan: string; song: boolean }> = []): PrismaService {
  return { $queryRaw: jest.fn().mockResolvedValue(baiViet) } as unknown as PrismaService;
}

function makeEnrollmentService(
  overrides: Partial<Record<keyof EnrollmentService, jest.Mock>> = {},
): EnrollmentService {
  return {
    hasActiveEnrollment: jest.fn().mockResolvedValue(true),
    ...overrides,
  } as unknown as EnrollmentService;
}

function makeCurriculumService(
  overrides: Partial<Record<keyof CurriculumService, jest.Mock>> = {},
): CurriculumService {
  return {
    resolveAllowedLessonsForRag: jest.fn().mockResolvedValue({
      curriculumVersionId: 70n,
      allowedLessonIds: [301n, 302n],
    } as RagAllowedLessonsRecord),
    ...overrides,
  } as unknown as CurriculumService;
}

function makeVectorStore(
  overrides: Partial<Record<keyof VectorStoreAdapter, jest.Mock>> = {},
): VectorStoreAdapter {
  return {
    search: jest.fn().mockResolvedValue([]),
    ...overrides,
  } as unknown as VectorStoreAdapter;
}

function makeEmbeddingClient(
  overrides: Partial<Record<keyof EmbeddingClient, jest.Mock>> = {},
): EmbeddingClient {
  return {
    embedQuery: jest.fn().mockResolvedValue([0.1, 0.2, 0.3]),
    ...overrides,
  } as unknown as EmbeddingClient;
}

function makeChunk(overrides: Partial<RagChunkSearchResult> = {}): RagChunkSearchResult {
  return {
    chunkId: "chunk-1",
    curriculumVersionId: 70n,
    lessonId: 301n,
    lessonTitle: "Buổi 3: Prompt Engineering",
    sessionNumber: 3,
    resourceId: 10n,
    resourceType: "video_transcript",
    sectionTitle: "Phút 05:00 – 06:30",
    contentChunk: "Prompt engineering là...",
    pageNumber: null,
    videoTimestampSeconds: 300,
    similarityScore: 0.8,
    ...overrides,
  };
}

describe("RagQueryService.queryKnowledge (API-BOT-24, §5 SPEC-rag)", () => {
  it("0 active enrollment -> NOT_ENROLLED, KHÔNG gọi bước 2/3 (curriculum/vectorStore/embedding)", async () => {
    const enrollmentService = makeEnrollmentService({
      hasActiveEnrollment: jest.fn().mockResolvedValue(false),
    });
    const curriculumService = makeCurriculumService();
    const vectorStore = makeVectorStore();
    const embeddingClient = makeEmbeddingClient();
    const service = new RagQueryService(
      makePrisma(),
      enrollmentService,
      curriculumService,
      vectorStore,
      embeddingClient,
    );

    await expect(
      service.queryKnowledge({ actorUserId: 42n, cohortId: 7n, queryText: "q" }),
    ).rejects.toMatchObject({ code: "NOT_ENROLLED" } as Partial<HncaException>);

    expect(curriculumService.resolveAllowedLessonsForRag).not.toHaveBeenCalled();
    expect(embeddingClient.embedQuery).not.toHaveBeenCalled();
    expect(vectorStore.search).not.toHaveBeenCalled();
  });

  it("curriculum facade trả null (cohort không tồn tại) -> LOCKED_CURRICULUM_ACCESS, KHÔNG gọi Qdrant (RAG-EMPTY-01)", async () => {
    const curriculumService = makeCurriculumService({
      resolveAllowedLessonsForRag: jest.fn().mockResolvedValue(null),
    });
    const vectorStore = makeVectorStore();
    const embeddingClient = makeEmbeddingClient();
    const service = new RagQueryService(
      makePrisma(),
      makeEnrollmentService(),
      curriculumService,
      vectorStore,
      embeddingClient,
    );

    await expect(
      service.queryKnowledge({ actorUserId: 42n, cohortId: 999n, queryText: "q" }),
    ).rejects.toMatchObject({ code: "LOCKED_CURRICULUM_ACCESS" } as Partial<HncaException>);

    expect(embeddingClient.embedQuery).not.toHaveBeenCalled();
    expect(vectorStore.search).not.toHaveBeenCalled();
  });

  it("allowedLessonIds rỗng (mọi session locked/chưa release) -> LOCKED_CURRICULUM_ACCESS, KHÔNG gọi Qdrant với filter rỗng", async () => {
    const curriculumService = makeCurriculumService({
      resolveAllowedLessonsForRag: jest.fn().mockResolvedValue({
        curriculumVersionId: 70n,
        allowedLessonIds: [],
      } as RagAllowedLessonsRecord),
    });
    const vectorStore = makeVectorStore();
    const embeddingClient = makeEmbeddingClient();
    const service = new RagQueryService(
      makePrisma(),
      makeEnrollmentService(),
      curriculumService,
      vectorStore,
      embeddingClient,
    );

    await expect(
      service.queryKnowledge({ actorUserId: 42n, cohortId: 7n, queryText: "q" }),
    ).rejects.toMatchObject({ code: "LOCKED_CURRICULUM_ACCESS" } as Partial<HncaException>);

    expect(embeddingClient.embedQuery).not.toHaveBeenCalled();
    expect(vectorStore.search).not.toHaveBeenCalled();
  });

  it("happy path: embed query_text, gọi VectorStoreAdapter.search với đúng pre-filter (RAG-IMPL-02) + topK, map citation", async () => {
    const embedding = [0.1, 0.2, 0.3];
    const enrollmentService = makeEnrollmentService();
    const curriculumService = makeCurriculumService({
      resolveAllowedLessonsForRag: jest.fn().mockResolvedValue({
        curriculumVersionId: 70n,
        allowedLessonIds: [301n, 302n],
      } as RagAllowedLessonsRecord),
    });
    const chunk = makeChunk();
    const vectorStore = makeVectorStore({
      search: jest.fn().mockResolvedValue([chunk]),
    });
    const embeddingClient = makeEmbeddingClient({
      embedQuery: jest.fn().mockResolvedValue(embedding),
    });
    const service = new RagQueryService(
      makePrisma(),
      enrollmentService,
      curriculumService,
      vectorStore,
      embeddingClient,
    );

    const result = await service.queryKnowledge({
      actorUserId: 42n,
      cohortId: 7n,
      queryText: "prompt engineering là gì",
    });

    expect(enrollmentService.hasActiveEnrollment).toHaveBeenCalledWith(
      expect.anything(),
      42n,
      7n,
    );
    expect(embeddingClient.embedQuery).toHaveBeenCalledWith("prompt engineering là gì");
    expect(vectorStore.search).toHaveBeenCalledWith({
      queryEmbedding: embedding,
      curriculumVersionId: 70n,
      allowedLessonIds: [301n, 302n],
      topK: RAG_TOP_K,
    });
    expect(result).toEqual({
      results: [
        {
          lesson_id: 301,
          lesson_title: "Buổi 3: Prompt Engineering",
          section_title: "Phút 05:00 – 06:30",
          content_chunk: "Prompt engineering là...",
          citation: "[Bài 3: Buổi 3: Prompt Engineering - Phút 05:00]",
          similarity_score: 0.8,
        },
      ],
    });
  });

  it("RAG-IMPL-05: lọc chunk có similarity_score < ngưỡng, KHÔNG hạ ngưỡng để tránh trả rỗng", async () => {
    const belowThreshold = makeChunk({
      chunkId: "chunk-below",
      similarityScore: RAG_MIN_SIMILARITY_SCORE - 0.01,
    });
    const atThreshold = makeChunk({
      chunkId: "chunk-at",
      similarityScore: RAG_MIN_SIMILARITY_SCORE,
    });
    const aboveThreshold = makeChunk({
      chunkId: "chunk-above",
      similarityScore: RAG_MIN_SIMILARITY_SCORE + 0.2,
    });
    const vectorStore = makeVectorStore({
      search: jest.fn().mockResolvedValue([belowThreshold, atThreshold, aboveThreshold]),
    });
    const service = new RagQueryService(
      makePrisma(),
      makeEnrollmentService(),
      makeCurriculumService(),
      vectorStore,
      makeEmbeddingClient(),
    );

    const result = await service.queryKnowledge({
      actorUserId: 42n,
      cohortId: 7n,
      queryText: "q",
    });

    expect(result.results).toHaveLength(2);
    expect(result.results.map((r) => r.similarity_score)).toEqual(
      expect.arrayContaining([RAG_MIN_SIMILARITY_SCORE, RAG_MIN_SIMILARITY_SCORE + 0.2]),
    );
  });

  it("0 chunk vượt ngưỡng similarity -> results rỗng (KHÔNG throw — 0 kết quả vẫn là response 200 hợp lệ)", async () => {
    const vectorStore = makeVectorStore({
      search: jest
        .fn()
        .mockResolvedValue([makeChunk({ similarityScore: RAG_MIN_SIMILARITY_SCORE - 0.1 })]),
    });
    const service = new RagQueryService(
      makePrisma(),
      makeEnrollmentService(),
      makeCurriculumService(),
      vectorStore,
      makeEmbeddingClient(),
    );

    await expect(
      service.queryKnowledge({ actorUserId: 42n, cohortId: 7n, queryText: "q" }),
    ).resolves.toEqual({ results: [] });
  });

  it("group cohort query preserves the released-lesson lock while skipping only actor enrollment", async () => {
    const enrollmentService = makeEnrollmentService();
    const curriculumService = makeCurriculumService({
      resolveAllowedLessonsForRag: jest.fn().mockResolvedValue({ curriculumVersionId: 7n, allowedLessonIds: [] }),
    });
    const embeddingClient = makeEmbeddingClient();
    const vectorStore = makeVectorStore();
    const service = new RagQueryService(makePrisma(), enrollmentService, curriculumService, vectorStore, embeddingClient);

    await expect(service.queryCohortKnowledge({ cohortId: 7n, queryText: "hỏi" })).rejects.toMatchObject({
      code: "LOCKED_CURRICULUM_ACCESS",
    });
    expect(enrollmentService.hasActiveEnrollment).not.toHaveBeenCalled();
    expect(embeddingClient.embedQuery).not.toHaveBeenCalled();
    expect(vectorStore.search).not.toHaveBeenCalled();
  });
});

describe("formatKnowledgeDocumentCitation (H7)", () => {
  const base = {
    knowledgeDocumentId: 1n,
    courseId: null,
    cohortId: null,
    title: "Sổ tay",
    sectionTitle: "Trang 2",
    contentChunk: "x",
    similarityScore: 0.9,
  };

  it("tài liệu khoá có trang", () => {
    expect(formatKnowledgeDocumentCitation({ ...base, scope: "course", courseId: 3n, page: 2 }, new Map())).toBe(
      "Sổ tay (tài liệu khoá) — tr. 2",
    );
  });

  it("tài liệu lớp ghi mã lớp; tệp chữ không có trang", () => {
    expect(
      formatKnowledgeDocumentCitation({ ...base, scope: "cohort", cohortId: 12n, page: null }, new Map([["12", "K02"]])),
    ).toBe("Sổ tay (tài liệu lớp K02)");
  });

  it("tài liệu kiến thức chung", () => {
    expect(formatKnowledgeDocumentCitation({ ...base, scope: "global", page: 1 }, new Map())).toBe(
      "Sổ tay (kiến thức chung) — tr. 1",
    );
  });

  it("bài viết của mục Tài liệu: tên bài, xuống dòng, link đủ tên miền (.ai/DC-tach-bai-doi-khoi-repo.md D3)", () => {
    const chunk = { ...base, title: "AI tạo sinh là gì", scope: "global" as const, page: null };
    expect(formatKnowledgeDocumentCitation(chunk, new Map(), "ai-tao-sinh-la-gi", "https://app.hungnghiepcungai.com")).toBe(
      "AI tạo sinh là gì\nhttps://app.hungnghiepcungai.com/tai-lieu/ai-tao-sinh-la-gi",
    );
    expect(formatKnowledgeDocumentCitation(chunk, new Map(), "ai-tao-sinh-la-gi", "https://app.hungnghiepcungai.com/")).toBe(
      "AI tạo sinh là gì\nhttps://app.hungnghiepcungai.com/tai-lieu/ai-tao-sinh-la-gi",
    );
  });

  it("bài viết khi thiếu tên miền web ⇒ đường dẫn /tai-lieu/<đường dẫn>", () => {
    const chunk = { ...base, title: "Cách viết đề bài", scope: "global" as const, page: null };
    expect(formatKnowledgeDocumentCitation(chunk, new Map(), "cach-viet-de-bai")).toBe("Cách viết đề bài\n/tai-lieu/cach-viet-de-bai");
    expect(formatKnowledgeDocumentCitation(chunk, new Map(), "cach-viet-de-bai", "  ")).toBe("Cách viết đề bài\n/tai-lieu/cach-viet-de-bai");
  });

  it("tài liệu không phải bài viết giữ cách ghi theo phạm vi, không có link", () => {
    expect(formatKnowledgeDocumentCitation({ ...base, scope: "global", page: null }, new Map(), undefined, "https://app.hungnghiepcungai.com")).toBe(
      "Sổ tay (kiến thức chung)",
    );
  });
});

describe("RagQueryService.queryKnowledgeDocuments — tài liệu nguồn bài viết (H15)", () => {
  const doc = (id: bigint, title: string): KnowledgeDocumentChunkResult => ({
    knowledgeDocumentId: id,
    scope: "global",
    courseId: null,
    cohortId: null,
    title,
    sectionTitle: "Mở đầu",
    contentChunk: `Nội dung của ${title}`,
    page: null,
    similarityScore: 0.9,
  });

  async function chay(baiViet: Array<{ id: string; duong_dan: string; song: boolean }>, chunks: KnowledgeDocumentChunkResult[]) {
    const service = new RagQueryService(
      makePrisma(baiViet),
      makeEnrollmentService({ listActiveKnowledgeScopes: jest.fn().mockResolvedValue([{ courseId: 3n, cohortId: 5n, cohortCode: "K01" }]) }),
      makeCurriculumService(),
      makeVectorStore({ searchKnowledgeDocuments: jest.fn().mockResolvedValue(chunks) }),
      makeEmbeddingClient(),
    );
    return service.queryKnowledgeDocuments({ actorUserId: 42n, queryText: "q" });
  }

  it("đoạn của bài viết còn sống mang link đủ tên miền lấy từ HNCA_WEB_BASE_URL, đoạn tài liệu khác giữ trích dẫn cũ", async () => {
    const truoc = process.env.HNCA_WEB_BASE_URL;
    process.env.HNCA_WEB_BASE_URL = "https://web.hnca.test";
    try {
      const { results } = await chay([{ id: "7", duong_dan: "cach-viet-de-bai", song: true }, { id: "9", duong_dan: "n1", song: true }], [doc(7n, "Cách viết đề bài"), doc(9n, "AI tạo sinh là gì"), doc(8n, "Sổ tay")]);
      expect(results.map((r) => r.citation)).toEqual([
        "Cách viết đề bài\nhttps://web.hnca.test/tai-lieu/cach-viet-de-bai",
        "AI tạo sinh là gì\nhttps://web.hnca.test/tai-lieu/n1",
        "Sổ tay (kiến thức chung)",
      ]);
    } finally {
      if (truoc === undefined) delete process.env.HNCA_WEB_BASE_URL;
      else process.env.HNCA_WEB_BASE_URL = truoc;
    }
  });

  it("đoạn của bài viết đã gỡ, tắt cờ hoặc bản kho đã xoá mềm bị bỏ khỏi kết quả", async () => {
    const { results } = await chay([{ id: "7", duong_dan: "bai-da-go", song: false }], [doc(7n, "Bài đã gỡ"), doc(8n, "Sổ tay")]);
    expect(results.map((r) => r.document_id)).toEqual(["8"]);
  });
});

describe("RagQueryService.queryAllKnowledgeDocuments — nhân sự tra mọi tài liệu kho (.ai/DC-be-thong-staff-tra-moi-tai-lieu.md)", () => {
  function setup(cohorts: Array<{ cohortId: bigint; cohortCode: string; courseId: bigint }>, courses: Array<{ id: bigint }>) {
    const $queryRaw = jest
      .fn()
      .mockResolvedValueOnce(cohorts)
      .mockResolvedValueOnce(courses)
      .mockResolvedValue([]);
    const searchKnowledgeDocuments = jest.fn().mockResolvedValue([
      {
        knowledgeDocumentId: 9n,
        scope: "cohort",
        courseId: null,
        cohortId: 5n,
        title: "Sổ tay lớp",
        sectionTitle: "Mở đầu",
        contentChunk: "Nội dung",
        page: null,
        similarityScore: 0.9,
      } satisfies KnowledgeDocumentChunkResult,
    ]);
    const listActiveKnowledgeScopes = jest.fn();
    const service = new RagQueryService(
      { $queryRaw } as unknown as PrismaService,
      makeEnrollmentService({ listActiveKnowledgeScopes }),
      makeCurriculumService(),
      makeVectorStore({ searchKnowledgeDocuments }),
      makeEmbeddingClient(),
    );
    return { service, searchKnowledgeDocuments, listActiveKnowledgeScopes };
  }

  it("phạm vi gồm mọi lớp, mọi khoá (kể cả khoá chưa có lớp) và kiến thức chung; không đọc ghi danh", async () => {
    const { service, searchKnowledgeDocuments, listActiveKnowledgeScopes } = setup(
      [
        { cohortId: 5n, cohortCode: "K01", courseId: 3n },
        { cohortId: 6n, cohortCode: "K02", courseId: 3n },
      ],
      [{ id: 3n }, { id: 4n }],
    );

    const { results } = await service.queryAllKnowledgeDocuments({ queryText: "q" });

    const params = searchKnowledgeDocuments.mock.calls[0]![0];
    expect(params.cohortIds).toEqual([5n, 6n]);
    expect([...params.courseIds].sort()).toEqual([3n, 4n]);
    expect(params.includeGlobal).toBe(true);
    expect(listActiveKnowledgeScopes).not.toHaveBeenCalled();
    expect(results.map((r) => r.citation)).toEqual(["Sổ tay lớp (tài liệu lớp K01)"]);
  });

  it("chưa có khoá, lớp nào ⇒ vẫn tra kiến thức chung, không trả rỗng sớm", async () => {
    const { service, searchKnowledgeDocuments } = setup([], []);

    await service.queryAllKnowledgeDocuments({ queryText: "q" });

    expect(searchKnowledgeDocuments).toHaveBeenCalledWith(expect.objectContaining({ courseIds: [], cohortIds: [], includeGlobal: true }));
  });
});
