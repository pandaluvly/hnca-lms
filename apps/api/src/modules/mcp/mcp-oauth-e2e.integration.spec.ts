import "reflect-metadata";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { toNodeHandler } from "better-auth/node";
import type { Express } from "express";
import { Pool } from "pg";
import { PrismaModule } from "../../common/database/prisma.module";
import { HncaExceptionFilter } from "../../common/filters/hnca-exception.filter";
import { AuditModule } from "../audit/audit.module";
import type { HncaAuth } from "../auth/auth.config";
import { HNCA_AUTH } from "../auth/auth.tokens";
import { mountOAuthDiscovery } from "../auth/oauth-discovery";
import {
  BETTER_AUTH_BASE_PATH,
  MCP_RESOURCE_PATH,
  OAUTH_CONSENT_PAGE,
  mcpProtectedResourceMetadataUrl,
  mcpResourceUrl,
} from "../auth/oauth-resource";
import { EventsModule } from "../events/events.module";
import { R2Client } from "../storage/r2.client";
import { McpModule } from "./mcp.module";

/**
 * `/mcp` từ đầu đến cuối như một client MCP thật trên máy học viên, trên Postgres thật, qua HTTP thật:
 * DCR (`application_type: "native"`, redirect loopback) → authorize PKCE S256 → consent → đổi code
 * lấy token cho tài nguyên `<origin>/mcp` → `POST /mcp` với `Authorization: Bearer`.
 *
 * Không token nào được dựng tay: mọi token do plugin oauth-provider của Better Auth cấp. Chỉ đăng
 * nhập Google được thay bằng session tạo qua `internalAdapter` (cookie ký đúng cách Better Auth ký),
 * và R2 là bản giả (ký URL ghi lại key đã ký, HEAD không thấy object nào).
 */
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL || !/\/[^/?]*test[^/?]*(?:\?.*)?$/i.test(DATABASE_URL) || /\/hnca(?:\?.*)?$/i.test(DATABASE_URL)) {
  throw new Error("mcp-oauth-e2e.integration.spec.ts requires an explicitly named test DATABASE_URL.");
}

const BASE_URL = "https://mcp-oauth-e2e.hnca.test";
const WEB_URL = "https://web-oauth-e2e.hnca.test";
const SECRET = randomBytes(32).toString("hex");
const MCP_RESOURCE = mcpResourceUrl(BASE_URL);
const RESOURCE_METADATA = `resource_metadata="${mcpProtectedResourceMetadataUrl(BASE_URL)}"`;
const LOOPBACK_REDIRECT = "http://127.0.0.1:53682/callback";
const SESSION_COOKIE = "__Host-better-auth.session_token";
const suffix = `${Date.now()}-${randomBytes(3).toString("hex")}`;

jest.setTimeout(60_000);

/** Tool đọc mục Tài liệu: mọi vai đọc được (student, trainer, mentor, academic_admin, super_admin). */
const LIBRARY_TOOLS = ["library_list", "library_read_article", "library_search"];

/** Tool của role `student`, ghi tường minh để test không tự suy ra từ chính registry nó kiểm. */
const STUDENT_ONLY_TOOLS = [
  "create_submission_upload_link",
  "get_lesson",
  "get_session_materials",
  "my_assignments",
  "my_enrollments",
  "my_grades",
  "my_pending_uploads",
  "my_schedule",
  "my_upcoming",
  "read_knowledge_document",
  "save_assignment_draft",
  "search_knowledge",
  "submit_assignment",
];
const STUDENT_TOOLS = [...STUDENT_ONLY_TOOLS, ...LIBRARY_TOOLS].sort();

/** Tool của role `academic_admin`. */
const ADMIN_TOOLS = [
  "add_assignment",
  "add_cohort_sessions",
  "add_lesson",
  "assign_trainer",
  "create_cohort",
  "create_course",
  "create_curriculum_version",
  "create_program",
  "enrollment_stats",
  "get_course",
  "grant_cohort_curriculum_access",
  "list_cohort_students",
  "list_courses",
  "list_programs",
  "open_enrollment",
  "publish_curriculum_version",
  "read_knowledge_document",
  "search_knowledge",
];

const signedKeys: string[] = [];
const fakeR2 = {
  createPresignedPutUrl: async (input: { storageKey: string }) =>
    `https://r2.fake/put/${encodeURIComponent(input.storageKey)}`,
  createPresignedGetUrl: async (input: { storageKey: string }) => {
    signedKeys.push(input.storageKey);
    return `https://r2.fake/get/${encodeURIComponent(input.storageKey)}`;
  },
  headObject: async () => null,
};

