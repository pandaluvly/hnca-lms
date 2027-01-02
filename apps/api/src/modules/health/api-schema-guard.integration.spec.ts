import "reflect-metadata";
import { randomBytes } from "node:crypto";
import { request } from "node:http";
import { Logger, type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { Client } from "pg";
import { loadChaosDb01Env } from "../../common/config/chaos-db-01-env";

jest.mock("better-auth", () => ({
  betterAuth: jest.fn(() => ({
    api: {},
    handler: jest.fn(),
    $context: Promise.resolve({ authCookies: { sessionToken: { name: "schema-guard-test-session-token" } } }),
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
  throw new Error("api-schema-guard.integration.spec.ts requires DATABASE_URL for hnca_test.");
}

/** DB riêng của file này: có bảng trước migration 047/048/051 nhưng thiếu cả ba cột mới. */
const scratchDb = `hnca_test_schema_guard_${randomBytes(4).toString("hex")}`;
const scratchUrl = (() => {
  const url = new URL(databaseUrl);
  url.pathname = `/${scratchDb}`;
  return url.toString();
})();

function getReady(baseUrl: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(new URL("/health/ready", baseUrl), (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => (body += chunk));
      response.once("end", () => resolve({ status: response.statusCode ?? 0, body }));
    });
    req.once("error", reject);
    req.end();
  });
}

describe("ApiSchemaGuard qua AppModule thật, DB thiếu cột he_thong.assistant_usage.muc_dich", () => {
  let app: INestApplication;
  let baseUrl: string;
  let savedEnv = new Map<string, string | undefined>();
  let bootErrors: string[] = [];

  beforeAll(async () => {
    const admin = new Client({ connectionString: databaseUrl });
    await admin.connect();
    try {
      await admin.query(`CREATE DATABASE ${scratchDb}`);
    } finally {
      await admin.end();
    }
    const scratch = new Client({ connectionString: scratchUrl });
    await scratch.connect();
    try {
      // Hình dạng bảng trước 047 (đủ để chốt kiểm; chốt chỉ đọc information_schema).
      await scratch.query("CREATE SCHEMA he_thong");
      await scratch.query("CREATE TABLE he_thong.assistant_usage (id BIGSERIAL PRIMARY KEY, user_id TEXT NOT NULL)");
      await scratch.query("CREATE SCHEMA lop_hoc");
      await scratch.query("CREATE TABLE lop_hoc.cohorts (id BIGSERIAL PRIMARY KEY)");
    } finally {
      await scratch.end();
    }

    const env = loadChaosDb01Env();
    savedEnv = new Map([...Object.keys(env), "DATABASE_URL"].map((key) => [key, process.env[key]]));
    Object.assign(process.env, { ...env, DATABASE_URL: scratchUrl });

    const errorSpy = jest.spyOn(Logger.prototype, "error");
    try {
      const { AppModule } = await import("../../app.module.js");
      const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
      app = moduleRef.createNestApplication();
      app.setGlobalPrefix("v1", { exclude: ["health", "health/{*path}"] });
      await app.init();
      await app.listen(0);
      bootErrors = errorSpy.mock.calls.map((call) => String(call[0]));
    } finally {
      errorSpy.mockRestore();
    }
    const address = app.getHttpServer().address();
    const port = typeof address === "object" && address ? address.port : address;
    baseUrl = `http://127.0.0.1:${port}`;
  }, 60_000);

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      for (const [key, value] of savedEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      const admin = new Client({ connectionString: databaseUrl });
      await admin.connect();
      try {
        await admin.query(`DROP DATABASE IF EXISTS ${scratchDb} WITH (FORCE)`);
      } finally {
        await admin.end();
      }
    }
  });

  it("khởi động: log lỗi nêu đúng cột migration thiếu, api vẫn lên", () => {
    expect(bootErrors).toContain(
      "Schema guard: thiếu cột he_thong.assistant_usage.muc_dich — migration 047 chưa áp. Đường API phụ thuộc cột này sẽ lỗi 500 tới khi áp.",
    );
    expect(bootErrors).toContain(
      "Schema guard: thiếu cột lop_hoc.cohorts.zalo_group_invite_url — migration 048 chưa áp. Đường API phụ thuộc cột này sẽ lỗi 500 tới khi áp.",
    );
    expect(bootErrors).toContain(
      "Schema guard: thiếu cột lop_hoc.cohorts.cho_phep_hoi_be_thong — migration 051 chưa áp. Đường API phụ thuộc cột này sẽ lỗi 500 tới khi áp.",
    );
  });

  it("thiếu cột ⇒ GET /health/ready 503 'schema missing'; áp cột xong ⇒ 200, không cần khởi động lại", async () => {
    const before = await getReady(baseUrl);
    expect(before.status).toBe(503);
    expect(before.body).toContain("schema missing");

    const scratch = new Client({ connectionString: scratchUrl });
    await scratch.connect();
    try {
      await scratch.query("ALTER TABLE he_thong.assistant_usage ADD COLUMN muc_dich TEXT NOT NULL DEFAULT 'hoi_dap'");
      await scratch.query("ALTER TABLE lop_hoc.cohorts ADD COLUMN zalo_group_invite_url TEXT");
      const midway = await getReady(baseUrl);
      expect(midway.status).toBe(503);
      await scratch.query("ALTER TABLE lop_hoc.cohorts ADD COLUMN cho_phep_hoi_be_thong BOOLEAN NOT NULL DEFAULT TRUE");
    } finally {
      await scratch.end();
    }

    const after = await getReady(baseUrl);
    expect(after.status).toBe(200);
    expect(JSON.parse(after.body)).toEqual({ status: "ok", db: true });
  });
});
