import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import { loadChaosDb01Env } from "../../common/config/chaos-db-01-env";
import { signWebsiteOrder } from "./website-order-signature.guard";

/**
 * `WEBSITE_WEBHOOK_SECRET` unset or blank ⇒ the route answers 503 and writes nothing, even for a
 * request signed with the empty key. Separate file from `website-orders.integration.spec.ts` because
 * the secret is read from the environment the app boots with.
 */

const DATABASE_URL = process.env.DATABASE_URL;

function assertTestDatabase(databaseUrl: string): void {
  const database = /\/([^/?]+)(?:\?.*)?$/.exec(databaseUrl)?.[1];
  if (!database || database === "hnca" || !database.toLowerCase().includes("test")) {
    throw new Error("website-orders-disabled.integration.spec.ts requires DATABASE_URL for an explicitly named test database.");
  }
}

if (!DATABASE_URL) throw new Error("website-orders-disabled.integration.spec.ts requires DATABASE_URL for an explicitly named test database.");
assertTestDatabase(DATABASE_URL);

jest.mock("better-auth", () => ({
  betterAuth: jest.fn(() => ({
    api: {},
    handler: jest.fn(),
    $context: Promise.resolve({ authCookies: { sessionToken: { name: "website-orders-disabled-test-session-token" } } }),
  })),
}));

jest.mock("@hnca/assistant", () => ({
  ...jest.requireActual("@hnca/assistant"),
  buildSystemPrompt: jest.fn().mockReturnValue("SYSTEM PROMPT (mocked for Jest)"),
  buildAssistantErrorCopy: jest.fn().mockReturnValue("mock: assistant error"),
  WEB_TOOL_DESCRIPTIONS: {},
  WEB_TOOL_NAMES: {},
}));

const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

describe.each([
  ["unset", undefined],
  ["blank", ""],
  ["whitespace", "   "],
])("POST /v1/integrations/website/orders with WEBSITE_WEBHOOK_SECRET %s", (label, secretValue) => {
  let app: INestApplication;
  let baseUrl: string;
  let prisma: PrismaClient;
  let savedEnv: Map<string, string | undefined>;

  beforeAll(async () => {
    const env = loadChaosDb01Env();
    savedEnv = new Map([...Object.keys(env), "WEBSITE_WEBHOOK_SECRET"].map((key) => [key, process.env[key]]));
    Object.assign(process.env, { ...env, DATABASE_URL });
    if (secretValue === undefined) delete process.env.WEBSITE_WEBHOOK_SECRET;
    else process.env.WEBSITE_WEBHOOK_SECRET = secretValue;

    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    const { AppModule, HNCA_APP_OPTIONS } = await import("../../app.module.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication(HNCA_APP_OPTIONS);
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

  it("⇒ 503 for a request signed with the empty key, and nothing is written", async () => {
    const maDonHang = `WO-OFF-${label}-${suffix}`;
    const raw = JSON.stringify({ ma_don_hang: maDonHang, trang_thai: "da_thanh_toan" });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const response = await fetch(`${baseUrl}/v1/integrations/website/orders`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-hnca-timestamp": timestamp,
        "x-hnca-signature": signWebsiteOrder(secretValue ?? "", timestamp, Buffer.from(raw)),
      },
      body: raw,
    });

    expect(response.status).toBe(503);
    expect(((await response.json()) as { error?: { code?: string } }).error?.code).toBe("SERVICE_UNAVAILABLE");
    await expect(prisma.websiteOrderInbox.count({ where: { maDonHang } })).resolves.toBe(0);
  });
});
