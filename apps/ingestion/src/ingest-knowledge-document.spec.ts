import { describe, it } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import type { QdrantClient } from "@qdrant/js-client-rest";
import { KNOWLEDGE_DOCUMENT_SOURCE, QdrantWriter } from "./qdrant-writer.js";
import { ingestKnowledgeDocument, type IngestKnowledgeDocumentDeps } from "./ingest-knowledge-document.js";
import type { KnowledgeDocumentRow } from "./db.js";

function makeFakeClient(t: TestContext, opts: { exists: boolean; payloadSchema?: Record<string, unknown> }) {
  const collectionExists = t.mock.fn(async (..._args: unknown[]) => ({ exists: opts.exists }));
  const getCollection = t.mock.fn(async (..._args: unknown[]) => ({ payload_schema: opts.payloadSchema ?? {} }));
  const createCollection = t.mock.fn(async (..._args: unknown[]) => undefined);
  const createPayloadIndex = t.mock.fn(async (..._args: unknown[]) => undefined);
  const scroll = t.mock.fn(async (..._args: unknown[]) => ({ points: [] as unknown[] }));
  const del = t.mock.fn(async (..._args: unknown[]) => undefined);
  const upsert = t.mock.fn(async (..._args: unknown[]) => undefined);
  const client = {
    collectionExists,
    getCollection,
    createCollection,
    createPayloadIndex,
    scroll,
    delete: del,
    upsert,
  } as unknown as QdrantClient;
  return { client, getCollection, createPayloadIndex, scroll, delete: del, upsert };
}

type UpsertArg = { points: Array<{ payload: Record<string, unknown> }> };

function upsertedPayloads(fake: ReturnType<typeof makeFakeClient>): Array<Record<string, unknown>> {
  const [, body] = fake.upsert.mock.calls[0]!.arguments as [string, UpsertArg];
  return body.points.map((p) => p.payload);
}

function makeDocument(overrides: Partial<KnowledgeDocumentRow> = {}): KnowledgeDocumentRow {
  return {
    id: 7n,
    scope: "cohort",
    courseId: null,
    cohortId: 12n,
    title: "Ghi chú buổi bù K01",
    storageKey: "knowledge/7.txt",
    mimeType: "text/plain",
    nguon: "upload",
    noiDung: null,
    ...overrides,
  };
}

function makeDeps(writer: QdrantWriter, text: string): IngestKnowledgeDocumentDeps {
  return {
    r2: { downloadBuffer: async () => Buffer.from(text, "utf8") },
    normalizer: {
      normalizeToPdf: async () => {
        throw new Error("tệp chữ không được đi qua LibreOffice");
      },
    },
    embeddingClient: { embedDocument: async () => [0.1, 0.2, 0.3] },
    qdrant: writer,
  };
}

