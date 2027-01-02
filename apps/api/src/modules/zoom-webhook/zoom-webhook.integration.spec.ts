import "reflect-metadata";
import type { INestApplication, LoggerService } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import { createHash, createHmac } from "node:crypto";
import { loadChaosDb01Env } from "../../common/config/chaos-db-01-env";

/**
 * `POST /v1/zoom/webhook` end to end: the real `AppModule` with the same `HNCA_APP_OPTIONS` as
 * `main.ts`, a real TCP listener and a real PostgreSQL test database. The app writes as
 * `hnca_api_user` (production-equivalent grants); assertions and cleanup use the owner connection.
 * Signatures are computed here with `node:crypto` directly, not with the guard's helpers.
 */

const DATABASE_URL = process.env.DATABASE_URL;
const API_DATABASE_URL = process.env.TEST_HNCA_API_USER_URL;

function assertTestDatabase(databaseUrl: string | undefined, name: string): asserts databaseUrl is string {
  const database = databaseUrl ? /\/([^/?]+)(?:\?.*)?$/.exec(databaseUrl)?.[1] : undefined;
  if (!database || database === "hnca" || !database.toLowerCase().includes("test")) {
    throw new Error(`zoom-webhook.integration.spec.ts requires ${name} for an explicitly named test database.`);
  }
}
assertTestDatabase(DATABASE_URL, "DATABASE_URL");
assertTestDatabase(API_DATABASE_URL, "TEST_HNCA_API_USER_URL");

jest.setTimeout(30_000);

jest.mock("better-auth", () => ({
  betterAuth: jest.fn(() => ({
    api: {},
    handler: jest.fn(),
    $context: Promise.resolve({ authCookies: { sessionToken: { name: "zoom-webhook-test-session-token" } } }),
  })),
}));

jest.mock("@hnca/assistant", () => ({
  ...jest.requireActual("@hnca/assistant"),
  buildSystemPrompt: jest.fn().mockReturnValue("SYSTEM PROMPT (mocked for Jest)"),
  buildAssistantErrorCopy: jest.fn().mockReturnValue("mock: assistant error"),
  WEB_TOOL_DESCRIPTIONS: {},
  WEB_TOOL_NAMES: {},
}));

const SECRET = "zoom-webhook-test-secret-token-0123";
const ROUTE = "/v1/zoom/webhook";
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

/** Every line any Nest `Logger` or the console writes while the suite runs. */
const capturedLogs: string[] = [];
const captureArgs = (...args: unknown[]): void => {
  capturedLogs.push(args.map((a) => (typeof a === "string" ? a : a instanceof Error ? `${a.message}\n${a.stack}` : JSON.stringify(a))).join(" "));
};
const capturingLogger: LoggerService = {
  log: captureArgs,
  error: captureArgs,
  warn: captureArgs,
  debug: captureArgs,
  verbose: captureArgs,
  fatal: captureArgs,
};

function zoomSignature(secret: string, timestamp: string, body: string): string {
  return `v0=${createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex")}`;
}

