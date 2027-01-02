import "reflect-metadata";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Pool } from "pg";
import { PrismaModule } from "../../common/database/prisma.module";
import { HncaExceptionFilter } from "../../common/filters/hnca-exception.filter";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { AuditModule } from "../audit/audit.module";
import type { HncaAuth } from "../auth/auth.config";
import { HNCA_AUTH } from "../auth/auth.tokens";
import { MCP_RESOURCE_PATH } from "../auth/oauth-resource";
import { EventsModule } from "../events/events.module";
import { MeModule } from "../me/me.module";
import { EMBEDDING_CLIENT, VECTOR_STORE_ADAPTER } from "../rag/rag.types";
import { R2Client } from "../storage/r2.client";
import type { HeadObjectResult } from "../storage/storage.types";
import { SubmissionsService } from "../submissions/submissions.service";
import { MCP_TOOLS } from "./mcp-tools.registry";
import { McpModule } from "./mcp.module";
import { McpService } from "./mcp.service";

/**
 * Tool học viên của `/mcp` (`.ai/DR-programs-va-mcp.md` D3, D3b, D4 phía đọc) trên Postgres thật,
 * module graph thật của `McpModule`. Tool chạy qua MCP server thật của `McpService.createServer`
 * (SDK parse input, chỉ đăng ký tool actor được gọi) nối với một client MCP trong bộ nhớ; đường
 * bearer của `/mcp` đã có ở `mcp.integration.spec.ts`. Hai route của trang `/nop-file` chạy qua
 * HTTP thật với cookie session Better Auth thật. Chỉ R2 là giả: ký URL ghi lại key đã ký, HEAD trả
 * theo từng test.
 */
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL || !/\/[^/?]*test[^/?]*(?:\?.*)?$/i.test(DATABASE_URL) || /\/hnca(?:\?.*)?$/i.test(DATABASE_URL)) {
  throw new Error("mcp-student-tools.integration.spec.ts requires an explicitly named test DATABASE_URL.");
}

const BASE_URL = "https://mcp-t4.hnca.test";
const WEB_URL = "https://web-t4.hnca.test";
const SECRET = randomBytes(32).toString("hex");
const SESSION_COOKIE = "__Host-better-auth.session_token";
const suffix = `${Date.now()}-${randomBytes(3).toString("hex")}`;

jest.setTimeout(60_000);

const signedKeys: string[] = [];
let headImpl: (storageKey: string) => Promise<HeadObjectResult | null> = async () => null;
const knowledgeObjects = new Map<string, Uint8Array>();
const searchKnowledgeDocuments = jest.fn();
/** Qdrant và embedding giả: tool `search_knowledge` đi qua `RagQueryService` thật, chỉ hai cổng ra ngoài là giả. */
const fakeVectorStore = { search: jest.fn().mockResolvedValue([]), searchKnowledgeDocuments };
const fakeEmbedding = { embedQuery: jest.fn().mockResolvedValue([0.1, 0.2, 0.3]) };
const fakeR2 = {
  getObject: async (storageKey: string): Promise<Uint8Array> => {
    const bytes = knowledgeObjects.get(storageKey);
    if (!bytes) throw Object.assign(new Error("NoSuchKey"), { name: "NoSuchKey" });
    return bytes;
  },
  createPresignedPutUrl: async (input: { storageKey: string }) =>
    `https://r2.fake/put/${encodeURIComponent(input.storageKey)}`,
  createPresignedGetUrl: async (input: { storageKey: string }) => {
    signedKeys.push(input.storageKey);
    return `https://r2.fake/get/${encodeURIComponent(input.storageKey)}`;
  },
  headObject: async (storageKey: string) => headImpl(storageKey),
};

interface SeededUser {
  actor: ResolvedWebUser;
  userId: string;
  cookie: string;
}

let app: INestApplication;
let serverUrl: string;
let auth: HncaAuth;
let sql: Pool;
let mcp: McpService;

const authUserIds: string[] = [];
const userIds: string[] = [];
const courseIds: string[] = [];

const key = (name: string) => `mcp-t4/${suffix}/${name}`;

async function seedUser(roles: string[]): Promise<SeededUser> {
  const authUserId = randomUUID();
  const email = `mcp-t4-${authUserId}@hnca.test`;
  await sql.query(`INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, 'T4', $2, true)`, [
    authUserId,
    email,
  ]);
  authUserIds.push(authUserId);
  const row = await sql.query<{ id: string }>(
    `INSERT INTO he_thong.nguoi_dung (email, ho_ten, auth_user_id) VALUES ($1, $2, $3) RETURNING id`,
    [email, `T4 ${authUserId.slice(0, 6)}`, authUserId],
  );
  const userId = row.rows[0]!.id;
  userIds.push(userId);
  for (const role of roles) {
    await sql.query(`INSERT INTO he_thong.user_roles (user_id, role) VALUES ($1, $2)`, [userId, role]);
  }
  const context = await auth.$context;
  const session = await context.internalAdapter.createSession(authUserId);
  const signature = createHmac("sha256", SECRET).update(session.token).digest("base64");
  return {
    actor: { userId, authUserId, email, roles },
    userId,
    cookie: `${SESSION_COOKIE}=${encodeURIComponent(`${session.token}.${signature}`)}`,
  };
}

async function one<T = { id: string }>(text: string, params: unknown[]): Promise<T> {
  return (await sql.query(text, params)).rows[0] as T;
}

async function course(label: string): Promise<string> {
  const c = await one(`INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id`, [
    `mcp-t4-${label}-${suffix}`,
    `T4 ${label}`,
  ]);
  courseIds.push(c.id);
  return c.id;
}

async function version(courseId: string, code: string): Promise<string> {
  return (
    await one(
      `INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, $3) RETURNING id`,
      [courseId, `${code}-${suffix}`, `Phiên bản ${code}`],
    )
  ).id;
}

