import "reflect-metadata";
import { request } from "node:http";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { loadChaosDb01Env } from "../../common/config/chaos-db-01-env";

jest.mock("better-auth", () => ({
  betterAuth: jest.fn(() => ({
    api: {},
    handler: jest.fn(),
    $context: Promise.resolve({ authCookies: { sessionToken: { name: "health-agy-test-session-token" } } }),
  })),
}));

jest.mock("@hnca/assistant", () => ({
  ...jest.requireActual("@hnca/assistant"),
  buildSystemPrompt: jest.fn().mockReturnValue("SYSTEM PROMPT (mocked for Jest)"),
  buildAssistantErrorCopy: jest.fn().mockReturnValue("mock: assistant error"),
  WEB_TOOL_DESCRIPTIONS: {},
  WEB_TOOL_NAMES: {},
}));

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl?.includes("hnca_test")) {
  throw new Error("health-agy.app-boot.integration.spec.ts requires DATABASE_URL for hnca_test.");
}

function getStatus(url: URL): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(url, (response) => {
      response.resume();
      response.once("end", () => resolve(response.statusCode ?? 0));
    });
    req.once("error", reject);
    req.end();
  });
}

describe("GET /health/ready through AppModule with agy configured", () => {
  let app: INestApplication;
  let baseUrl: string;
  let savedEnv: Map<string, string | undefined>;
  let realFetch: typeof fetch;
  let agyFetchCalls = 0;

  beforeAll(async () => {
    const env = loadChaosDb01Env();
    const agyEnv = {
      ASSISTANT_GEMINI_BASE_URL: "http://127.0.0.1:1/v1",
      ASSISTANT_GEMINI_KEY: "dead-agy-shim-key",
      ASSISTANT_GEMINI_MODEL: "dead-agy-shim-model",
    };
    savedEnv = new Map([...Object.keys(env), ...Object.keys(agyEnv)].map((key) => [key, process.env[key]]));
    Object.assign(process.env, { ...env, ...agyEnv, DATABASE_URL: databaseUrl });
    realFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      agyFetchCalls += 1;
      throw new Error("agy must not be called by readiness");
    }) as typeof fetch;

    const { AppModule } = await import("../../app.module.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix("v1", { exclude: ["health", "health/{*path}"] });
    await app.init();
    await app.listen(0);
    const address = app.getHttpServer().address();
    const port = typeof address === "object" && address ? address.port : address;
    baseUrl = `http://127.0.0.1:${port}`;
    // AppModule boot probes Qdrant through the same global fetch; readiness itself must still
    // make no provider call, so begin the observation after startup has completed.
    agyFetchCalls = 0;
  }, 60_000);

  afterAll(async () => {
    await app.close();
    globalThis.fetch = realFetch;
    for (const [key, value] of savedEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("returns 200 without calling the unreachable agy shim", async () => {
    await expect(getStatus(new URL("/health/ready", baseUrl))).resolves.toBe(200);
    expect(agyFetchCalls).toBe(0);
  });
});
