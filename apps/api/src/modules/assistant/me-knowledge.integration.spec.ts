import "reflect-metadata";
import { Module } from "@nestjs/common";
import type { INestApplication } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { PrismaClient } from "@prisma/client";
import { Test } from "@nestjs/testing";
import { PrismaModule } from "../../common/database/prisma.module";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaExceptionFilter } from "../../common/filters/hnca-exception.filter";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { AuditWriterService } from "../audit/audit-writer.service";
import { AuthService } from "../auth/auth.service";
import { HNCA_AUTH } from "../auth/auth.tokens";
import { SESSION_VERIFIER_PORT, type SessionVerifierPort, type VerifiedSession } from "../auth/session-verifier.port";
import { CurriculumRepository } from "../curriculum/curriculum.repository";
import { CurriculumService } from "../curriculum/curriculum.service";
import { EnrollmentRepository } from "../enrollment/enrollment.repository";
import { EnrollmentService } from "../enrollment/enrollment.service";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { KnowledgeDocumentsRepository } from "../knowledge-documents/knowledge-documents.repository";
import { RagQueryService } from "../rag/rag-query.service";
import { EMBEDDING_CLIENT, VECTOR_STORE_ADAPTER } from "../rag/rag.types";
import { R2Client } from "../storage/r2.client";
import { UsersModule } from "../users/users.module";
import { AssistantStaffToolsRepository } from "./assistant-staff-tools.repository";
import { MeKnowledgeController } from "./me-knowledge.controller";
import { MeKnowledgeService } from "./me-knowledge.service";

const DATABASE_URL = process.env.DATABASE_URL;
const COOKIE = "hnca-me-knowledge-session";
const sessions = new Map<string, VerifiedSession>();
const fakeAuth = { $context: Promise.resolve({ authCookies: { sessionToken: { name: COOKIE } } }) };
const fakeVerifier: SessionVerifierPort = { verifySession: async (token) => sessions.get(token) ?? null };

/** R2 giả: chỉ `getObject` theo khoá; ghi lại khoá đã đọc để test thấy "không đọc R2" khi bị chặn. */
const objects = new Map<string, Uint8Array>();
const r2Reads: string[] = [];
const fakeR2 = {
  getObject: async (key: string): Promise<Uint8Array> => {
    r2Reads.push(key);
    const bytes = objects.get(key);
    if (!bytes) throw Object.assign(new Error("NoSuchKey"), { name: "NoSuchKey" });
    return bytes;
  },
};

const searchChunks = jest.fn();
const embedQuery = jest.fn().mockResolvedValue([0.1, 0.2, 0.3]);
const fakeVectorStore = { search: jest.fn().mockResolvedValue([]), searchKnowledgeDocuments: searchChunks };

function assertTestDatabase(url: string | undefined): void {
  const dbName = /\/([^/?]+)(\?.*)?$/.exec(url ?? "")?.[1];
  if (!dbName || dbName === "hnca" || !dbName.toLowerCase().includes("test")) {
    throw new Error("me-knowledge integration requires a test DATABASE_URL");
  }
}
if (!DATABASE_URL) throw new Error("me-knowledge.integration.spec.ts requires DATABASE_URL; do not skip this test.");
assertTestDatabase(DATABASE_URL);

/** Controller, guard, service, repository và RagQueryService/EnrollmentService thật trên PostgreSQL; chỉ Better Auth, R2, Qdrant và embedding là giả. */
@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), PrismaModule, UsersModule],
  controllers: [MeKnowledgeController],
  providers: [
    AuthGuard,
    RbacGuard,
    AuthService,
    MeKnowledgeService,
    AssistantStaffToolsRepository,
    KnowledgeDocumentsRepository,
    { provide: HNCA_AUTH, useValue: fakeAuth },
    { provide: SESSION_VERIFIER_PORT, useValue: fakeVerifier },
    { provide: R2Client, useValue: fakeR2 },
    { provide: VECTOR_STORE_ADAPTER, useValue: fakeVectorStore },
    { provide: EMBEDDING_CLIENT, useValue: { embedQuery } },
    {
      provide: EnrollmentService,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) =>
        new EnrollmentService(
          prisma,
          new EnrollmentRepository(prisma),
          {} as never,
          new OutboxWriterService(),
          {} as AuditWriterService,
          {} as never,
        ),
    },
    {
      provide: RagQueryService,
      inject: [PrismaService, EnrollmentService, VECTOR_STORE_ADAPTER, EMBEDDING_CLIENT],
      useFactory: (prisma: PrismaService, enrollment: EnrollmentService, vector: never, embedding: never) =>
        new RagQueryService(
          prisma,
          enrollment,
          new CurriculumService(prisma, new CurriculumRepository(prisma), new OutboxWriterService(), {} as AuditWriterService),
          vector,
          embedding,
        ),
    },
  ],
})
class MeKnowledgeHarnessModule {}

