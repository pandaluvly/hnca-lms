import { describe, it } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import type { QdrantClient } from "@qdrant/js-client-rest";
import { QdrantWriter, type NewChunkRow } from "./qdrant-writer.js";

/**
 * `apps/ingestion` là ESM chạy `tsx --test` (node:test thuần) — không có
 * jest, không mock module `@qdrant/js-client-rest` được. Dùng overload thứ 2
 * của `QdrantWriter` constructor (nhận thẳng client) để tiêm fake client xây
 * bằng `t.mock.fn()` (MockTracker của node:test, ổn định từ Node 20).
 */
// Mọi mock fn khai `(...args: unknown[])` dù không dùng tham số — nếu để
// zero-arg, `t.mock.fn` suy `.mock.calls[i].arguments` thành tuple RỖNG
// (TS2352 khi ép kiểu về `[string, ...]` trong test bên dưới).
interface FakeClientOverrides {
  collectionExists?: (...args: unknown[]) => Promise<{ exists: boolean }>;
  scroll?: (...args: unknown[]) => Promise<{ points: unknown[] }>;
}

function makeFakeClient(t: TestContext, overrides: FakeClientOverrides = {}) {
  const collectionExists = t.mock.fn(
    overrides.collectionExists ?? (async (..._args: unknown[]) => ({ exists: false })),
  );
  const createCollection = t.mock.fn(async (..._args: unknown[]) => undefined);
  const createPayloadIndex = t.mock.fn(async (..._args: unknown[]) => undefined);
  const scroll = t.mock.fn(overrides.scroll ?? (async (..._args: unknown[]) => ({ points: [] })));
  const del = t.mock.fn(async (..._args: unknown[]) => undefined);
  const upsert = t.mock.fn(async (..._args: unknown[]) => undefined);
  const client = {
    collectionExists,
    createCollection,
    createPayloadIndex,
    scroll,
    delete: del,
    upsert,
  } as unknown as QdrantClient;
  return { client, collectionExists, createCollection, createPayloadIndex, scroll, delete: del, upsert };
}

function makeRow(overrides: Partial<NewChunkRow> = {}): NewChunkRow {
  return {
    chunkId: "chunk-1",
    vector: [0.1, 0.2, 0.3],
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
    releasePolicySnapshot: "released",
    ingestedAt: "2026-08-22T00:00:00.000Z",
    contentHash: "abc123",
    ...overrides,
  };
}

describe("QdrantWriter.findExistingChunksForResource", () => {
  it("collection chưa từng tạo -> [] , KHÔNG gọi scroll", async (t) => {
    const fake = makeFakeClient(t);
    const writer = new QdrantWriter(fake.client);

    const result = await writer.findExistingChunksForResource(10n);

    assert.deepEqual(result, []);
    assert.equal(fake.scroll.mock.callCount(), 0);
  });

  it("collection đã tồn tại -> filter đúng resource_id, map point -> ExistingChunkRow", async (t) => {
    const fake = makeFakeClient(t, {
      collectionExists: async () => ({ exists: true }),
      scroll: async () => ({
        points: [{ id: "uuid-1", payload: { chunk_id: "chunk-1", content_hash: "abc123" }, vector: [0.1, 0.2] }],
      }),
    });
    const writer = new QdrantWriter(fake.client);

    const result = await writer.findExistingChunksForResource(10n);

    assert.equal(fake.scroll.mock.callCount(), 1);
    const [collectionName, args] = fake.scroll.mock.calls[0]!.arguments as [string, Record<string, unknown>];
    assert.equal(collectionName, "curriculum_chunks");
    assert.deepEqual(args.filter, { must: [{ key: "resource_id", match: { value: 10 } }] });
    assert.deepEqual(result, [{ chunkId: "chunk-1", contentHash: "abc123", vector: [0.1, 0.2] }]);
  });
});

