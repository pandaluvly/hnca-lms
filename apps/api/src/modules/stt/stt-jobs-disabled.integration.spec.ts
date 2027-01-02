import "reflect-metadata";
import { randomUUID } from "node:crypto";
import type { INestApplication, LoggerService } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { Client } from "pg";
import { loadChaosDb01Env } from "../../common/config/chaos-db-01-env";
import { R2Client } from "../storage/r2.client";

/**
 * `STT_SERVICE_TOKEN` unset, blank or whitespace ⇒ the four `/v1/stt/jobs/*` routes answer 503 and write nothing, even for
 * a request that carries a plausible Bearer token. Separate file from `stt-jobs.integration.spec.ts` because the token is
 * read from the environment the app boots with.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const API_DATABASE_URL = process.env.TEST_HNCA_API_USER_URL;

function assertTestDatabase(url: string | undefined, name: string): asserts url is string {
  const database = url ? /\/([^/?]+)(?:\?.*)?$/.exec(url)?.[1] : undefined;
  if (!database || database === "hnca" || !database.toLowerCase().includes("test")) {
    throw new Error(`stt-jobs-disabled.integration.spec.ts requires ${name} for an explicitly named test database.`);
  }
}
assertTestDatabase(DATABASE_URL, "DATABASE_URL");
assertTestDatabase(API_DATABASE_URL, "TEST_HNCA_API_USER_URL");

jest.setTimeout(60_000);

/** Khoá advisory chung của các suite stt; cùng giá trị ở cả ba file. */
const STT_QUEUE_LOCK_KEY = 650_065;