interface Body {
  success: boolean;
  data: Record<string, unknown> & { documents?: Array<{ id: string; title: string }>; results?: Array<Record<string, unknown>> };
  error: { code: string; details?: { ly_do?: string; documents?: Array<{ id: string; title: string }> } };
}

const MD = (text: string) => new TextEncoder().encode(text);

describe("me/knowledge — tìm và đọc kho kiến thức (PostgreSQL + guard thật)", () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let baseUrl: string;
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const userIds: bigint[] = [];
  const courseIds: bigint[] = [];
  const versionIds: bigint[] = [];
  const cohortIds: bigint[] = [];
  const docIds: bigint[] = [];
  let cohortA1: bigint, cohortA2: bigint, cohortB1: bigint, cohortOff: bigint;
  const doc: Record<string, bigint> = {};
  const tokens = {
    student: "mk-student",
    studentOff: "mk-student-off",
    trainerA: "mk-trainer-a",
    admin: "mk-admin",
    finance: "mk-finance",
  };

  async function get(token: string | null, path: string): Promise<{ status: number; json: Body }> {
    const headers: Record<string, string> = {};
    if (token) headers.Cookie = `${COOKIE}=${token}`;
    const res = await fetch(`${baseUrl}${path}`, { headers });
    const text = await res.text();
    return { status: res.status, json: text ? (JSON.parse(text) as Body) : (null as never) };
  }

  const read = (token: string, id: bigint) => get(token, `/v1/me/knowledge/documents/${id}`);
  const readTitle = (token: string, title: string) => get(token, `/v1/me/knowledge/documents?title=${encodeURIComponent(title)}`);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [MeKnowledgeHarnessModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new HncaExceptionFilter());
    app.setGlobalPrefix("v1", { exclude: ["health", "health/{*path}"] });
    await app.init();
    await app.listen(0);
    const address = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : address}`;
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });

    async function makeCourse(tag: string) {
      const course = await prisma.course.create({ data: { slug: `mk-${tag}-${suffix}`, title: `MK ${tag}` } });
      const version = await prisma.curriculumVersion.create({ data: { courseId: course.id, versionCode: `mk-${tag}-${suffix}`, title: `MK ${tag}` } });
      courseIds.push(course.id);
      versionIds.push(version.id);
      return { courseId: course.id, versionId: version.id };
    }
    async function makeCohort(c: { courseId: bigint; versionId: bigint }, code: string, choPhep = true) {
      const cohort = await prisma.cohort.create({
        data: { courseId: c.courseId, curriculumVersionId: c.versionId, code: `${code}-${suffix}`, title: code, startDate: new Date(), choPhepHoiBeThong: choPhep },
      });
      cohortIds.push(cohort.id);
      return cohort.id;
    }
    const a = await makeCourse("a");
    const b = await makeCourse("b");
    cohortA1 = await makeCohort(a, "MK-A1");
    cohortA2 = await makeCohort(a, "MK-A2");
    cohortB1 = await makeCohort(b, "MK-B1");
    cohortOff = await makeCohort(b, "MK-OFF", false);

    async function makeUser(label: string, role: "student" | "trainer" | "academic_admin" | "finance_admin") {
      const u = await prisma.nguoiDung.create({
        data: { email: `mk-${label}-${suffix}@example.test`, hoTen: label, authUserId: `mk-${label}-${suffix}`, roles: { create: { role } } },
      });
      userIds.push(u.id);
      return u;
    }
    const student = await makeUser("student", "student");
    const studentOff = await makeUser("student-off", "student");
    const trainerA = await makeUser("trainer-a", "trainer");
    const admin = await makeUser("admin", "academic_admin");
    const finance = await makeUser("finance", "finance_admin");
    await prisma.enrollment.createMany({
      data: [
        { userId: student.id, cohortId: cohortA1, status: "active", activatedAt: new Date() },
        { userId: studentOff.id, cohortId: cohortOff, status: "active", activatedAt: new Date() },
      ],
    });
    await prisma.trainerAssignment.create({ data: { trainerId: trainerA.id, cohortId: cohortA1, role: "lead_trainer" } });
    for (const [token, u] of [
      [tokens.student, student],
      [tokens.studentOff, studentOff],
      [tokens.trainerA, trainerA],
      [tokens.admin, admin],
      [tokens.finance, finance],
    ] as const) {
      sessions.set(token, { authUserId: u.authUserId!, verifiedEmail: u.email });
    }

    async function makeDoc(
      label: string,
      scope: "global" | "course" | "cohort",
      target: bigint | null,
      title: string,
      opts: { mime?: string; deleted?: boolean; body?: Uint8Array } = {},
    ) {
      const storageKey = `mk/${suffix}/${label}`;
      const rows = await prisma.$queryRaw<Array<{ id: bigint }>>`
        INSERT INTO lop_hoc.knowledge_documents
          (scope, course_id, cohort_id, title, storage_key, mime_type, file_size_bytes, uploaded_by, deleted_at)
        VALUES (${scope}, ${scope === "course" ? target : null}, ${scope === "cohort" ? target : null}, ${title}, ${storageKey},
                ${opts.mime ?? "text/markdown"}, 100, ${admin.id}, ${opts.deleted ? new Date() : null})
        RETURNING id`;
      doc[label] = rows[0]!.id;
      docIds.push(rows[0]!.id);
      objects.set(storageKey, opts.body ?? MD(`# ${title}\nNội dung ${label}.`));
    }
    await makeDoc("global", "global", null, `MK Sổ tay chung ${suffix}`);
    await makeDoc("courseA", "course", a.courseId, `MK Tài liệu khoá A ${suffix}`);
    await makeDoc("courseB", "course", b.courseId, `MK Tài liệu khoá B ${suffix}`);
    await makeDoc("cohortA1", "cohort", cohortA1, `MK Tài liệu lớp A1 ${suffix}`);
    await makeDoc("cohortA2", "cohort", cohortA2, `MK Tài liệu lớp A2 ${suffix}`);
    await makeDoc("cohortB1", "cohort", cohortB1, `MK Tài liệu lớp B1 ${suffix}`);
    await makeDoc("deleted", "cohort", cohortA1, `MK Đã xoá ${suffix}`, { deleted: true });
    await makeDoc("pdf", "global", null, `MK Sách PDF ${suffix}`, { mime: "application/pdf", body: MD("%PDF-1.7") });
    await makeDoc("big", "global", null, `MK Tài liệu dài ${suffix}`, { body: MD("a".repeat(200_001)) });
    await makeDoc("twin1", "global", null, `MK Bản trùng ${suffix}`);
    await makeDoc("twin2", "global", null, `MK Bản trùng ${suffix}`);
    // Bài nguồn repo (migration 075): toàn văn ở noi_dung, không có tệp trên R2 — thêm bằng đúng hàm máy nạp dùng.
    const repoRows = await prisma.$queryRaw<Array<{ id: bigint }>>`
      SELECT lop_hoc.kho_repo_them(${`G9-mk-${suffix}.md`}, ${`MK Bài nguồn repo ${suffix}`}, ${"# MK Bài nguồn repo\nNội dung nạp từ repo."}) AS id`;
    doc.repo = repoRows[0]!.id;
    docIds.push(repoRows[0]!.id);
  }, 60_000);

  beforeEach(() => {
    r2Reads.length = 0;
    searchChunks.mockReset().mockResolvedValue([]);
    embedQuery.mockClear();
  });

  afterAll(async () => {
    sessions.clear();
    if (prisma) {
      await prisma.$executeRaw`DELETE FROM lop_hoc.knowledge_documents WHERE id = ANY(${docIds}::bigint[])`;
      await prisma.enrollment.deleteMany({ where: { cohortId: { in: cohortIds } } });
      await prisma.trainerAssignment.deleteMany({ where: { cohortId: { in: cohortIds } } });
      await prisma.cohort.deleteMany({ where: { id: { in: cohortIds } } });
      await prisma.curriculumVersion.deleteMany({ where: { id: { in: versionIds } } });
      await prisma.course.deleteMany({ where: { id: { in: courseIds } } });
      await prisma.userRole.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.nguoiDung.deleteMany({ where: { id: { in: userIds } } });
      await prisma.$disconnect();
    }
    if (app) await app.close();
  });

  describe("học viên chỉ đọc đúng phạm vi ghi danh của mình", () => {
    test("tài liệu chung, khoá của mình, lớp của mình ⇒ 200 kèm nội dung và loại tài liệu", async () => {
      const g = await read(tokens.student, doc.global!);
      expect(g.status).toBe(200);
      expect(g.json.data).toMatchObject({ id: String(doc.global), kind: "kiến thức chung", truncated: false });
      expect(String(g.json.data.content)).toContain("Nội dung global.");
      const c = await read(tokens.student, doc.courseA!);
      expect(c.status).toBe(200);
      expect(c.json.data.kind).toBe("tài liệu khoá");
      const k = await read(tokens.student, doc.cohortA1!);
      expect(k.status).toBe(200);
      expect(k.json.data.kind).toBe(`tài liệu lớp MK-A1-${suffix}`);
    });

    test("tài liệu khoá khác, lớp khác cùng khoá, lớp khoá khác ⇒ cùng một 404 NOT_FOUND, không đọc R2", async () => {
      for (const label of ["courseB", "cohortA2", "cohortB1"]) {
        const res = await read(tokens.student, doc[label]!);
        expect({ label, status: res.status, code: res.json.error?.code }).toEqual({ label, status: 404, code: "NOT_FOUND" });
      }
      const missing = await read(tokens.student, 9_000_000_000n);
      expect(missing.status).toBe(404);
      expect(missing.json.error.code).toBe("NOT_FOUND");
      expect(r2Reads).toEqual([]);
    });
  });

  describe("lớp tắt hỏi Bé Thông ⇒ chặn cả ba route", () => {
    test("403 ASSISTANT_NOT_ENABLED trên search, đọc theo id và đọc theo tên", async () => {
      const routes = [
        `/v1/me/knowledge/search?q=${encodeURIComponent("tên miền")}`,
        `/v1/me/knowledge/documents/${doc.global}`,
        `/v1/me/knowledge/documents?title=${encodeURIComponent("MK Sổ tay chung")}`,
      ];
      for (const route of routes) {
        const res = await get(tokens.studentOff, route);
        expect({ route, status: res.status, code: res.json.error?.code, ly_do: res.json.error?.details?.ly_do }).toEqual({
          route,
          status: 403,
          code: "ASSISTANT_NOT_ENABLED",
          ly_do: "lop_tat",
        });
      }
      expect(r2Reads).toEqual([]);
      expect(embedQuery).not.toHaveBeenCalled();
    });
  });

  describe("nhân sự đọc mọi tài liệu kho (.ai/DC-be-thong-staff-tra-moi-tai-lieu.md)", () => {
    test("giảng viên lớp A1 đọc được cả tài liệu của lớp không phân công và khoá khác", async () => {
      for (const label of ["global", "courseA", "cohortA1", "cohortA2", "cohortB1", "courseB"]) {
        expect({ label, status: (await read(tokens.trainerA, doc[label]!)).status }).toEqual({ label, status: 200 });
      }
    });

    test("quản trị học vụ đọc được cả tài liệu lớp không thuộc ai phụ trách", async () => {
      for (const label of ["cohortA2", "cohortB1", "courseB", "cohortA1"]) {
        expect({ label, status: (await read(tokens.admin, doc[label]!)).status }).toEqual({ label, status: 200 });
      }
    });

    test("vai trò ngoài năm role của route (finance_admin) ⇒ 403 từ RbacGuard", async () => {
      expect((await read(tokens.finance, doc.global!)).status).toBe(403);
      expect((await get(null, `/v1/me/knowledge/documents/${doc.global}`)).status).toBe(401);
    });
  });

  describe("tài liệu đã xoá mềm", () => {
    test("404 theo id và theo tên (khớp đủ lẫn khớp chứa), kể cả với quản trị", async () => {
      for (const token of [tokens.student, tokens.trainerA, tokens.admin]) {
        expect((await read(token, doc.deleted!)).status).toBe(404);
        expect((await readTitle(token, `MK Đã xoá ${suffix}`)).status).toBe(404);
        expect((await readTitle(token, "MK Đã xoá")).status).toBe(404);
      }
      expect(r2Reads).toEqual([]);
    });
  });

  describe("đọc theo tên", () => {
    test("khớp đủ không phân biệt hoa thường; khớp chứa khi không có khớp đủ", async () => {
      const exact = await readTitle(tokens.student, `mk sổ TAY chung ${suffix}`);
      expect(exact.status).toBe(200);
      expect(exact.json.data.id).toBe(String(doc.global));
      const contains = await readTitle(tokens.student, `Tài liệu khoá A ${suffix}`);
      expect(contains.status).toBe(200);
      expect(contains.json.data.id).toBe(String(doc.courseA));
    });

    test("nhiều tài liệu cùng tên ⇒ 409 kèm danh sách {id,title}; tên không có ⇒ 404; ký tự % không là ký tự đại diện", async () => {
      const twin = await readTitle(tokens.student, `MK Bản trùng ${suffix}`);
      expect(twin.status).toBe(409);
      expect(twin.json.error.code).toBe("KNOWLEDGE_DOCUMENT_AMBIGUOUS");
      expect(twin.json.error.details?.documents).toEqual([
        { id: String(doc.twin1), title: `MK Bản trùng ${suffix}` },
        { id: String(doc.twin2), title: `MK Bản trùng ${suffix}` },
      ]);
      expect((await readTitle(tokens.student, `không có tài liệu này ${suffix}`)).status).toBe(404);
      expect((await readTitle(tokens.student, "%")).status).toBe(404);
    });

    test("ngoài phạm vi thì không lộ qua tên: học viên gõ đúng tên tài liệu lớp khác ⇒ 404", async () => {
      expect((await readTitle(tokens.student, `MK Tài liệu lớp A2 ${suffix}`)).status).toBe(404);
      expect((await readTitle(tokens.student, `MK Tài liệu khoá B ${suffix}`)).status).toBe(404);
    });
  });

  describe("định dạng và độ dài", () => {
    test("PDF ⇒ 422 UNPROCESSABLE_ENTITY, không đọc R2", async () => {
      const res = await read(tokens.student, doc.pdf!);
      expect(res.status).toBe(422);
      expect(res.json.error.code).toBe("UNPROCESSABLE_ENTITY");
      expect(r2Reads).toEqual([]);
    });

    test("bài nguồn repo: đọc theo id và theo tên ⇒ 200 kèm noi_dung, R2 không bị gọi", async () => {
      const byId = await read(tokens.student, doc.repo!);
      expect(byId.status).toBe(200);
      expect(byId.json.data).toMatchObject({
        id: String(doc.repo),
        title: `MK Bài nguồn repo ${suffix}`,
        kind: "kiến thức chung",
        content: "# MK Bài nguồn repo\nNội dung nạp từ repo.",
        truncated: false,
      });
      const byTitle = await readTitle(tokens.trainerA, `MK Bài nguồn repo ${suffix}`);
      expect(byTitle.status).toBe(200);
      expect(String(byTitle.json.data.content)).toContain("Nội dung nạp từ repo.");
      expect(r2Reads).toEqual([]);
    });

    test("tài liệu dài hơn 200.000 ký tự bị cắt và báo truncated", async () => {
      const res = await read(tokens.student, doc.big!);
      expect(res.status).toBe(200);
      expect(res.json.data.truncated).toBe(true);
      expect(String(res.json.data.content)).toHaveLength(200_000);
    });
  });

  describe("tìm", () => {
    test("học viên: tìm đi qua RagQueryService thật, kết quả kho có document_id đọc lại được", async () => {
      searchChunks.mockResolvedValue([
        {
          knowledgeDocumentId: doc.global!,
          scope: "global",
          courseId: null,
          cohortId: null,
          title: "Sổ tay G0",
          sectionTitle: "Trang 1",
          contentChunk: "Mua tên miền ở iNET hoặc MegaHost.",
          page: 1,
          similarityScore: 0.9,
        },
      ]);
      const res = await get(tokens.student, `/v1/me/knowledge/search?q=${encodeURIComponent("mua tên miền ở đâu")}`);
      expect(res.status).toBe(200);
      const hit = res.json.data.results!.find((r) => r.document_title === "Sổ tay G0");
      expect(hit).toMatchObject({ document_id: String(doc.global), content_chunk: "Mua tên miền ở iNET hoặc MegaHost." });
      const sent = searchChunks.mock.calls[0]![0] as { courseIds: bigint[]; cohortIds: bigint[]; includeGlobal: boolean };
      expect(sent.cohortIds).toEqual([cohortA1]);
      expect(sent.courseIds).toEqual([courseIds[0]]);
      expect(sent.includeGlobal).toBe(true);
    });

    test("q rỗng hoặc dài quá 1.000 ký tự ⇒ 400 VALIDATION_FAILED", async () => {
      expect((await get(tokens.student, "/v1/me/knowledge/search?q=%20%20")).json.error.code).toBe("VALIDATION_FAILED");
      expect((await get(tokens.student, `/v1/me/knowledge/search?q=${"a".repeat(1001)}`)).status).toBe(400);
      expect((await get(tokens.student, "/v1/me/knowledge/search")).status).toBe(400);
    });

    test("id không phải số dương ⇒ 400 VALIDATION_FAILED", async () => {
      expect((await get(tokens.student, "/v1/me/knowledge/documents/abc")).status).toBe(400);
      expect((await get(tokens.student, "/v1/me/knowledge/documents/0")).status).toBe(400);
    });
  });
});
