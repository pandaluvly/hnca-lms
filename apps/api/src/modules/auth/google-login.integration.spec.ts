import { randomBytes, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { AUTH_ERROR_PAGE, createAuth, type HncaAuth } from "./auth.config";
import { createBetterAuthPool } from "./auth.pool";

/**
 * Đăng nhập Google trọn luồng trên Postgres thật: `/sign-in/social` → callback → phiên. Chỉ endpoint đổi mã lấy token của
 * Google là giả. Better Auth chạy bằng role runtime `hnca_api_user` khi có `TEST_HNCA_API_USER_URL`, để phép so schema của nó
 * (đọc `information_schema` theo quyền của role) chạy đúng điều kiện production.
 */
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL || !/\/[^/?]*test[^/?]*(?:\?.*)?$/i.test(DATABASE_URL) || /\/hnca(?:\?.*)?$/i.test(DATABASE_URL)) {
  throw new Error("google-login.integration.spec.ts requires an explicitly named test DATABASE_URL.");
}

const BASE_URL = "https://google-login.hnca.test";
const GOOGLE_ISSUER = "https://accounts.google.com";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const RUN = randomUUID();

let auth: HncaAuth;
let authPool: Pool;
let sqlPool: Pool;
let googleProfile: { sub: string; email: string };

const base64Url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const profileOf = (name: string) => ({ sub: `${name}-${RUN}`, email: `${name}-${RUN}@hnca.test` });

function cookieHeader(res: Response): string {
  return res.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
}

/** Chạy một lượt đăng nhập; trả đích chuyển hướng cuối và user của phiên (null khi không có phiên). */
async function login(profile: { sub: string; email: string }) {
  googleProfile = profile;
  const start = await auth.handler(
    new Request(`${BASE_URL}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE_URL },
      body: JSON.stringify({ provider: "google", callbackURL: "/sau-dang-nhap" }),
    }),
  );
  expect(start.status).toBe(200);
  const { url } = (await start.json()) as { url: string };
  const state = new URL(url).searchParams.get("state");
  const callback = await auth.handler(
    new Request(`${BASE_URL}/api/auth/callback/google?code=ma-gia&state=${encodeURIComponent(state ?? "")}`, {
      headers: { cookie: cookieHeader(start) },
    }),
  );
  expect(callback.status).toBe(302);
  const target = new URL(callback.headers.get("location") ?? "", BASE_URL);
  const session = await auth.api.getSession({ headers: new Headers({ cookie: cookieHeader(callback) }) });
  return { target, userId: session?.user.id ?? null };
}

async function accountsOf(sub: string) {
  const { rows } = await sqlPool.query<{ userId: string; issuer: string | null }>(
    `SELECT "userId", "issuer" FROM auth."account" WHERE "providerId" = 'google' AND "accountId" = $1`,
    [sub],
  );
  return rows;
}

beforeAll(() => {
  const realFetch = globalThis.fetch;
  jest.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== TOKEN_ENDPOINT) return realFetch(input, init);
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      iss: GOOGLE_ISSUER,
      aud: "spec-client",
      sub: googleProfile.sub,
      email: googleProfile.email,
      email_verified: true,
      name: "Học viên thử",
      iat: now,
      exp: now + 3600,
    };
    const idToken = `${base64Url({ alg: "RS256", kid: "spec" })}.${base64Url(claims)}.c2ln`;
    return Response.json({ access_token: "spec-access", id_token: idToken, token_type: "Bearer", expires_in: 3600 });
  });
  sqlPool = new Pool({ connectionString: DATABASE_URL });
  authPool = createBetterAuthPool(process.env.TEST_HNCA_API_USER_URL ?? DATABASE_URL);
  auth = createAuth({
    pool: authPool,
    secret: randomBytes(32).toString("hex"),
    baseUrl: BASE_URL,
    googleClientId: "spec-client",
    googleClientSecret: "spec-secret",
  });
});

afterAll(async () => {
  jest.restoreAllMocks();
  await sqlPool.query(`DELETE FROM auth."user" WHERE "email" LIKE $1`, [`%-${RUN}@hnca.test`]);
  await sqlPool.query(`DELETE FROM auth."oauthResource" WHERE identifier = $1`, [new URL("/mcp", BASE_URL).href]);
  await authPool.end();
  await sqlPool.end();
});

describe("Đăng nhập Google", () => {
  it("người mới: tạo user và account, vào được; lần sau vẫn là user đó", async () => {
    const profile = profileOf("moi");
    const first = await login(profile);
    expect(first.target.pathname).toBe("/sau-dang-nhap");
    expect(first.userId).not.toBeNull();
    expect(await accountsOf(profile.sub)).toEqual([{ userId: first.userId, issuer: null }]);

    const second = await login(profile);
    expect(second.userId).toBe(first.userId);
    expect(await accountsOf(profile.sub)).toHaveLength(1);
  });

  it("tài khoản đã có issuer trong DB: vào đúng user cũ, không sinh account thứ hai", async () => {
    const profile = profileOf("cu");
    const userId = `cu-${RUN}`;
    await sqlPool.query(
      `INSERT INTO auth."user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
       VALUES ($1, 'Học viên cũ', $2, true, now(), now())`,
      [userId, profile.email],
    );
    await sqlPool.query(
      `INSERT INTO auth."account" ("id", "accountId", "providerId", "issuer", "userId", "updatedAt")
       VALUES ($1, $2, 'google', $3, $1, now())`,
      [userId, profile.sub, GOOGLE_ISSUER],
    );

    // Email Google đã đổi so với lúc tạo: chỉ khoá (providerId, accountId) nối được về user cũ.
    const result = await login({ ...profile, email: `cu-doi-email-${RUN}@hnca.test` });
    expect(result.target.pathname).toBe("/sau-dang-nhap");
    expect(result.userId).toBe(userId);
    expect(await accountsOf(profile.sub)).toEqual([{ userId, issuer: GOOGLE_ISSUER }]);
  });

  it("state không khớp phiên trình duyệt: về trang lỗi, không tạo phiên", async () => {
    const res = await auth.handler(new Request(`${BASE_URL}/api/auth/callback/google?code=ma-gia&state=state-la`));
    expect(res.status).toBe(302);
    expect(new URL(res.headers.get("location") ?? "", BASE_URL).pathname).toBe(AUTH_ERROR_PAGE);
    expect(cookieHeader(res)).not.toMatch(/session_token=[^;]/);
  });
});