async function lesson(versionId: string, orderIndex: number, title: string): Promise<string> {
  return (
    await one(
      `INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title, description)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [versionId, orderIndex, title, `Mô tả ${title}`],
    )
  ).id;
}

async function assignment(lessonId: string, title: string, maxAttempts = 10): Promise<string> {
  return (
    await one(
      `INSERT INTO lop_hoc.assignments (lesson_id, title, prompt_markdown, max_attempts)
       VALUES ($1, $2, 'Làm bài', $3) RETURNING id`,
      [lessonId, title, maxAttempts],
    )
  ).id;
}

async function pdfResource(lessonId: string, storageKey: string): Promise<void> {
  await sql.query(
    `INSERT INTO lop_hoc.lesson_resources (lesson_id, title, resource_type, storage_key, file_size_bytes)
     VALUES ($1, 'Slide', 'slide_pdf', $2, 1000)`,
    [lessonId, storageKey],
  );
}

async function publish(versionId: string): Promise<void> {
  await sql.query(`UPDATE lop_hoc.curriculum_versions SET status = 'published' WHERE id = $1`, [versionId]);
}

async function cohort(courseId: string, versionId: string): Promise<string> {
  return (
    await one(
      // end_date cố định: không có nó, lớp chỉ có buổi "2 giờ trước" bị tính là đã kết thúc khi test
      // chạy từ 0h tới 2h giờ VN, và cổng hỏi Bé Thông trả ASSISTANT_NOT_ENABLED.
      `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, end_date)
       VALUES ($1, $2, $3, 'T4 cohort', CURRENT_DATE, CURRENT_DATE + 30) RETURNING id`,
      [courseId, versionId, `T4-${randomBytes(4).toString("hex")}-${suffix}`],
    )
  ).id;
}

const HOUR = 3_600_000;

async function session(
  cohortId: string,
  lessonId: string,
  opts: { startInHours: number; releasedInHours: number | null; deadlineInHours?: number },
): Promise<string> {
  const now = Date.now();
  return (
    await one(
      `INSERT INTO lop_hoc.cohort_sessions
         (cohort_id, lesson_id, session_date, duration_minutes, release_policy, released_at,
          assignment_deadline, meeting_provider, meeting_url, meeting_passcode, calendar_event_uid)
       VALUES ($1, $2, $3, 90, 'scheduled', $4, $5, 'zoom', $6, 'pass-123', $7) RETURNING id`,
      [
        cohortId,
        lessonId,
        new Date(now + opts.startInHours * HOUR),
        opts.releasedInHours === null ? null : new Date(now + opts.releasedInHours * HOUR),
        opts.deadlineInHours === undefined ? null : new Date(now + opts.deadlineInHours * HOUR),
        `https://zoom.test/${lessonId}`,
        `t4-${randomUUID()}@hnca.test`,
      ],
    )
  ).id;
}

async function enroll(cohortId: string, userId: string): Promise<void> {
  await sql.query(
    `INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at) VALUES ($1, $2, 'active', now())`,
    [userId, cohortId],
  );
}

interface ToolReply {
  isError: boolean;
  data: unknown;
}

async function connect(actor: ResolvedWebUser): Promise<Client> {
  const server = mcp.createServer(actor, `t4-${randomUUID()}`);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t4", version: "0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
}

async function call(user: SeededUser, name: string, args: Record<string, unknown>): Promise<ToolReply> {
  const client = await connect(user.actor);
  try {
    const res = await client.callTool({ name, arguments: args });
    const content = res.content as Array<{ type: string; text: string }>;
    return { isError: res.isError === true, data: JSON.parse(content[0]?.text ?? "null") };
  } finally {
    await client.close();
  }
}

/** Tool thành công ⇒ dữ liệu; lỗi ⇒ ném kèm nội dung để test thấy ngay. */
async function ok<T>(user: SeededUser, name: string, args: Record<string, unknown>): Promise<T> {
  const reply = await call(user, name, args);
  if (reply.isError) throw new Error(`${name} lỗi: ${JSON.stringify(reply.data)}`);
  return reply.data as T;
}

/** Tool phải lỗi ⇒ mã lỗi. */
async function errorCode(user: SeededUser, name: string, args: Record<string, unknown>): Promise<string> {
  const reply = await call(user, name, args);
  expect(reply.isError).toBe(true);
  return (reply.data as { error: { code: string } }).error.code;
}

