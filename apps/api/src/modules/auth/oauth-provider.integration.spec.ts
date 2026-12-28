import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { toNodeHandler } from "better-auth/node";
import { Pool } from "pg";
import { AUTH_ERROR_PAGE, createAuth, type HncaAuth } from "./auth.config";
import { createBetterAuthPool } from "./auth.pool";
import { verifyMcpAccessToken } from "./mcp-access-token";
import { OAUTH_DISCOVERY_PATHS, mountOAuthDiscovery } from "./oauth-discovery";
import { OAUTH_CONSENT_PAGE, mcpResourceUrl, oauthIssuerUrl } from "./oauth-resource";

/**
 * OAuth end-to-end trên Postgres thật (`auth.*` của migration 013 + 040), qua HTTP thật:
 * DCR → authorize (PKCE) → consent → token → kiểm token cho `/mcp`.
 *
 * Đăng nhập Google được thay bằng một session Better Auth tạo thẳng qua `internalAdapter` và
 * cookie ký đúng cách Better Auth ký — phần còn lại chạy đúng mã của plugin.
 *
 * Body parser dựng giống Nest (`json` + `urlencoded`) TRƯỚC handler, như `main.ts`: token endpoint
 * nhận form-urlencoded và plugin đọc lại `resource` lặp từ body đã parse.
 */
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL || !/\/[^/?]*test[^/?]*(?:\?.*)?$/i.test(DATABASE_URL) || /\/hnca(?:\?.*)?$/i.test(DATABASE_URL)) {
  throw new Error("oauth-provider.integration.spec.ts requires an explicitly named test DATABASE_URL.");
}

const BASE_URL = "https://oauth-e2e.hnca.test";
const SECRET = randomBytes(32).toString("hex");
const MCP_RESOURCE = mcpResourceUrl(BASE_URL);
const OTHER_RESOURCE = `https://other-${randomUUID()}.hnca.test/api`;
const REDIRECT_URI = "https://client.hnca.test/callback";
const SESSION_COOKIE = "__Host-better-auth.session_token";

let server: http.Server;
let serverUrl: string;
let auth: HncaAuth;
let authPool: Pool;
let sqlPool: Pool;
let sessionCookie: string;
let authUserId: string;
const createdClientIds: string[] = [];

function pkcePair() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

async function register(body: Record<string, unknown>) {
  const res = await fetch(`${serverUrl}/api/auth/oauth2/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "e2e client",
      redirect_uris: [REDIRECT_URI],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      ...body,
    }),
  });
  const json = (await res.json()) as Record<string, unknown>;
  if (typeof json.client_id === "string") createdClientIds.push(json.client_id);
  return { status: res.status, json };
}

async function registerPublicClient(): Promise<string> {
  const { status, json } = await register({ token_endpoint_auth_method: "none" });
  expect(status).toBe(201);
  return json.client_id as string;
}

/**
 * GET /oauth2/authorize với cookie session; trả đích chuyển hướng. Plugin trả 302 cho điều hướng
 * trình duyệt và `{ redirect, url }` cho request fetch (`fetch` của Node gửi
 * `sec-fetch-mode: cors`) — đọc được cả hai.
 */
async function authorize(params: Record<string, string | undefined>): Promise<URL> {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined) query.set(key, value);
  const res = await fetch(`${serverUrl}/api/auth/oauth2/authorize?${query}`, {
    redirect: "manual",
    headers: { cookie: sessionCookie },
  });
  const location = res.headers.get("location");
  if (location) return new URL(location, BASE_URL);
  const json = (await res.json()) as { redirect?: boolean; url?: string };
  if (json.redirect !== true || typeof json.url !== "string") {
    throw new Error(`authorize không chuyển hướng: ${res.status} ${JSON.stringify(json)}`);
  }
  return new URL(json.url, BASE_URL);
}

/** Chấp nhận trang consent như `apps/web/app/oauth/dong-y` làm; trả `redirect_uri` kèm code. */
async function consent(consentUrl: URL): Promise<URL> {
  expect(consentUrl.pathname).toBe(OAUTH_CONSENT_PAGE);
  const res = await fetch(`${serverUrl}/api/auth/oauth2/consent`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: sessionCookie, origin: BASE_URL },
    body: JSON.stringify({ accept: true, oauth_query: consentUrl.search.slice(1) }),
  });
  const json = (await res.json()) as { redirect_uri?: string; url?: string };
  const target = json.redirect_uri ?? json.url;
  if (typeof target !== "string") throw new Error(`consent không trả redirect: ${res.status} ${JSON.stringify(json)}`);
  return new URL(target);
}

async function exchangeCode(form: Record<string, string | undefined>) {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(form)) if (value !== undefined) body.set(key, value);
  const res = await fetch(`${serverUrl}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

/** Chạy trọn luồng authorization code cho một client công khai, trả access token. */
async function issueToken(clientId: string, resource: string | undefined): Promise<string> {
  return (await issueTokens(clientId, resource)).access_token as string;
}

async function issueTokens(clientId: string, resource: string | undefined): Promise<Record<string, unknown>> {
  const { verifier, challenge } = pkcePair();
  const consentUrl = await authorize({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    scope: "openid offline_access",
    state: "s1",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource,
  });
  const callback = await consent(consentUrl);
  const code = callback.searchParams.get("code");
  expect(code).toBeTruthy();
  const { status, json } = await exchangeCode({
    grant_type: "authorization_code",
    code: code!,
    redirect_uri: REDIRECT_URI,
    client_id: clientId,
    code_verifier: verifier,
    resource,
  });
  expect(status).toBe(200);
  expect(typeof json.access_token).toBe("string");
  return json;
}

async function revoke(clientId: string, token: string, hint: "access_token" | "refresh_token") {
  const res = await fetch(`${serverUrl}/api/auth/oauth2/revoke`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token, token_type_hint: hint, client_id: clientId }),
  });
  expect(res.status).toBe(200);
}