interface SeededUser {
  authUserId: string;
  userId: string;
  sessionCookie: string;
}

let app: INestApplication;
let serverUrl: string;
let auth: HncaAuth;
let sql: Pool;
let clientId: string;

const authUserIds: string[] = [];
const userIds: string[] = [];
const courseIds: string[] = [];

async function one<T = { id: string }>(text: string, params: unknown[]): Promise<T> {
  return (await sql.query(text, params)).rows[0] as T;
}

async function seedUser(roles: string[]): Promise<SeededUser> {
  const authUserId = randomUUID();
  const email = `mcp-oauth-e2e-${authUserId}@hnca.test`;
  await sql.query(`INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, 'OAuth E2E', $2, true)`, [
    authUserId,
    email,
  ]);
  authUserIds.push(authUserId);
  const row = await one(
    `INSERT INTO he_thong.nguoi_dung (email, ho_ten, auth_user_id) VALUES ($1, $2, $3) RETURNING id`,
    [email, `OAuth E2E ${authUserId.slice(0, 6)}`, authUserId],
  );
  userIds.push(row.id);
  for (const role of roles) {
    await sql.query(`INSERT INTO he_thong.user_roles (user_id, role) VALUES ($1, $2)`, [row.id, role]);
  }
  const context = await auth.$context;
  const session = await context.internalAdapter.createSession(authUserId);
  const signature = createHmac("sha256", SECRET).update(session.token).digest("base64");
  return {
    authUserId,
    userId: row.id,
    sessionCookie: `${SESSION_COOKIE}=${encodeURIComponent(`${session.token}.${signature}`)}`,
  };
}

/**
 * Luồng authorization code + PKCE S256 của client native đã đăng ký động, xin tài nguyên `/mcp`.
 * Lần đầu một người dùng uỷ quyền cho client, plugin đưa tới trang đồng ý; các lần sau plugin nhớ
 * consent và chuyển thẳng về redirect loopback kèm code.
 */
async function issueToken(user: SeededUser, consent: "ask" | "remembered" = "ask"): Promise<string> {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const state = randomBytes(8).toString("hex");
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: LOOPBACK_REDIRECT,
    scope: "openid offline_access",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: MCP_RESOURCE,
  });
  const authorizeRes = await fetch(`${serverUrl}${BETTER_AUTH_BASE_PATH}/oauth2/authorize?${query}`, {
    redirect: "manual",
    headers: { cookie: user.sessionCookie },
  });
  const location = authorizeRes.headers.get("location") ?? ((await authorizeRes.json()) as { url?: string }).url;
  let callback = new URL(location ?? "", BASE_URL);
  if (consent === "ask") {
    expect(callback.pathname).toBe(OAUTH_CONSENT_PAGE);
    const consentRes = await fetch(`${serverUrl}${BETTER_AUTH_BASE_PATH}/oauth2/consent`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.sessionCookie, origin: BASE_URL },
      body: JSON.stringify({ accept: true, oauth_query: callback.search.slice(1) }),
    });
    const consentJson = (await consentRes.json()) as { redirect_uri?: string; url?: string };
    callback = new URL(consentJson.redirect_uri ?? consentJson.url ?? "");
  }
  expect(`${callback.origin}${callback.pathname}`).toBe(LOOPBACK_REDIRECT);
  expect(callback.searchParams.get("state")).toBe(state);
  const code = callback.searchParams.get("code");
  expect(code).toBeTruthy();

  const tokenRes = await fetch(`${serverUrl}${BETTER_AUTH_BASE_PATH}/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: code!,
      redirect_uri: LOOPBACK_REDIRECT,
      client_id: clientId,
      code_verifier: verifier,
      resource: MCP_RESOURCE,
    }),
  });
  const tokenJson = (await tokenRes.json()) as { access_token?: string; token_type?: string };
  expect(tokenRes.status).toBe(200);
  expect(tokenJson.token_type?.toLowerCase()).toBe("bearer");
  expect(typeof tokenJson.access_token).toBe("string");
  return tokenJson.access_token!;
}

let rpcId = 0;

async function mcpPost(token: string, body: unknown) {
  const res = await fetch(`${serverUrl}${MCP_RESOURCE_PATH}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
  return { status: res.status, headers: res.headers, text: await res.text() };
}

interface RpcReply {
  result?: {
    tools?: Array<{ name: string; description?: string; annotations?: Record<string, unknown> }>;
    content?: Array<{ type: string; text: string }>;
    isError?: boolean;
  };
  error?: { code: number; message: string };
}

