import { Logger } from "@nestjs/common";
import type { ToolSet } from "ai";
import { STAFF_GROUP_TOOL_NAMES, WEB_TOOL_NAMES } from "@hnca/assistant";
import type { PrismaService } from "../../common/database/prisma.service";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import type { CohortsService } from "../cohorts/cohorts.service";
import type { EnrollmentService } from "../enrollment/enrollment.service";
import type { KnowledgeDocumentsRepository } from "../knowledge-documents/knowledge-documents.repository";
import type { ReadableKnowledgeDocument } from "../knowledge-documents/knowledge-documents.types";
import type { RagQueryService } from "../rag/rag-query.service";
import type { R2Client } from "../storage/r2.client";
import type { SubmissionsService } from "../submissions/submissions.service";
import type { UsersService } from "../users/users.service";
import { ALL_COHORTS_SCOPE, type AssistantStaffToolsRepository } from "./assistant-staff-tools.repository";
import { createAssistantToolFactory, createZaloStaffGroupToolFactory } from "./assistant.tools";
import { KNOWLEDGE_DOCUMENT_MAX_CHARS, MeKnowledgeService } from "./me-knowledge.service";

function execTool(tools: ToolSet, name: string, args: unknown): Promise<unknown> {
  const t = tools[name] as unknown as { execute: (args: unknown, options: unknown) => Promise<unknown> };
  return t.execute(args, {});
}

async function caught(promise: Promise<unknown>): Promise<HncaException> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof HncaException) return err;
    throw err;
  }
  throw new Error("expected HncaException");
}

const student: ResolvedWebUser = { userId: "42", authUserId: "a", email: "s@t.test", roles: ["student"] };
const admin: ResolvedWebUser = { userId: "7", authUserId: "b", email: "a@t.test", roles: ["academic_admin"] };

const lessonRow = {
  lesson_id: 1,
  lesson_title: "Bài 1",
  section_title: "Phần 1",
  content_chunk: "nội dung bài",
  citation: "[Bài 1]",
  similarity_score: 0.5,
};
const documentRow = (id: string, chunk: string, score: number) => ({
  document_id: id,
  document_title: "Sổ tay G0",
  section_title: "Trang 1",
  content_chunk: chunk,
  citation: "Sổ tay G0 (kiến thức chung) — tr. 1",
  similarity_score: score,
});

function makeRag() {
  return {
    queryKnowledge: jest.fn().mockResolvedValue({ results: [lessonRow] }),
    queryKnowledgeDocuments: jest.fn().mockResolvedValue({ results: [documentRow("55", "đoạn G0", 0.9)] }),
    queryCohortKnowledge: jest.fn().mockResolvedValue({ results: [] }),
    queryCohortKnowledgeDocuments: jest.fn().mockResolvedValue({ results: [documentRow("55", "đoạn G0", 0.9)] }),
    queryAllKnowledgeDocuments: jest.fn().mockResolvedValue({ results: [documentRow("55", "đoạn G0", 0.9)] }),
    findAllowedKnowledgeScopes: jest.fn().mockResolvedValue({ courseIds: [3n], cohortIds: [10n], cohortCodes: new Map() }),
  };
}

function makeService(over: {
  rag?: ReturnType<typeof makeRag>;
  quyen?: string;
  documents?: Partial<Record<keyof KnowledgeDocumentsRepository, jest.Mock>>;
  r2?: { getObject: jest.Mock };
  cohorts?: Array<{ cohortId: bigint; cohortCode: string }>;
  staffTools?: Partial<Record<keyof AssistantStaffToolsRepository, jest.Mock>>;
} = {}) {
  const rag = over.rag ?? makeRag();
  const enrollments = {
    listActiveEnrollmentCohorts: jest.fn().mockResolvedValue(over.cohorts ?? [{ cohortId: 10n, cohortCode: "K10" }]),
  };
  const users = { quyenHoiBeThong: jest.fn().mockResolvedValue(over.quyen ?? "duoc_hoi") };
  const staffTools = over.staffTools ?? {};
  const documents = over.documents ?? {};
  const r2 = over.r2 ?? { getObject: jest.fn() };
  const prisma = {} as unknown as PrismaService;
  const service = new MeKnowledgeService(
    rag as unknown as RagQueryService,
    enrollments as unknown as EnrollmentService,
    prisma,
    users as unknown as UsersService,
    staffTools as unknown as AssistantStaffToolsRepository,
    documents as unknown as KnowledgeDocumentsRepository,
    r2 as unknown as R2Client,
  );
  return { service, rag, enrollments, users, staffTools, documents, r2, prisma };
}

