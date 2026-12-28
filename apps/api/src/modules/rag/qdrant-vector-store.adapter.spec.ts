import type { ConfigService } from "@nestjs/config";
import type { EnvConfig } from "../../common/config/env.schema";
import type { HncaException } from "../../common/exceptions/hnca.exception";
import { buildKnowledgeDocumentFilter, KNOWLEDGE_DOCUMENT_SOURCE, QdrantVectorStoreAdapter } from "./qdrant-vector-store.adapter";
import type { VectorSearchParams } from "./rag.types";

/**
 * `QdrantVectorStoreAdapter` gọi `new QdrantClient(...)` ở constructor — mock
 * nguyên module `@qdrant/js-client-rest`, giữ shape `client.query(...)` trả
 * `{ points: [...] }` như SDK thật (`@qdrant/js-client-rest@1.19.0`, dùng
 * `query()` — KHÔNG dùng `search()` đã deprecated).
 */
const query = jest.fn();
const QdrantClientCtor = jest.fn().mockImplementation(() => ({ query }));

// `jest.mock` bị hoist lên ĐẦU file (trước cả khai báo `const QdrantClientCtor`)
// — factory này chạy khi `QdrantClientCtor` còn trong TDZ, nên KHÔNG được đọc
// thẳng biến ở đây (ReferenceError). Đồng thời `new QdrantClient(...)` ở
// production code cần [[Construct]] thật — arrow function không có. Giải
// pháp: `function` expression thường (constructable), nhưng CHỈ đọc
// `QdrantClientCtor` bên TRONG thân hàm — closure lazy, chỉ evaluate lúc gọi
// `new QdrantClient(...)` thật (sau khi mọi top-level code, kể cả khai báo
// `const QdrantClientCtor`, đã chạy xong).
jest.mock("@qdrant/js-client-rest", () => ({
  QdrantClient: function (...args: unknown[]) {
    return QdrantClientCtor(...args);
  },
}));

function makeConfigService(): ConfigService<EnvConfig, true> {
  return {
    get: jest.fn((key: string) => {
      if (key === "QDRANT_URL") return "http://qdrant-test:6333";
      if (key === "QDRANT_API_KEY") return undefined;
      throw new Error(`unexpected config key in test: ${key}`);
    }),
  } as unknown as ConfigService<EnvConfig, true>;
}

const BASE_PARAMS: VectorSearchParams = {
  queryEmbedding: [0.1, 0.2, 0.3],
  curriculumVersionId: 70n,
  allowedLessonIds: [301n, 302n],
  topK: 5,
};

function makePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    chunk_id: "chunk-1",
    curriculum_version_id: 70,
    lesson_id: 301,
    lesson_title: "Buổi 3: Prompt Engineering",
    session_number: 3,
    resource_id: 10,
    resource_type: "video_transcript",
    section_title: "Phút 05:00 – 06:30",
    content_chunk: "Prompt engineering là...",
    page_number: null,
    video_timestamp_seconds: 300,
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  query.mockResolvedValue({ points: [] });
});