beforeAll(async () => {
  sqlPool = new Pool({ connectionString: DATABASE_URL });
  authPool = createBetterAuthPool(DATABASE_URL);
  auth = createAuth({
    pool: authPool,
    secret: SECRET,
    baseUrl: BASE_URL,
    googleClientId: "e2e-google-client",
    googleClientSecret: "e2e-google-secret",
  });

  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use("/api/auth", toNodeHandler(auth));
  mountOAuthDiscovery(app, auth, BASE_URL);
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  authUserId = randomUUID();
  await sqlPool.query(
    `INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, 'OAuth E2E', $2, true)`,
    [authUserId, `oauth-e2e-${authUserId}@hnca.test`],
  );
  const context = await auth.$context;
  const session = await context.internalAdapter.createSession(authUserId);
  const signature = createHmac("sha256", SECRET).update(session.token).digest("base64");
  sessionCookie = `${SESSION_COOKIE}=${encodeURIComponent(`${session.token}.${signature}`)}`;
});

afterAll(async () => {
  await sqlPool.query(`DELETE FROM auth."oauthClient" WHERE "clientId" = ANY($1::text[])`, [createdClientIds]);
  await sqlPool.query(`DELETE FROM auth."oauthResource" WHERE identifier = ANY($1::text[])`, [[MCP_RESOURCE, OTHER_RESOURCE]]);
  await sqlPool.query(`DELETE FROM auth."user" WHERE id = $1`, [authUserId]);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await authPool.end();
  await sqlPool.end();
});