describe("MeKnowledgeService.search — dùng đúng hàm tìm của Bé Thông", () => {
  it("học viên: tool Bé Thông và service mới cùng làm RagQueryService thấy cùng lời gọi; tool không lộ document_id, service có", async () => {
    const { service, rag, enrollments, prisma } = makeService();
    const tools = createAssistantToolFactory({
      cohortsService: {} as CohortsService,
      submissionsService: {} as SubmissionsService,
      ragQueryService: rag as unknown as RagQueryService,
      enrollmentService: enrollments as unknown as EnrollmentService,
      prisma,
      usersService: { getRolesByUserId: jest.fn().mockResolvedValue(["student"]) },
    })({ userId: 42n });

    const viaTool = (await execTool(tools, WEB_TOOL_NAMES.TRA_CUU_TAI_LIEU, { cau_hoi: "iNET" })) as { results: unknown[] };
    const toolCalls = {
      lessons: [...rag.queryKnowledge.mock.calls],
      documents: [...rag.queryKnowledgeDocuments.mock.calls],
    };
    rag.queryKnowledge.mockClear();
    rag.queryKnowledgeDocuments.mockClear();

    const viaService = (await service.search(student, { q: "iNET" })) as { results: Array<Record<string, unknown>> };

    expect(rag.queryKnowledge.mock.calls).toEqual(toolCalls.lessons);
    expect(rag.queryKnowledgeDocuments.mock.calls).toEqual(toolCalls.documents);
    expect(toolCalls.documents).toEqual([[{ actorUserId: 42n, queryText: "iNET" }]]);
    expect(JSON.stringify(viaTool)).not.toContain("document_id");
    expect(viaService.results.find((r) => r.document_title === "Sổ tay G0")).toMatchObject({ document_id: "55" });
    // Cùng nội dung ngoài `document_id`: không có đường tìm thứ hai làm lệch thứ tự hay ngưỡng.
    expect(viaService.results.map(({ document_id: _id, ...row }) => row)).toEqual(viaTool.results);
  });

  it("học viên chưa có khoá active ⇒ 403 NOT_ENROLLED; lỗi hạ tầng ⇒ 503 UPSTREAM_UNAVAILABLE", async () => {
    const none = makeService({ cohorts: [] });
    expect((await caught(none.service.search(student, { q: "x" }))).code).toBe("NOT_ENROLLED");

    jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const rag = makeRag();
    rag.queryKnowledge.mockResolvedValue({ results: [] });
    rag.queryKnowledgeDocuments.mockRejectedValue(new Error("qdrant down"));
    const down = makeService({ rag });
    const err = await caught(down.service.search(student, { q: "x" }));
    expect(err.code).toBe("UPSTREAM_UNAVAILABLE");
    expect(err.getStatus()).toBe(503);
  });

  it("học viên bị tắt hỏi ⇒ 403 ASSISTANT_NOT_ENABLED kèm ly_do, không gọi tìm", async () => {
    const { service, rag } = makeService({ quyen: "lop_tat" });
    const err = await caught(service.search(student, { q: "x" }));
    expect(err.code).toBe("ASSISTANT_NOT_ENABLED");
    expect(err.details).toEqual({ ly_do: "lop_tat" });
    expect(rag.queryKnowledge).not.toHaveBeenCalled();
    expect(rag.queryKnowledgeDocuments).not.toHaveBeenCalled();
  });

  it("nhân sự không nêu lớp: tool staff và service cùng tra mọi tài liệu kho MỘT lần; tool không lộ document_id", async () => {
    const cohorts = [
      { id: 1n, code: "K01", title: "Lớp 1" },
      { id: 2n, code: "K02", title: "Lớp 2" },
    ];
    const staffTools = { listCohorts: jest.fn().mockResolvedValue(cohorts) };
    const { service, rag } = makeService({ staffTools });
    const tools = createZaloStaffGroupToolFactory({
      cohortsService: {} as CohortsService,
      submissionsService: {} as SubmissionsService,
      ragQueryService: rag as unknown as RagQueryService,
      enrollmentService: {} as EnrollmentService,
      prisma: {} as PrismaService,
      staffToolsRepository: staffTools as unknown as AssistantStaffToolsRepository,
    })({ webStaffUserId: 7n, scope: ALL_COHORTS_SCOPE });

    const viaTool = (await execTool(tools, STAFF_GROUP_TOOL_NAMES.TRA_CUU_TAI_LIEU, { cau_hoi: "G0" })) as { results: unknown[] };
    const toolCalls = [...rag.queryAllKnowledgeDocuments.mock.calls];
    rag.queryAllKnowledgeDocuments.mockClear();
    const viaService = (await service.search(admin, { q: "G0" })) as { results: Array<{ document_id?: string }> };

    expect(rag.queryAllKnowledgeDocuments.mock.calls).toEqual(toolCalls);
    expect(toolCalls).toEqual([[{ queryText: "G0" }]]);
    expect(rag.queryCohortKnowledgeDocuments).not.toHaveBeenCalled();
    expect(viaTool.results).toHaveLength(1);
    expect(JSON.stringify(viaTool)).not.toContain("document_id");
    expect(viaService.results).toHaveLength(1);
    expect(viaService.results[0]?.document_id).toBe("55");
  });

  it("nhân sự: lớp mơ hồ trả nguyên {matches} cho người gọi chọn lại, không gọi tìm", async () => {
    const staffTools = {
      findCohortById: jest.fn().mockResolvedValue(null),
      findCohortMatches: jest.fn().mockResolvedValue([
        { id: 1n, code: "K01", title: "A" },
        { id: 2n, code: "K02", title: "B" },
      ]),
    };
    const { service, rag } = makeService({ staffTools });
    const result = await service.search(admin, { q: "G0", lop: "K0" });
    expect(result).toEqual({
      matches: [
        { id: "1", code: "K01", title: "A" },
        { id: "2", code: "K02", title: "B" },
      ],
    });
    expect(rag.queryCohortKnowledgeDocuments).not.toHaveBeenCalled();
  });
});