describe("QdrantVectorStoreAdapter.search (RAG-IMPL-02, §5 bước 3 SPEC-rag)", () => {
  it("pre-filter curriculum_version_id + lesson_id ANY (...) nằm TRONG filter, limit = topK", async () => {
    const adapter = new QdrantVectorStoreAdapter(makeConfigService());

    await adapter.search(BASE_PARAMS);

    expect(QdrantClientCtor).toHaveBeenCalledWith({
      url: "http://qdrant-test:6333",
      apiKey: undefined,
    });
    expect(query).toHaveBeenCalledWith("curriculum_chunks", {
      query: BASE_PARAMS.queryEmbedding,
      filter: {
        must: [
          { key: "curriculum_version_id", match: { value: 70 } },
          { key: "lesson_id", match: { any: [301, 302] } },
        ],
      },
      with_payload: true,
      limit: 5,
    });
  });

  it("map đúng point Qdrant -> RagChunkSearchResult, similarity = score TRỰC TIẾP (không đổi 1 - distance như LanceDB cũ)", async () => {
    query.mockResolvedValue({
      points: [{ id: "uuid-1", score: 0.8, payload: makePayload() }],
    });
    const adapter = new QdrantVectorStoreAdapter(makeConfigService());

    const result = await adapter.search(BASE_PARAMS);

    expect(result).toEqual([
      {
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
      },
    ]);
  });

  it("resource_type lạ/không hợp lệ (dữ liệu ingest hỏng) -> null, KHÔNG throw", async () => {
    query.mockResolvedValue({
      points: [{ id: "uuid-1", score: 0.5, payload: makePayload({ resource_type: "unknown_type" }) }],
    });
    const adapter = new QdrantVectorStoreAdapter(makeConfigService());

    const result = await adapter.search(BASE_PARAMS);

    expect(result[0]?.resourceType).toBeNull();
  });

  it("resource_id null (chunk không gắn resource cụ thể) -> giữ null, không toBigInt(null)", async () => {
    query.mockResolvedValue({
      points: [{ id: "uuid-1", score: 0.5, payload: makePayload({ resource_id: null }) }],
    });
    const adapter = new QdrantVectorStoreAdapter(makeConfigService());

    const result = await adapter.search(BASE_PARAMS);

    expect(result[0]?.resourceId).toBeNull();
  });

  it("QdrantClient dựng 1 LẦN DUY NHẤT ở constructor, tái dùng cho các lần search sau", async () => {
    const adapter = new QdrantVectorStoreAdapter(makeConfigService());

    await adapter.search(BASE_PARAMS);
    await adapter.search(BASE_PARAMS);

    expect(QdrantClientCtor).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("CHAOS-QDRANT-01 (lớp UNIT, §9 SPEC-testing): client.query throw (vd collection chưa tồn tại vì chưa ingest lần nào) -> INTERNAL_SERVER_ERROR, KHÔNG leak lỗi gốc", async () => {
    query.mockRejectedValue(new Error("Collection `curriculum_chunks` doesn't exist"));
    const adapter = new QdrantVectorStoreAdapter(makeConfigService());

    await expect(adapter.search(BASE_PARAMS)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    } as Partial<HncaException>);
  });

  it("payload ingest hỏng (curriculum_version_id kiểu lạ) khiến mapPoint throw -> vẫn INTERNAL_SERVER_ERROR, KHÔNG leak Error thô ra ngoài (panda-review 2026-08-22)", async () => {
    query.mockResolvedValue({
      points: [{ id: "uuid-1", score: 0.5, payload: makePayload({ curriculum_version_id: { bad: "shape" } }) }],
    });
    const adapter = new QdrantVectorStoreAdapter(makeConfigService());

    await expect(adapter.search(BASE_PARAMS)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    } as Partial<HncaException>);
  });
});

describe("buildKnowledgeDocumentFilter", () => {
  it("chỉ có lớp ⇒ chỉ nhánh cohort, không có nhánh course", () => {
    expect(buildKnowledgeDocumentFilter([], [5n], false)).toEqual({
      must: [
        { key: "source", match: { value: KNOWLEDGE_DOCUMENT_SOURCE } },
        {
          should: [
            {
              must: [
                { key: "scope", match: { value: "cohort" } },
                { key: "cohort_id", match: { any: [5] } },
              ],
            },
          ],
        },
      ],
    });
  });

  it("includeGlobal ⇒ thêm nhánh scope=global, không kèm điều kiện id", () => {
    expect(buildKnowledgeDocumentFilter([], [5n], true)).toEqual({
      must: [
        { key: "source", match: { value: KNOWLEDGE_DOCUMENT_SOURCE } },
        {
          should: [
            {
              must: [
                { key: "scope", match: { value: "cohort" } },
                { key: "cohort_id", match: { any: [5] } },
              ],
            },
            { must: [{ key: "scope", match: { value: "global" } }] },
          ],
        },
      ],
    });
  });

  it("phạm vi rỗng cả hai, không global ⇒ ném, không bao giờ dựng filter chỉ có source", () => {
    expect(() => buildKnowledgeDocumentFilter([], [], false)).toThrow();
  });
});