describe("ingestKnowledgeDocument — payload phạm vi", () => {
  it("tài liệu lớp: payload có source, scope=cohort, cohort_id, course_id=null, KHÔNG có lesson_id/curriculum_version_id", async (t) => {
    const fake = makeFakeClient(t, { exists: true });
    const writer = new QdrantWriter(fake.client);

    const result = await ingestKnowledgeDocument(makeDocument(), makeDeps(writer, "Buổi bù học lại phần prompt."));

    assert.equal(result.status, "ingested");
    const [payload] = upsertedPayloads(fake);
    assert.equal(payload!.source, KNOWLEDGE_DOCUMENT_SOURCE);
    assert.equal(payload!.knowledge_document_id, 7);
    assert.equal(payload!.scope, "cohort");
    assert.equal(payload!.cohort_id, 12);
    assert.equal(payload!.course_id, null);
    assert.equal(payload!.title, "Ghi chú buổi bù K01");
    assert.equal(payload!.page, null);
    assert.ok(!("lesson_id" in payload!), "chunk tài liệu không được mang lesson_id");
    assert.ok(!("curriculum_version_id" in payload!), "chunk tài liệu không được mang curriculum_version_id");
  });

  it("tài liệu khoá: cohort_id luôn null theo scope, kể cả khi dòng đọc lên lệch", async (t) => {
    const fake = makeFakeClient(t, { exists: true });
    const writer = new QdrantWriter(fake.client);
    const document = makeDocument({ scope: "course", courseId: 3n, cohortId: 12n });

    await ingestKnowledgeDocument(document, makeDeps(writer, "Sổ tay khoá học."));

    const [payload] = upsertedPayloads(fake);
    assert.equal(payload!.scope, "course");
    assert.equal(payload!.course_id, 3);
    assert.equal(payload!.cohort_id, null);
  });

  it("tài liệu kiến thức chung: scope=global, course_id và cohort_id null kể cả khi dòng đọc lên lệch", async (t) => {
    const fake = makeFakeClient(t, { exists: true });
    const writer = new QdrantWriter(fake.client);
    const document = makeDocument({ scope: "global", courseId: 3n, cohortId: 12n });

    await ingestKnowledgeDocument(document, makeDeps(writer, "Kiến thức chung."));

    const [payload] = upsertedPayloads(fake);
    assert.equal(payload!.scope, "global");
    assert.equal(payload!.course_id, null);
    assert.equal(payload!.cohort_id, null);
  });

  it("xoá chunk cũ của đúng tài liệu trước khi ghi", async (t) => {
    const fake = makeFakeClient(t, { exists: true });
    const writer = new QdrantWriter(fake.client);

    await ingestKnowledgeDocument(makeDocument(), makeDeps(writer, "Nội dung."));

    const [, body] = fake.delete.mock.calls[0]!.arguments as [string, { filter: unknown }];
    assert.deepEqual(body.filter, {
      must: [
        { key: "source", match: { value: KNOWLEDGE_DOCUMENT_SOURCE } },
        { key: "knowledge_document_id", match: { value: 7 } },
      ],
    });
  });

  it("text/markdown: cắt theo mục, section_title là tên mục, nội dung mở đầu bằng dòng Bài > Mục", async (t) => {
    const fake = makeFakeClient(t, { exists: true });
    const writer = new QdrantWriter(fake.client);
    const md = "# Đặt tên file\n\n## Luật đặt tên\n\nTên file viết thường, không dấu.\n\n## Lưu phiên bản\n\nMỗi lần sửa lớn thì tăng số phiên bản.";
    const document = makeDocument({ scope: "global", mimeType: "text/markdown", title: "Đặt tên file" });

    await ingestKnowledgeDocument(document, makeDeps(writer, md));

    const payloads = upsertedPayloads(fake);
    assert.deepEqual(
      payloads.map((p) => p.section_title),
      ["Luật đặt tên", "Lưu phiên bản"],
    );
    assert.ok(String(payloads[0]!.content_chunk).startsWith("Bài: Đặt tên file > Mục: Luật đặt tên\n\n"));
    assert.equal(payloads[0]!.page, null);
  });

  it("text/plain: giữ cách cũ, section_title là tên tài liệu", async (t) => {
    const fake = makeFakeClient(t, { exists: true });
    const writer = new QdrantWriter(fake.client);

    await ingestKnowledgeDocument(makeDocument(), makeDeps(writer, "## Không phải markdown\n\nNội dung."));

    const [payload] = upsertedPayloads(fake);
    assert.equal(payload!.section_title, "Ghi chú buổi bù K01");
    assert.ok(!String(payload!.content_chunk).startsWith("Bài:"));
  });

  it("tệp không có chữ ⇒ status empty, không ghi Qdrant", async (t) => {
    const fake = makeFakeClient(t, { exists: true });
    const writer = new QdrantWriter(fake.client);

    const result = await ingestKnowledgeDocument(makeDocument(), makeDeps(writer, "   \n  "));

    assert.equal(result.status, "empty");
    assert.equal(fake.upsert.mock.callCount(), 0);
  });

  it("bài nguồn repo: chữ lấy từ noi_dung, không gọi R2, payload scope=global không có trang", async (t) => {
    const fake = makeFakeClient(t, { exists: true });
    const writer = new QdrantWriter(fake.client);
    const downloadBuffer = t.mock.fn(async (): Promise<Buffer> => {
      throw new Error("bài nguồn repo không được đọc R2");
    });
    const deps: IngestKnowledgeDocumentDeps = { ...makeDeps(writer, "KHÔNG DÙNG"), r2: { downloadBuffer } };
    const document = makeDocument({
      id: 9n,
      scope: "global",
      cohortId: null,
      title: "Các dịch vụ đưa app lên mạng",
      storageKey: null,
      mimeType: "text/markdown",
      nguon: "repo",
      noiDung: "# Các dịch vụ đưa app lên mạng\n\nTên miền trỏ về VPS.",
    });

    const result = await ingestKnowledgeDocument(document, deps);

    assert.equal(result.status, "ingested");
    assert.equal(downloadBuffer.mock.callCount(), 0, "không được tải R2");
    const [payload] = upsertedPayloads(fake);
    assert.equal(payload!.knowledge_document_id, 9);
    assert.equal(payload!.scope, "global");
    assert.equal(payload!.page, null);
    assert.match(String(payload!.content_chunk), /Tên miền trỏ về VPS/);
  });

  it("bài nguồn repo thiếu noi_dung ⇒ ném lỗi, không gọi R2, không ghi Qdrant", async (t) => {
    const fake = makeFakeClient(t, { exists: true });
    const writer = new QdrantWriter(fake.client);
    const downloadBuffer = t.mock.fn(async (): Promise<Buffer> => Buffer.from("x"));
    const deps: IngestKnowledgeDocumentDeps = { ...makeDeps(writer, "x"), r2: { downloadBuffer } };

    await assert.rejects(
      ingestKnowledgeDocument(makeDocument({ nguon: "repo", storageKey: null, noiDung: null, mimeType: "text/markdown" }), deps),
      /thiếu noi_dung/,
    );
    assert.equal(downloadBuffer.mock.callCount(), 0);
    assert.equal(fake.upsert.mock.callCount(), 0);
  });

  it("bài viết của mục Tài liệu (nguon=bai_viet) đọc noi_dung, không tải R2, payload phạm vi global", async (t) => {
    const fake = makeFakeClient(t, { exists: true });
    const writer = new QdrantWriter(fake.client);
    const downloadBuffer = t.mock.fn(async (): Promise<Buffer> => {
      throw new Error("bài viết không được đọc R2");
    });
    const deps: IngestKnowledgeDocumentDeps = { ...makeDeps(writer, "KHÔNG DÙNG"), r2: { downloadBuffer } };
    const document = makeDocument({
      id: 21n,
      scope: "global",
      cohortId: null,
      title: "Cách mình viết đề bài cho AI",
      storageKey: null,
      mimeType: "text/markdown",
      nguon: "bai_viet",
      noiDung: "# Cách mình viết đề bài cho AI\n\nNói rõ vai, việc và đầu ra mong muốn.",
    });

    const result = await ingestKnowledgeDocument(document, deps);

    assert.equal(result.status, "ingested");
    assert.equal(downloadBuffer.mock.callCount(), 0, "không được tải R2");
    const [payload] = upsertedPayloads(fake);
    assert.equal(payload!.knowledge_document_id, 21);
    assert.equal(payload!.scope, "global");
    assert.match(String(payload!.content_chunk), /Nói rõ vai, việc và đầu ra/);
  });

  it("bài viết thiếu noi_dung ⇒ ném lỗi, không gọi R2, không ghi Qdrant", async (t) => {
    const fake = makeFakeClient(t, { exists: true });
    const writer = new QdrantWriter(fake.client);
    const downloadBuffer = t.mock.fn(async (): Promise<Buffer> => Buffer.from("x"));
    const deps: IngestKnowledgeDocumentDeps = { ...makeDeps(writer, "x"), r2: { downloadBuffer } };

    await assert.rejects(
      ingestKnowledgeDocument(makeDocument({ nguon: "bai_viet", storageKey: null, noiDung: null, mimeType: "text/markdown" }), deps),
      /thiếu noi_dung/,
    );
    assert.equal(downloadBuffer.mock.callCount(), 0);
    assert.equal(fake.upsert.mock.callCount(), 0);
  });

  it("bài tải lên thiếu storage_key ⇒ ném lỗi, không ghi Qdrant", async (t) => {
    const fake = makeFakeClient(t, { exists: true });
    const writer = new QdrantWriter(fake.client);

    await assert.rejects(
      ingestKnowledgeDocument(makeDocument({ storageKey: null }), makeDeps(writer, "x")),
      /thiếu storage_key/,
    );
    assert.equal(fake.upsert.mock.callCount(), 0);
  });

  it("mime_type ngoài danh sách nhận ⇒ ném lỗi, không ghi Qdrant", async (t) => {
    const fake = makeFakeClient(t, { exists: true });
    const writer = new QdrantWriter(fake.client);

    await assert.rejects(
      ingestKnowledgeDocument(makeDocument({ mimeType: "image/png" }), makeDeps(writer, "x")),
      /mime_type không được nhận/,
    );
    assert.equal(fake.upsert.mock.callCount(), 0);
  });
});