async function rpc(token: string, method: string, params: Record<string, unknown> = {}): Promise<RpcReply> {
  rpcId += 1;
  const res = await mcpPost(token, { jsonrpc: "2.0", id: rpcId, method, params });
  expect(res.status).toBe(200);
  return JSON.parse(res.text) as RpcReply;
}

async function listTools(token: string) {
  return (await rpc(token, "tools/list")).result?.tools ?? [];
}

interface ToolReply {
  isError: boolean;
  /** Toàn bộ chữ server trả về cho lời gọi — dùng để kiểm không lộ dữ liệu. */
  raw: string;
  data: unknown;
}

async function call(token: string, name: string, args: Record<string, unknown>): Promise<ToolReply> {
  const reply = await rpc(token, "tools/call", { name, arguments: args });
  if (reply.error) return { isError: true, raw: JSON.stringify(reply.error), data: { error: reply.error } };
  const text = reply.result?.content?.[0]?.text ?? "";
  let data: unknown = text;
  try {
    data = JSON.parse(text);
  } catch {
    // Lỗi do SDK sinh (vd. tool không tồn tại) là chữ thường, không phải JSON.
  }
  return { isError: reply.result?.isError === true, raw: text, data };
}

async function ok<T>(token: string, name: string, args: Record<string, unknown>): Promise<T> {
  const reply = await call(token, name, args);
  if (reply.isError) throw new Error(`${name} lỗi: ${reply.raw}`);
  return reply.data as T;
}

function errorCodeOf(reply: ToolReply): string | undefined {
  return (reply.data as { error?: { code?: string } } | null)?.error?.code;
}

// ── Fixture ───────────────────────────────────────────────────────────────────────────────────
let studentA: SeededUser; // lớp A
let studentB: SeededUser; // lớp B (khoá khác)
let admin: SeededUser;
let tokenA: string;
let tokenB: string;
let cohortA: string;
let cohortACode: string;
let cohortB: string;
let versionA2: string; // phiên bản mới hơn của khoá lớp A, để cấp
let lessonA1: string; // buổi đã mở
let lessonA2: string; // buổi chưa mở (released_at NULL)
let assignmentA1: string;
let assignmentA2: string;
let sessionA1: string;
let sessionA2: string;

const LESSON_A1_TITLE = "Bài mở lớp A";
const LESSON_A2_TITLE = "Bài kín lớp A";
const MEETING_A1 = "https://zoom.test/lop-a-buoi-1";
const MEETING_A2 = "https://zoom.test/lop-a-buoi-2";
const PASSCODE_A = "pass-lop-a";
const HOUR = 3_600_000;