async function http(path: string, cookie: string | null, body: unknown) {
  const res = await fetch(`${serverUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(cookie === null ? {} : { cookie }) },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as { data?: Record<string, unknown>; error?: { code: string } } };
}

// ── Fixture ───────────────────────────────────────────────────────────────────────────────────
let studentA: SeededUser; // lớp C
let studentA2: SeededUser; // lớp C
let studentB: SeededUser; // lớp D (khoá khác)
let trainer: SeededUser; // chấm bài lớp C
let admin: SeededUser;
let cohortC: string;
let cohortD: string;
let v1: string;
let v2: string; // phiên bản mới hơn, sẽ được cấp cho C
let v3: string;
let courseK: string; // khoá của v1, v2, v3
let lessonL1: string; // v1, buổi S1 đã mở
let lessonL2: string; // v1, buổi S2 chưa mở
let lessonL3: string; // v1, buổi S3 hẹn mở trong tương lai
let lessonV2: string;
let lessonV3: string; // phiên bản publish nhưng KHÔNG cấp
let lessonX: string; // khoá khác (lớp D)
let assignmentA1: string; // L1, tối đa 2 lượt
let assignmentA2: string; // L2 (chưa mở)
let sessionS1: string;
let sessionS2: string;
let sessionS3: string;
let sessionD: string;
let docGlobal: string; // kiến thức chung
let docCohortC: string; // tài liệu riêng lớp C

/** Tài liệu kho `scope` + nội dung markdown trên R2 giả; `uploaded_by` là admin để dọn theo người. */
async function knowledgeDoc(scope: "global" | "cohort", cohortId: string | null, title: string, body: string): Promise<string> {
  const storageKey = key(`kd-${knowledgeObjects.size}.md`);
  knowledgeObjects.set(storageKey, new TextEncoder().encode(body));
  return (
    await one(
      `INSERT INTO lop_hoc.knowledge_documents
         (scope, cohort_id, title, storage_key, mime_type, file_size_bytes, uploaded_by)
       VALUES ($1, $2, $3, $4, 'text/markdown', 100, $5) RETURNING id`,
      [scope, cohortId, title, storageKey, admin.userId],
    )
  ).id;
}

beforeAll(async () => {
  sql = new Pool({ connectionString: DATABASE_URL });

  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        ignoreEnvFile: true,
        load: [
          () => ({
            BETTER_AUTH_URL: BASE_URL,
            BETTER_AUTH_SECRET: SECRET,
            HNCA_WEB_BASE_URL: WEB_URL,
            GOOGLE_CLIENT_ID: "t4-google",
            GOOGLE_CLIENT_SECRET: "t4-google-secret",
            R2_BUCKET_NAME: "t4",
            R2_ENDPOINT: "https://r2.t4.hnca.test",
            R2_ACCESS_KEY_ID: "t4",
            R2_SECRET_ACCESS_KEY: "t4",
          }),
        ],
      }),
      PrismaModule,
      EventsModule,
      AuditModule,
      McpModule,
      MeModule,
    ],
  })
    .overrideProvider(R2Client)
    .useValue(fakeR2)
    .overrideProvider(VECTOR_STORE_ADAPTER)
    .useValue(fakeVectorStore)
    .overrideProvider(EMBEDDING_CLIENT)
    .useValue(fakeEmbedding)
    .compile();

  app = moduleRef.createNestApplication();
  app.useGlobalFilters(new HncaExceptionFilter());
  app.setGlobalPrefix("v1", { exclude: ["health", "health/{*path}", MCP_RESOURCE_PATH] });
  auth = app.get<HncaAuth>(HNCA_AUTH);
  await app.init();
  await app.listen(0, "127.0.0.1");
  const address = app.getHttpServer().address();
  serverUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : address}`;
  mcp = app.get(McpService);

  studentA = await seedUser(["student"]);
  studentA2 = await seedUser(["student"]);
  studentB = await seedUser(["student"]);
  trainer = await seedUser(["trainer"]);
  admin = await seedUser(["academic_admin"]);

  const k = await course("k");
  courseK = k;
  v1 = await version(k, "v1");
  lessonL1 = await lesson(v1, 1, "Bài một");
  lessonL2 = await lesson(v1, 2, "Bài hai bí mật");
  lessonL3 = await lesson(v1, 3, "Bài ba bí mật");
  assignmentA1 = await assignment(lessonL1, "BT một", 2);
  assignmentA2 = await assignment(lessonL2, "BT hai");
  await pdfResource(lessonL1, key("l1.pdf"));
  await pdfResource(lessonL2, key("l2.pdf"));
  await sql.query(
    `INSERT INTO lop_hoc.lesson_resources (lesson_id, title, resource_type, external_url)
     VALUES ($1, 'Link', 'external_link', 'https://example.test/l1')`,
    [lessonL1],
  );
  await publish(v1);
  v2 = await version(k, "v2");
  lessonV2 = await lesson(v2, 1, "Bài một bản mới");
  await pdfResource(lessonV2, key("v2.pdf"));
  await publish(v2);
  v3 = await version(k, "v3");
  lessonV3 = await lesson(v3, 1, "Bài một bản ba");
  await pdfResource(lessonV3, key("v3.pdf"));
  await publish(v3);

  const k2 = await course("k2");
  const w = await version(k2, "w1");
  lessonX = await lesson(w, 1, "Bài khoá khác");
  await pdfResource(lessonX, key("x.pdf"));
  await publish(w);

  cohortC = await cohort(k, v1);
  sessionS1 = await session(cohortC, lessonL1, { startInHours: -2, releasedInHours: -3, deadlineInHours: 24 * 7 });
  sessionS2 = await session(cohortC, lessonL2, { startInHours: 24, releasedInHours: null });
  sessionS3 = await session(cohortC, lessonL3, { startInHours: 48, releasedInHours: 47 });
  cohortD = await cohort(k2, w);
  sessionD = await session(cohortD, lessonX, { startInHours: -2, releasedInHours: -3 });

  await enroll(cohortC, studentA.userId);
  await enroll(cohortC, studentA2.userId);
  await enroll(cohortD, studentB.userId);
  await sql.query(`INSERT INTO lop_hoc.trainer_assignments (trainer_id, cohort_id) VALUES ($1, $2)`, [
    trainer.userId,
    cohortC,
  ]);
  docGlobal = await knowledgeDoc("global", null, "T4 Sổ tay chung", "# G0\nMua tên miền ở iNET hoặc MegaHost.");
  docCohortC = await knowledgeDoc("cohort", cohortC, "T4 Tài liệu lớp C", "Tài liệu riêng của lớp C.");
});

afterAll(async () => {
  // `he_thong.audit_logs` chỉ ghi thêm: dòng nào bị audit tham chiếu thì không xoá được — mọi
  // lệnh dọn đều `.catch`.
  const quiet = (p: Promise<unknown>) => p.catch(() => undefined);
  const cohortsOf = `SELECT id FROM lop_hoc.cohorts WHERE course_id = ANY($1::bigint[])`;
  const versionsOf = `SELECT id FROM lop_hoc.curriculum_versions WHERE course_id = ANY($1::bigint[])`;
  const lessonsOf = `SELECT id FROM lop_hoc.lessons WHERE curriculum_version_id IN (${versionsOf})`;
  await quiet(sql.query(`DELETE FROM lop_hoc.submission_upload_links WHERE user_id = ANY($1::bigint[])`, [userIds]));
  await quiet(sql.query(`DELETE FROM lop_hoc.submission_reviews WHERE reviewer_id = ANY($1::bigint[])`, [userIds]));
  await quiet(sql.query(`DELETE FROM lop_hoc.upload_intents WHERE user_id = ANY($1::bigint[])`, [userIds]));
  await quiet(sql.query(`DELETE FROM lop_hoc.assignment_submissions WHERE enrollment_id IN (SELECT id FROM lop_hoc.enrollments WHERE user_id = ANY($1::bigint[]))`, [userIds]));
  await quiet(sql.query(`DELETE FROM lop_hoc.assignment_submission_drafts WHERE enrollment_id IN (SELECT id FROM lop_hoc.enrollments WHERE user_id = ANY($1::bigint[]))`, [userIds]));
  await quiet(sql.query(`DELETE FROM lop_hoc.enrollments WHERE user_id = ANY($1::bigint[])`, [userIds]));
  await quiet(sql.query(`DELETE FROM lop_hoc.trainer_assignments WHERE trainer_id = ANY($1::bigint[])`, [userIds]));
  await quiet(sql.query(`DELETE FROM lop_hoc.knowledge_documents WHERE uploaded_by = ANY($1::bigint[])`, [userIds]));
  await quiet(sql.query(`DELETE FROM lop_hoc.cohort_curriculum_access WHERE cohort_id IN (${cohortsOf})`, [courseIds]));
  await quiet(sql.query(`DELETE FROM lop_hoc.cohort_sessions WHERE cohort_id IN (${cohortsOf})`, [courseIds]));
  await quiet(sql.query(`DELETE FROM lop_hoc.cohorts WHERE course_id = ANY($1::bigint[])`, [courseIds]));
  await quiet(sql.query(`DELETE FROM lop_hoc.lesson_resources WHERE lesson_id IN (${lessonsOf})`, [courseIds]));
  await quiet(sql.query(`DELETE FROM lop_hoc.assignments WHERE lesson_id IN (${lessonsOf})`, [courseIds]));
  await quiet(sql.query(`DELETE FROM lop_hoc.lessons WHERE curriculum_version_id IN (${versionsOf})`, [courseIds]));
  await quiet(sql.query(`DELETE FROM lop_hoc.curriculum_versions WHERE course_id = ANY($1::bigint[])`, [courseIds]));
  await quiet(sql.query(`DELETE FROM lop_hoc.courses WHERE id = ANY($1::bigint[])`, [courseIds]));
  await quiet(sql.query(`DELETE FROM he_thong.user_roles WHERE user_id = ANY($1::bigint[])`, [userIds]));
  await quiet(sql.query(`DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])`, [userIds]));
  await quiet(sql.query(`DELETE FROM auth."user" WHERE id = ANY($1::text[])`, [authUserIds]));
  await app?.close();
  await sql.end();
});