describe("OAuth provider — discovery", () => {
  it("metadata máy chủ uỷ quyền ở đường chèn path: DCR, chỉ S256, issuer = /api/auth", async () => {
    const res = await fetch(`${serverUrl}${OAUTH_DISCOVERY_PATHS.authorizationServer}`);
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.issuer).toBe(oauthIssuerUrl(BASE_URL));
    expect(json.registration_endpoint).toBe(`${oauthIssuerUrl(BASE_URL)}/oauth2/register`);
    expect(json.authorization_endpoint).toBe(`${oauthIssuerUrl(BASE_URL)}/oauth2/authorize`);
    expect(json.token_endpoint).toBe(`${oauthIssuerUrl(BASE_URL)}/oauth2/token`);
    expect(json.code_challenge_methods_supported).toEqual(["S256"]);
    expect(json.grant_types_supported).toEqual(["authorization_code", "refresh_token"]);
  });

  it("metadata OIDC ở cả đường chèn path lẫn đường nối đuôi trong /api/auth", async () => {
    for (const path of [OAUTH_DISCOVERY_PATHS.openIdConfiguration, "/api/auth/.well-known/openid-configuration"]) {
      const res = await fetch(`${serverUrl}${path}`);
      expect(res.status).toBe(200);
      const json = (await res.json()) as Record<string, unknown>;
      expect(json.issuer).toBe(oauthIssuerUrl(BASE_URL));
      expect(json.code_challenge_methods_supported).toEqual(["S256"]);
    }
  });

  it("metadata tài nguyên của /mcp trỏ về đúng issuer", async () => {
    for (const path of [OAUTH_DISCOVERY_PATHS.protectedResource, OAUTH_DISCOVERY_PATHS.protectedResourceRoot]) {
      const res = await fetch(`${serverUrl}${path}`);
      expect(res.status).toBe(200);
      const json = (await res.json()) as Record<string, unknown>;
      expect(json.resource).toBe(MCP_RESOURCE);
      expect(json.authorization_servers).toEqual([oauthIssuerUrl(BASE_URL)]);
    }
  });
});

describe("OAuth provider — DCR → authorize → consent → token", () => {
  it("client công khai đăng ký động, nhận access token cho /mcp gắn đúng người dùng", async () => {
    const clientId = await registerPublicClient();
    const token = await issueToken(clientId, MCP_RESOURCE);

    await expect(verifyMcpAccessToken(auth, token, MCP_RESOURCE)).resolves.toEqual({
      authUserId,
      clientId,
      scopes: ["openid", "offline_access"],
    });

    const { rows } = await sqlPool.query(
      `SELECT "userId", resources FROM auth."oauthAccessToken" WHERE "clientId" = $1`,
      [clientId],
    );
    expect(rows).toEqual([{ userId: authUserId, resources: [MCP_RESOURCE] }]);
  });
});

describe("Thu hồi token", () => {
  it("thu hồi refresh token: không làm mới được, và access token cùng họ bị /mcp từ chối", async () => {
    const clientId = await registerPublicClient();
    const tokens = await issueTokens(clientId, MCP_RESOURCE);
    expect(typeof tokens.refresh_token).toBe("string");

    await revoke(clientId, tokens.refresh_token as string, "refresh_token");
    const refreshed = await exchangeCode({
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token as string,
      client_id: clientId,
      resource: MCP_RESOURCE,
    });
    expect(refreshed.status).toBeGreaterThanOrEqual(400);
    expect(refreshed.json.access_token).toBeUndefined();
    await expect(verifyMcpAccessToken(auth, tokens.access_token as string, MCP_RESOURCE)).resolves.toBeNull();
  });

  it("thu hồi access token: /mcp từ chối ngay", async () => {
    const clientId = await registerPublicClient();
    const tokens = await issueTokens(clientId, MCP_RESOURCE);
    await expect(verifyMcpAccessToken(auth, tokens.access_token as string, MCP_RESOURCE)).resolves.not.toBeNull();
    await revoke(clientId, tokens.access_token as string, "access_token");
    await expect(verifyMcpAccessToken(auth, tokens.access_token as string, MCP_RESOURCE)).resolves.toBeNull();
  });

  it("refresh token chưa thu hồi làm mới được token vẫn gắn /mcp", async () => {
    const clientId = await registerPublicClient();
    const tokens = await issueTokens(clientId, MCP_RESOURCE);
    const refreshed = await exchangeCode({
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token as string,
      client_id: clientId,
      resource: MCP_RESOURCE,
    });
    expect(refreshed.status).toBe(200);
    await expect(
      verifyMcpAccessToken(auth, refreshed.json.access_token as string, MCP_RESOURCE),
    ).resolves.toMatchObject({ authUserId, clientId });
  });
});