describe("QdrantWriter.findExistingVideoChunksForLesson", () => {
  it("filter gồm lesson_id + resource_type=video_transcript", async (t) => {
    const fake = makeFakeClient(t, { collectionExists: async () => ({ exists: true }) });
    const writer = new QdrantWriter(fake.client);

    await writer.findExistingVideoChunksForLesson(301n);

    const [, args] = fake.scroll.mock.calls[0]!.arguments as [string, Record<string, unknown>];
    assert.deepEqual(args.filter, {
      must: [
        { key: "lesson_id", match: { value: 301 } },
        { key: "resource_type", match: { value: "video_transcript" } },
      ],
    });
  });
});

describe("QdrantWriter.deleteChunksForResource / deleteVideoChunksForLesson", () => {
  it("collection chưa tồn tại -> no-op, KHÔNG gọi delete", async (t) => {
    const fake = makeFakeClient(t);
    const writer = new QdrantWriter(fake.client);

    await writer.deleteChunksForResource(10n);
    await writer.deleteVideoChunksForLesson(301n);

    assert.equal(fake.delete.mock.callCount(), 0);
  });

  it("deleteChunksForResource: gọi delete với filter đúng resource_id", async (t) => {
    const fake = makeFakeClient(t, { collectionExists: async () => ({ exists: true }) });
    const writer = new QdrantWriter(fake.client);

    await writer.deleteChunksForResource(10n);

    assert.equal(fake.delete.mock.callCount(), 1);
    const [collectionName, args] = fake.delete.mock.calls[0]!.arguments as [string, Record<string, unknown>];
    assert.equal(collectionName, "curriculum_chunks");
    assert.deepEqual(args.filter, { must: [{ key: "resource_id", match: { value: 10 } }] });
  });

  it("deleteVideoChunksForLesson: gọi delete với filter đúng lesson_id + resource_type", async (t) => {
    const fake = makeFakeClient(t, { collectionExists: async () => ({ exists: true }) });
    const writer = new QdrantWriter(fake.client);

    await writer.deleteVideoChunksForLesson(301n);

    const [, args] = fake.delete.mock.calls[0]!.arguments as [string, Record<string, unknown>];
    assert.deepEqual(args.filter, {
      must: [
        { key: "lesson_id", match: { value: 301 } },
        { key: "resource_type", match: { value: "video_transcript" } },
      ],
    });
  });
});

describe("QdrantWriter.deleteOrphanResourceChunks", () => {
  it("collection chưa tồn tại -> trả 0, KHÔNG gọi scroll", async (t) => {
    const fake = makeFakeClient(t);
    const writer = new QdrantWriter(fake.client);

    const deleted = await writer.deleteOrphanResourceChunks(new Set());

    assert.equal(deleted, 0);
    assert.equal(fake.scroll.mock.callCount(), 0);
  });

  it("chỉ xoá resource_id KHÔNG nằm trong liveResourceIds, giữ lại live, đếm đúng số xoá", async (t) => {
    const fake = makeFakeClient(t, {
      collectionExists: async () => ({ exists: true }),
      scroll: async () => ({
        points: [{ payload: { resource_id: 10 } }, { payload: { resource_id: 20 } }, { payload: { resource_id: 30 } }],
      }),
    });
    const writer = new QdrantWriter(fake.client);

    const deleted = await writer.deleteOrphanResourceChunks(new Set(["10", "30"]));

    assert.equal(deleted, 1);
    assert.equal(fake.delete.mock.callCount(), 1);
    const [, args] = fake.delete.mock.calls[0]!.arguments as [string, Record<string, unknown>];
    assert.deepEqual(args.filter, { must: [{ key: "resource_id", match: { value: 20 } }] });
  });
});

describe("QdrantWriter.deleteOrphanVideoChunks", () => {
  it("chỉ xoá lesson_id KHÔNG nằm trong liveLessonIds", async (t) => {
    const fake = makeFakeClient(t, {
      collectionExists: async () => ({ exists: true }),
      scroll: async () => ({ points: [{ payload: { lesson_id: 301 } }, { payload: { lesson_id: 999 } }] }),
    });
    const writer = new QdrantWriter(fake.client);

    const deleted = await writer.deleteOrphanVideoChunks(new Set(["301"]));

    assert.equal(deleted, 1);
    const [, args] = fake.delete.mock.calls[0]!.arguments as [string, Record<string, unknown>];
    assert.deepEqual(args.filter, {
      must: [
        { key: "lesson_id", match: { value: 999 } },
        { key: "resource_type", match: { value: "video_transcript" } },
      ],
    });
  });
});