beforeEach(() => {
  signedKeys.length = 0;
  headImpl = async () => null;
});

// ── Tests ─────────────────────────────────────────────────────────────────────────────────────

describe("MCP học viên — danh sách tool", () => {
  test("học viên thấy đúng các tool role student, không thấy tool admin", async () => {
    const client = await connect(studentA.actor);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual(
        MCP_TOOLS.filter((t) => t.roles.includes("student")).map((t) => t.name).sort(),
      );
      expect(tools.map((t) => t.name)).not.toContain("create_cohort");
    } finally {
      await client.close();
    }
  });

  test("học viên thấy search_knowledge và read_knowledge_document, cả hai chỉ đọc", async () => {
    const client = await connect(studentA.actor);
    try {
      const { tools } = await client.listTools();
      for (const name of ["search_knowledge", "read_knowledge_document"]) {
        expect(tools.find((t) => t.name === name)?.annotations).toMatchObject({ readOnlyHint: true });
      }
    } finally {
      await client.close();
    }
  });

  test("submit_assignment yêu cầu client cho học viên xem nội dung và xác nhận trước khi gọi", () => {
    const submit = MCP_TOOLS.find((t) => t.name === "submit_assignment");
    expect(submit?.description).toMatch(/BẮT BUỘC trước khi gọi: hiển thị cho học viên NGUYÊN VĂN/);
    expect(submit?.description).toMatch(/xác nhận/);
  });
});

describe("MCP — kho kiến thức", () => {
  const chunk = () => ({
    knowledgeDocumentId: BigInt(docGlobal),
    scope: "global",
    courseId: null,
    cohortId: null,
    title: "T4 Sổ tay chung",
    sectionTitle: "Trang 1",
    contentChunk: "Mua tên miền ở iNET hoặc MegaHost.",
    page: 1,
    similarityScore: 0.9,
  });

  beforeEach(() => searchKnowledgeDocuments.mockReset().mockResolvedValue([chunk()]));

  test("search_knowledge: học viên nhận đoạn kèm document_id; phạm vi gửi Qdrant là ghi danh của chính họ", async () => {
    const data = await ok<{ results: Array<{ document_id?: string; document_title?: string; citation: string }> }>(
      studentA,
      "search_knowledge",
      { query: "mua tên miền ở đâu" },
    );
    const hit = data.results.find((r) => r.document_title === "T4 Sổ tay chung");
    expect(hit).toMatchObject({ document_id: docGlobal, citation: "T4 Sổ tay chung (kiến thức chung) — tr. 1" });
    const sent = searchKnowledgeDocuments.mock.calls[0]![0] as { cohortIds: bigint[]; includeGlobal: boolean };
    expect(sent.cohortIds.map(String)).toEqual([cohortC]);
    expect(sent.includeGlobal).toBe(true);
  });

  test("read_knowledge_document: đọc theo id và theo tên; tài liệu lớp mình đọc được, lớp khác thì NOT_FOUND", async () => {
    const byId = await ok<{ content: string; kind: string; truncated: boolean }>(studentA, "read_knowledge_document", { documentId: docGlobal });
    expect(byId).toMatchObject({ kind: "kiến thức chung", truncated: false });
    expect(byId.content).toContain("iNET hoặc MegaHost");
    const byTitle = await ok<{ id: string }>(studentA, "read_knowledge_document", { title: "T4 Tài liệu lớp C" });
    expect(byTitle.id).toBe(docCohortC);
    expect(await errorCode(studentB, "read_knowledge_document", { documentId: docCohortC })).toBe("NOT_FOUND");
    expect(await errorCode(studentB, "read_knowledge_document", { title: "T4 Tài liệu lớp C" })).toBe("NOT_FOUND");
  });

  test("read_knowledge_document: thiếu hoặc thừa cả documentId lẫn title ⇒ VALIDATION_FAILED", async () => {
    expect(await errorCode(studentA, "read_knowledge_document", {})).toBe("VALIDATION_FAILED");
    expect(await errorCode(studentA, "read_knowledge_document", { documentId: docGlobal, title: "x" })).toBe("VALIDATION_FAILED");
  });

  test("giảng viên lớp C thấy cả hai tool và đọc được tài liệu lớp mình phụ trách", async () => {
    const client = await connect(trainer.actor);
    try {
      const names = (await client.listTools()).tools.map((t) => t.name);
      expect(names).toEqual(expect.arrayContaining(["search_knowledge", "read_knowledge_document"]));
    } finally {
      await client.close();
    }
    const doc = await ok<{ id: string }>(trainer, "read_knowledge_document", { documentId: docCohortC });
    expect(doc.id).toBe(docCohortC);
  });
});