describe("POST /v1/zoom/webhook through AppModule (real PostgreSQL)", () => {
  let app: INestApplication;
  let baseUrl: string;
  let owner: PrismaClient;
  let savedEnv: Map<string, string | undefined>;
  const consoleSpies: jest.SpyInstance[] = [];
  let seq = 0;

  /** A Zoom-shaped event whose meeting id is unique to this test run, so rows are countable. */
  function eventBody(event = "meeting.started"): { raw: string; meetingId: string } {
    const meetingId = `zw-${suffix}-${++seq}`;
    const raw = JSON.stringify({
      event,
      event_ts: 1_790_000_000_000 + seq,
      payload: { account_id: "ACCOUNT_MASKED", object: { id: meetingId, uuid: `uuid-${meetingId}`, start_time: "2026-10-13T01:00:00Z" } },
    });
    return { raw, meetingId };
  }

  async function send(
    raw: string,
    options: { timestamp?: string | null; signature?: string | null; secret?: string } = {},
  ): Promise<{ status: number; text: string }> {
    const timestamp = options.timestamp === undefined ? String(Math.floor(Date.now() / 1000)) : options.timestamp;
    const signature =
      options.signature === undefined ? zoomSignature(options.secret ?? SECRET, timestamp ?? "", raw) : options.signature;
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (timestamp !== null) headers["x-zm-request-timestamp"] = timestamp;
    if (signature !== null) headers["x-zm-signature"] = signature;
    const response = await fetch(`${baseUrl}${ROUTE}`, { method: "POST", headers, body: raw });
    return { status: response.status, text: await response.text() };
  }

  const rowsFor = (meetingId: string) =>
    owner
      .$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM lop_hoc.zoom_webhook_events WHERE payload->'payload'->'object'->>'id' = ${meetingId}`
      .then((rows) => Number(rows[0]?.n ?? 0n));
  const nowSeconds = (): number => Math.floor(Date.now() / 1000);

  beforeAll(async () => {
    const env = loadChaosDb01Env();
    savedEnv = new Map([...Object.keys(env), "ZOOM_WEBHOOK_SECRET_TOKEN"].map((key) => [key, process.env[key]]));
    Object.assign(process.env, { ...env, DATABASE_URL: API_DATABASE_URL, ZOOM_WEBHOOK_SECRET_TOKEN: SECRET });

    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      consoleSpies.push(jest.spyOn(console, method).mockImplementation(captureArgs));
    }

    owner = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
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
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    for (const spy of consoleSpies) spy.mockRestore();
    await owner
      .$executeRaw`DELETE FROM lop_hoc.zoom_webhook_events WHERE payload->'payload'->'object'->>'id' LIKE ${`zw-${suffix}-%`}`.catch(
        () => undefined,
      );
    await owner.$disconnect();
    for (const [key, value] of savedEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("signature: wrong secret, wrong version prefix, tampered body, missing or short header ⇒ 401 and no row", async () => {
    const { raw, meetingId } = eventBody();
    const ts = String(nowSeconds());
    const good = zoomSignature(SECRET, ts, raw);

    const results = [
      await send(raw, { secret: `${SECRET}-other` }),
      await send(raw, { signature: good.replace("v0=", "v1=") }),
      await send(raw, { signature: good.slice(0, -2) }),
      await send(raw, { signature: `${good}00` }),
      await send(raw, { signature: "" }),
      await send(raw, { signature: null }),
      await send(raw, { timestamp: ts, signature: zoomSignature(SECRET, ts, raw.replace(meetingId, `${meetingId}x`)) }),
    ];

    expect(results.map((r) => r.status)).toEqual([401, 401, 401, 401, 401, 401, 401]);
    expect(JSON.parse(results[0]?.text ?? "{}").error.code).toBe("INVALID_SIGNATURE");
    await expect(rowsFor(meetingId)).resolves.toBe(0);
  });

  it("timestamp: 301 s in the past or future ⇒ 401, missing or malformed ⇒ 401, none writes a row", async () => {
    const { raw, meetingId } = eventBody();
    const stale = await send(raw, { timestamp: String(nowSeconds() - 301) });
    const future = await send(raw, { timestamp: String(nowSeconds() + 301) });
    const missing = await send(raw, { timestamp: null, signature: zoomSignature(SECRET, "", raw) });
    const malformed = await send(raw, { timestamp: "12abc" });

    expect([stale.status, future.status, missing.status, malformed.status]).toEqual([401, 401, 401, 401]);
    await expect(rowsFor(meetingId)).resolves.toBe(0);
  });

  it("timestamp: 299 s off in either direction with a valid signature ⇒ 200 and the row is stored", async () => {
    const past = eventBody();
    const future = eventBody();

    const pastResponse = await send(past.raw, { timestamp: String(nowSeconds() - 299) });
    const futureResponse = await send(future.raw, { timestamp: String(nowSeconds() + 299) });

    expect([pastResponse.status, futureResponse.status]).toEqual([200, 200]);
    expect(JSON.parse(pastResponse.text)).toEqual({});
    await expect(rowsFor(past.meetingId)).resolves.toBe(1);
    await expect(rowsFor(future.meetingId)).resolves.toBe(1);
  });

  it("timestamp edge with a frozen clock (fractional second included): ±300 s ⇒ 200 and stored, ±301 s ⇒ 401 and no row", async () => {
    const frozenSeconds = 1_790_000_000;
    const offsets = [-301, -300, 300, 301];
    const events = new Map(offsets.map((offset) => [offset, eventBody()]));
    const clock = jest.spyOn(Date, "now").mockReturnValue(frozenSeconds * 1000 + 999);
    const statuses: Record<string, number> = {};
    try {
      for (const offset of offsets) {
        statuses[String(offset)] = (await send(events.get(offset)!.raw, { timestamp: String(frozenSeconds + offset) })).status;
      }
    } finally {
      clock.mockRestore();
    }

    expect(statuses).toEqual({ "-301": 401, "-300": 200, "300": 200, "301": 401 });
    for (const offset of offsets) {
      await expect(rowsFor(events.get(offset)!.meetingId)).resolves.toBe(Math.abs(offset) === 300 ? 1 : 0);
    }
  });

  it("the same body sent twice ⇒ both 200, exactly one row (acceptance 1)", async () => {
    const { raw, meetingId } = eventBody();

    const first = await send(raw);
    const second = await send(raw);

    expect([first.status, second.status]).toEqual([200, 200]);
    await expect(rowsFor(meetingId)).resolves.toBe(1);
    const [row] = await owner.$queryRaw<Array<{ dedupe_key: string; event_type: string; event_ts: Date; processed_at: Date | null }>>`
      SELECT dedupe_key, event_type, event_ts, processed_at FROM lop_hoc.zoom_webhook_events
       WHERE payload->'payload'->'object'->>'id' = ${meetingId}`;
    const bodyHash = createHash("sha256").update(raw).digest("hex");
    expect(row?.dedupe_key).toBe(`meeting.started:${JSON.parse(raw).event_ts}:${bodyHash}`);
    expect(row?.event_type).toBe("meeting.started");
    expect(row?.event_ts.getTime()).toBe(JSON.parse(raw).event_ts);
    expect(row?.processed_at).toBeNull();
  });

  it("two different events with the same event type and timestamp stay two rows", async () => {
    const a = eventBody();
    const b = eventBody();
    const sameTs = (raw: string): string => JSON.stringify({ ...JSON.parse(raw), event_ts: 1_790_000_000_000 });

    await send(sameTs(a.raw));
    await send(sameTs(b.raw));

    await expect(rowsFor(a.meetingId)).resolves.toBe(1);
    await expect(rowsFor(b.meetingId)).resolves.toBe(1);
  });

  it("endpoint.url_validation ⇒ plainToken with its HMAC-SHA256 hex, nothing is written", async () => {
    const before = await owner.zoomWebhookEvent.count();
    const plainToken = `plain-${suffix}`;
    const raw = JSON.stringify({ event: "endpoint.url_validation", event_ts: 1_790_000_000_000, payload: { plainToken } });

    const response = await send(raw);

    expect(response.status).toBe(200);
    expect(JSON.parse(response.text)).toEqual({
      plainToken,
      encryptedToken: createHmac("sha256", SECRET).update(plainToken).digest("hex"),
    });
    await expect(owner.zoomWebhookEvent.count()).resolves.toBe(before);
  });

  it("endpoint.url_validation with a bad signature ⇒ 401 and no token is returned", async () => {
    const raw = JSON.stringify({ event: "endpoint.url_validation", payload: { plainToken: "abc" } });

    const response = await send(raw, { secret: "another-secret-token-value" });

    expect(response.status).toBe(401);
    expect(response.text).not.toContain("encryptedToken");
  });

  it("a signed body that is not a Zoom envelope ⇒ 422 and no row", async () => {
    const before = await owner.zoomWebhookEvent.count();

    const notObject = await send(JSON.stringify([1, 2, 3]));
    const noEvent = await send(JSON.stringify({ payload: {} }));
    const validationWithoutToken = await send(JSON.stringify({ event: "endpoint.url_validation", payload: {} }));

    expect([notObject.status, noEvent.status, validationWithoutToken.status]).toEqual([422, 422, 422]);
    await expect(owner.zoomWebhookEvent.count()).resolves.toBe(before);
  });

  it("logs carry the outcome enums only: no body, header, signature, meeting id or token", async () => {
    capturedLogs.length = 0;
    const { raw, meetingId } = eventBody();
    const ts = String(nowSeconds());
    const signature = zoomSignature(SECRET, ts, raw);

    await send(raw, { timestamp: ts, signature });
    await send(raw, { timestamp: ts, signature });
    await send(raw, { timestamp: String(nowSeconds() - 400) });
    await send(raw, { signature: "v0=bad" });

    const joined = capturedLogs.join("\n");
    for (const forbidden of [meetingId, signature, SECRET, "ACCOUNT_MASKED", "x-zm-"]) {
      expect(joined).not.toContain(forbidden);
    }
    expect(joined).toContain("stored");
    expect(joined).toContain("duplicate");
    expect(joined).toContain("rejected_timestamp");
    expect(joined).toContain("rejected_signature");
  });
});