describe("Token audience bound to /mcp", () => {
  it("token cấp cho tài nguyên khác bị /mcp từ chối", async () => {
    const clientId = await registerPublicClient();
    const now = new Date();
    await sqlPool.query(
      `INSERT INTO auth."oauthResource" (id, identifier, name, disabled, "createdAt", "updatedAt", "policyVersion")
       VALUES ($1, $2, 'other', false, $3, $3, 1)`,
      [randomUUID(), OTHER_RESOURCE, now],
    );
    await sqlPool.query(
      `INSERT INTO auth."oauthClientResource" (id, "clientId", "resourceId", "createdAt") VALUES ($1, $2, $3, $4)`,
      [randomUUID(), clientId, OTHER_RESOURCE, now],
    );

    const token = await issueToken(clientId, OTHER_RESOURCE);
    await expect(verifyMcpAccessToken(auth, token, OTHER_RESOURCE)).resolves.toMatchObject({ authUserId });
    await expect(verifyMcpAccessToken(auth, token, MCP_RESOURCE)).resolves.toBeNull();
  });

  it("token không gắn tài nguyên nào bị /mcp từ chối", async () => {
    const clientId = await registerPublicClient();
    const token = await issueToken(clientId, undefined);
    await expect(verifyMcpAccessToken(auth, token, MCP_RESOURCE)).resolves.toBeNull();
  });

  it("token lạ bị từ chối, không ném lỗi", async () => {
    const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const claims = b64({ sub: authUserId, aud: MCP_RESOURCE, exp: Math.floor(Date.now() / 1000) + 600 });
    const algNone = `${b64({ alg: "none", typ: "JWT" })}.${claims}.`;
    const hs256Header = b64({ alg: "HS256", typ: "JWT" });
    const hs256Signature = createHmac("sha256", SECRET).update(`${hs256Header}.${claims}`).digest("base64url");
    const hs256 = `${hs256Header}.${claims}.${hs256Signature}`;

    for (const token of ["khong-phai-token", algNone, hs256]) {
      await expect(verifyMcpAccessToken(auth, token, MCP_RESOURCE)).resolves.toBeNull();
    }
  });
});

describe("PKCE enforced", () => {
  it.each([
    ["client công khai", { token_endpoint_auth_method: "none" }],
    ["client bí mật", { token_endpoint_auth_method: "client_secret_post" }],
    ["client bí mật khai require_pkce:false", { token_endpoint_auth_method: "client_secret_post", require_pkce: false }],
  ])("%s: authorize thiếu code_challenge không ra code", async (_label, registration) => {
    const { status, json } = await register(registration);
    expect(status).toBe(201);
    const location = await authorize({
      response_type: "code",
      client_id: json.client_id as string,
      redirect_uri: REDIRECT_URI,
      scope: "openid",
      state: "s2",
    });
    expect(`${location.origin}${location.pathname}`).toBe(REDIRECT_URI);
    expect(location.searchParams.get("error")).toBe("invalid_request");
    expect(location.searchParams.get("code")).toBeNull();
  });

  it("đổi code mà thiếu code_verifier bị từ chối", async () => {
    const clientId = await registerPublicClient();
    const { challenge } = pkcePair();
    const consentUrl = await authorize({
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      scope: "openid",
      state: "s3",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: MCP_RESOURCE,
    });
    const code = (await consent(consentUrl)).searchParams.get("code");
    const { status, json } = await exchangeCode({
      grant_type: "authorization_code",
      code: code!,
      redirect_uri: REDIRECT_URI,
      client_id: clientId,
      resource: MCP_RESOURCE,
    });
    expect(status).toBeGreaterThanOrEqual(400);
    expect(json.access_token).toBeUndefined();
  });
});

describe("Không phiên đăng nhập nào quản trị client/tài nguyên qua plugin", () => {
  it("tạo client bằng session bị từ chối", async () => {
    const res = await fetch(`${serverUrl}/api/auth/oauth2/create-client`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: sessionCookie, origin: BASE_URL },
      body: JSON.stringify({ redirect_uris: [REDIRECT_URI], skip_consent: true }),
    });
    expect(res.status).toBe(401);
  });

  it("endpoint quản trị tài nguyên không mở qua HTTP", async () => {
    const res = await fetch(`${serverUrl}/api/auth/admin/oauth2/resources`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: sessionCookie, origin: BASE_URL },
      body: JSON.stringify({ identifier: `https://evil-${randomUUID()}.hnca.test`, name: "evil" }),
    });
    expect(res.status).toBe(404);
    const { rows } = await sqlPool.query(`SELECT count(*)::int AS n FROM auth."oauthResource" WHERE name = 'evil'`);
    expect(rows[0].n).toBe(0);
  });
});