async function course(label: string): Promise<string> {
  const c = await one(`INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id`, [
    `mcp-oauth-e2e-${label}-${suffix}`,
    `OAuth E2E ${label}`,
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

async function assignment(lessonId: string, title: string): Promise<string> {
  return (
    await one(
      `INSERT INTO lop_hoc.assignments (lesson_id, title, prompt_markdown, max_attempts)
       VALUES ($1, $2, $3, 3) RETURNING id`,
      [lessonId, title, `Đề ${title}`],
    )
  ).id;
}

async function publish(versionId: string): Promise<void> {
  await sql.query(`UPDATE lop_hoc.curriculum_versions SET status = 'published' WHERE id = $1`, [versionId]);
}

async function cohort(courseId: string, versionId: string): Promise<{ id: string; code: string }> {
  const code = `OAE2E-${randomBytes(4).toString("hex")}-${suffix}`;
  const row = await one(
    // end_date cố định: không có nó, lớp chỉ có buổi "2 giờ trước" bị tính là đã kết thúc khi test
    // chạy từ 0h tới 2h giờ VN, và cổng hỏi Bé Thông trả ASSISTANT_NOT_ENABLED.
    `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, end_date)
     VALUES ($1, $2, $3, 'OAuth E2E cohort', CURRENT_DATE, CURRENT_DATE + 30) RETURNING id`,
    [courseId, versionId, code],
  );
  return { id: row.id, code };
}

async function session(
  cohortId: string,
  lessonId: string,
  meetingUrl: string,
  opts: { startInHours: number; releasedInHours: number | null; deadlineInHours?: number },
): Promise<string> {
  const now = Date.now();
  return (
    await one(
      `INSERT INTO lop_hoc.cohort_sessions
         (cohort_id, lesson_id, session_date, duration_minutes, release_policy, released_at,
          assignment_deadline, meeting_provider, meeting_url, meeting_passcode, calendar_event_uid)
       VALUES ($1, $2, $3, 90, 'scheduled', $4, $5, 'zoom', $6, $7, $8) RETURNING id`,
      [
        cohortId,
        lessonId,
        new Date(now + opts.startInHours * HOUR),
        opts.releasedInHours === null ? null : new Date(now + opts.releasedInHours * HOUR),
        opts.deadlineInHours === undefined ? null : new Date(now + opts.deadlineInHours * HOUR),
        meetingUrl,
        PASSCODE_A,
        `oauth-e2e-${randomUUID()}@hnca.test`,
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

async function countRows(text: string, params: unknown[]): Promise<number> {
  return (await one<{ n: number }>(`SELECT count(*)::int AS n FROM (${text}) q`, params)).n;
}

const submissionsOf = (userId: string, assignmentId: string) =>
  countRows(
    `SELECT 1 FROM lop_hoc.assignment_submissions s JOIN lop_hoc.enrollments e ON e.id = s.enrollment_id
      WHERE e.user_id = $1 AND s.assignment_id = $2`,
    [userId, assignmentId],
  );
const draftsOf = (userId: string, assignmentId: string) =>
  countRows(
    `SELECT 1 FROM lop_hoc.assignment_submission_drafts d JOIN lop_hoc.enrollments e ON e.id = d.enrollment_id
      WHERE e.user_id = $1 AND d.assignment_id = $2`,
    [userId, assignmentId],
  );
const uploadLinksOf = (userId: string, assignmentId: string) =>
  countRows(`SELECT 1 FROM lop_hoc.submission_upload_links WHERE user_id = $1 AND assignment_id = $2`, [
    userId,
    assignmentId,
  ]);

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
            GOOGLE_CLIENT_ID: "oauth-e2e-google",
            GOOGLE_CLIENT_SECRET: "oauth-e2e-google-secret",
            R2_BUCKET_NAME: "oauth-e2e",
            R2_ENDPOINT: "https://r2.oauth-e2e.hnca.test",
            R2_ACCESS_KEY_ID: "oauth-e2e",
            R2_SECRET_ACCESS_KEY: "oauth-e2e",
          }),
        ],
      }),
      PrismaModule,
      EventsModule,
      AuditModule,
      McpModule,
    ],
  })
    .overrideProvider(R2Client)
    .useValue(fakeR2)
    .compile();

  app = moduleRef.createNestApplication();
  app.useGlobalFilters(new HncaExceptionFilter());
  app.setGlobalPrefix("v1", { exclude: ["health", "health/{*path}", MCP_RESOURCE_PATH] });
  auth = app.get<HncaAuth>(HNCA_AUTH);
  const express = app.getHttpAdapter().getInstance() as Express;
  app.use(BETTER_AUTH_BASE_PATH, toNodeHandler(auth));
  mountOAuthDiscovery(express, auth, BASE_URL);
  await app.init();
  await app.listen(0, "127.0.0.1");
  const address = app.getHttpServer().address();
  serverUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : address}`;

  studentA = await seedUser(["student"]);
  studentB = await seedUser(["student"]);
  admin = await seedUser(["academic_admin"]);

  const kA = await course("a");
  const vA1 = await version(kA, "a1");
  lessonA1 = await lesson(vA1, 1, LESSON_A1_TITLE);
  lessonA2 = await lesson(vA1, 2, LESSON_A2_TITLE);
  assignmentA1 = await assignment(lessonA1, "BT mở lớp A");
  assignmentA2 = await assignment(lessonA2, "BT kín lớp A");
  await sql.query(
    `INSERT INTO lop_hoc.lesson_resources (lesson_id, title, resource_type, storage_key, file_size_bytes)
     VALUES ($1, 'Slide kín', 'slide_pdf', $2, 1000)`,
    [lessonA2, `mcp-oauth-e2e/${suffix}/kin.pdf`],
  );
  await publish(vA1);
  versionA2 = await version(kA, "a2");
  await lesson(versionA2, 1, "Bài bản mới lớp A");
  await publish(versionA2);

  const kB = await course("b");
  const vB = await version(kB, "b1");
  const lessonB = await lesson(vB, 1, "Bài lớp B");
  await publish(vB);

  const a = await cohort(kA, vA1);
  cohortA = a.id;
  cohortACode = a.code;
  sessionA1 = await session(cohortA, lessonA1, MEETING_A1, { startInHours: -2, releasedInHours: -3, deadlineInHours: 24 * 7 });
  sessionA2 = await session(cohortA, lessonA2, MEETING_A2, { startInHours: 24, releasedInHours: null, deadlineInHours: 24 * 8 });
  cohortB = (await cohort(kB, vB)).id;
  await session(cohortB, lessonB, "https://zoom.test/lop-b", { startInHours: -2, releasedInHours: -3 });

  await enroll(cohortA, studentA.userId);
  await enroll(cohortB, studentB.userId);

  const reg = await fetch(`${serverUrl}${BETTER_AUTH_BASE_PATH}/oauth2/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "MCP desktop e2e",
      application_type: "native",
      redirect_uris: [LOOPBACK_REDIRECT],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  const regJson = (await reg.json()) as { client_id?: string; client_secret?: string };
  expect(reg.status).toBe(201);
  expect(regJson.client_secret).toBeUndefined();
  clientId = regJson.client_id!;

  tokenA = await issueToken(studentA);
  tokenB = await issueToken(studentB);
});