jest.mock("better-auth", () => ({
  betterAuth: jest.fn(() => ({
    api: {},
    handler: jest.fn(),
    $context: Promise.resolve({ authCookies: { sessionToken: { name: "stt-disabled-test-session-token" } } }),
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
const capturedLogs: string[] = [];
const captureArgs = (message: unknown): void => {
  capturedLogs.push(typeof message === "string" ? message : JSON.stringify(message));
};
const capturingLogger: LoggerService = {
  log: captureArgs, error: captureArgs, warn: captureArgs, debug: captureArgs, verbose: captureArgs, fatal: captureArgs,
};

describe.each([
  ["unset", undefined],
  ["blank", ""],
  ["whitespace", "   "],
])("/v1/stt/jobs/* with STT_SERVICE_TOKEN %s", (_label, tokenValue) => {
  let app: INestApplication;
  let baseUrl: string;
  let db: Client;
  let savedEnv: Map<string, string | undefined>;
  const created = { course: "", version: "", lesson: "", cohort: "", session: "" };
  const meetingUuid = `stt-disabled-${suffix}-${String(tokenValue === undefined ? "u" : tokenValue.length)}`;

  const jobCount = async () =>
    Number((await db.query("SELECT count(*) AS n FROM lop_hoc.zoom_transcript_jobs WHERE cohort_session_id = $1", [created.session])).rows[0].n);

  beforeAll(async () => {
    const env = loadChaosDb01Env();
    savedEnv = new Map([...Object.keys(env), "STT_SERVICE_TOKEN"].map((key) => [key, process.env[key]]));
    Object.assign(process.env, { ...env, DATABASE_URL: API_DATABASE_URL });
    if (tokenValue === undefined) delete process.env.STT_SERVICE_TOKEN;
    else process.env.STT_SERVICE_TOKEN = tokenValue;

    db = new Client({ connectionString: DATABASE_URL });
    await db.connect();
    // Hàng đợi chuyển chữ là toàn cục: `claim` tạo và giành việc cho mọi phần đã chép, kể cả fixture của suite khác.
    // Khoá giữ tới khi đóng kết nối ⇒ ba suite stt không chạy chồng nhau dù jest chia worker; chờ khoá có thể lâu nên hook này có trần rộng.
    await db.query("SELECT pg_advisory_lock($1)", [STT_QUEUE_LOCK_KEY]);
    const one = async (sql: string, values: unknown[]): Promise<string> => (await db.query(sql, values)).rows[0].id as string;
    created.course = await one("INSERT INTO lop_hoc.courses (slug, title) VALUES ($1, 'Khoá stt tắt') RETURNING id", [`stt-off-${suffix}-${meetingUuid.length}`]);
    created.version = await one("INSERT INTO lop_hoc.curriculum_versions (course_id, version_code, title) VALUES ($1, $2, 'v1') RETURNING id", [created.course, `off-${suffix}-${meetingUuid.length}`]);
    created.lesson = await one("INSERT INTO lop_hoc.lessons (curriculum_version_id, order_index, title) VALUES ($1, 1, 'Bài 1') RETURNING id", [created.version]);
    created.cohort = await one("INSERT INTO lop_hoc.cohorts (course_id, curriculum_version_id, code, title, start_date) VALUES ($1, $2, $3, 'Lớp tắt', current_date) RETURNING id", [created.course, created.version, `OFF-${suffix}-${meetingUuid.length}`]);
    created.session = await one("INSERT INTO lop_hoc.cohort_sessions (cohort_id, lesson_id, session_date, calendar_event_uid) VALUES ($1, $2, now() - interval '1 day', $3) RETURNING id", [created.cohort, created.lesson, `off-${suffix}-${meetingUuid.length}`]);
    await db.query(
      "INSERT INTO lop_hoc.zoom_recording_files (cohort_session_id, meeting_uuid, zoom_file_id, file_type, status, r2_key, copied_at) VALUES ($1, $2, 'f1', 'M4A', 'copied', 'zoom-recordings/a/b/c/f1.m4a', now())",
      [created.session, meetingUuid],
    );

    const { AppModule, HNCA_APP_OPTIONS } = await import("../../app.module.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(R2Client).useValue({}).compile();
    app = moduleRef.createNestApplication(HNCA_APP_OPTIONS);
    app.useLogger(capturingLogger);
    app.setGlobalPrefix("v1", { exclude: ["health", "health/{*path}"] });
    await app.init();
    await app.listen(0);
    const address = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : address}`;
  }, 900_000);

  afterAll(async () => {
    await app?.close();
    if (db) {
      await db.query("DELETE FROM lop_hoc.zoom_recording_files WHERE cohort_session_id = $1", [created.session]);
      await db.query("DELETE FROM lop_hoc.cohort_sessions WHERE id = $1", [created.session]);
      await db.query("DELETE FROM lop_hoc.cohorts WHERE id = $1", [created.cohort]);
      await db.query("DELETE FROM lop_hoc.lessons WHERE id = $1", [created.lesson]);
      await db.query("DELETE FROM lop_hoc.curriculum_versions WHERE id = $1", [created.version]);
      await db.query("DELETE FROM lop_hoc.courses WHERE id = $1", [created.course]);
      await db.end();
    }
    for (const [key, value] of savedEnv ?? []) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("all four routes ⇒ 503 SERVICE_UNAVAILABLE whatever the Authorization header says, and no job row is written", async () => {
    const lease = randomUUID();
    const calls: Array<[string, unknown]> = [
      ["/jobs/claim", {}],
      ["/jobs/1/heartbeat", { lease_token: lease }],
      ["/jobs/1/complete", { lease_token: lease, vtt: { openai: "zoom-recordings/a/b/c/transcript.openai.vtt" }, stats: {} }],
      ["/jobs/1/fail", { lease_token: lease, error_code: "x" }],
    ];
    for (const header of [undefined, "Bearer ", `Bearer ${"a".repeat(40)}`, `Bearer ${tokenValue ?? ""}`]) {
      for (const [path, body] of calls) {
        const response = await fetch(`${baseUrl}/v1/stt${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", ...(header === undefined ? {} : { authorization: header }) },
          body: JSON.stringify(body),
        });
        const json = (await response.json()) as { error?: { code?: string } };
        expect([path, response.status, json.error?.code]).toEqual([path, 503, "SERVICE_UNAVAILABLE"]);
      }
    }
    await expect(jobCount()).resolves.toBe(0);
    expect(capturedLogs).toContain("disabled");
  });
});
