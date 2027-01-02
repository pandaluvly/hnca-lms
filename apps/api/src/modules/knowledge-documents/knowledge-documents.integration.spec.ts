import "reflect-metadata";
import { Module } from "@nestjs/common";
import type { INestApplication } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { PrismaClient } from "@prisma/client";
import { Test } from "@nestjs/testing";
import { PrismaModule } from "../../common/database/prisma.module";
import { HncaExceptionFilter } from "../../common/filters/hnca-exception.filter";
import { AuthGuard } from "../../common/guards/auth.guard";
import { CohortResourceGuard } from "../../common/guards/cohort-resource.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { AuditWriterService } from "../audit/audit-writer.service";
import { AuthService } from "../auth/auth.service";
import { HNCA_AUTH } from "../auth/auth.tokens";
import { SESSION_VERIFIER_PORT, type SessionVerifierPort, type VerifiedSession } from "../auth/session-verifier.port";
import { CohortsRepository } from "../cohorts/cohorts.repository";
import { CohortsService } from "../cohorts/cohorts.service";
import { CurriculumService } from "../curriculum/curriculum.service";
import { EnrollmentService } from "../enrollment/enrollment.service";
import { EscalationsService } from "../escalations/escalations.service";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { R2PreconditionFailedError } from "../storage/r2.client";
import { StorageService } from "../storage/storage.service";
import { UsersModule } from "../users/users.module";
import { CohortKnowledgeDocumentsController } from "./cohort-knowledge-documents.controller";
import { CourseKnowledgeDocumentsController } from "./course-knowledge-documents.controller";
import { GlobalKnowledgeDocumentsController } from "./global-knowledge-documents.controller";
import { KnowledgeDocumentsRepository } from "./knowledge-documents.repository";
import { KnowledgeDocumentsService } from "./knowledge-documents.service";

const DATABASE_URL = process.env.DATABASE_URL;
const COOKIE = "hnca-knowledge-docs-session";
const sessions = new Map<string, VerifiedSession>();
const fakeAuth = { $context: Promise.resolve({ authCookies: { sessionToken: { name: COOKIE } } }) };
const fakeVerifier: SessionVerifierPort = { verifySession: async (token) => sessions.get(token) ?? null };

/**
 * R2 giả trong bộ nhớ, có ETag theo phiên bản và ghi lại mọi lệnh. `sizeOverride` giả lập HEAD báo
 * cỡ lớn mà không cấp 20 MB; `afterRead` cho test chen một lần ghi đè ngay sau lần đọc kiểm nội dung, trước khi chép.
 */
const objects = new Map<string, { bytes: Uint8Array; etag: string; sizeOverride?: number }>();
const deleted: string[] = [];
const commands: string[] = [];
const signedDownloads: Array<{ key: string; response?: { contentType: string; contentDisposition: string } }> = [];
let etagSeq = 0;
let afterRead: (() => void) | null = null;
function putObject(key: string, bytes: Uint8Array, sizeOverride?: number): void {
  etagSeq += 1;
  objects.set(key, { bytes, etag: `"v${etagSeq}"`, sizeOverride });
}
class FakePreconditionFailed extends R2PreconditionFailedError {}
const fakeStorage = {
  signUploadUrl: async (key: string) => ({ url: `https://put.test/${encodeURIComponent(key)}`, expiresAt: new Date(Date.now() + 900_000) }),
  signDownloadUrl: async (key: string, _ttl: number, response?: { contentType: string; contentDisposition: string }) => {
    signedDownloads.push({ key, response });
    return `https://get.test/${encodeURIComponent(key)}?sig=1`;
  },
  headObject: async (key: string) => {
    commands.push(`HEAD ${key}`);
    const o = objects.get(key);
    return o ? { sizeBytes: o.sizeOverride ?? o.bytes.length, contentType: null, etag: o.etag } : null;
  },
  readObjectRange: async (key: string, range: { start: number; end: number } | { suffix: number }, ifMatch?: string) => {
    commands.push(`GET ${key}`);
    const o = objects.get(key);
    if (!o) return null;
    if (ifMatch !== undefined && ifMatch !== o.etag) throw new FakePreconditionFailed();
    const out = "suffix" in range ? o.bytes.subarray(Math.max(0, o.bytes.length - range.suffix)) : o.bytes.subarray(range.start, range.end + 1);
    const hook = afterRead;
    afterRead = null;
    hook?.();
    return out;
  },
  copyObjectIfMatch: async (source: string, destination: string, ifMatch: string) => {
    commands.push(`COPY ${source} -> ${destination}`);
    const o = objects.get(source);
    if (!o) return null;
    if (ifMatch !== o.etag) throw new FakePreconditionFailed();
    putObject(destination, o.bytes.slice(), o.sizeOverride);
    return true;
  },
  deleteObjects: async (keys: readonly string[]) => {
    for (const k of keys) { objects.delete(k); deleted.push(k); commands.push(`DELETE ${k}`); }
    return [...keys];
  },
} as unknown as StorageService;

