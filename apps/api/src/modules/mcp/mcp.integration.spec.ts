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
import { MCP_TOOLS } from "./mcp-tools.registry";
import { McpModule } from "./mcp.module";

/**
 * `/mcp` end-to-end trên Postgres thật, qua HTTP thật: module graph thật của `McpModule`
 * (`AuthModule` với Better Auth + plugin OAuth thật, `ProgramsModule`, `CurriculumModule`,
 * `CohortsModule`), global prefix như `main.ts`, Better Auth mount tay như `main.ts`.
 *
 * Access token đi đúng luồng client MCP: DCR → authorize (PKCE) → consent → token cho tài nguyên
 * `<origin>/mcp`. Chỉ đăng nhập Google được thay bằng session tạo qua `internalAdapter`.
 */
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL || !/\/[^/?]*test[^/?]*(?:\?.*)?$/i.test(DATABASE_URL) || /\/hnca(?:\?.*)?$/i.test(DATABASE_URL)) {
  throw new Error("mcp.integration.spec.ts requires an explicitly named test DATABASE_URL.");
}

const BASE_URL = "https://mcp-e2e.hnca.test";
const SECRET = randomBytes(32).toString("hex");
const MCP_RESOURCE = mcpResourceUrl(BASE_URL);
const REDIRECT_URI = "https://client.hnca.test/callback";
const SESSION_COOKIE = "__Host-better-auth.session_token";
const suffix = `${Date.now()}-${randomBytes(3).toString("hex")}`;

jest.setTimeout(60_000);

interface SeededUser {
  authUserId: string;
  userId: string;
  email: string;
  sessionCookie: string;
}

let app: INestApplication;
let serverUrl: string;
let auth: HncaAuth;
let sql: Pool;
let clientId: string;

const authUserIds: string[] = [];
const nguoiDungIds: string[] = [];
const courseIds: string[] = [];
const programIds: string[] = [];

async function seedUser(opts: { roles: string[]; claimed: boolean; name?: string; sdt?: string }): Promise<SeededUser> {
  const authUserId = randomUUID();
  const email = `mcp-e2e-${authUserId}@hnca.test`;
  await sql.query(
    `INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, 'MCP E2E', $2, true)`,
    [authUserId, email],
  );
  authUserIds.push(authUserId);
  const row = await sql.query<{ id: string }>(
    `INSERT INTO he_thong.nguoi_dung (email, ho_ten, sdt, auth_user_id) VALUES ($1, $2, $3, $4) RETURNING id`,
    [email, opts.name ?? `MCP E2E ${authUserId.slice(0, 8)}`, opts.sdt ?? null, opts.claimed ? authUserId : null],
  );
  const userId = row.rows[0]!.id;
  nguoiDungIds.push(userId);
  for (const role of opts.roles) {
    await sql.query(`INSERT INTO he_thong.user_roles (user_id, role) VALUES ($1, $2)`, [userId, role]);
  }
  const context = await auth.$context;
  const session = await context.internalAdapter.createSession(authUserId);
  const signature = createHmac("sha256", SECRET).update(session.token).digest("base64");
  const sessionCookie = `${SESSION_COOKIE}=${encodeURIComponent(`${session.token}.${signature}`)}`;
  return { authUserId, userId, email, sessionCookie };
}