describe("MCP học viên — chỉ dữ liệu của chính mình", () => {
  test("my_enrollments chỉ trả lớp của chính học viên", async () => {
    const rows = await ok<Array<{ cohort: { id: string } }>>(studentA, "my_enrollments", {});
    expect(rows.map((r) => r.cohort.id)).toEqual([cohortC]);
  });

  test("my_schedule của lớp mình: buổi chưa mở bị che tên bài và link vào lớp", async () => {
    const rows = await ok<Array<{ id: string; is_released: boolean; lesson: { title: string }; meeting_url: string | null; meeting_passcode: string | null }>>(
      studentA,
      "my_schedule",
      { cohortId: cohortC },
    );
    expect(rows.map((r) => r.id)).toEqual([sessionS1, sessionS2, sessionS3]);
    const [s1, s2, s3] = rows;
    expect(s1).toMatchObject({ is_released: true, lesson: { title: "Bài một" }, meeting_passcode: "pass-123" });
    expect(s2).toMatchObject({ is_released: false, lesson: { title: "Buổi 2" }, meeting_url: null, meeting_passcode: null });
    expect(s3).toMatchObject({ is_released: false, lesson: { title: "Buổi 3" }, meeting_url: null });
    expect(JSON.stringify(rows)).not.toContain("bí mật");
  });

  test("my_schedule của lớp người khác ⇒ FORBIDDEN, không lộ buổi nào", async () => {
    const reply = await call(studentA, "my_schedule", { cohortId: cohortD });
    expect(reply.isError).toBe(true);
    expect((reply.data as { error: { code: string } }).error.code).toBe("FORBIDDEN");
    expect(JSON.stringify(reply.data)).not.toContain(sessionD);
    expect(JSON.stringify(reply.data)).not.toContain("Bài khoá khác");
  });

  test("my_upcoming: buổi sắp tới che theo release, bài tập còn phải nộp", async () => {
    const data = await ok<{
      sessions: Array<{ id: string; lesson: { title: string }; meeting_url: string | null; is_rescheduled: boolean }>;
      assignments_due: Array<{ assignment_id: number }>;
    }>(studentA, "my_upcoming", {});
    expect(data.sessions.map((s) => s.id)).toEqual([sessionS2, sessionS3]);
    expect(data.sessions.every((s) => s.meeting_url === null && s.is_rescheduled === false)).toBe(true);
    expect(JSON.stringify(data.sessions)).not.toContain("bí mật");
    expect(data.assignments_due.map((a) => String(a.assignment_id))).toEqual([assignmentA1]);
  });

  test("my_upcoming của lớp không ghi danh ⇒ lỗi, không có dữ liệu", async () => {
    expect(await errorCode(studentA, "my_upcoming", { cohortId: cohortD })).toBe("NOT_ENROLLED");
  });

  test("my_assignments chỉ có bài của buổi đã mở", async () => {
    const rows = await ok<Array<{ assignment_id: number }>>(studentA, "my_assignments", {});
    expect(rows.map((r) => String(r.assignment_id))).toEqual([assignmentA1]);
  });
});

describe("MCP học viên — tài liệu buổi học", () => {
  test("buổi đã mở của lớp mình ⇒ có link tải tài liệu", async () => {
    const detail = await ok<{ resources: Array<{ download_url?: string; external_url?: string }> }>(
      studentA,
      "get_session_materials",
      { sessionId: sessionS1 },
    );
    expect(detail.resources.map((r) => r.download_url ?? r.external_url)).toEqual([
      `https://r2.fake/get/${encodeURIComponent(key("l1.pdf"))}`,
      "https://example.test/l1",
    ]);
    expect(signedKeys).toEqual([key("l1.pdf")]);
  });

  test("buổi chưa mở của lớp mình ⇒ không tài liệu, không ký URL nào", async () => {
    const detail = await ok<{ resources: unknown[]; lesson: { title: string; description: string | null } }>(
      studentA,
      "get_session_materials",
      { sessionId: sessionS2 },
    );
    expect(detail.resources).toEqual([]);
    expect(detail.lesson).toMatchObject({ title: "Buổi 2", description: null });
    expect(signedKeys).toEqual([]);
  });

  test("buổi của lớp khác ⇒ NOT_FOUND, không ký URL nào", async () => {
    expect(await errorCode(studentA, "get_session_materials", { sessionId: sessionD })).toBe("NOT_FOUND");
    expect(signedKeys).toEqual([]);
  });
});

describe("MCP học viên — get_lesson và phiên bản được cấp", () => {
  test("bài đã mở của lớp mình ⇒ đọc được", async () => {
    const lessonDto = await ok<{ title: string; access: string; assignment: { id: string } | null }>(
      studentA,
      "get_lesson",
      { lessonId: lessonL1 },
    );
    expect(lessonDto).toMatchObject({ title: "Bài một", access: "released_in_own_cohort", assignment: { id: assignmentA1 } });
    expect(signedKeys).toEqual([key("l1.pdf")]);
  });

  test("bài chưa mở (chưa hẹn và hẹn tương lai) của lớp mình ⇒ NOT_FOUND, không ký URL", async () => {
    expect(await errorCode(studentA, "get_lesson", { lessonId: lessonL2 })).toBe("NOT_FOUND");
    expect(await errorCode(studentA, "get_lesson", { lessonId: lessonL3 })).toBe("NOT_FOUND");
    expect(signedKeys).toEqual([]);
  });

  test("bài của lớp không ghi danh ⇒ NOT_FOUND; chính học viên lớp đó đọc được", async () => {
    expect(await errorCode(studentA, "get_lesson", { lessonId: lessonX })).toBe("NOT_FOUND");
    expect(signedKeys).toEqual([]);
    await expect(ok(studentB, "get_lesson", { lessonId: lessonX })).resolves.toMatchObject({ title: "Bài khoá khác" });
  });

  test("cấp phiên bản mới cho lớp không đổi lịch học, bài tập, phiên bản lớp đang ghim", async () => {
    const before = {
      schedule: await ok(studentA, "my_schedule", { cohortId: cohortC }),
      assignments: await ok(studentA, "my_assignments", {}),
    };
    expect(await errorCode(studentA, "get_lesson", { lessonId: lessonV2 })).toBe("NOT_FOUND");

    await ok(admin, "grant_cohort_curriculum_access", { cohortId: cohortC, curriculumVersionId: v2 });

    const pinned = await one<{ curriculum_version_id: string }>(
      `SELECT curriculum_version_id FROM lop_hoc.cohorts WHERE id = $1`,
      [cohortC],
    );
    expect(pinned.curriculum_version_id).toBe(v1);
    expect(await ok(studentA, "my_schedule", { cohortId: cohortC })).toEqual(before.schedule);
    expect(await ok(studentA, "my_assignments", {})).toEqual(before.assignments);
  });

  test("phiên bản được cấp đọc được mọi bài; phiên bản không cấp của cùng khoá thì không", async () => {
    const granted = await ok<{ title: string; access: string; curriculum_version: { id: string } }>(
      studentA,
      "get_lesson",
      { lessonId: lessonV2 },
    );
    expect(granted).toMatchObject({ title: "Bài một bản mới", access: "granted_version", curriculum_version: { id: v2 } });
    expect(signedKeys).toEqual([key("v2.pdf")]);
    signedKeys.length = 0;
    expect(await errorCode(studentA, "get_lesson", { lessonId: lessonV3 })).toBe("NOT_FOUND");
    expect(signedKeys).toEqual([]);
  });

  test("cấp chính phiên bản lớp đang ghim ⇒ bị từ chối, bài chưa mở vẫn khoá", async () => {
    const grant = await call(admin, "grant_cohort_curriculum_access", { cohortId: cohortC, curriculumVersionId: v1 });
    expect(await errorCode(studentA, "get_lesson", { lessonId: lessonL2 })).toBe("NOT_FOUND");
    expect(await errorCode(studentA, "get_lesson", { lessonId: lessonL3 })).toBe("NOT_FOUND");
    expect(signedKeys).toEqual([]);
    expect(grant.isError).toBe(true);
    expect((grant.data as { error: { code: string } }).error.code).toBe("INVALID_STATE_TRANSITION");
    const granted = await sql.query(
      `SELECT 1 FROM lop_hoc.cohort_curriculum_access WHERE cohort_id = $1 AND curriculum_version_id = $2`,
      [cohortC, v1],
    );
    expect(granted.rowCount).toBe(0);
  });

  test("cấp phiên bản cũ hơn phiên bản lớp đang ghim ⇒ bị từ chối", async () => {
    const cohortOnV3 = await cohort(courseK, v3);
    for (const older of [v1, v2]) {
      expect(
        await errorCode(admin, "grant_cohort_curriculum_access", { cohortId: cohortOnV3, curriculumVersionId: older }),
      ).toBe("INVALID_STATE_TRANSITION");
    }
    const granted = await sql.query(`SELECT 1 FROM lop_hoc.cohort_curriculum_access WHERE cohort_id = $1`, [
      cohortOnV3,
    ]);
    expect(granted.rowCount).toBe(0);
  });
});