/** ZIP "stored" tối thiểu (local header + central directory + EOCD) với các mục cho trước. */
function makeZip(names: string[]): Uint8Array {
  const enc = new TextEncoder();
  const locals: number[] = [];
  const central: number[] = [];
  const le = (n: number, bytes: number) => Array.from({ length: bytes }, (_, i) => (n >>> (8 * i)) & 0xff);
  for (const name of names) {
    const nameBytes = [...enc.encode(name)];
    const data = [...enc.encode("<x/>")];
    const offset = locals.length;
    locals.push(...le(0x04034b50, 4), ...le(20, 2), 0, 0, 0, 0, 0, 0, 0, 0, ...le(0, 4), ...le(data.length, 4), ...le(data.length, 4), ...le(nameBytes.length, 2), 0, 0, ...nameBytes, ...data);
    central.push(...le(0x02014b50, 4), ...le(20, 2), ...le(20, 2), 0, 0, 0, 0, 0, 0, 0, 0, ...le(0, 4), ...le(data.length, 4), ...le(data.length, 4), ...le(nameBytes.length, 2), 0, 0, 0, 0, 0, 0, 0, 0, ...le(0, 4), ...le(offset, 4), ...nameBytes);
  }
  const eocd = [...le(0x06054b50, 4), 0, 0, 0, 0, ...le(names.length, 2), ...le(names.length, 2), ...le(central.length, 4), ...le(locals.length, 4), 0, 0];
  return new Uint8Array([...locals, ...central, ...eocd]);
}

function assertTestDatabase(url: string | undefined): void {
  const dbName = /\/([^/?]+)(\?.*)?$/.exec(url ?? "")?.[1];
  if (!dbName || dbName === "hnca" || !dbName.toLowerCase().includes("test")) throw new Error("knowledge documents integration requires a test DATABASE_URL");
}
if (!DATABASE_URL) throw new Error("knowledge-documents.integration.spec.ts requires DATABASE_URL; do not skip this test.");
assertTestDatabase(DATABASE_URL);

/** Controller, guard, service, repository thật trên PostgreSQL; chỉ Better Auth và R2 là giả. */
@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), PrismaModule, UsersModule],
  controllers: [CourseKnowledgeDocumentsController, CohortKnowledgeDocumentsController, GlobalKnowledgeDocumentsController],
  providers: [
    AuthGuard, RbacGuard, CohortResourceGuard, AuthService, CohortsRepository, CohortsService,
    KnowledgeDocumentsRepository, KnowledgeDocumentsService,
    { provide: HNCA_AUTH, useValue: fakeAuth },
    { provide: SESSION_VERIFIER_PORT, useValue: fakeVerifier },
    { provide: StorageService, useValue: fakeStorage },
    { provide: OutboxWriterService, useValue: { emit: async () => undefined } },
    { provide: AuditWriterService, useValue: { write: async () => undefined } },
    { provide: EscalationsService, useValue: { countOpenTicketsForCohort: async () => 0 } },
    { provide: EnrollmentService, useValue: { getStudentProgress: async () => { throw new Error("student audience not used"); } } },
    { provide: CurriculumService, useValue: {} },
  ],
})
class KnowledgeDocumentsHttpHarnessModule {}

type ErrorBody = { success: false; error: { code: string } };
type Doc = { id: string; title: string; ingest_status: string; format: string | null; size_bytes: number };
type UploadUrl = { upload_id: string; upload_url: string; content_type: string; max_size_bytes: number };
/** Thân response dùng chung cho mọi route trong file; từng test tự chọn field cần đọc. */
type ApiData = Doc & UploadUrl & { url: string; expires_at: string; course_id: string; documents: Doc[] } & Doc[];
type ApiBody = { success: boolean; error: { code: string; message: string }; data: ApiData };