describe("MeKnowledgeService — đọc tài liệu", () => {
  const md: ReadableKnowledgeDocument = {
    id: 55n,
    title: "Sổ tay G0",
    scope: "global",
    storageKey: "knowledge/global/55.md",
    mimeType: "text/markdown",
    nguon: "upload",
    noiDung: null,
    cohortCode: null,
  };

  it("markdown: trả nội dung từ R2 kèm loại tài liệu, chưa cắt", async () => {
    const r2 = { getObject: jest.fn().mockResolvedValue(new TextEncoder().encode("# G0\nMua tên miền ở iNET.")) };
    const { service, documents } = makeService({ documents: { findReadableById: jest.fn().mockResolvedValue(md) }, r2 });
    expect(await service.readById(student, "55")).toEqual({
      id: "55",
      title: "Sổ tay G0",
      kind: "kiến thức chung",
      content: "# G0\nMua tên miền ở iNET.",
      truncated: false,
    });
    expect(r2.getObject).toHaveBeenCalledWith("knowledge/global/55.md");
    expect(documents.findReadableById).toHaveBeenCalledWith(55n, { kind: "learner", courseIds: [3n], cohortIds: [10n] });
  });

  it("bài nguồn repo: trả noi_dung, không gọi R2, cắt như bài tải lên", async () => {
    const r2 = { getObject: jest.fn().mockRejectedValue(new Error("bài nguồn repo không được đọc R2")) };
    const repoDoc: ReadableKnowledgeDocument = { ...md, id: 77n, storageKey: null, nguon: "repo", noiDung: "# G0\nBài nạp từ repo." };
    const { service } = makeService({ documents: { findReadableById: jest.fn().mockResolvedValue(repoDoc) }, r2 });
    expect(await service.readById(student, "77")).toEqual({
      id: "77",
      title: "Sổ tay G0",
      kind: "kiến thức chung",
      content: "# G0\nBài nạp từ repo.",
      truncated: false,
    });
    expect(r2.getObject).not.toHaveBeenCalled();

    const big = { ...repoDoc, noiDung: "ạ".repeat(KNOWLEDGE_DOCUMENT_MAX_CHARS + 1) };
    const over = makeService({ documents: { findReadableById: jest.fn().mockResolvedValue(big) }, r2 });
    const cut = await over.service.readById(student, "77");
    expect(cut.truncated).toBe(true);
    expect(cut.content).toHaveLength(KNOWLEDGE_DOCUMENT_MAX_CHARS);
    expect(r2.getObject).not.toHaveBeenCalled();
  });

  it("bài nguồn bài viết (.ai/DC-tach-bai-doi-khoi-repo.md): trả noi_dung, không gọi R2, không báo không tìm thấy", async () => {
    const r2 = { getObject: jest.fn().mockRejectedValue(new Error("bài nguồn bài viết không được đọc R2")) };
    const baiVietDoc: ReadableKnowledgeDocument = { ...md, id: 78n, storageKey: null, nguon: "bai_viet", noiDung: "# AI tạo sinh\nBài của mục Tài liệu." };
    const { service } = makeService({ documents: { findReadableById: jest.fn().mockResolvedValue(baiVietDoc) }, r2 });
    expect(await service.readById(student, "78")).toMatchObject({ id: "78", content: "# AI tạo sinh\nBài của mục Tài liệu.", truncated: false });
    expect(r2.getObject).not.toHaveBeenCalled();
  });

  it("cắt ở 200.000 ký tự và báo truncated; đúng 200.000 thì không cắt", async () => {
    const big = (n: number) => ({ getObject: jest.fn().mockResolvedValue(new TextEncoder().encode("ạ".repeat(n))) });
    const over = makeService({ documents: { findReadableById: jest.fn().mockResolvedValue(md) }, r2: big(KNOWLEDGE_DOCUMENT_MAX_CHARS + 1) });
    const cut = await over.service.readById(student, "55");
    expect(cut.truncated).toBe(true);
    expect(cut.content).toHaveLength(KNOWLEDGE_DOCUMENT_MAX_CHARS);

    const exact = makeService({ documents: { findReadableById: jest.fn().mockResolvedValue(md) }, r2: big(KNOWLEDGE_DOCUMENT_MAX_CHARS) });
    expect((await exact.service.readById(student, "55")).truncated).toBe(false);
  });

  it("lỗi R2 ⇒ 503 UPSTREAM_UNAVAILABLE; log mã HTTP lấy từ $metadata.httpStatusCode của AWS SDK v3, không log message", async () => {
    const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const sdkError = Object.assign(new Error("secret-bucket-detail"), { name: "ServiceUnavailable", $metadata: { httpStatusCode: 503 } });
    const { service } = makeService({
      documents: { findReadableById: jest.fn().mockResolvedValue(md) },
      r2: { getObject: jest.fn().mockRejectedValue(sdkError) },
    });
    const err = await caught(service.readById(student, "55"));
    expect(err.code).toBe("UPSTREAM_UNAVAILABLE");
    const logged = warn.mock.calls.map((c) => String(c[0])).join("\n");
    expect(logged).toContain("ServiceUnavailable (http 503)");
    expect(logged).not.toContain("secret-bucket-detail");
  });

  it("PDF ⇒ 422 'chỉ tra được bằng search_knowledge', không đọc R2", async () => {
    const r2 = { getObject: jest.fn() };
    const pdf = { ...md, mimeType: "application/pdf", storageKey: "knowledge/global/56.pdf" };
    const { service } = makeService({ documents: { findReadableById: jest.fn().mockResolvedValue(pdf) }, r2 });
    const err = await caught(service.readById(student, "56"));
    expect(err.code).toBe("UNPROCESSABLE_ENTITY");
    expect(err.getStatus()).toBe(422);
    expect(err.message).toBe("PDF chỉ tra được bằng search_knowledge.");
    expect(r2.getObject).not.toHaveBeenCalled();
  });

  it("không có tài liệu trong phạm vi ⇒ 404 NOT_FOUND, không đọc R2", async () => {
    const r2 = { getObject: jest.fn() };
    const { service } = makeService({ documents: { findReadableById: jest.fn().mockResolvedValue(null) }, r2 });
    expect((await caught(service.readById(student, "9"))).code).toBe("NOT_FOUND");
    expect(r2.getObject).not.toHaveBeenCalled();
  });

  it("theo tên: khớp đủ ưu tiên hơn khớp chứa; nhiều khớp ⇒ 409 kèm tối đa 20 {id,title}", async () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i): ReadableKnowledgeDocument => ({ ...md, id: BigInt(100 + i), title: `Bản ${i}` }));
    const findReadableByTitle = jest.fn(async (_t: string, _s: unknown, mode: "exact" | "contains") => (mode === "exact" ? [] : rows(21)));
    const { service } = makeService({ documents: { findReadableByTitle }, r2: { getObject: jest.fn() } });
    const err = await caught(service.readByTitle(student, "bản"));
    expect(err.code).toBe("KNOWLEDGE_DOCUMENT_AMBIGUOUS");
    expect(err.getStatus()).toBe(409);
    const documents = (err.details as { documents: Array<{ id: string; title: string }> }).documents;
    expect(documents).toHaveLength(20);
    expect(documents[0]).toEqual({ id: "100", title: "Bản 0" });
    expect(findReadableByTitle.mock.calls.map((c) => c[2])).toEqual(["exact", "contains"]);

    const exactHit = jest.fn(async (_t: string, _s: unknown, mode: "exact" | "contains") => (mode === "exact" ? [md] : rows(3)));
    const r2 = { getObject: jest.fn().mockResolvedValue(new TextEncoder().encode("ok")) };
    const hit = makeService({ documents: { findReadableByTitle: exactHit }, r2 });
    expect((await hit.service.readByTitle(student, "Sổ tay G0")).id).toBe("55");
    expect(exactHit).toHaveBeenCalledTimes(1);
  });

  it("quản trị và giảng viên cùng đọc phạm vi 'all'", async () => {
    const findReadableById = jest.fn().mockResolvedValue(null);
    const { service } = makeService({ documents: { findReadableById } });
    await caught(service.readById(admin, "1"));
    await caught(service.readById({ ...admin, userId: "9", roles: ["trainer"] }, "1"));
    expect(findReadableById.mock.calls.map((c) => c[1])).toEqual([{ kind: "all" }, { kind: "all" }]);
  });
});