describe("MCP học viên — nháp, nộp bài, điểm", () => {
  test("save_assignment_draft ghi nháp vào enrollment của chính học viên", async () => {
    const draft = await ok<{ submission_text: string }>(studentA, "save_assignment_draft", {
      assignmentId: assignmentA1,
      submissionText: "nháp đầu",
      attemptsSeen: 0,
    });
    expect(draft.submission_text).toBe("nháp đầu");
    const row = await one<{ user_id: string }>(
      `SELECT e.user_id FROM lop_hoc.assignment_submission_drafts d
         JOIN lop_hoc.enrollments e ON e.id = d.enrollment_id
        WHERE d.assignment_id = $1`,
      [assignmentA1],
    );
    expect(row.user_id).toBe(studentA.userId);
  });

  test("submit_assignment không có nội dung ⇒ VALIDATION_FAILED", async () => {
    expect(await errorCode(studentA, "submit_assignment", { assignmentId: assignmentA1 })).toBe("VALIDATION_FAILED");
  });

  test("nộp qua MCP theo đúng luật REST: hết max_attempts ⇒ MAX_ATTEMPTS_REACHED; bài nộp đứng tên học viên", async () => {
    const submissions = app.get(SubmissionsService);
    for (const attempt of [1, 2]) {
      const res = await ok<{ submissionId: string; attemptNo: number }>(studentA, "submit_assignment", {
        assignmentId: assignmentA1,
        submissionText: `lượt ${attempt}`,
      });
      expect(res.attemptNo).toBe(attempt);
      await submissions.reviewSubmission(
        BigInt(res.submissionId),
        BigInt(trainer.userId),
        { status: "needs_revision", feedbackText: `Nhận xét cho A lượt ${attempt}`, score: null },
        { actorId: BigInt(trainer.userId), kenh: "web", ipAddress: null, userAgent: null },
      );
    }
    expect(
      await errorCode(studentA, "submit_assignment", { assignmentId: assignmentA1, submissionText: "lượt 3" }),
    ).toBe("MAX_ATTEMPTS_REACHED");

    const rows = await sql.query<{ user_id: string; attempt_no: number }>(
      `SELECT e.user_id, s.attempt_no FROM lop_hoc.assignment_submissions s
         JOIN lop_hoc.enrollments e ON e.id = s.enrollment_id
        WHERE s.assignment_id = $1 AND e.cohort_id = $2 AND e.user_id = $3
        ORDER BY s.attempt_no`,
      [assignmentA1, cohortC, studentA.userId],
    );
    expect(rows.rows.map((r) => r.attempt_no)).toEqual([1, 2]);
  });
});

