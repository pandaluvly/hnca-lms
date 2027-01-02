import "reflect-metadata";
import type { INestApplication, LoggerService } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import { createHmac } from "node:crypto";
import { loadChaosDb01Env } from "../../common/config/chaos-db-01-env";

/**
 * `ZOOM_WEBHOOK_SECRET_TOKEN` unset or blank ⇒ the route answers 503 and writes nothing, even for a
 * request signed with the empty key. Separate file from `zoom-webhook.integration.spec.ts` because the
 * secret is read from the environment the app boots with.
 */

const DATABASE_URL = process.env.DATABASE_URL;

function assertTestDatabase(databaseUrl: string | undefined): asserts databaseUrl is string {
  const database = databaseUrl ? /\/([^/?]+)(?:\?.*)?$/.exec(databaseUrl)?.[1] : undefined;
  if (!database || database === "hnca" || !database.toLowerCase().includes("test")) {
    throw new Error("zoom-webhook-disabled.integration.spec.ts requires DATABASE_URL for an explicitly named test database.");
  }
}
assertTestDatabase(DATABASE_URL);

jest.setTimeout(30_000);

jest.mock("better-auth", () => ({
  betterAuth: jest.fn(() => ({
    api: {},
    handler: jest.fn(),
    $context: Promise.resolve({ authCookies: { sessionToken: { name: "zoom-webhook-disabled-test-session-token" } } }),
  })),
}));

jest.mock("@hnca/assistant", () => ({
  ...jest.requireActual("@hnca/assistant"),
  buildSystemPrompt: jest.fn().mockReturnValue("SYSTEM PROMPT (mocked for Jest)"),
  buildAssistantErrorCopy: jest.fn().mockReturnValue("mock: assistant error"),
  WEB_TOOL_DESCRIPTIONS: {},
  WEB_TOOL_NAMES: {},
}));

/** Every line any Nest `Logger` writes while the suite runs. */
const capturedLogs: string[] = [];
/** Nest passes `(message, context)`; keep the message only — the context is the logger's class name. */
const captureArgs = (message: unknown): void => {
  capturedLogs.push(typeof message === "string" ? message : JSON.stringify(message));
};
const capturingLogger: LoggerService = {
  log: captureArgs,
  error: captureArgs,
  warn: captureArgs,
  debug: captureArgs,
  verbose: captureArgs,
  fatal: captureArgs,
};

const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

describe.each([
  ["unset", undefined],
  ["blank", ""],
  ["whitespace", "   "],
])("POST /v1/zoom/webhook with ZOOM_WEBHOOK_SECRET_TOKEN %s", (label, secretValue) => {
  let app: INestApplication;
  let baseUrl: string;
  let prisma: PrismaClient;
  let savedEnv: Map<string, string | undefined>;

  beforeAll(async () => {
    const env = loadChaosDb01Env();
    savedEnv = new Map([...Object.keys(env), "ZOOM_WEBHOOK_SECRET_TOKEN"].map((key) => [key, process.env[key]]));
    Object.assign(process.env, { ...env, DATABASE_URL });
    if (secretValue === undefined) delete process.env.ZOOM_WEBHOOK_SECRET_TOKEN;
    else process.env.ZOOM_WEBHOOK_SECRET_TOKEN = secretValue;

    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    const { AppModule, HNCA_APP_OPTIONS } = await import("../../app.module.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication(HNCA_APP_OPTIONS);
    app.useLogger(capturingLogger);
    app.setGlobalPrefix("v1", { exclude: ["health", "health/{*path}"] });
    await app.init();
    await app.listen(0);
    const address = app.getHttpServer().address();
    const port = typeof address === "object" && address ? address.port : address;
    baseUrl = `http://127.0.0.1:${port}`;
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await prisma.$disconnect();
    for (const [key, value] of savedEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("⇒ 503 for an event and for url_validation signed with the empty key, and nothing is written", async () => {
    const before = await prisma.zoomWebhookEvent.count();
    const timestamp = String(Math.floor(Date.now() / 1000));
    const bodies = [
      JSON.stringify({ event: "meeting.started", event_ts: 1_790_000_000_000, payload: { object: { id: `off-${label}-${suffix}` } } }),
      JSON.stringify({ event: "endpoint.url_validation", payload: { plainToken: "abc" } }),
    ];

    capturedLogs.length = 0;
    for (const raw of bodies) {
      const signature = `v0=${createHmac("sha256", secretValue ?? "").update(`v0:${timestamp}:${raw}`).digest("hex")}`;
      const response = await fetch(`${baseUrl}/v1/zoom/webhook`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-zm-request-timestamp": timestamp, "x-zm-signature": signature },
        body: raw,
      });
      expect(response.status).toBe(503);
      const text = await response.text();
      expect((JSON.parse(text) as { error?: { code?: string } }).error?.code).toBe("SERVICE_UNAVAILABLE");
      expect(text).not.toContain("encryptedToken");
    }
    await expect(prisma.zoomWebhookEvent.count()).resolves.toBe(before);

    // Guard: exactly the enum `disabled` per request. The only other line is the exception filter's id/code/status line.
    expect(capturedLogs.filter((line) => line === "disabled")).toHaveLength(bodies.length);
    for (const line of capturedLogs) {
      expect(line === "disabled" || /^logId=\S+ code=SERVICE_UNAVAILABLE status=503$/.test(line)).toBe(true);
    }
    const joined = capturedLogs.join("\n");
    for (const forbidden of ["meeting.started", "plainToken", "x-zm-", `off-${label}-${suffix}`]) {
      expect(joined).not.toContain(forbidden);
    }
  });
});