/** Luồng authorization code + PKCE của một client MCP công khai; `resource: null` ⇒ không xin tài nguyên. */
async function issueToken(user: SeededUser, resource: string | null = MCP_RESOURCE): Promise<string> {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    scope: "openid offline_access",
    state: "s1",
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  if (resource !== null) query.set("resource", resource);
  const authorizeRes = await fetch(`${serverUrl}/api/auth/oauth2/authorize?${query}`, {
    redirect: "manual",
    headers: { cookie: user.sessionCookie },
  });
  const location =
    authorizeRes.headers.get("location") ?? ((await authorizeRes.json()) as { url?: string }).url;
  const consentUrl = new URL(location ?? "", BASE_URL);
  expect(consentUrl.pathname).toBe(OAUTH_CONSENT_PAGE);

  const consentRes = await fetch(`${serverUrl}/api/auth/oauth2/consent`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: user.sessionCookie, origin: BASE_URL },
    body: JSON.stringify({ accept: true, oauth_query: consentUrl.search.slice(1) }),
  });
  const consentJson = (await consentRes.json()) as { redirect_uri?: string; url?: string };
  const code = new URL(consentJson.redirect_uri ?? consentJson.url ?? "").searchParams.get("code");
  expect(code).toBeTruthy();

  const tokenRes = await fetch(`${serverUrl}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: code!,
      redirect_uri: REDIRECT_URI,
      client_id: clientId,
      code_verifier: verifier,
      ...(resource === null ? {} : { resource }),
    }),
  });
  const tokenJson = (await tokenRes.json()) as { access_token?: string };
  expect(tokenRes.status).toBe(200);
  return tokenJson.access_token!;
}

let rpcId = 0;

async function mcpPost(headers: Record<string, string>, body: unknown) {
  const res = await fetch(`${serverUrl}${MCP_RESOURCE_PATH}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text };
}

async function rpc(token: string, method: string, params: Record<string, unknown> = {}) {
  rpcId += 1;
  const res = await mcpPost({ authorization: `Bearer ${token}` }, { jsonrpc: "2.0", id: rpcId, method, params });
  expect(res.status).toBe(200);
  return JSON.parse(res.text) as {
    result?: { tools?: Array<{ name: string }>; content?: Array<{ type: string; text: string }>; isError?: boolean };
    error?: { code: number; message: string };
  };
}

/** `tools/call` thành công ⇒ dữ liệu JSON của tool; lỗi tool ⇒ ném để test thấy ngay. */
async function callTool(token: string, name: string, args: Record<string, unknown>): Promise<unknown> {
  const reply = await rpc(token, "tools/call", { name, arguments: args });
  const text = reply.result?.content?.[0]?.text ?? "";
  if (reply.error || reply.result?.isError) {
    throw new Error(`${name} lỗi: ${JSON.stringify(reply.error ?? text)}`);
  }
  return JSON.parse(text);
}

async function createCourseFixture(label: string) {
  const course = await sql.query<{ id: string }>(
    `INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, $2) RETURNING id`,
    [`mcp-e2e-${label}-${suffix}`, `MCP E2E ${label}`],
  );
  const courseId = course.rows[0]!.id;
  courseIds.push(courseId);
  const version = await sql.query<{ id: string }>(
    `INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'v') RETURNING id`,
    [courseId, `mcp-${label}-${suffix}`],
  );
  const versionId = version.rows[0]!.id;
  const lesson = await sql.query<{ id: string }>(
    `INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 1, 'Bài 1') RETURNING id`,
    [versionId],
  );
  return { courseId, versionId, lessonId: lesson.rows[0]!.id };
}

async function publishVersion(versionId: string) {
  await sql.query(`UPDATE lop_hoc.curriculum_versions SET status = 'published' WHERE id = $1`, [versionId]);
}

async function createCohortFixture(courseId: string, versionId: string, capacity: number) {
  const cohort = await sql.query<{ id: string }>(
    `INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date, capacity, zalo_group_invite_url)
     VALUES ($1, $2, $3, 'MCP E2E cohort', CURRENT_DATE, $4, 'https://zalo.me/g/mcpe2e') RETURNING id`,
    [courseId, versionId, `MCP-${randomBytes(4).toString("hex")}-${suffix}`, capacity],
  );
  return cohort.rows[0]!.id;
}