describe("MCP học viên — nộp file qua link tải lên", () => {
  let token: string;

  test("bài chưa mở ⇒ không tạo được link", async () => {
    expect(await errorCode(studentA2, "create_submission_upload_link", { assignmentId: assignmentA2 })).toBe(
      "NOT_ENROLLED",
    );
  });

  test("tạo link: URL trang /nop-file, DB chỉ giữ băm token, gắn với chính học viên", async () => {
    const link = await ok<{ url: string; cohort_id: string; expires_at: string }>(
      studentA2,
      "create_submission_upload_link",
      { assignmentId: assignmentA1 },
    );
    const url = new URL(link.url);
    expect(`${url.origin}${url.pathname}`).toBe(`${WEB_URL}/nop-file`);
    token = url.searchParams.get("t") ?? "";
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(link.cohort_id).toBe(cohortC);
    const row = await one<{ token_hash: string; user_id: string; used_at: Date | null }>(
      `SELECT token_hash, user_id, used_at FROM lop_hoc.submission_upload_links WHERE user_id = $1`,
      [studentA2.userId],
    );
    expect(row).toEqual({
      token_hash: createHash("sha256").update(token).digest("hex"),
      user_id: studentA2.userId,
      used_at: null,
    });
  });

  test("không có phiên ⇒ 401; phiên của học viên khác ⇒ token không khớp", async () => {
    expect((await http("/v1/me/upload-links/inspect", null, { token })).status).toBe(401);
    const other = await http("/v1/me/upload-links/inspect", studentA.cookie, { token });
    expect(other.status).toBe(400);
    expect(other.body.error?.code).toBe("INVALID_OR_EXPIRED_TOKEN");
    const intent = await http("/v1/me/upload-links/upload-intents", studentA.cookie, {
      token,
      file_name: "bai.pdf",
      mime_type: "application/pdf",
      size_bytes: 1234,
    });
    expect(intent.body.error?.code).toBe("INVALID_OR_EXPIRED_TOKEN");
  });

  test("đúng học viên: xem link; file sai loại bị từ chối mà link vẫn dùng được; dùng một lần", async () => {
    const info = await http("/v1/me/upload-links/inspect", studentA2.cookie, { token });
    expect(info.status).toBe(200);
    expect(info.body.data).toMatchObject({ assignment: { id: assignmentA1, title: "BT một" }, cohort: { id: cohortC } });

    const bad = await http("/v1/me/upload-links/upload-intents", studentA2.cookie, {
      token,
      file_name: "bai.exe",
      mime_type: "application/x-msdownload",
      size_bytes: 1234,
    });
    expect(bad.body.error?.code).toBe("INVALID_MIME_TYPE");

    const good = await http("/v1/me/upload-links/upload-intents", studentA2.cookie, {
      token,
      file_name: "bai.pdf",
      mime_type: "application/pdf",
      size_bytes: 1234,
    });
    expect(good.status).toBe(201);
    expect(String(good.body.data?.upload_url)).toMatch(/^https:\/\/r2\.fake\/put\//);

    const again = await http("/v1/me/upload-links/upload-intents", studentA2.cookie, {
      token,
      file_name: "bai2.pdf",
      mime_type: "application/pdf",
      size_bytes: 1234,
    });
    expect(again.body.error?.code).toBe("INVALID_OR_EXPIRED_TOKEN");
  });

  test("link hết hạn ⇒ không dùng được", async () => {
    const link = await ok<{ url: string }>(studentA2, "create_submission_upload_link", { assignmentId: assignmentA1 });
    const expired = new URL(link.url).searchParams.get("t") ?? "";
    await sql.query(
      `UPDATE lop_hoc.submission_upload_links
          SET created_at = now() - interval '2 hours', expires_at = now() - interval '1 hour'
        WHERE token_hash = $1`,
      [createHash("sha256").update(expired).digest("hex")],
    );
    const res = await http("/v1/me/upload-links/inspect", studentA2.cookie, { token: expired });
    expect(res.body.error?.code).toBe("INVALID_OR_EXPIRED_TOKEN");
  });

  test("my_pending_uploads chỉ liệt kê file đã có thật trên R2, rồi nộp được bằng uploadIds", async () => {
    expect(await ok(studentA2, "my_pending_uploads", {})).toEqual([]);
    expect(await ok(studentA, "my_pending_uploads", {})).toEqual([]);

    headImpl = async () => ({ sizeBytes: 1234, contentType: "application/pdf" });
    const pending = await ok<Array<{ upload_id: string; file_name: string }>>(studentA2, "my_pending_uploads", {});
    expect(pending.map((p) => p.file_name)).toEqual(["bai.pdf"]);
    expect(await ok(studentA, "my_pending_uploads", {})).toEqual([]);

    const res = await ok<{ submissionId: string }>(studentA2, "submit_assignment", {
      assignmentId: assignmentA1,
      uploadIds: [pending[0]!.upload_id],
    });
    const intent = await one<{ status: string; attached_submission_id: string }>(
      `SELECT status, attached_submission_id FROM lop_hoc.upload_intents WHERE upload_id = $1`,
      [pending[0]!.upload_id],
    );
    expect(intent).toEqual({ status: "attached", attached_submission_id: res.submissionId });
    expect(await ok(studentA2, "my_pending_uploads", {})).toEqual([]);
  });
});

describe("MCP học viên — my_grades", () => {
  test("chỉ thấy bài nộp và nhận xét của chính mình", async () => {
    const latest = await one<{ id: string }>(
      `SELECT s.id FROM lop_hoc.assignment_submissions s
         JOIN lop_hoc.enrollments e ON e.id = s.enrollment_id
        WHERE s.assignment_id = $1 AND e.user_id = $2 AND s.status = 'submitted'`,
      [assignmentA1, studentA2.userId],
    );
    await app.get(SubmissionsService).reviewSubmission(
      BigInt(latest.id),
      BigInt(trainer.userId),
      { status: "passed", feedbackText: "Nhận xét RIÊNG của A2", score: null },
      { actorId: BigInt(trainer.userId), kenh: "web", ipAddress: null, userAgent: null },
    );

    const mine = await ok<Array<{ assignment_id: string; submissions: Array<{ review: { feedback_text: string } | null }> }>>(
      studentA,
      "my_grades",
      {},
    );
    expect(mine.map((g) => g.assignment_id)).toEqual([assignmentA1]);
    expect(mine[0]!.submissions.map((s) => s.review?.feedback_text).sort()).toEqual([
      "Nhận xét cho A lượt 1",
      "Nhận xét cho A lượt 2",
    ]);
    expect(JSON.stringify(mine)).not.toContain("RIÊNG của A2");

    const one_ = await ok<Array<{ submissions: Array<{ review: { feedback_text: string } | null }> }>>(
      studentA,
      "my_grades",
      { assignmentId: assignmentA1 },
    );
    expect(JSON.stringify(one_)).not.toContain("RIÊNG của A2");
    expect(one_[0]!.submissions).toHaveLength(2);

    const theirs = await ok<Array<{ submissions: Array<{ review: { feedback_text: string } | null }> }>>(
      studentA2,
      "my_grades",
      {},
    );
    expect(JSON.stringify(theirs)).toContain("RIÊNG của A2");
    expect(JSON.stringify(theirs)).not.toContain("Nhận xét cho A");
  });
});

describe("id vượt miền Postgres bigint ⇒ lỗi validation, không 500", () => {
  const PG_MAX = "9223372036854775807";
  const REJECTED = ["9223372036854775808", "99999999999999999999", "1".repeat(40), "-1", "0", "007", "abc"];

  /** Lời gọi tool trả nguyên văn: lỗi validation của SDK là chữ thường, không phải JSON. */
  async function rawCall(user: SeededUser, name: string, args: Record<string, unknown>) {
    const client = await connect(user.actor);
    try {
      const res = await client.callTool({ name, arguments: args });
      return { isError: res.isError === true, text: (res.content as Array<{ text: string }>)[0]?.text ?? "" };
    } finally {
      await client.close();
    }
  }

  async function httpRequest(method: "GET" | "POST", path: string, cookie: string) {
    const res = await fetch(`${serverUrl}${path}`, {
      method,
      headers: { cookie, ...(method === "POST" ? { "content-type": "application/json" } : {}) },
      ...(method === "POST" ? { body: "{}" } : {}),
    });
    return { status: res.status, body: (await res.json()) as { error?: { code: string } } };
  }

  test.each(REJECTED)("MCP my_schedule cohortId %j ⇒ -32602 Input validation error", async (cohortId) => {
    const reply = await rawCall(studentA, "my_schedule", { cohortId });
    expect(reply.isError).toBe(true);
    expect(reply.text).toMatch(/^MCP error -32602: Input validation error/);
    expect(reply.text).not.toContain("INTERNAL_SERVER_ERROR");
  });

  test("MCP my_schedule cohortId bằng đúng trần bigint ⇒ qua validation, FORBIDDEN như lớp không ghi danh", async () => {
    expect(await errorCode(studentA, "my_schedule", { cohortId: PG_MAX })).toBe("FORBIDDEN");
  });

  test("MCP tool admin open_enrollment: vượt trần ⇒ -32602; bằng trần ⇒ lỗi nghiệp vụ, không 500", async () => {
    const over = await rawCall(admin, "open_enrollment", { cohortId: "99999999999999999999" });
    expect(over.isError).toBe(true);
    expect(over.text).toMatch(/^MCP error -32602: Input validation error/);
    expect(await errorCode(admin, "open_enrollment", { cohortId: PG_MAX })).not.toBe("INTERNAL_SERVER_ERROR");
  });

  test("MCP list_courses cursor mang id vượt miền ⇒ VALIDATION_FAILED", async () => {
    const cursor = Buffer.from(JSON.stringify({ id: 1e20 }), "utf8").toString("base64url");
    expect(await errorCode(admin, "list_courses", { cursor })).toBe("VALIDATION_FAILED");
  });

  test.each(REJECTED)("REST POST /v1/cohorts/%s/open-enrollment ⇒ 400 VALIDATION_FAILED", async (id) => {
    const res = await httpRequest("POST", `/v1/cohorts/${id}/open-enrollment`, admin.cookie);
    expect(res.status).toBe(400);
    expect(res.body.error?.code).toBe("VALIDATION_FAILED");
  });

  test("REST POST /v1/cohorts/<trần bigint>/open-enrollment ⇒ 404", async () => {
    const res = await httpRequest("POST", `/v1/cohorts/${PG_MAX}/open-enrollment`, admin.cookie);
    expect(res.status).toBe(404);
  });

  test.each(["9223372036854775808", "99999999999999999999", "1".repeat(40), "-1", "0", "abc"])(
    "REST GET /v1/staff/cohorts/%s/sessions (trainer, qua CohortResourceGuard) ⇒ 400 VALIDATION_FAILED",
    async (id) => {
      const res = await httpRequest("GET", `/v1/staff/cohorts/${id}/sessions`, trainer.cookie);
      expect(res.status).toBe(400);
      expect(res.body.error?.code).toBe("VALIDATION_FAILED");
    },
  );

  test("REST GET /v1/staff/cohorts/<trần bigint>/sessions (trainer) ⇒ 403; \"007\" vẫn được kiểm phạm vi như lớp 7", async () => {
    expect((await httpRequest("GET", `/v1/staff/cohorts/${PG_MAX}/sessions`, trainer.cookie)).status).toBe(403);
    const padded = `00${cohortC}`;
    expect((await httpRequest("GET", `/v1/staff/cohorts/${padded}/sessions`, trainer.cookie)).status).toBe(200);
    expect((await httpRequest("GET", `/v1/staff/cohorts/00${cohortD}/sessions`, trainer.cookie)).status).toBe(403);
  });
});

describe("id lớp không phải chuỗi chữ số thập phân ⇒ 400, không lọt qua CohortResourceGuard", () => {
  /** Các dạng `BigInt()` nhận mà không phải chuỗi chữ số: khoảng trắng, xuống dòng, 0x/0b/0o, dấu +. */
  const disguised = (id: string): string[] => {
    const n = BigInt(id);
    return [`%20${id}`, `${id}%0A`, `0x${n.toString(16)}`, `0b${n.toString(2)}`, `0o${n.toString(8)}`, `%2B${id}`];
  };

  async function get(path: string, cookie: string) {
    const res = await fetch(`${serverUrl}${path}`, { headers: { cookie } });
    return { status: res.status, body: (await res.json()) as { error?: { code: string } } };
  }

  const staffRoutes = ["sessions", "submissions", "progress"];

  test.each(staffRoutes)("trainer, GET /v1/staff/cohorts/<lớp không dạy, ngụy trang>/%s ⇒ 400", async (route) => {
    for (const id of disguised(cohortD)) {
      const res = await get(`/v1/staff/cohorts/${id}/${route}`, trainer.cookie);
      expect({ id, status: res.status, code: res.body.error?.code }).toEqual({ id, status: 400, code: "VALIDATION_FAILED" });
    }
  });

  test.each(staffRoutes)("trainer, GET /v1/staff/cohorts/<lớp mình dạy, ngụy trang>/%s ⇒ 400", async (route) => {
    for (const id of disguised(cohortC)) {
      const res = await get(`/v1/staff/cohorts/${id}/${route}`, trainer.cookie);
      expect({ id, status: res.status, code: res.body.error?.code }).toEqual({ id, status: 400, code: "VALIDATION_FAILED" });
    }
  });

  test("học viên, GET /v1/me/cohorts/<lớp khác hoặc lớp mình, ngụy trang>/sessions ⇒ 400", async () => {
    for (const id of [...disguised(cohortD), ...disguised(cohortC)]) {
      const res = await get(`/v1/me/cohorts/${id}/sessions`, studentA.cookie);
      expect({ id, status: res.status, code: res.body.error?.code }).toEqual({ id, status: 400, code: "VALIDATION_FAILED" });
    }
  });

  test("chuỗi chữ số thật vẫn qua cổng phạm vi: lớp mình 200, lớp khác 403, \"00\" + id lớp mình 200", async () => {
    expect((await get(`/v1/staff/cohorts/${cohortC}/sessions`, trainer.cookie)).status).toBe(200);
    expect((await get(`/v1/staff/cohorts/${cohortD}/sessions`, trainer.cookie)).status).toBe(403);
    expect((await get(`/v1/me/cohorts/${cohortC}/sessions`, studentA.cookie)).status).toBe(200);
    expect((await get(`/v1/me/cohorts/${cohortD}/sessions`, studentA.cookie)).status).toBe(403);
    expect((await get(`/v1/me/cohorts/00${cohortC}/sessions`, studentA.cookie)).status).toBe(200);
  });
});
