import type { ConfigService } from "@nestjs/config";
import { QdrantClient } from "@qdrant/js-client-rest";
import type { EnvConfig } from "../../common/config/env.schema";
import {
  CURRICULUM_CHUNKS_COLLECTION,
  KNOWLEDGE_DOCUMENT_SOURCE,
  QdrantVectorStoreAdapter,
} from "./qdrant-vector-store.adapter";

/**
 * Filter phạm vi tài liệu khoá/lớp chạy trên Qdrant THẬT (`.ai/DC-be-thong-tai-lieu-khoa-lop.md`
 * §4): cấu trúc `must source + should(course any C | cohort any K)` phải được Qdrant hiểu đúng
 * như ý, không chỉ đúng hình dạng JSON.
 *
 * Cần `TEST_QDRANT_URL` trỏ Qdrant dùng cho test (CI: service container của job `api`). Test tự
 * tạo collection `curriculum_chunks` và xoá nó khi xong; collection đã có sẵn ⇒ dừng, không đụng.
 */
const TEST_QDRANT_URL = process.env.TEST_QDRANT_URL;

if (!TEST_QDRANT_URL) {
  throw new Error("rag-knowledge-documents.qdrant.integration.spec.ts requires TEST_QDRANT_URL; do not skip this test.");
}
if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(TEST_QDRANT_URL)) {
  throw new Error("TEST_QDRANT_URL phải là Qdrant cục bộ (localhost/127.0.0.1); từ chối chạy.");
}

const COURSE_A = 9_101;
const COURSE_B = 9_102;
const K01 = 9_201;
const K02 = 9_202;
const VECTOR = [0.3, 0.5, 0.8];

function makeConfigService(): ConfigService<EnvConfig, true> {
  return {
    get: (key: string) => (key === "QDRANT_URL" ? TEST_QDRANT_URL : undefined),
  } as unknown as ConfigService<EnvConfig, true>;
}

function docPoint(id: number, title: string, scope: "course" | "cohort" | "global", courseId: number | null, cohortId: number | null) {
  return {
    id,
    vector: VECTOR,
    payload: {
      source: KNOWLEDGE_DOCUMENT_SOURCE,
      knowledge_document_id: id,
      scope,
      course_id: courseId,
      cohort_id: cohortId,
      title,
      section_title: "Trang 1",
      content_chunk: `Nội dung ${title}`,
      page: 1,
    },
  };
}

describe("QdrantVectorStoreAdapter.searchKnowledgeDocuments — Qdrant thật", () => {
  const client = new QdrantClient({ url: TEST_QDRANT_URL });
  const adapter = new QdrantVectorStoreAdapter(makeConfigService());
  let created = false;

  beforeAll(async () => {
    const { exists } = await client.collectionExists(CURRICULUM_CHUNKS_COLLECTION);
    if (exists) {
      throw new Error(`Qdrant test đã có collection ${CURRICULUM_CHUNKS_COLLECTION}; không ghi đè dữ liệu có sẵn.`);
    }
    await client.createCollection(CURRICULUM_CHUNKS_COLLECTION, { vectors: { size: VECTOR.length, distance: "Cosine" } });
    created = true;
    await client.upsert(CURRICULUM_CHUNKS_COLLECTION, {
      wait: true,
      points: [
        docPoint(1, "Sổ tay khoá A", "course", COURSE_A, null),
        docPoint(2, "Ghi chú riêng K01", "cohort", null, K01),
        docPoint(3, "Ghi chú riêng K02", "cohort", null, K02),
        docPoint(4, "Sổ tay khoá B", "course", COURSE_B, null),
        // Dòng lệch phạm vi (cohort_id của K02 nhưng scope=course): nhánh course không được nhận nó.
        docPoint(5, "Lệch phạm vi", "course", null, K02),
        docPoint(7, "Kiến thức chung", "global", null, null),
        {
          id: 6,
          vector: VECTOR,
          payload: { curriculum_version_id: 1, lesson_id: 1, lesson_title: "Bài 1", section_title: "Trang 1", content_chunk: "Bài học", page_number: 1 },
        },
      ],
    });
  }, 30_000);

  afterAll(async () => {
    if (created) await client.deleteCollection(CURRICULUM_CHUNKS_COLLECTION);
  });

  async function titles(courseIds: bigint[], cohortIds: bigint[], includeGlobal = false): Promise<string[]> {
    const rows = await adapter.searchKnowledgeDocuments({ queryEmbedding: VECTOR, courseIds, cohortIds, includeGlobal, topK: 20 });
    return rows.map((row) => row.title).sort();
  }

  test("học viên K02: tài liệu khoá A + riêng K02, không K01, không khoá B, không chunk bài học", async () => {
    expect(await titles([BigInt(COURSE_A)], [BigInt(K02)])).toEqual(["Ghi chú riêng K02", "Sổ tay khoá A"]);
  });

  test("học viên K01: tài liệu khoá A + riêng K01", async () => {
    expect(await titles([BigInt(COURSE_A)], [BigInt(K01)])).toEqual(["Ghi chú riêng K01", "Sổ tay khoá A"]);
  });

  test("chỉ có nhánh lớp: không trả tài liệu khoá nào", async () => {
    expect(await titles([], [BigInt(K02)])).toEqual(["Ghi chú riêng K02"]);
  });

  test("includeGlobal: kèm tài liệu kiến thức chung, phạm vi khoá/lớp vẫn như cũ", async () => {
    expect(await titles([BigInt(COURSE_A)], [BigInt(K02)], true)).toEqual([
      "Ghi chú riêng K02",
      "Kiến thức chung",
      "Sổ tay khoá A",
    ]);
  });

  test("chunk global map được: scope=global, không course_id/cohort_id", async () => {
    const rows = await adapter.searchKnowledgeDocuments({
      queryEmbedding: VECTOR, courseIds: [], cohortIds: [BigInt(K02)], includeGlobal: true, topK: 20,
    });
    const global = rows.find((row) => row.title === "Kiến thức chung");
    expect(global).toMatchObject({ scope: "global", courseId: null, cohortId: null });
  });
});