async function enroll(cohortId: string, userId: string, status: string) {
  await sql.query(
    `INSERT INTO lop_hoc.enrollments (user_id, cohort_id, status, activated_at)
     VALUES ($1, $2, $3, CASE WHEN $3 = 'active' THEN now() ELSE NULL END)`,
    [userId, cohortId, status],
  );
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
            GOOGLE_CLIENT_ID: "mcp-e2e-google-client",
            GOOGLE_CLIENT_SECRET: "mcp-e2e-google-secret",
            R2_BUCKET_NAME: "mcp-e2e",
            R2_ENDPOINT: "https://r2.mcp-e2e.hnca.test",
            R2_ACCESS_KEY_ID: "mcp-e2e",
            R2_SECRET_ACCESS_KEY: "mcp-e2e",
          }),
        ],
      }),
      PrismaModule,
      EventsModule,
      AuditModule,
      McpModule,
    ],
  }).compile();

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

  const reg = await fetch(`${serverUrl}/api/auth/oauth2/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "mcp e2e client",
      redirect_uris: [REDIRECT_URI],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  expect(reg.status).toBe(201);
  clientId = ((await reg.json()) as { client_id: string }).client_id;
});

afterAll(async () => {
  // `he_thong.audit_logs` là append-only (trigger chặn DELETE), nên user/cohort đã bị audit
  // tham chiếu có thể không xoá được — mọi lệnh dọn dẹp đều `.catch`.
  const quiet = (p: Promise<unknown>) => p.catch(() => undefined);
  await quiet(sql.query(`DELETE FROM lop_hoc.enrollments WHERE user_id = ANY($1::bigint[])`, [nguoiDungIds]));
  await quiet(sql.query(`DELETE FROM lop_hoc.trainer_assignments WHERE trainer_id = ANY($1::bigint[])`, [nguoiDungIds]));
  await quiet(sql.query(`DELETE FROM dang_ky.orders WHERE cohort_id IN (SELECT id FROM lop_hoc.cohorts WHERE course_id = ANY($1::bigint[]))`, [courseIds]));
  await quiet(sql.query(`DELETE FROM lop_hoc.cohort_sessions WHERE cohort_id IN (SELECT id FROM lop_hoc.cohorts WHERE course_id = ANY($1::bigint[]))`, [courseIds]));
  await quiet(sql.query(`DELETE FROM lop_hoc.cohorts WHERE course_id = ANY($1::bigint[])`, [courseIds]));
  await quiet(sql.query(`DELETE FROM lop_hoc.lessons WHERE curriculum_version_id IN (SELECT id FROM lop_hoc.curriculum_versions WHERE course_id = ANY($1::bigint[]))`, [courseIds]));
  await quiet(sql.query(`DELETE FROM lop_hoc.curriculum_versions WHERE course_id = ANY($1::bigint[])`, [courseIds]));
  await quiet(sql.query(`DELETE FROM lop_hoc.courses WHERE id = ANY($1::bigint[])`, [courseIds]));
  await quiet(sql.query(`DELETE FROM lop_hoc.programs WHERE id = ANY($1::bigint[])`, [programIds]));
  await quiet(sql.query(`DELETE FROM he_thong.user_roles WHERE user_id = ANY($1::bigint[])`, [nguoiDungIds]));
  await quiet(sql.query(`DELETE FROM he_thong.nguoi_dung WHERE id = ANY($1::bigint[])`, [nguoiDungIds]));
  await quiet(sql.query(`DELETE FROM auth."oauthClient" WHERE "clientId" = $1`, [clientId]));
  await quiet(sql.query(`DELETE FROM auth."oauthResource" WHERE identifier = $1`, [MCP_RESOURCE]));
  await quiet(sql.query(`DELETE FROM auth."user" WHERE id = ANY($1::text[])`, [authUserIds]));
  await app?.close();
  await sql.end();
});

describe("/mcp — xác thực bearer", () => {
  const resourceMetadata = `resource_metadata="${mcpProtectedResourceMetadataUrl(BASE_URL)}"`;
  const initialize = {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "0" } },
  };

  test("không có token ⇒ 401 kèm WWW-Authenticate trỏ metadata tài nguyên", async () => {
    const res = await mcpPost({}, initialize);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(`Bearer ${resourceMetadata}`);
  });

  test("token rác ⇒ 401 invalid_token kèm metadata tài nguyên", async () => {
    const res = await mcpPost({ authorization: "Bearer not-a-real-token" }, initialize);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(`Bearer error="invalid_token", ${resourceMetadata}`);
  });

  test("cookie session hợp lệ nhưng không có bearer ⇒ 401 (/mcp không nhận cookie)", async () => {
    const admin = await seedUser({ roles: ["academic_admin"], claimed: true });
    const res = await mcpPost({ cookie: admin.sessionCookie }, initialize);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(resourceMetadata);
  });

  test("token hợp lệ nhưng không cấp cho tài nguyên /mcp ⇒ 401 invalid_token", async () => {
    const admin = await seedUser({ roles: ["academic_admin"], claimed: true });
    const token = await issueToken(admin, null);
    const res = await mcpPost({ authorization: `Bearer ${token}` }, initialize);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(`Bearer error="invalid_token", ${resourceMetadata}`);
  });

  test("token hợp lệ ⇒ initialize trả 200 JSON-RPC", async () => {
    const admin = await seedUser({ roles: ["academic_admin"], claimed: true });
    const token = await issueToken(admin);
    const res = await mcpPost({ authorization: `Bearer ${token}` }, initialize);
    expect(res.status).toBe(200);
    expect(JSON.parse(res.text).result.serverInfo.name).toBe("hnca");
  });

  test("bearer resolve ra cùng actor như cookie: lần đầu claim nguoi_dung theo email đã verify", async () => {
    const student = await seedUser({ roles: ["student"], claimed: false });
    const token = await issueToken(student);
    await rpc(token, "tools/list");
    const row = await sql.query<{ auth_user_id: string }>(
      `SELECT auth_user_id FROM he_thong.nguoi_dung WHERE id = $1`,
      [student.userId],
    );
    expect(row.rows[0]?.auth_user_id).toBe(student.authUserId);
  });
});

describe("/mcp — tool admin theo role", () => {
  test("admin thấy đủ tool admin; học viên chỉ thấy tool học viên", async () => {
    const admin = await seedUser({ roles: ["academic_admin"], claimed: true });
    const student = await seedUser({ roles: ["student"], claimed: true });
    const adminTools = (await rpc(await issueToken(admin), "tools/list")).result?.tools?.map((t) => t.name);
    expect(adminTools?.sort()).toEqual(
      MCP_TOOLS.filter((t) => t.roles.includes("academic_admin")).map((t) => t.name).sort(),
    );
    const studentTools = (await rpc(await issueToken(student), "tools/list")).result?.tools?.map((t) => t.name);
    expect(studentTools?.sort()).toEqual(
      MCP_TOOLS.filter((t) => t.roles.includes("student")).map((t) => t.name).sort(),
    );
    expect(studentTools).not.toContain("create_cohort");
  });

  test("học viên gọi create_cohort ⇒ bị từ chối, không có lớp nào được tạo", async () => {
    const student = await seedUser({ roles: ["student"], claimed: true });
    const { courseId, versionId } = await createCourseFixture("student-forbidden");
    await publishVersion(versionId);
    const code = `MCP-STU-${suffix}`;
    const reply = await rpc(await issueToken(student), "tools/call", {
      name: "create_cohort",
      arguments: { courseId, curriculumVersionId: versionId, code, title: "x", startDate: "2036-11-01" },
    });
    expect(reply.error ?? reply.result?.isError).toBeTruthy();
    const count = await sql.query(`SELECT 1 FROM lop_hoc.cohorts WHERE code = $1`, [code]);
    expect(count.rowCount).toBe(0);
  });

  test("super_admin không gọi được create_cohort (route REST chỉ academic_admin)", async () => {
    const superAdmin = await seedUser({ roles: ["super_admin"], claimed: true });
    const tools = (await rpc(await issueToken(superAdmin), "tools/list")).result?.tools?.map((t) => t.name) ?? [];
    expect(tools).toContain("list_programs");
    expect(tools).not.toContain("create_cohort");
  });

  test("admin tạo program → course → version → lesson → assignment → publish → cohort → session → mở tuyển sinh", async () => {
    const admin = await seedUser({ roles: ["academic_admin"], claimed: true });
    const token = await issueToken(admin);

    const program = (await callTool(token, "create_program", {
      slug: `mcp-e2e-program-${suffix}`,
      title: "MCP E2E program",
    })) as { id: string };
    programIds.push(program.id);

    const course = (await callTool(token, "create_course", {
      slug: `mcp-e2e-course-${suffix}`,
      title: "MCP E2E course",
      programId: program.id,
      sortOrder: 2,
    })) as { id: string; programId: string };
    courseIds.push(course.id);
    expect(course.programId).toBe(program.id);

    const version = (await callTool(token, "create_curriculum_version", {
      courseId: course.id,
      versionCode: "v1",
      title: "Version 1",
    })) as { id: string };
    const lesson = (await callTool(token, "add_lesson", {
      curriculumVersionId: version.id,
      orderIndex: 1,
      title: "Bài 1",
    })) as { id: string };
    await callTool(token, "add_assignment", {
      lessonId: lesson.id,
      title: "BT 1",
      promptMarkdown: "Làm bài",
    });
    const lessonKhongBai = (await callTool(token, "add_lesson", {
      curriculumVersionId: version.id,
      orderIndex: 2,
      title: "Bài 2",
    })) as { id: string };
    await callTool(token, "publish_curriculum_version", { curriculumVersionId: version.id });

    // Giáo trình đã xuất bản: bài học chưa có bài tập vẫn thêm được (bài tập về nhà soạn sau buổi học),
    // bài học đã có thì không thêm bài thứ hai.
    const baiSauXuatBan = (await callTool(token, "add_assignment", {
      lessonId: lessonKhongBai.id,
      title: "BTVN bài 2",
      promptMarkdown: "Làm bài sau buổi học",
    })) as { lessonId: string };
    expect(baiSauXuatBan.lessonId).toBe(lessonKhongBai.id);
    await expect(
      callTool(token, "add_assignment", { lessonId: lessonKhongBai.id, title: "BT trùng", promptMarkdown: "x" }),
    ).rejects.toThrow(/ASSIGNMENT_ALREADY_EXISTS/);

    const listed = (await callTool(token, "list_courses", { programId: program.id })) as {
      courses: Array<{ id: string }>;
    };
    expect(listed.courses.map((c) => c.id)).toEqual([course.id]);
    // Hai nhánh của `list_courses` trả cùng một dạng dòng R-26.
    let paged: Array<{ id: string }> = [];
    let cursor: string | null = null;
    do {
      const page = (await callTool(token, "list_courses", { limit: 100, ...(cursor === null ? {} : { cursor }) })) as {
        courses: Array<{ id: string }>;
        nextCursor: string | null;
      };
      paged = paged.concat(page.courses);
      cursor = page.nextCursor;
    } while (cursor !== null);
    const pagedRow = paged.find((c) => c.id === course.id);
    expect(pagedRow).toMatchObject({ hien_tren_danh_muc: false, open_cohorts: 0 });
    expect(listed.courses[0]).toEqual(pagedRow);
    const detail = (await callTool(token, "get_course", { courseId: course.id })) as {
      curriculumVersions: Array<{ id: string; status: string; lessons: Array<{ id: string; assignment: unknown }> }>;
    };
    expect(detail.curriculumVersions).toHaveLength(1);
    expect(detail.curriculumVersions[0]?.status).toBe("published");
    expect(detail.curriculumVersions[0]?.lessons[0]?.assignment).not.toBeNull();

    const cohort = (await callTool(token, "create_cohort", {
      courseId: course.id,
      curriculumVersionId: version.id,
      code: `MCP-E2E-${suffix}`,
      title: "Khoá 1",
      startDate: "2036-11-01",
    })) as { id: string; status: string };
    expect(cohort.status).toBe("draft");
    const created = await sql.query(`SELECT course_id FROM lop_hoc.cohorts WHERE id = $1`, [cohort.id]);
    expect(created.rows[0]?.course_id).toBe(course.id);

    const sessions = (await callTool(token, "add_cohort_sessions", {
      cohortId: cohort.id,
      sessions: [{ lessonId: lesson.id, sessionDate: "2036-11-02T19:00:00+07:00" }],
    })) as unknown[];
    expect(sessions).toHaveLength(1);

    // MCP không có tool đặt link nhóm Zalo; lớp phải có link (staff nhập ở web) mới mở ghi danh được.
    await expect(callTool(token, "open_enrollment", { cohortId: cohort.id })).rejects.toThrow(/COHORT_MISSING_ZALO_GROUP/);
    await sql.query("UPDATE lop_hoc.cohorts SET zalo_group_invite_url = 'https://zalo.me/g/mcpe2e' WHERE id = $1", [cohort.id]);
    const opened = (await callTool(token, "open_enrollment", { cohortId: cohort.id })) as { status: string };
    expect(opened.status).toBe("enrollment_open");
  });

  test("MCP tạo session với cohort default ghi assigned_by là actor MCP", async () => {
    const admin = await seedUser({ roles: ["academic_admin"], claimed: true });
    const trainer = await seedUser({ roles: ["trainer"], claimed: true });
    const token = await issueToken(admin);
    const { courseId, versionId, lessonId } = await createCourseFixture("session-staff-actor");
    await publishVersion(versionId);
    const cohortStartDate = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const sessionDate = new Date(Date.now() + 15 * 24 * 60 * 60 * 1000).toISOString();
    const cohort = (await callTool(token, "create_cohort", {
      courseId,
      curriculumVersionId: versionId,
      code: `MCP-STAFF-ACTOR-${suffix}`,
      title: "MCP staffing actor",
      startDate: cohortStartDate,
    })) as { id: string };
    await callTool(token, "assign_trainer", { cohortId: cohort.id, trainer_id: trainer.userId, role: "trainer" });
    await sql.query(`UPDATE lop_hoc.cohorts SET default_lead_id = $1 WHERE id = $2`, [trainer.userId, cohort.id]);

    const sessions = (await callTool(token, "add_cohort_sessions", {
      cohortId: cohort.id,
      sessions: [{ lessonId, sessionDate }],
    })) as Array<{ id: string }>;
    const staffing = await sql.query<{ user_id: string; assigned_by: string; role: string }>(
      `SELECT user_id::text, assigned_by::text, role
       FROM lop_hoc.session_staff
       WHERE cohort_session_id = $1`,
      [sessions[0]!.id],
    );
    expect(staffing.rows).toEqual([{ user_id: trainer.userId, assigned_by: admin.userId, role: "lead" }]);
  });

  test("lỗi nghiệp vụ trả về mã lỗi của service, không phải lỗi chung", async () => {
    const admin = await seedUser({ roles: ["academic_admin"], claimed: true });
    const reply = await rpc(await issueToken(admin), "tools/call", {
      name: "get_course",
      arguments: { courseId: "999999999999" },
    });
    expect(reply.result?.isError).toBe(true);
    expect(JSON.parse(reply.result?.content?.[0]?.text ?? "{}").error.code).toBe("COURSE_NOT_FOUND");
  });
});

describe("/mcp — audit lệnh ghi", () => {
  test("publish, gán trainer và mở tuyển sinh qua MCP ghi audit_logs với actor là chủ token", async () => {
    const admin = await seedUser({ roles: ["academic_admin"], claimed: true });
    const trainer = await seedUser({ roles: ["trainer"], claimed: true });
    const token = await issueToken(admin);
    const { courseId, versionId } = await createCourseFixture("audit");

    await callTool(token, "publish_curriculum_version", { curriculumVersionId: versionId });
    const cohortId = await createCohortFixture(courseId, versionId, 10);
    await callTool(token, "assign_trainer", { cohortId, trainer_id: trainer.userId, role: "trainer" });
    await callTool(token, "open_enrollment", { cohortId });

    const rows = await sql.query<{ action: string; actor_id: string; ip_address: string | null; kenh: string | null }>(
      `SELECT action, actor_id, ip_address, kenh FROM he_thong.audit_logs
        WHERE (resource_type = 'curriculum_version' AND resource_id = $1)
           OR (resource_type = 'cohort' AND resource_id = $2)
        ORDER BY id`,
      [versionId, cohortId],
    );
    expect(rows.rows.map((r) => r.action)).toEqual([
      "web.curriculum_version.publish",
      "web.cohort.assign_trainer",
      "web.cohort.open_enrollment",
    ]);
    for (const row of rows.rows) {
      expect(row.actor_id).toBe(admin.userId);
      expect(row.ip_address).toBeNull();
      expect(row.kenh).toBe("mcp");
    }
  });

  test("lệnh ghi qua MCP mang kenh='mcp', route REST tương ứng mang kenh='web', cùng action", async () => {
    const admin = await seedUser({ roles: ["academic_admin"], claimed: true });
    const token = await issueToken(admin);
    const { courseId, versionId } = await createCourseFixture("kenh");
    await publishVersion(versionId);
    const newer = await sql.query<{ id: string }>(
      `INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'v2') RETURNING id`,
      [courseId, `mcp-kenh-v2-${suffix}`],
    );
    const newerVersionId = newer.rows[0]!.id;
    await sql.query(
      `INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 1, 'Bài 1 v2')`,
      [newerVersionId],
    );
    await publishVersion(newerVersionId);
    const viaMcp = await createCohortFixture(courseId, versionId, 10);
    const viaRest = await createCohortFixture(courseId, versionId, 10);

    await callTool(token, "open_enrollment", { cohortId: viaMcp });
    await callTool(token, "grant_cohort_curriculum_access", { cohortId: viaMcp, curriculumVersionId: newerVersionId });
    const rest = async (path: string, body: unknown) => {
      const res = await fetch(`${serverUrl}/v1${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: admin.sessionCookie, origin: BASE_URL },
        body: JSON.stringify(body),
      });
      expect(res.status).toBeLessThan(300);
    };
    await rest(`/cohorts/${viaRest}/open-enrollment`, {});
    await rest(`/cohorts/${viaRest}/curriculum-access`, { curriculumVersionId: newerVersionId });

    const rows = await sql.query<{ resource_id: string; action: string; kenh: string | null }>(
      `SELECT resource_id::text, action, kenh FROM he_thong.audit_logs
        WHERE resource_type = 'cohort' AND resource_id = ANY($1::bigint[])
        ORDER BY id`,
      [[viaMcp, viaRest]],
    );
    expect(rows.rows).toEqual([
      { resource_id: viaMcp, action: "web.cohort.open_enrollment", kenh: "mcp" },
      { resource_id: viaMcp, action: "web.cohort.grant_curriculum_access", kenh: "mcp" },
      { resource_id: viaRest, action: "web.cohort.open_enrollment", kenh: "web" },
      { resource_id: viaRest, action: "web.cohort.grant_curriculum_access", kenh: "web" },
    ]);
  });
});