describe("QdrantWriter.insertChunks", () => {
  it("rows rỗng -> no-op, KHÔNG gọi collectionExists/createCollection/upsert", async (t) => {
    const fake = makeFakeClient(t);
    const writer = new QdrantWriter(fake.client);

    await writer.insertChunks([]);

    assert.equal(fake.collectionExists.mock.callCount(), 0);
    assert.equal(fake.upsert.mock.callCount(), 0);
  });

  it("collection chưa tồn tại -> tạo mới với vectorDim + Cosine, rồi upsert đúng payload (point id = UUID, chunk_id gốc nằm trong payload)", async (t) => {
    const fake = makeFakeClient(t);
    const writer = new QdrantWriter(fake.client);

    await writer.insertChunks([makeRow()]);

    assert.equal(fake.createCollection.mock.callCount(), 1);
    const [collectionName, createArgs] = fake.createCollection.mock.calls[0]!.arguments as [
      string,
      Record<string, unknown>,
    ];
    assert.equal(collectionName, "curriculum_chunks");
    assert.deepEqual(createArgs.vectors, { size: 3, distance: "Cosine" });

    assert.equal(fake.createPayloadIndex.mock.callCount(), 9);
    const indexedFields = fake.createPayloadIndex.mock.calls.map(
      (call) => (call.arguments[1] as Record<string, unknown>).field_name,
    );
    assert.deepEqual(new Set(indexedFields), new Set([
      "curriculum_version_id",
      "lesson_id",
      "resource_id",
      "resource_type",
      "source",
      "scope",
      "course_id",
      "cohort_id",
      "knowledge_document_id",
    ]));

    assert.equal(fake.upsert.mock.callCount(), 1);
    const [, upsertArgs] = fake.upsert.mock.calls[0]!.arguments as [string, { points: Array<Record<string, unknown>> }];
    const point = upsertArgs.points[0]!;
    assert.match(String(point.id), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    assert.notEqual(point.id, "chunk-1");
    const payload = point.payload as Record<string, unknown>;
    assert.equal(payload.chunk_id, "chunk-1");
    assert.equal(payload.curriculum_version_id, 70);
    assert.equal(payload.lesson_id, 301);
    assert.equal(payload.resource_id, 10);
    assert.equal(payload.resource_type, "video_transcript");
    assert.equal(payload.content_hash, "abc123");
  });

  it("resourceId null -> payload.resource_id = null (không phải NaN/0)", async (t) => {
    const fake = makeFakeClient(t);
    const writer = new QdrantWriter(fake.client);

    await writer.insertChunks([makeRow({ resourceId: null })]);

    const [, upsertArgs] = fake.upsert.mock.calls[0]!.arguments as [string, { points: Array<Record<string, unknown>> }];
    const payload = upsertArgs.points[0]!.payload as Record<string, unknown>;
    assert.equal(payload.resource_id, null);
  });

  it("collection ĐÃ tồn tại -> KHÔNG gọi createCollection lại", async (t) => {
    const fake = makeFakeClient(t, { collectionExists: async () => ({ exists: true }) });
    const writer = new QdrantWriter(fake.client);

    await writer.insertChunks([makeRow()]);

    assert.equal(fake.createCollection.mock.callCount(), 0);
    assert.equal(fake.createPayloadIndex.mock.callCount(), 0);
    assert.equal(fake.upsert.mock.callCount(), 1);
  });
});

describe("QdrantWriter — cache collectionExists", () => {
  it("sau khi thấy exists=true 1 lần, các lệnh gọi sau KHÔNG gọi lại client.collectionExists", async (t) => {
    const fake = makeFakeClient(t, { collectionExists: async () => ({ exists: true }) });
    const writer = new QdrantWriter(fake.client);

    await writer.deleteChunksForResource(1n);
    await writer.deleteChunksForResource(2n);
    await writer.deleteChunksForResource(3n);

    assert.equal(fake.collectionExists.mock.callCount(), 1);
    assert.equal(fake.delete.mock.callCount(), 3);
  });
});
