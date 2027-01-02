import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { loadChaosDb01Env } from "../../common/config/chaos-db-01-env";

/**
 * `ZaloLinkModule`'s own controllers build their `AuthGuard`/`RbacGuard` setup by hand in a
 * minimal test `@Module` (see `zalo-link-admin-rbac.integration.spec.ts`) — that harness declares
 * `AuthService` as a provider directly, which hides a missing `AuthModule` import on
 * `ZaloLinkModule` itself (Nest only fails to resolve the dependency when the REAL module tree
 * boots). This test closes that gap by booting the real `AppModule` and hitting a
 * `ZaloLinkModule` route — same pattern `zalo-channel.integration.spec.ts`'s "through AppModule"
 * describe block uses for the sibling module.
 */

const DATABASE_URL = process.env.DATABASE_URL;

function assertTestDatabase(databaseUrl: string): void {
  const database = /\/([^/?]+)(?:\?.*)?$/.exec(databaseUrl)?.[1];
  if (!database || database === "hnca" || !database.toLowerCase().includes("test")) {
    throw new Error("zalo-link-app-boot.integration.spec.ts requires DATABASE_URL for an explicitly named test database.");
  }
}

if (!DATABASE_URL) throw new Error("zalo-link-app-boot.integration.spec.ts requires DATABASE_URL for an explicitly named test database.");
assertTestDatabase(DATABASE_URL);

jest.mock("better-auth", () => ({
  betterAuth: jest.fn(() => ({
    api: {},
    handler: jest.fn(),
    // `AuthGuard.getSessionCookieName()` reads `$context.authCookies.sessionToken.name` before it
    // even looks for a cookie on the request — without this shape, a request with no cookie at
    // all throws a plain `Error` (uncaught ⇒ 500) instead of reaching the "missing session" branch
    // that returns 401.
    $context: Promise.resolve({ authCookies: { sessionToken: { name: "hnca-app-boot-test-session-token" } } }),
  })),
}));

jest.mock("@hnca/assistant", () => ({
  ...jest.requireActual("@hnca/assistant"),
  buildSystemPrompt: jest.fn().mockReturnValue("SYSTEM PROMPT (mocked for Jest)"),
  buildAssistantErrorCopy: jest.fn().mockReturnValue("mock: assistant error"),
  WEB_TOOL_DESCRIPTIONS: {},
  WEB_TOOL_NAMES: {},
}));

describe("ZaloLinkModule through AppModule", () => {
  let app: INestApplication;
  let baseUrl: string;
  let originalValues: Map<string, string | undefined>;

  // Compiles + boots the ENTIRE real `AppModule` (every module the app has — assistant, rag,
  // curriculum, cohorts, submissions, ...), wires Prisma, and opens a real TCP listener. That is
  // seconds of work on its own, and this suite runs alongside many other Jest suites under
  // `--runInBand`-less parallel workers, each competing for the same CPU/Postgres — Jest's default
  // 5s hook timeout is well below the real cost. 60s (same bound already used by
  // `zalo-link-admin-rbac.integration.spec.ts`'s smaller test-module boot) leaves headroom without
  // masking an actual hang.
  beforeAll(async () => {
    const env = loadChaosDb01Env();
    originalValues = new Map(Object.keys(env).map((key) => [key, process.env[key]]));
    Object.assign(process.env, { ...env, DATABASE_URL });

    const { AppModule } = await import("../../app.module.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix("v1", { exclude: ["health", "health/{*path}"] });
    await app.init();
    await app.listen(0);
    const address = app.getHttpServer().address();
    const port = typeof address === "object" && address ? address.port : address;
    baseUrl = `http://127.0.0.1:${port}`;
  }, 60_000);

  afterAll(async () => {
    await app.close();
    for (const [key, value] of originalValues) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  /**
   * `ZaloLinkModule` boots at all (Nest resolves `AuthGuard`'s `AuthService`/`HNCA_AUTH`
   * dependencies for its four controllers) — a missing `AuthModule` import throws during
   * `Test.createTestingModule(...).compile()` in `beforeAll`, so if this test body runs at all,
   * the module tree already resolved. The 401 below then confirms the guard is actually wired on
   * a real route, not merely that the module booted.
   */
  it("exposes the ZaloLinkModule route through AppModule and rejects a request without a session", async () => {
    const response = await fetch(`${baseUrl}/v1/me/zalo-link`, { method: "DELETE" });
    expect(response.status).toBe(401);
  });
});