afterAll(async () => {
  // `he_thong.audit_logs` chỉ ghi thêm: dòng bị audit tham chiếu không xoá được — mọi lệnh dọn đều `.catch`.
  const quiet = (p: Promise<unknown>) => p.catch(() => undefined);
  const cohortsOf = `SELECT id FROM lop_hoc.cohorts WHERE course_id = ANY($1::bigint[])`;
  const versionsOf = `SELECT id FROM lop_hoc.curriculum_versions WHERE course_id = ANY($1::bigint[])`;
  const lessonsOf = `SELECT id FROM lop_hoc.lessons WHERE curriculum_version_id IN (${versionsOf})`;
  const enrollmentsOf = `SELECT id FROM lop_hoc.enrollments WHERE user_id = ANY($1::bigint[])`;
  await quiet(sql.query(`DELETE FROM lop_hoc.submission_upload_links WHERE user_id = ANY($1::bigint[])`, [userIds]));
  await quiet(sql.query(`DELETE FROM lop_hoc.upload_intents WHERE user_id = ANY($1::bigint[])`, [userIds]));
  await quiet(sql.query(`DELETE FROM lop_hoc.assignment_submissions WHERE enrollment_id IN (${enrollmentsOf})`, [userIds]));
  await quiet(sql.query(`DELETE FROM lop_hoc.assignment_submission_drafts WHERE enrollment_id IN (${enrollmentsOf})`, [userIds]));
  await quiet(sql.query(`DELETE FROM lop_hoc.enrollments WHERE user_id = ANY($1::bigint[])`, [userIds]));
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
  await quiet(sql.query(`DELETE FROM auth."oauthClient" WHERE "clientId" = $1`, [clientId]));
  await quiet(sql.query(`DELETE FROM auth."oauthResource" WHERE identifier = $1`, [MCP_RESOURCE]));
  await quiet(sql.query(`DELETE FROM auth."user" WHERE id = ANY($1::text[])`, [authUserIds]));
  await app?.close();
  await sql.end();
});

beforeEach(() => {
  signedKeys.length = 0;
});

// ── Tests ─────────────────────────────────────────────────────────────────────────────────────

describe("Client native: DCR loopback → PKCE S256 → consent → token cho /mcp", () => {
  test("token do plugin cấp, lưu dạng băm, gắn đúng học viên, client và tài nguyên /mcp", async () => {
    const client = await one<{ applicationType: string; tokenEndpointAuthMethod: string; clientSecret: string | null; redirectUris: unknown }>(
      `SELECT "applicationType", "tokenEndpointAuthMethod", "clientSecret", "redirectUris"
         FROM auth."oauthClient" WHERE "clientId" = $1`,
      [clientId],
    );
    expect(client).toMatchObject({ applicationType: "native", tokenEndpointAuthMethod: "none", clientSecret: null });
    expect(JSON.stringify(client.redirectUris)).toContain(LOOPBACK_REDIRECT);

    const rows = await sql.query<{ token: string; userId: string; resources: unknown }>(
      `SELECT token, "userId", resources FROM auth."oauthAccessToken" WHERE "clientId" = $1 AND "userId" = $2`,
      [clientId, studentA.authUserId],
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]).toMatchObject({ userId: studentA.authUserId, resources: [MCP_RESOURCE] });
    expect(rows.rows[0]!.token).not.toBe(tokenA);
    const consents = await sql.query(`SELECT 1 FROM auth."oauthConsent" WHERE "clientId" = $1 AND "userId" = $2`, [
      clientId,
      studentA.authUserId,
    ]);
    expect(consents.rowCount).toBe(1);

    const init = await mcpPost(tokenA, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "0" } },
    });
    expect(init.status).toBe(200);
    expect(JSON.parse(init.text).result.serverInfo.name).toBe("hnca");
  });
});