describe("Đăng nhập Google", () => {
  it("URL sang Google luôn bắt hiện màn chọn tài khoản (prompt=select_account)", async () => {
    const res = await fetch(`${serverUrl}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE_URL },
      body: JSON.stringify({ provider: "google", callbackURL: "/" }),
    });
    expect(res.status).toBe(200);
    const { url } = (await res.json()) as { url: string };
    const target = new URL(url);
    expect(target.hostname).toBe("accounts.google.com");
    expect(target.searchParams.get("prompt")).toBe("select_account");
  });
});

describe("Trang lỗi đăng nhập", () => {
  const ERROR_PAGE = new URL(AUTH_ERROR_PAGE, BASE_URL);

  async function redirectOf(path: string): Promise<URL> {
    const res = await fetch(`${serverUrl}${path}`, { redirect: "manual", headers: { cookie: sessionCookie } });
    expect(res.status).toBe(302);
    return new URL(res.headers.get("location") ?? "", BASE_URL);
  }

  it("/api/auth/error chuyển sang trang lỗi web, giữ mã trong ?error=", async () => {
    const target = await redirectOf("/api/auth/error?error=state_mismatch");
    expect(`${target.origin}${target.pathname}`).toBe(ERROR_PAGE.href);
    expect(target.searchParams.get("error")).toBe("state_mismatch");
  });

  it("callback Google thiếu state ⇒ thẳng tới trang lỗi web với state_not_found", async () => {
    const target = await redirectOf("/api/auth/callback/google?code=x");
    expect(`${target.origin}${target.pathname}`).toBe(ERROR_PAGE.href);
    expect(target.searchParams.get("error")).toBe("state_not_found");
  });

  it("đích trang lỗi không lấy từ request", async () => {
    const evil = encodeURIComponent("https://evil.test/x");
    const target = await redirectOf(`/api/auth/error?error=state_mismatch&errorURL=${evil}&errorCallbackURL=${evil}`);
    expect(`${target.origin}${target.pathname}`).toBe(ERROR_PAGE.href);
  });

  it("MCP: authorize với client lạ (chưa tin được redirect_uri) ⇒ trang lỗi web kèm invalid_client", async () => {
    const { challenge } = pkcePair();
    const target = await authorize({
      response_type: "code",
      client_id: `khong-ton-tai-${randomUUID()}`,
      redirect_uri: REDIRECT_URI,
      scope: "openid",
      state: "s1",
      code_challenge: challenge,
      code_challenge_method: "S256",
    });
    expect(`${target.origin}${target.pathname}`).toBe(ERROR_PAGE.href);
    expect(target.searchParams.get("error")).toBe("invalid_client");
  });

  it("MCP: lỗi của máy-với-máy (token, đăng ký client) vẫn là JSON, không chuyển sang trang lỗi", async () => {
    const token = await exchangeCode({
      grant_type: "authorization_code",
      code: "ma-khong-hop-le",
      redirect_uri: REDIRECT_URI,
      client_id: `khong-ton-tai-${randomUUID()}`,
      code_verifier: pkcePair().verifier,
    });
    expect(token.status).toBeGreaterThanOrEqual(400);
    expect(typeof token.json.error).toBe("string");

    const registered = await register({ redirect_uris: ["khong-phai-url"] });
    expect(registered.status).toBe(400);
    expect(typeof registered.json.error).toBe("string");
  });

  it("MCP: client hợp lệ + redirect_uri đã đăng ký ⇒ lỗi authorize vẫn về redirect_uri của client, không về trang web", async () => {
    const clientId = await registerPublicClient();
    const { challenge } = pkcePair();
    const target = await authorize({
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      scope: "openid khong-co-scope-nay",
      state: "s9",
      code_challenge: challenge,
      code_challenge_method: "S256",
    });
    expect(`${target.origin}${target.pathname}`).toBe(REDIRECT_URI);
    expect(target.searchParams.get("error")).toBe("invalid_scope");
    expect(target.searchParams.get("state")).toBe("s9");
  });
});