describe("QdrantWriter.ensurePayloadIndexes", () => {
  it("collection cũ thiếu index phạm vi ⇒ chỉ tạo index còn thiếu", async (t) => {
    const fake = makeFakeClient(t, {
      exists: true,
      payloadSchema: { curriculum_version_id: {}, lesson_id: {}, resource_id: {}, resource_type: {} },
    });
    const writer = new QdrantWriter(fake.client);

    const added = await writer.ensurePayloadIndexes();

    assert.deepEqual(added, ["source", "scope", "course_id", "cohort_id", "knowledge_document_id"]);
    const fields = fake.createPayloadIndex.mock.calls.map(
      (c) => (c.arguments as [string, { field_name: string }])[1].field_name,
    );
    assert.deepEqual(fields, added);
  });

  it("đã đủ index ⇒ không tạo gì", async (t) => {
    const all = ["curriculum_version_id", "lesson_id", "resource_id", "resource_type", "source", "scope", "course_id", "cohort_id", "knowledge_document_id"];
    const fake = makeFakeClient(t, { exists: true, payloadSchema: Object.fromEntries(all.map((f) => [f, {}])) });
    const writer = new QdrantWriter(fake.client);

    assert.deepEqual(await writer.ensurePayloadIndexes(), []);
    assert.equal(fake.createPayloadIndex.mock.callCount(), 0);
  });

  it("collection chưa tồn tại ⇒ không gọi getCollection", async (t) => {
    const fake = makeFakeClient(t, { exists: false });
    const writer = new QdrantWriter(fake.client);

    assert.deepEqual(await writer.ensurePayloadIndexes(), []);
    assert.equal(fake.getCollection.mock.callCount(), 0);
  });
});