describe("tools/list theo role của chủ token", () => {
  test("học viên nhận đúng bộ tool học viên, không tool admin nào", async () => {
    const names = (await listTools(tokenA)).map((t) => t.name).sort();
    expect(names).toEqual(STUDENT_TOOLS);
    for (const adminTool of ADMIN_TOOLS.filter((t) => !STUDENT_TOOLS.includes(t))) {
      expect(names).not.toContain(adminTool);
    }
  });

  test("submit_assignment khai yêu cầu xác nhận của học viên và không phải tool chỉ đọc", async () => {
    const submit = (await listTools(tokenA)).find((t) => t.name === "submit_assignment");
    expect(submit?.description).toMatch(/BẮT BUỘC trước khi gọi: hiển thị cho học viên NGUYÊN VĂN/);
    expect(submit?.description).toMatch(/chỉ gọi sau khi học viên xác nhận rõ ràng/);
    expect(submit?.annotations).toMatchObject({ readOnlyHint: false });
  });
});

describe("Học viên lớp A dùng tool của mình qua /mcp", () => {
  test("my_schedule: buổi đã mở có bài và link lớp, buổi chưa mở bị che", async () => {
    const rows = await ok<
      Array<{ id: string; is_released: boolean; lesson: { title: string }; meeting_url: string | null; meeting_passcode: string | null }>
    >(tokenA, "my_schedule", { cohortId: cohortA });
    expect(rows.map((r) => r.id)).toEqual([sessionA1, sessionA2]);
    expect(rows[0]).toMatchObject({
      is_released: true,
      lesson: { title: LESSON_A1_TITLE },
      meeting_url: MEETING_A1,
      meeting_passcode: PASSCODE_A,
    });
    expect(rows[1]).toMatchObject({ is_released: false, lesson: { title: "Buổi 2" }, meeting_url: null, meeting_passcode: null });
    expect(JSON.stringify(rows)).not.toContain(LESSON_A2_TITLE);
    expect(JSON.stringify(rows)).not.toContain(MEETING_A2);
  });

  test("my_assignments: chỉ bài của buổi đã mở", async () => {
    const rows = await ok<Array<{ assignment_id: number | string; cohort_id: number | string }>>(tokenA, "my_assignments", {
      cohortId: cohortA,
    });
    expect(rows.map((r) => [String(r.assignment_id), String(r.cohort_id)])).toEqual([[assignmentA1, cohortA]]);
  });

  test("save_assignment_draft ghi nháp vào enrollment của chính học viên", async () => {
    const draft = await ok<{ submission_text: string }>(tokenA, "save_assignment_draft", {
      assignmentId: assignmentA1,
      cohortId: cohortA,
      submissionText: "nháp qua MCP",
      attemptsSeen: 0,
    });
    expect(draft.submission_text).toBe("nháp qua MCP");
    const row = await one<{ user_id: string; submission_text: string }>(
      `SELECT e.user_id, d.submission_text FROM lop_hoc.assignment_submission_drafts d
         JOIN lop_hoc.enrollments e ON e.id = d.enrollment_id
        WHERE d.assignment_id = $1`,
      [assignmentA1],
    );
    expect(row).toEqual({ user_id: studentA.userId, submission_text: "nháp qua MCP" });
  });

  test("submit_assignment không có nội dung ⇒ VALIDATION_FAILED, không có bài nộp nào", async () => {
    const reply = await call(tokenA, "submit_assignment", { assignmentId: assignmentA1, cohortId: cohortA });
    expect(reply.isError).toBe(true);
    expect(errorCodeOf(reply)).toBe("VALIDATION_FAILED");
    expect(await submissionsOf(studentA.userId, assignmentA1)).toBe(0);
  });

  test("submit_assignment với nội dung ⇒ một lượt nộp đứng tên học viên", async () => {
    const res = await ok<{ submissionId: string; attemptNo: number }>(tokenA, "submit_assignment", {
      assignmentId: assignmentA1,
      cohortId: cohortA,
      submissionText: "bài làm đã xác nhận",
    });
    expect(res.attemptNo).toBe(1);
    const row = await one<{ user_id: string; submission_text: string; attempt_no: number }>(
      `SELECT e.user_id, s.submission_text, s.attempt_no FROM lop_hoc.assignment_submissions s
         JOIN lop_hoc.enrollments e ON e.id = s.enrollment_id
        WHERE s.id = $1`,
      [res.submissionId],
    );
    expect(row).toEqual({ user_id: studentA.userId, submission_text: "bài làm đã xác nhận", attempt_no: 1 });
  });

  test("create_submission_upload_link trả link trang /nop-file, DB chỉ giữ băm token", async () => {
    const link = await ok<{ url: string; cohort_id: string }>(tokenA, "create_submission_upload_link", {
      assignmentId: assignmentA1,
      cohortId: cohortA,
    });
    const url = new URL(link.url);
    expect(`${url.origin}${url.pathname}`).toBe(`${WEB_URL}/nop-file`);
    const t = url.searchParams.get("t") ?? "";
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(link.cohort_id).toBe(cohortA);
    const row = await one<{ token_hash: string; user_id: string }>(
      `SELECT token_hash, user_id FROM lop_hoc.submission_upload_links WHERE user_id = $1 AND assignment_id = $2`,
      [studentA.userId, assignmentA1],
    );
    expect(row).toEqual({ token_hash: createHash("sha256").update(t).digest("hex"), user_id: studentA.userId });
  });
});