const PDF = new TextEncoder().encode("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n");
const DOCX = makeZip(["[Content_Types].xml", "word/document.xml"]);
const XLSX = makeZip(["[Content_Types].xml", "xl/workbook.xml"]);
const PLAIN_ZIP = makeZip(["notes.txt"]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const TEXT = new TextEncoder().encode("# Sổ tay khoá học\nNội dung tiếng Việt.");

describe("Tài liệu Bé Thông — quản trị tải lên (PostgreSQL + guard thật)", () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let baseUrl: string;
  let courseId: bigint, versionId: bigint, cohortAId: bigint, cohortBId: bigint;
  const userIds: bigint[] = [];
  /** Tài liệu global không gắn khoá/lớp nào của fixture ⇒ dọn theo id. */
  const globalDocIds: bigint[] = [];
  const tokens = { admin: "kd-admin", superAdmin: "kd-super", trainerA: "kd-trainer-a", trainerB: "kd-trainer-b", mentor: "kd-mentor", student: "kd-student" };
  /** Mọi response kèm đường dẫn đã gọi. */
  const responses: Array<{ path: string; text: string }> = [];

  async function call(token: string | null, method: string, path: string, body?: unknown): Promise<{ status: number; json: ApiBody }> {
    const headers: Record<string, string> = {};
    if (token) headers.Cookie = `${COOKIE}=${token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(`${baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    responses.push({ path, text });
    return { status: res.status, json: text ? JSON.parse(text) : null };
  }

  /** Xin link PUT, "tải" bytes lên R2 giả theo key trong link, rồi xác nhận. */
  async function upload(token: string, base: string, fileName: string, bytes: Uint8Array, opts: { title?: string; sizeOverride?: number } = {}) {
    const intent = await call(token, "POST", `${base}/upload-url`, { file_name: fileName, size_bytes: bytes.length });
    if (intent.status !== 201) return { intent, confirm: null as null | { status: number; json: ApiBody }, key: null as string | null, uploadId: null as string | null };
    const data: UploadUrl = intent.json.data;
    const key = decodeURIComponent(data.upload_url.replace("https://put.test/", ""));
    putObject(key, bytes, opts.sizeOverride);
    const format = fileName.split(".").pop()!.toLowerCase();
    const confirm = await call(token, "POST", base, { upload_id: data.upload_id, format, title: opts.title ?? fileName });
    return { intent, confirm, key, uploadId: data.upload_id };
  }

  const courseBase = () => `/v1/courses/${courseId}/knowledge-documents`;
  const cohortBase = (id: bigint) => `/v1/staff/cohorts/${id}/knowledge-documents`;
  const globalBase = "/v1/admin/knowledge-documents";

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [KnowledgeDocumentsHttpHarnessModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new HncaExceptionFilter());
    app.setGlobalPrefix("v1", { exclude: ["health", "health/{*path}"] });
    await app.init(); await app.listen(0);
    const address = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : address}`;
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    courseId = (await prisma.course.create({ data: { slug: `kd-${suffix}`, title: "Khoá KD" } })).id;
    versionId = (await prisma.curriculumVersion.create({ data: { courseId, versionCode: `kd-${suffix}`, title: "KD" } })).id;
    const [a, b] = await Promise.all(["A", "B"].map((label) => prisma.cohort.create({ data: { courseId, curriculumVersionId: versionId, code: `KD-${label}-${suffix}`, title: `Lớp ${label}`, startDate: new Date() } })));
    cohortAId = a!.id; cohortBId = b!.id;
    const mk = async (label: string, role: "academic_admin" | "super_admin" | "trainer" | "mentor" | "student") => {
      const u = await prisma.nguoiDung.create({ data: { email: `kd-${label}-${suffix}@example.test`, hoTen: label, authUserId: `kd-${label}-${suffix}`, roles: { create: { role } } } });
      userIds.push(u.id);
      return u;
    };
    const admin = await mk("admin", "academic_admin");
    const superAdmin = await mk("super", "super_admin");
    const trainerA = await mk("trainer-a", "trainer");
    const trainerB = await mk("trainer-b", "trainer");
    const mentor = await mk("mentor", "mentor");
    const student = await mk("student", "student");
    await prisma.trainerAssignment.createMany({ data: [
      { trainerId: trainerA.id, cohortId: cohortAId, role: "lead_trainer" },
      { trainerId: trainerB.id, cohortId: cohortBId, role: "lead_trainer" },
    ] });
    await prisma.enrollment.create({ data: { userId: student.id, cohortId: cohortAId, status: "active", activatedAt: new Date() } });
    for (const [token, u] of [[tokens.admin, admin], [tokens.superAdmin, superAdmin], [tokens.trainerA, trainerA], [tokens.trainerB, trainerB], [tokens.mentor, mentor], [tokens.student, student]] as const) {
      sessions.set(token, { authUserId: u.authUserId!, verifiedEmail: u.email });
    }
  }, 60_000);

  afterAll(async () => {
    sessions.clear();
    if (prisma) {
      await prisma.$executeRaw`DELETE FROM lop_hoc.knowledge_documents WHERE course_id = ${courseId} OR cohort_id IN (${cohortAId}, ${cohortBId})`;
      for (const id of globalDocIds) await prisma.$executeRaw`DELETE FROM lop_hoc.knowledge_documents WHERE id = ${id}`;
      await prisma.enrollment.deleteMany({ where: { cohortId: { in: [cohortAId, cohortBId] } } });
      await prisma.trainerAssignment.deleteMany({ where: { cohortId: { in: [cohortAId, cohortBId] } } });
      await prisma.cohort.deleteMany({ where: { id: { in: [cohortAId, cohortBId] } } });
      await prisma.curriculumVersion.deleteMany({ where: { id: versionId } });
      await prisma.course.deleteMany({ where: { id: courseId } });
      await prisma.userRole.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.nguoiDung.deleteMany({ where: { id: { in: userIds } } });
      await prisma.$disconnect();
    }
    if (app) await app.close();
  });

  test("giảng viên lớp A tải tài liệu lớp A: dòng pending, đúng phạm vi, không lộ storage_key", async () => {
    const { intent, confirm, key } = await upload(tokens.trainerA, cohortBase(cohortAId), "ghi-chu.md", TEXT, { title: "Ghi chú buổi bù" });
    expect(intent.status).toBe(201);
    expect(intent.json.data.content_type).toBe("text/markdown");
    expect(confirm!.status).toBe(201);
    const doc = confirm!.json.data as Doc;
    expect(doc).toMatchObject({ title: "Ghi chú buổi bù", ingest_status: "pending", format: "md", size_bytes: TEXT.length });
    const rows = await prisma.$queryRaw<Array<{ scope: string; cohort_id: bigint | null; course_id: bigint | null; ingest_status: string; storage_key: string }>>`
      SELECT scope, cohort_id, course_id, ingest_status, storage_key FROM lop_hoc.knowledge_documents WHERE id = ${BigInt(doc.id)}`;
    // Link PUT chỉ trỏ vào key TẠM; dòng lưu key chính thức do server chép sang, key tạm bị xoá.
    expect(key).toMatch(/^knowledge-staging\/cohort\//);
    const finalKey = key!.replace(/^knowledge-staging\//, "knowledge/");
    expect(rows[0]).toMatchObject({ scope: "cohort", cohort_id: cohortAId, course_id: null, ingest_status: "pending", storage_key: finalKey });
    expect(objects.get(finalKey)?.bytes).toEqual(TEXT);
    expect(objects.has(key!)).toBe(false);
    const list = await call(tokens.trainerA, "GET", cohortBase(cohortAId));
    expect(list.status).toBe(200);
    expect(list.json.data.course_id).toBe(courseId.toString());
    expect((list.json.data.documents as Doc[]).map((d) => d.id)).toEqual([doc.id]);
    expect(JSON.stringify(list.json)).not.toContain("storage_key");

    const dl = await call(tokens.trainerA, "GET", `${cohortBase(cohortAId)}/${doc.id}/download`);
    expect(dl.status).toBe(200);
    expect(dl.json.data.url).toMatch(/^https:\/\/get\.test\//);
    expect(Object.keys(dl.json.data).sort()).toEqual(["expires_at", "url"]);
  });

  test("giảng viên lớp A không xem/tải lên/tải về/xoá được tài liệu lớp B (403), kể cả đi vòng qua route lớp A (404)", async () => {
    const { confirm } = await upload(tokens.trainerB, cohortBase(cohortBId), "lop-b.pdf", PDF);
    expect(confirm!.status).toBe(201);
    const docB = (confirm!.json.data as Doc).id;

    for (const [method, path, body] of [
      ["GET", cohortBase(cohortBId), undefined],
      ["POST", `${cohortBase(cohortBId)}/upload-url`, { file_name: "x.pdf", size_bytes: 10 }],
      ["POST", cohortBase(cohortBId), { upload_id: "00000000-0000-4000-8000-000000000000", format: "pdf", title: "x" }],
      ["GET", `${cohortBase(cohortBId)}/${docB}/download`, undefined],
      ["DELETE", `${cohortBase(cohortBId)}/${docB}`, undefined],
    ] as const) {
      const r = await call(tokens.trainerA, method, path, body);
      expect([method, path, r.status]).toEqual([method, path, 403]);
      expect((r.json as ErrorBody).error.code).toBe("FORBIDDEN");
    }
    expect((await call(tokens.trainerA, "GET", `${cohortBase(cohortAId)}/${docB}/download`)).status).toBe(404);
    expect((await call(tokens.trainerA, "DELETE", `${cohortBase(cohortAId)}/${docB}`)).status).toBe(404);
    const alive = await prisma.$queryRaw<Array<{ deleted_at: Date | null }>>`SELECT deleted_at FROM lop_hoc.knowledge_documents WHERE id = ${BigInt(docB)}`;
    expect(alive[0]!.deleted_at).toBeNull();
  });

  test("giảng viên không đụng được tài liệu khoá (403); admin (academic_admin, super_admin) được", async () => {
    const { confirm } = await upload(tokens.admin, courseBase(), "so-tay.docx", DOCX, { title: "Sổ tay" });
    expect(confirm!.status).toBe(201);
    const docC = confirm!.json.data as Doc;
    expect(docC).toMatchObject({ ingest_status: "pending", format: "docx" });

    for (const [method, path, body] of [
      ["GET", courseBase(), undefined],
      ["POST", `${courseBase()}/upload-url`, { file_name: "x.pdf", size_bytes: 10 }],
      ["GET", `${courseBase()}/${docC.id}/download`, undefined],
      ["DELETE", `${courseBase()}/${docC.id}`, undefined],
    ] as const) {
      const r = await call(tokens.trainerA, method, path, body);
      expect([method, path, r.status]).toEqual([method, path, 403]);
    }
    // Tài liệu khoá không lọt qua route lớp.
    expect((await call(tokens.trainerA, "GET", `${cohortBase(cohortAId)}/${docC.id}/download`)).status).toBe(404);

    const superList = await call(tokens.superAdmin, "GET", courseBase());
    expect(superList.status).toBe(200);
    expect((superList.json.data as Doc[]).map((d) => d.id)).toContain(docC.id);
    expect((await call(tokens.admin, "GET", `${courseBase()}/${docC.id}/download`)).status).toBe(200);
    // Admin vào được lớp không được phân công.
    expect((await call(tokens.admin, "GET", cohortBase(cohortBId))).status).toBe(200);

    const del = await call(tokens.superAdmin, "DELETE", `${courseBase()}/${docC.id}`);
    expect(del.status).toBe(200);
    const row = await prisma.$queryRaw<Array<{ deleted_at: Date | null }>>`SELECT deleted_at FROM lop_hoc.knowledge_documents WHERE id = ${BigInt(docC.id)}`;
    expect(row[0]!.deleted_at).not.toBeNull();
    expect(((await call(tokens.admin, "GET", courseBase())).json.data as Doc[]).map((d) => d.id)).not.toContain(docC.id);
    expect((await call(tokens.admin, "GET", `${courseBase()}/${docC.id}/download`)).status).toBe(404);
    expect((await call(tokens.admin, "DELETE", `${courseBase()}/${docC.id}`)).status).toBe(404);
  });

  test("kiến thức chung (global): admin tải lên → dòng scope=global null/null, key knowledge/global/; tách khỏi route khoá/lớp", async () => {
    const { confirm, key } = await upload(tokens.admin, globalBase, "quy-che.pdf", PDF, { title: "Quy chế" });
    expect(confirm!.status).toBe(201);
    const doc = confirm!.json.data as Doc;
    globalDocIds.push(BigInt(doc.id));
    expect(key).toMatch(/^knowledge-staging\/global\/[0-9a-f-]+\.pdf$/);
    const rows = await prisma.$queryRaw<Array<{ scope: string; course_id: bigint | null; cohort_id: bigint | null; storage_key: string }>>`
      SELECT scope, course_id, cohort_id, storage_key FROM lop_hoc.knowledge_documents WHERE id = ${BigInt(doc.id)}`;
    expect(rows[0]).toMatchObject({ scope: "global", course_id: null, cohort_id: null, storage_key: key!.replace(/^knowledge-staging\//, "knowledge/") });

    const list = await call(tokens.superAdmin, "GET", globalBase);
    expect(list.status).toBe(200);
    expect((list.json.data as Doc[]).map((d) => d.id)).toContain(doc.id);
    expect(JSON.stringify(list.json)).not.toContain("storage_key");
    expect((await call(tokens.admin, "GET", `${globalBase}/${doc.id}/download`)).status).toBe(200);

    // Không lọt chéo phạm vi: id global qua route khoá/lớp ⇒ 404; danh sách khoá/lớp không chứa nó.
    expect((await call(tokens.admin, "GET", `${courseBase()}/${doc.id}/download`)).status).toBe(404);
    expect((await call(tokens.admin, "GET", `${cohortBase(cohortAId)}/${doc.id}/download`)).status).toBe(404);
    expect((await call(tokens.admin, "DELETE", `${courseBase()}/${doc.id}`)).status).toBe(404);
    expect(((await call(tokens.admin, "GET", courseBase())).json.data as Doc[]).map((d) => d.id)).not.toContain(doc.id);
    // Và ngược lại: tài liệu lớp không lọt qua route global.
    const { confirm: lop } = await upload(tokens.trainerA, cohortBase(cohortAId), "lop-a.pdf", PDF);
    const lopId = (lop!.json.data as Doc).id;
    expect((await call(tokens.admin, "GET", `${globalBase}/${lopId}/download`)).status).toBe(404);
    expect((await call(tokens.admin, "DELETE", `${globalBase}/${lopId}`)).status).toBe(404);
    expect((list.json.data as Doc[]).map((d) => d.id)).not.toContain(lopId);

    const del = await call(tokens.superAdmin, "DELETE", `${globalBase}/${doc.id}`);
    expect(del.status).toBe(200);
    expect(((await call(tokens.admin, "GET", globalBase)).json.data as Doc[]).map((d) => d.id)).not.toContain(doc.id);
  });

  test("bài nguồn repo: danh sách có nguon/repo_path; xoá và tải ⇒ 409 KNOWLEDGE_DOCUMENT_REPO_MANAGED đúng câu, dòng còn sống; bài tải lên vẫn như cũ", async () => {
    const repoPath = `G9-bai-nguon-repo-${Date.now()}.md`;
    const [created] = await prisma.$queryRaw<Array<{ id: bigint }>>`
      SELECT lop_hoc.kho_repo_them(${repoPath}, ${"Bài nguồn repo"}, ${"# Bài nguồn repo\nNội dung nạp từ repo."}) AS id`;
    const repoId = created!.id;
    globalDocIds.push(repoId);
    const { confirm } = await upload(tokens.admin, globalBase, "tai-len.md", TEXT, { title: "Bài tải lên" });
    const uploaded = confirm!.json.data as Doc;
    globalDocIds.push(BigInt(uploaded.id));

    const list = (await call(tokens.admin, "GET", globalBase)).json.data as unknown as Array<Doc & { nguon: string; repo_path: string | null; uploaded_by_name: string | null }>;
    const repoDoc = list.find((d) => d.id === repoId.toString());
    expect(repoDoc).toMatchObject({ nguon: "repo", repo_path: repoPath, format: "md", uploaded_by_name: null });
    expect(list.find((d) => d.id === uploaded.id)).toMatchObject({ nguon: "upload", repo_path: null });

    const DELETE_MESSAGE = "Không xoá được ở đây vì bài này được nạp tự động từ bộ tài liệu của Bé Thông. Muốn gỡ bài, hãy bỏ bài khỏi bộ tài liệu đó.";
    const DOWNLOAD_MESSAGE = "Bài này được nạp tự động từ bộ tài liệu của Bé Thông nên không có tệp để tải.";
    const signedBefore = signedDownloads.length;
    for (const token of [tokens.admin, tokens.superAdmin]) {
      const del = await call(token, "DELETE", `${globalBase}/${repoId}`);
      expect(del.status).toBe(409);
      expect(del.json.error.code).toBe("KNOWLEDGE_DOCUMENT_REPO_MANAGED");
      expect(del.json.error.message).toBe(DELETE_MESSAGE);
      const dl = await call(token, "GET", `${globalBase}/${repoId}/download`);
      expect(dl.status).toBe(409);
      expect(dl.json.error.code).toBe("KNOWLEDGE_DOCUMENT_REPO_MANAGED");
      expect(dl.json.error.message).toBe(DOWNLOAD_MESSAGE);
    }
    expect(signedDownloads.length).toBe(signedBefore);
    const [row] = await prisma.$queryRaw<Array<{ deleted_at: Date | null }>>`SELECT deleted_at FROM lop_hoc.knowledge_documents WHERE id = ${repoId}`;
    expect(row!.deleted_at).toBeNull();

    // Bài tải lên: tải 200, xoá 200 như trước.
    expect((await call(tokens.admin, "GET", `${globalBase}/${uploaded.id}/download`)).status).toBe(200);
    expect((await call(tokens.admin, "DELETE", `${globalBase}/${uploaded.id}`)).status).toBe(200);

    // Dòng repo đã xoá mềm (do máy nạp) hoặc không có ⇒ 404, không phải 409.
    await prisma.$executeRaw`SELECT lop_hoc.kho_repo_xoa_mem(${repoId})`;
    expect((await call(tokens.admin, "DELETE", `${globalBase}/${repoId}`)).status).toBe(404);
    expect((await call(tokens.admin, "GET", `${globalBase}/${repoId}/download`)).status).toBe(404);
    expect((await call(tokens.admin, "DELETE", `${globalBase}/999999999`)).status).toBe(404);
  });

  test("kiến thức chung: giảng viên, mentor và học viên 403, khách 401 trên mọi route global", async () => {
    for (const [method, path, body] of [
      ["GET", globalBase, undefined],
      ["POST", `${globalBase}/upload-url`, { file_name: "x.pdf", size_bytes: 10 }],
      ["POST", globalBase, { upload_id: "00000000-0000-4000-8000-000000000000", format: "pdf", title: "x" }],
      ["GET", `${globalBase}/1/download`, undefined],
      ["DELETE", `${globalBase}/1`, undefined],
    ] as const) {
      for (const token of [tokens.trainerA, tokens.mentor, tokens.student]) {
        const r = await call(token, method, path, body);
        expect([token, method, path, r.status]).toEqual([token, method, path, 403]);
      }
      const anon = await call(null, method, path, body);
      expect([method, path, anon.status]).toEqual([method, path, 401]);
    }
  });

  test("học viên 403, khách 401 trên cả route khoá lẫn route lớp", async () => {
    for (const path of [courseBase(), cohortBase(cohortAId)]) {
      const s = await call(tokens.student, "GET", path);
      expect([path, s.status]).toEqual([path, 403]);
      const up = await call(tokens.student, "POST", `${path}/upload-url`, { file_name: "a.pdf", size_bytes: 5 });
      expect([path, up.status]).toEqual([path, 403]);
      const g = await call(null, "GET", path);
      expect([path, g.status]).toEqual([path, 401]);
    }
  });

  test("từ chối sai loại / quá cỡ ở cả hai bước; tệp bị từ chối bị xoá khỏi R2", async () => {
    const base = cohortBase(cohortAId);
    for (const name of ["anh.png", "anh.jpg", "bang.xlsx", "khong-duoi"]) {
      const r = await call(tokens.trainerA, "POST", `${base}/upload-url`, { file_name: name, size_bytes: 100 });
      expect([name, r.status, r.json.error.code]).toEqual([name, 400, "INVALID_MIME_TYPE"]);
    }
    const big = await call(tokens.trainerA, "POST", `${base}/upload-url`, { file_name: "to.pdf", size_bytes: 20 * 1024 * 1024 + 1 });
    expect([big.status, big.json.error.code]).toEqual([400, "FILE_SIZE_EXCEEDS_LIMIT"]);

    const disguised = await upload(tokens.trainerA, base, "anh-doi-duoi.txt", PNG);
    expect([disguised.confirm!.status, disguised.confirm!.json.error.code]).toEqual([400, "INVALID_MIME_TYPE"]);
    expect(deleted).toContain(disguised.key);

    const fakePdf = await upload(tokens.trainerA, base, "gia.pdf", TEXT);
    expect([fakePdf.confirm!.status, fakePdf.confirm!.json.error.code]).toEqual([400, "INVALID_MIME_TYPE"]);

    const fakeDocx = await upload(tokens.trainerA, base, "gia.docx", PDF);
    expect(fakeDocx.confirm!.status).toBe(400);

    const oversized = await upload(tokens.trainerA, base, "lon.pdf", PDF, { sizeOverride: 20 * 1024 * 1024 + 1 });
    expect([oversized.confirm!.status, oversized.confirm!.json.error.code]).toEqual([400, "FILE_SIZE_EXCEEDS_LIMIT"]);
    expect(deleted).toContain(oversized.key);

    const missing = await call(tokens.trainerA, "POST", base, { upload_id: "11111111-1111-4111-8111-111111111111", format: "pdf", title: "Không có tệp" });
    expect([missing.status, missing.json.error.code]).toEqual([400, "UPLOAD_INTENT_UNVERIFIED"]);

    const keys = [disguised.key, fakePdf.key, fakeDocx.key, oversized.key];
    const leaked = await prisma.$queryRaw<Array<{ n: bigint }>>`SELECT count(*)::bigint AS n FROM lop_hoc.knowledge_documents WHERE storage_key = ANY(${keys}::text[])`;
    expect(leaked[0]!.n).toBe(0n);
  });

  test("xác nhận cùng một upload hai lần chỉ tạo một dòng (key tạm đã bị xoá ⇒ 400)", async () => {
    const base = cohortBase(cohortAId);
    const { intent, confirm } = await upload(tokens.trainerA, base, "mot-lan.txt", TEXT);
    expect(confirm!.status).toBe(201);
    const again = await call(tokens.trainerA, "POST", base, { upload_id: intent.json.data.upload_id, format: "txt", title: "lần 2" });
    expect([again.status, again.json.error.code]).toEqual([400, "UPLOAD_INTENT_UNVERIFIED"]);
    const n = await prisma.$queryRaw<Array<{ n: bigint }>>`SELECT count(*)::bigint AS n FROM lop_hoc.knowledge_documents WHERE storage_key LIKE ${"%" + intent.json.data.upload_id + "%"}`;
    expect(n[0]!.n).toBe(1n);
  });

  test("TOCTOU: ghi đè key tạm sau khi xác nhận không đụng tới tệp chính thức, xác nhận lại bị 409", async () => {
    const base = cohortBase(cohortAId);
    const { confirm, key } = await upload(tokens.trainerA, base, "toctou.pdf", PDF);
    expect(confirm!.status).toBe(201);
    const finalKey = key!.replace(/^knowledge-staging\//, "knowledge/");
    const uploadId = key!.split("/").pop()!.replace(/\.pdf$/, "");
    // Client dùng lại link PUT (vẫn còn hạn) ghi ảnh vào key tạm, rồi xác nhận lần nữa.
    putObject(key!, PNG);
    expect(objects.get(finalKey)!.bytes).toEqual(PDF);
    const before = commands.length;
    const again = await call(tokens.trainerA, "POST", base, { upload_id: uploadId, format: "pdf", title: "lần 2" });
    expect(again.status).toBe(400);
    expect(objects.get(finalKey)!.bytes).toEqual(PDF);
    expect(commands.slice(before).some((c) => c.startsWith("COPY"))).toBe(false);
    // Nội dung hợp lệ vào lại key tạm vẫn không chép đè được key đã có dòng.
    putObject(key!, new TextEncoder().encode("%PDF-1.7 bản khác"));
    const third = await call(tokens.trainerA, "POST", base, { upload_id: uploadId, format: "pdf", title: "lần 3" });
    expect([third.status, third.json.error.code]).toEqual([409, "ATTEMPT_ALREADY_ATTACHED"]);
    expect(objects.get(finalKey)!.bytes).toEqual(PDF);
  });

  test("tệp bị ghi đè giữa lúc kiểm và lúc chép ⇒ không chép, không có dòng (ETag If-Match)", async () => {
    const base = cohortBase(cohortAId);
    const intent = await call(tokens.trainerA, "POST", `${base}/upload-url`, { file_name: "dua.pdf", size_bytes: PDF.length });
    const key = decodeURIComponent(intent.json.data.upload_url.replace("https://put.test/", ""));
    putObject(key, PDF);
    afterRead = () => putObject(key, PNG);
    const r = await call(tokens.trainerA, "POST", base, { upload_id: intent.json.data.upload_id, format: "pdf", title: "đua" });
    expect([r.status, r.json.error.code]).toEqual([400, "UPLOAD_INTENT_UNVERIFIED"]);
    const finalKey = key.replace(/^knowledge-staging\//, "knowledge/");
    expect(objects.has(finalKey)).toBe(false);
    const rows = await prisma.$queryRaw<Array<{ n: bigint }>>`SELECT count(*)::bigint AS n FROM lop_hoc.knowledge_documents WHERE storage_key = ${finalKey}`;
    expect(rows[0]!.n).toBe(0n);
  });

  test("DOCX phải là ZIP có word/document.xml; XLSX/ZIP đổi đuôi bị từ chối", async () => {
    const base = cohortBase(cohortAId);
    expect((await upload(tokens.trainerA, base, "that.docx", DOCX)).confirm!.status).toBe(201);
    for (const [name, bytes] of [["bang-tinh.docx", XLSX], ["nen.docx", PLAIN_ZIP]] as const) {
      const r = await upload(tokens.trainerA, base, name, bytes);
      expect([name, r.confirm!.status, r.confirm!.json.error.code]).toEqual([name, 400, "INVALID_MIME_TYPE"]);
    }
  });

  test("TXT/MD mang nội dung SVG/HTML/XML hoặc byte nhị phân bị từ chối", async () => {
    const base = cohortBase(cohortAId);
    const enc = new TextEncoder();
    for (const [name, bytes] of [
      ["hinh.txt", enc.encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')],
      ["trang.md", enc.encode("  <!DOCTYPE html><html><body>x</body></html>")],
      ["du-lieu.txt", enc.encode('<?xml version="1.0"?><a/>')],
      ["an-sau-comment.md", enc.encode("\n  <!-- a --><!-- b --><svg onload=x>")],
      ["nhi-phan.md", new Uint8Array([0x61, 0x00, 0x62])],
    ] as const) {
      const r = await upload(tokens.trainerA, base, name, bytes);
      expect([name, r.confirm!.status, r.confirm!.json.error.code]).toEqual([name, 400, "INVALID_MIME_TYPE"]);
    }
  });

  test("link tải về luôn ép attachment + Content-Type cố định theo loại đã kiểm", async () => {
    const base = cohortBase(cohortAId);
    const expected: Array<[string, Uint8Array, string]> = [
      ["tai.pdf", PDF, "application/pdf"],
      ["tai.docx", DOCX, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
      ["tai.md", TEXT, "text/plain; charset=utf-8"],
      ["tai.txt", TEXT, "text/plain; charset=utf-8"],
    ];
    for (const [name, bytes, contentType] of expected) {
      const { confirm } = await upload(tokens.trainerA, base, name, bytes);
      expect(confirm!.status).toBe(201);
      signedDownloads.length = 0;
      const dl = await call(tokens.trainerA, "GET", `${base}/${confirm!.json.data.id}/download`);
      expect(dl.status).toBe(200);
      expect(signedDownloads).toHaveLength(1);
      expect(signedDownloads[0]!.response).toEqual({
        contentType,
        contentDisposition: `attachment; filename="tai-lieu-${confirm!.json.data.id}.${name.split(".")[1]}"`,
      });
    }
  });

  test("không response nào chứa key chính thức (thô hay URL-encode); upload_url chỉ chứa key tạm", async () => {
    const finals = await prisma.$queryRaw<Array<{ storage_key: string }>>`
      SELECT storage_key FROM lop_hoc.knowledge_documents WHERE course_id = ${courseId} OR cohort_id IN (${cohortAId}, ${cohortBId})`;
    expect(finals.length).toBeGreaterThan(0);
    // Link tải về (presigned GET) buộc phải chứa key chính thức trong path — đúng H8 ("tải tài liệu gốc
    // chỉ qua presigned GET"), và chỉ cho đọc. Mọi response khác không được chứa key.
    const nonDownload = responses.filter((r) => !r.path.endsWith("/download"));
    const all = nonDownload.map((r) => r.text).join("\n");
    expect(all).not.toContain("storage_key");
    for (const { storage_key } of finals) {
      expect(storage_key.startsWith("knowledge/")).toBe(true);
      expect(all).not.toContain(storage_key);
      expect(all).not.toContain(encodeURIComponent(storage_key));
    }
    const uploadUrls = responses.filter((r) => r.text.includes("upload_url")).map((r) => JSON.parse(r.text).data.upload_url as string);
    expect(uploadUrls.length).toBeGreaterThan(0);
    for (const u of uploadUrls) expect(decodeURIComponent(u)).toMatch(/^https:\/\/put\.test\/knowledge-staging\//);
  });
});