describe("QdrantWriter.deleteOrphanKnowledgeDocumentChunks", () => {
  it("chỉ xoá tài liệu không còn sống (xoá mềm hoặc mất khỏi Postgres)", async (t) => {
    const fake = makeFakeClient(t, { exists: true });
    fake.scroll.mock.mockImplementation(async () => ({
      points: [
        { id: "a", payload: { knowledge_document_id: 1 } },
        { id: "b", payload: { knowledge_document_id: 2 } },
        { id: "c", payload: { knowledge_document_id: 2 } },
      ],
    }));
    const writer = new QdrantWriter(fake.client);

    const deleted = await writer.deleteOrphanKnowledgeDocumentChunks(new Set(["1"]));

    assert.equal(deleted, 1);
    const [, scrollBody] = fake.scroll.mock.calls[0]!.arguments as [string, { filter: unknown }];
    assert.deepEqual(scrollBody.filter, { must: [{ key: "source", match: { value: KNOWLEDGE_DOCUMENT_SOURCE } }] });
    const [, body] = fake.delete.mock.calls[0]!.arguments as [string, { filter: { must: unknown[] } }];
    assert.deepEqual(body.filter.must[1], { key: "knowledge_document_id", match: { value: 2 } });
  });
});

describe("orphan cleanup phân trang theo next_page_offset", () => {
  function pagedScroll(t: TestContext, fake: ReturnType<typeof makeFakeClient>, field: string, pages: number[][]) {
    fake.scroll.mock.mockImplementation(async (...args: unknown[]) => {
      const body = args[1] as { offset?: number };
      const index = body.offset ?? 0;
      return {
        points: pages[index]!.map((id) => ({ id: `${index}-${id}`, payload: { [field]: id } })),
        next_page_offset: index + 1 < pages.length ? index + 1 : null,
      } as never;
    });
  }

  it("tài liệu: orphan nằm ở trang 3 vẫn bị xoá, scroll đi hết 3 trang với offset của trang trước", async (t) => {
    const fake = makeFakeClient(t, { exists: true });
    pagedScroll(t, fake, "knowledge_document_id", [[1], [2], [3]]);
    const writer = new QdrantWriter(fake.client);

    const deleted = await writer.deleteOrphanKnowledgeDocumentChunks(new Set(["1", "2"]));

    assert.equal(deleted, 1);
    assert.equal(fake.scroll.mock.callCount(), 3);
    const offsets = fake.scroll.mock.calls.map((c) => (c.arguments[1] as { offset?: number }).offset);
    assert.deepEqual(offsets, [undefined, 1, 2]);
    const [, body] = fake.delete.mock.calls[0]!.arguments as [string, { filter: { must: unknown[] } }];
    assert.deepEqual(body.filter.must[1], { key: "knowledge_document_id", match: { value: 3 } });
  });

  it("slide/template: orphan ở trang 2 vẫn bị xoá", async (t) => {
    const fake = makeFakeClient(t, { exists: true });
    pagedScroll(t, fake, "resource_id", [[10], [11]]);
    const writer = new QdrantWriter(fake.client);

    assert.equal(await writer.deleteOrphanResourceChunks(new Set(["10"])), 1);
    assert.equal(fake.scroll.mock.callCount(), 2);
  });

  it("video: orphan ở trang 2 vẫn bị xoá", async (t) => {
    const fake = makeFakeClient(t, { exists: true });
    pagedScroll(t, fake, "lesson_id", [[301], [302]]);
    const writer = new QdrantWriter(fake.client);

    assert.equal(await writer.deleteOrphanVideoChunks(new Set(["301"])), 1);
  });
});