describe("Học viên lớp B gọi tool với id của lớp A", () => {
  const leaks = () => [LESSON_A1_TITLE, LESSON_A2_TITLE, MEETING_A1, MEETING_A2, PASSCODE_A, cohortACode, "nháp qua MCP", "bài làm đã xác nhận"];

  async function expectRefused(name: string, args: Record<string, unknown>, code: string): Promise<void> {
    const reply = await call(tokenB, name, args);
    expect({ name, isError: reply.isError, code: errorCodeOf(reply) }).toEqual({ name, isError: true, code });
    for (const secret of leaks()) expect(reply.raw).not.toContain(secret);
  }

  test("my_schedule lớp A ⇒ FORBIDDEN, không lộ buổi nào", async () => {
    await expectRefused("my_schedule", { cohortId: cohortA }, "FORBIDDEN");
  });

  test("my_assignments lớp A ⇒ NOT_ENROLLED, không có bài nào", async () => {
    await expectRefused("my_assignments", { cohortId: cohortA }, "NOT_ENROLLED");
  });

  test("save_assignment_draft bài lớp A ⇒ NOT_ENROLLED, không ghi nháp", async () => {
    await expectRefused(
      "save_assignment_draft",
      { assignmentId: assignmentA1, cohortId: cohortA, submissionText: "chen ngang", attemptsSeen: 0 },
      "NOT_ENROLLED",
    );
    expect(await draftsOf(studentB.userId, assignmentA1)).toBe(0);
  });

  test("submit_assignment bài lớp A ⇒ NOT_ENROLLED, không có bài nộp", async () => {
    await expectRefused(
      "submit_assignment",
      { assignmentId: assignmentA1, cohortId: cohortA, submissionText: "chen ngang" },
      "NOT_ENROLLED",
    );
    expect(await submissionsOf(studentB.userId, assignmentA1)).toBe(0);
  });

  test("create_submission_upload_link bài lớp A ⇒ NOT_ENROLLED, không tạo link", async () => {
    await expectRefused("create_submission_upload_link", { assignmentId: assignmentA1, cohortId: cohortA }, "NOT_ENROLLED");
    expect(await uploadLinksOf(studentB.userId, assignmentA1)).toBe(0);
  });

  test("tài liệu buổi và bài học của lớp A ⇒ không thấy, không ký URL nào", async () => {
    await expectRefused("get_session_materials", { sessionId: sessionA1 }, "NOT_FOUND");
    await expectRefused("get_lesson", { lessonId: lessonA1 }, "NOT_FOUND");
    expect(signedKeys).toEqual([]);
  });
});

describe("Buổi chưa mở (released_at NULL) của chính lớp mình", () => {
  test("get_session_materials: không mô tả, không tài liệu, không ký URL", async () => {
    const detail = await ok<{ lesson: { title: string; description: string | null }; resources: unknown[] }>(
      tokenA,
      "get_session_materials",
      { sessionId: sessionA2 },
    );
    expect(detail.lesson).toMatchObject({ title: "Buổi 2", description: null });
    expect(detail.resources).toEqual([]);
    expect(JSON.stringify(detail)).not.toContain(LESSON_A2_TITLE);
    expect(JSON.stringify(detail)).not.toContain(MEETING_A2);
    expect(signedKeys).toEqual([]);
  });

  test("get_lesson ⇒ NOT_FOUND", async () => {
    const reply = await call(tokenA, "get_lesson", { lessonId: lessonA2 });
    expect(errorCodeOf(reply)).toBe("NOT_FOUND");
    expect(reply.raw).not.toContain(LESSON_A2_TITLE);
    expect(signedKeys).toEqual([]);
  });

  test("my_assignments không có bài của buổi chưa mở", async () => {
    const rows = await ok<Array<{ assignment_id: number | string }>>(tokenA, "my_assignments", {});
    expect(rows.map((r) => String(r.assignment_id))).not.toContain(assignmentA2);
  });

  test("nháp, nộp bài và link tải file cho bài của buổi chưa mở đều bị từ chối, không ghi gì", async () => {
    const draft = await call(tokenA, "save_assignment_draft", {
      assignmentId: assignmentA2,
      submissionText: "nháp sớm",
      attemptsSeen: 0,
    });
    const submit = await call(tokenA, "submit_assignment", { assignmentId: assignmentA2, submissionText: "nộp sớm" });
    const link = await call(tokenA, "create_submission_upload_link", { assignmentId: assignmentA2 });
    expect([draft, submit, link].map((r) => ({ isError: r.isError, code: errorCodeOf(r) }))).toEqual([
      { isError: true, code: "NOT_ENROLLED" },
      { isError: true, code: "NOT_ENROLLED" },
      { isError: true, code: "NOT_ENROLLED" },
    ]);
    for (const r of [draft, submit, link]) expect(r.raw).not.toContain(LESSON_A2_TITLE);
    expect(await draftsOf(studentA.userId, assignmentA2)).toBe(0);
    expect(await submissionsOf(studentA.userId, assignmentA2)).toBe(0);
    expect(await uploadLinksOf(studentA.userId, assignmentA2)).toBe(0);
  });
});