describe("/mcp — đọc sĩ số và danh sách lớp", () => {
  test("enrollment_stats đếm theo trạng thái; không có giữ chỗ ⇒ chỗ đã chiếm là active + suspended", async () => {
    const admin = await seedUser({ roles: ["academic_admin"], claimed: true });
    const { courseId, versionId } = await createCourseFixture("stats");
    await publishVersion(versionId);
    const cohortId = await createCohortFixture(courseId, versionId, 10);
    const statuses = ["active", "active", "suspended", "refunded", "deferred", "withdrawn", "pending", "completed"];
    for (const status of statuses) {
      const student = await seedUser({ roles: ["student"], claimed: true });
      await enroll(cohortId, student.userId, status);
    }

    const stats = (await callTool(await issueToken(admin), "enrollment_stats", {})) as {
      coursesWithoutProgram: Array<{
        id: string;
        cohorts: Array<{
          id: string;
          capacity: number;
          enrollmentsByStatus: Record<string, number>;
          seatsTaken: number;
          seatsLeft: number;
        }>;
      }>;
    };
    const cohort = stats.coursesWithoutProgram
      .find((c) => c.id === courseId)
      ?.cohorts.find((c) => c.id === cohortId);
    expect(cohort).toEqual({
      id: cohortId,
      code: expect.any(String),
      title: "MCP E2E cohort",
      status: "draft",
      capacity: 10,
      enrollmentsByStatus: {
        pending: 1,
        active: 2,
        suspended: 1,
        withdrawn: 1,
        deferred: 1,
        transferred: 0,
        completed: 1,
        refunded: 1,
      },
      seatsTaken: 3,
      seatsLeft: 7,
    });
  });

  test("enrollment_stats.seatsTaken bằng enrolled_count của list_courses, kể cả suất đang giữ chờ thanh toán", async () => {
    const admin = await seedUser({ roles: ["academic_admin"], claimed: true });
    const token = await issueToken(admin);
    const program = await sql.query<{ id: string }>(
      `INSERT INTO lop_hoc.programs (slug, title) VALUES ($1, 'MCP E2E seats') RETURNING id`,
      [`mcp-e2e-seats-${suffix}`],
    );
    const programId = program.rows[0]!.id;
    programIds.push(programId);
    const { courseId, versionId } = await createCourseFixture("seats");
    await sql.query(`UPDATE lop_hoc.courses SET program_id = $1 WHERE id = $2`, [programId, courseId]);
    await publishVersion(versionId);
    const cohortId = await createCohortFixture(courseId, versionId, 10);
    for (const status of ["active", "active", "withdrawn"]) {
      const student = await seedUser({ roles: ["student"], claimed: true });
      await enroll(cohortId, student.userId, status);
    }
    const order = (status: string, reservedUntil: string) =>
      sql.query(
        `INSERT INTO dang_ky.orders
           (order_code, cohort_id, customer_name, customer_email, customer_phone,
            list_price, final_amount, status, reserved_until)
         VALUES ($1, $2, 'Khách giữ chỗ', 'giu-cho@example.test', '0900000000', 1000, 1000, $3, now() + $4::interval)`,
        [`MCP-${randomBytes(4).toString("hex")}-${suffix}`, cohortId, status, reservedUntil],
      );
    await order("pending_payment", "30 minutes");
    await order("partially_paid", "30 minutes");
    await order("pending_payment", "-1 minute");

    const stats = (await callTool(token, "enrollment_stats", {})) as {
      programs: Array<{ id: string; courses: Array<{ id: string; cohorts: Array<{ id: string; seatsTaken: number; seatsLeft: number }> }> }>;
    };
    const statsCohort = stats.programs
      .find((p) => p.id === programId)
      ?.courses.find((c) => c.id === courseId)
      ?.cohorts.find((c) => c.id === cohortId);
    const listed = (await callTool(token, "list_courses", { programId })) as {
      courses: Array<{ id: string; cohorts: Array<{ id: string; enrolled_count: number }> }>;
    };
    const listedCohort = listed.courses
      .find((c) => c.id === courseId)
      ?.cohorts.find((c) => c.id === cohortId);

    expect(listedCohort?.enrolled_count).toBe(4);
    expect(statsCohort).toMatchObject({ seatsTaken: listedCohort?.enrolled_count, seatsLeft: 6 });
  });

  test("list_cohort_students chỉ trả tên hiển thị và trạng thái", async () => {
    const admin = await seedUser({ roles: ["academic_admin"], claimed: true });
    const { courseId, versionId } = await createCourseFixture("roster");
    await publishVersion(versionId);
    const cohortId = await createCohortFixture(courseId, versionId, 10);
    const phone = () => `09${String(randomBytes(4).readUInt32BE() % 100_000_000).padStart(8, "0")}`;
    const [anSdt, binhSdt] = [phone(), phone()];
    const an = await seedUser({ roles: ["student"], claimed: true, name: "An Nguyễn", sdt: anSdt });
    const binh = await seedUser({ roles: ["student"], claimed: true, name: "Bình Trần", sdt: binhSdt });
    await enroll(cohortId, an.userId, "active");
    await enroll(cohortId, binh.userId, "refunded");

    const reply = await rpc(await issueToken(admin), "tools/call", {
      name: "list_cohort_students",
      arguments: { cohortId },
    });
    const text = reply.result?.content?.[0]?.text ?? "";
    expect(JSON.parse(text)).toEqual([
      { name: "An Nguyễn", status: "active" },
      { name: "Bình Trần", status: "refunded" },
    ]);
    for (const leaked of [an.email, binh.email, anSdt, binhSdt, an.authUserId, binh.authUserId]) {
      expect(text).not.toContain(leaked);
    }
  });
});