describe("Access token hết hạn", () => {
  test("hết hạn trong DB ⇒ 401 kèm WWW-Authenticate trỏ metadata tài nguyên", async () => {
    // "createdAt" chỉ chính xác tới giây, nên token mới được nhận ra bằng id: id chưa có trước khi cấp.
    const tokenIdsBefore = (
      await sql.query<{ id: string }>(`SELECT id FROM auth."oauthAccessToken" WHERE "clientId" = $1 AND "userId" = $2`, [
        clientId,
        studentA.authUserId,
      ])
    ).rows.map((row) => row.id);
    const token = await issueToken(studentA, "remembered");
    expect((await mcpPost(token, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })).status).toBe(200);

    const expired = await sql.query(
      `UPDATE auth."oauthAccessToken" SET "expiresAt" = now() - interval '1 minute'
        WHERE "clientId" = $1 AND "userId" = $2 AND id <> ALL($3::text[])`,
      [clientId, studentA.authUserId, tokenIdsBefore],
    );
    expect(expired.rowCount).toBe(1);

    const res = await mcpPost(token, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(`Bearer error="invalid_token", ${RESOURCE_METADATA}`);
    expect(res.text).not.toContain("my_schedule");

    // Token khác của cùng học viên, chưa hết hạn, vẫn dùng được.
    expect((await mcpPost(tokenA, { jsonrpc: "2.0", id: 3, method: "tools/list", params: {} })).status).toBe(200);
  });
});

describe("Admin cấp phiên bản giáo trình qua /mcp", () => {
  const accessRows = () =>
    countRows(`SELECT 1 FROM lop_hoc.cohort_curriculum_access WHERE cohort_id = $1 AND curriculum_version_id = $2`, [
      cohortA,
      versionA2,
    ]);

  test("học viên gọi grant_cohort_curriculum_access ⇒ bị từ chối, không có dòng cấp", async () => {
    const reply = await call(tokenA, "grant_cohort_curriculum_access", {
      cohortId: cohortA,
      curriculumVersionId: versionA2,
    });
    expect(reply.isError).toBe(true);
    expect(reply.raw).toMatch(/grant_cohort_curriculum_access not found/);
    expect(await accessRows()).toBe(0);
  });

  test("admin với token thật cấp được; ghi dòng cấp và audit kênh mcp đứng tên admin", async () => {
    const adminToken = await issueToken(admin);
    expect((await listTools(adminToken)).map((t) => t.name).sort()).toEqual([...ADMIN_TOOLS, ...LIBRARY_TOOLS].sort());

    const res = await ok<{ created: boolean }>(adminToken, "grant_cohort_curriculum_access", {
      cohortId: cohortA,
      curriculumVersionId: versionA2,
    });
    expect(res).toEqual({ created: true });

    const access = await one<{ granted_by: string }>(
      `SELECT granted_by FROM lop_hoc.cohort_curriculum_access WHERE cohort_id = $1 AND curriculum_version_id = $2`,
      [cohortA, versionA2],
    );
    expect(access.granted_by).toBe(admin.userId);
    const audit = await sql.query<{ action: string; actor_id: string; kenh: string; ip_address: string | null }>(
      `SELECT action, actor_id, kenh, ip_address FROM he_thong.audit_logs
        WHERE resource_type = 'cohort' AND resource_id = $1 ORDER BY id`,
      [cohortA],
    );
    expect(audit.rows).toEqual([
      { action: "web.cohort.grant_curriculum_access", actor_id: admin.userId, kenh: "mcp", ip_address: null },
    ]);
  });
});
