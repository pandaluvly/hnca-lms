import "reflect-metadata";
import type { INestApplication, LoggerService } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import { loadChaosDb01Env } from "../../common/config/chaos-db-01-env";
import { signWebsiteOrder } from "./website-order-signature.guard";

/**
 * `POST /v1/integrations/website/orders/:ma_don_hang/withdraw` end to end: the real `AppModule` with
 * the options of `main.ts`, a real TCP listener and a real PostgreSQL test database. Orders are created
 * through the real intake route, so the withdrawal sees exactly the rows a partner order leaves.
 */

const DATABASE_URL = process.env.DATABASE_URL;

function assertTestDatabase(databaseUrl: string): void {
  const database = /\/([^/?]+)(?:\?.*)?$/.exec(databaseUrl)?.[1];
  if (!database || database === "hnca" || !database.toLowerCase().includes("test")) {
    throw new Error("website-order-withdraw.integration.spec.ts requires DATABASE_URL for an explicitly named test database.");
  }
}

if (!DATABASE_URL) throw new Error("website-order-withdraw.integration.spec.ts requires DATABASE_URL for an explicitly named test database.");
assertTestDatabase(DATABASE_URL);

jest.mock("better-auth", () => ({
  betterAuth: jest.fn(() => ({
    api: {},
    handler: jest.fn(),
    $context: Promise.resolve({ authCookies: { sessionToken: { name: "website-withdraw-test-session-token" } } }),
  })),
}));

jest.mock("@hnca/assistant", () => ({
  ...jest.requireActual("@hnca/assistant"),
  buildSystemPrompt: jest.fn().mockReturnValue("SYSTEM PROMPT (mocked for Jest)"),
  buildAssistantErrorCopy: jest.fn().mockReturnValue("mock: assistant error"),
  WEB_TOOL_DESCRIPTIONS: {},
  WEB_TOOL_NAMES: {},
}));

const SECRET = "website-withdraw-integration-secret-0123456789";
const INTAKE_ROUTE = "/v1/integrations/website/orders";
const withdrawRoute = (maDonHang: string): string => `${INTAKE_ROUTE}/${encodeURIComponent(maDonHang)}/withdraw`;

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

const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
let seq = 0;
const nextId = (label: string): string => `${label}-${suffix}-${++seq}`;
const usedPhoneTails = new Set<string>();
function randomPhone(): string {
  for (;;) {
    const tail = String(Math.floor(Math.random() * 1e8)).padStart(8, "0");
    if (!usedPhoneTails.has(tail)) {
      usedPhoneTails.add(tail);
      return `09${tail}`;
    }
  }
}

const sensitiveValues = new Set<string>();
function remember<T extends string>(value: T): T {
  sensitiveValues.add(value);
  return value;
}

interface ResponseJson {
  success?: boolean;
  data?: { ma_don_hang?: string; trang_thai?: string };
  error?: { code?: string; details?: unknown };
}

interface Sent {
  status: number;
  json: ResponseJson | null;
}

describe("POST /v1/integrations/website/orders/:ma_don_hang/withdraw through AppModule (real PostgreSQL)", () => {
  let app: INestApplication;
  let baseUrl: string;
  let prisma: PrismaClient;
  let savedEnv: Map<string, string | undefined>;
  const consoleSpies: jest.SpyInstance[] = [];

  let courseId: bigint;
  let versionId: bigint;
  let lessonId: bigint;
  let sessionId: bigint;
  let cohortId: bigint;
  let cohortCode: string;
  const buyerEmails: string[] = [];

  function orderPayload(free: boolean, overrides: Record<string, unknown> = {}): Record<string, unknown> {
    const email = remember(`ww.buyer.${suffix}.${++seq}@gmail.com`);
    buyerEmails.push(email);
    return {
      ma_don_hang: nextId("WW"),
      trang_thai: "da_thanh_toan",
      ma_lop: cohortCode,
      gia_niem_yet: 9_999_999,
      giam_gia: free ? 9_999_999 : 0,
      ma_giam_gia: free ? "FREE100" : null,
      so_tien_da_thanh_toan: free ? 0 : 9_999_999,
      phuong_thuc_thanh_toan: free ? "ma_giam_gia" : "chuyen_khoan",
      thoi_diem_thanh_toan: "2026-11-30T14:30:00+07:00",
      ho_ten: remember(`Nguyễn Thị Rút ${suffix} ${seq}`),
      email,
      sdt: remember(randomPhone()),
      dong_y_xu_ly_du_lieu: true,
      ...overrides,
    };
  }

  async function post(path: string, rawBody: string, options: { timestamp?: string; signature?: string } = {}): Promise<Sent> {
    const timestamp = options.timestamp ?? String(Math.floor(Date.now() / 1000));
    const signature = options.signature ?? signWebsiteOrder(SECRET, timestamp, Buffer.from(rawBody, "utf8"));
    const response = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-hnca-timestamp": timestamp, "x-hnca-signature": signature },
      body: rawBody,
    });
    const text = await response.text();
    let json: ResponseJson | null = null;
    try {
      json = JSON.parse(text) as ResponseJson;
    } catch {
      json = null;
    }
    return { status: response.status, json };
  }

  /** Sends an order through the intake route and returns its `ma_don_hang` and enrollment id. */
  async function placeOrder(free: boolean, overrides: Record<string, unknown> = {}): Promise<{ maDonHang: string; enrollmentId: bigint | null }> {
    const body = orderPayload(free, overrides);
    const res = await post(INTAKE_ROUTE, JSON.stringify(body));
    expect([201, 202]).toContain(res.status);
    const maDonHang = body.ma_don_hang as string;
    const order = await prisma.order.findUnique({ where: { orderCode: `WEB-${maDonHang}` }, select: { id: true } });
    const enrollment = order ? await prisma.enrollment.findFirst({ where: { orderId: order.id }, select: { id: true } }) : null;
    return { maDonHang, enrollmentId: enrollment?.id ?? null };
  }

  const withdraw = (maDonHang: string, lyDo: string = "test_order", options: { bodyMa?: string; timestamp?: string; signature?: string } = {}) =>
    post(withdrawRoute(maDonHang), JSON.stringify({ ma_don_hang: options.bodyMa ?? maDonHang, ly_do: lyDo }), options);

  const enrollmentStatus = (id: bigint) => prisma.enrollment.findUniqueOrThrow({ where: { id }, select: { status: true } }).then((e) => e.status);
  const auditRows = (enrollmentId: bigint) =>
    prisma.auditLog.findMany({
      where: { action: "website.enrollment.withdraw", resourceType: "enrollment", resourceId: enrollmentId },
      select: { actorId: true, kenh: true, reason: true, beforeState: true, afterState: true, ipAddress: true },
    });
  const withdrawnEvents = (enrollmentId: bigint) =>
    prisma.outboxEvent.count({ where: { eventType: "enrollment.withdrawn", aggregateId: enrollmentId } });
  const consumedSeats = () =>
    prisma.enrollment.count({ where: { cohortId, status: { in: ["active", "suspended", "pending"] } } });

  beforeAll(async () => {
    const env = loadChaosDb01Env();
    savedEnv = new Map([...Object.keys(env), "WEBSITE_WEBHOOK_SECRET"].map((key) => [key, process.env[key]]));
    Object.assign(process.env, { ...env, DATABASE_URL, WEBSITE_WEBHOOK_SECRET: SECRET });
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      consoleSpies.push(jest.spyOn(console, method).mockImplementation(captureArgs));
    }

    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    courseId = (await prisma.course.create({ data: { slug: `ww-course-${suffix}`, title: "WW course" } })).id;
    versionId = (await prisma.curriculumVersion.create({ data: { courseId, versionCode: `ww-${suffix}`, title: "WW version" } })).id;
    lessonId = (await prisma.lesson.create({ data: { curriculumVersionId: versionId, orderIndex: 1, title: "WW lesson" } })).id;
    cohortCode = nextId("WW-OPEN");
    cohortId = (
      await prisma.cohort.create({
        data: { courseId, curriculumVersionId: versionId, code: cohortCode, title: "WW cohort", startDate: new Date(), status: "enrollment_open", capacity: 100 },
      })
    ).id;
    sessionId = (
      await prisma.cohortSession.create({
        data: { cohortId, lessonId, sessionDate: new Date(), calendarEventUid: `ww-${suffix}@hnca.test` },
      })
    ).id;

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

    const enrollmentIds = (await prisma.enrollment.findMany({ where: { cohortId }, select: { id: true } })).map((e) => e.id);
    const buyers = await prisma.nguoiDung.findMany({ where: { email: { in: buyerEmails, mode: "insensitive" } }, select: { id: true } });
    const userIds = buyers.map((b) => b.id);
    await prisma.outboxEvent.deleteMany({ where: { aggregateId: { in: enrollmentIds } } }).catch(() => undefined);
    await prisma.attendanceRecord.deleteMany({ where: { cohortSessionId: sessionId } }).catch(() => undefined);
    await prisma.lessonProgress.deleteMany({ where: { lessonId } }).catch(() => undefined);
    await prisma.websiteOrderInbox.deleteMany({ where: { maDonHang: { contains: suffix } } }).catch(() => undefined);
    await prisma.enrollment.deleteMany({ where: { cohortId } }).catch(() => undefined);
    await prisma.order.deleteMany({ where: { cohortId } }).catch(() => undefined);
    await prisma.userRole.deleteMany({ where: { userId: { in: userIds } } }).catch(() => undefined);
    await prisma.nguoiDung.deleteMany({ where: { id: { in: userIds } } }).catch(() => undefined);
    await prisma.cohortSession.deleteMany({ where: { id: sessionId } }).catch(() => undefined);
    await prisma.cohort.deleteMany({ where: { id: cohortId } }).catch(() => undefined);
    await prisma.lesson.deleteMany({ where: { id: lessonId } }).catch(() => undefined);
    await prisma.curriculumVersion.deleteMany({ where: { id: versionId } }).catch(() => undefined);
    await prisma.course.deleteMany({ where: { id: courseId } }).catch(() => undefined);
    await prisma.$disconnect();
    for (const [key, value] of savedEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("a free order is withdrawn: 200, enrollment withdrawn, seat freed, one audit row, no withdrawal event", async () => {
    const { maDonHang, enrollmentId } = await placeOrder(true);
    expect(enrollmentId).not.toBeNull();
    // An `absent` row is what closing a session writes for everyone: it is not activity.
    await prisma.attendanceRecord.create({ data: { enrollmentId: enrollmentId!, cohortSessionId: sessionId, status: "absent", source: "zoom_webhook" } });
    const seatsBefore = await consumedSeats();

    const res = await withdraw(maDonHang, "test_order");

    expect(res.status).toBe(200);
    expect(res.json).toEqual({ success: true, data: { ma_don_hang: maDonHang, trang_thai: "withdrawn" } });
    await expect(enrollmentStatus(enrollmentId!)).resolves.toBe("withdrawn");
    await expect(consumedSeats()).resolves.toBe(seatsBefore - 1);
    const audits = await auditRows(enrollmentId!);
    expect(audits).toEqual([
      {
        actorId: null,
        kenh: "website",
        reason: "test_order",
        beforeState: { status: "active" },
        afterState: { status: "withdrawn" },
        ipAddress: null,
      },
    ]);
    await expect(withdrawnEvents(enrollmentId!)).resolves.toBe(0);
    await expect(prisma.websiteOrderInbox.count({ where: { maDonHang } })).resolves.toBe(1);
    await expect(prisma.order.count({ where: { orderCode: `WEB-${maDonHang}` } })).resolves.toBe(1);
  });

  it("withdrawing again answers the same 200 and writes nothing more; two concurrent calls write one audit row", async () => {
    const { maDonHang, enrollmentId } = await placeOrder(true);

    const [first, second] = await Promise.all([withdraw(maDonHang, "duplicate"), withdraw(maDonHang, "duplicate")]);
    const third = await withdraw(maDonHang, "duplicate");

    for (const res of [first, second, third]) {
      expect(res.status).toBe(200);
      expect(res.json).toEqual({ success: true, data: { ma_don_hang: maDonHang, trang_thai: "withdrawn" } });
    }
    await expect(enrollmentStatus(enrollmentId!)).resolves.toBe("withdrawn");
    await expect(auditRows(enrollmentId!)).resolves.toHaveLength(1);
  });

  it("a paid order ⇒ 409 WEBSITE_ORDER_PAID and the enrollment stays active", async () => {
    const { maDonHang, enrollmentId } = await placeOrder(false);

    const res = await withdraw(maDonHang);

    expect(res.status).toBe(409);
    expect(res.json?.error?.code).toBe("WEBSITE_ORDER_PAID");
    await expect(enrollmentStatus(enrollmentId!)).resolves.toBe("active");
    await expect(auditRows(enrollmentId!)).resolves.toHaveLength(0);
  });

  it.each([
    ["lesson progress", "lesson"],
    ["a present attendance row", "present"],
  ])("a free order whose student has %s ⇒ 409 WEBSITE_ORDER_IN_USE, nothing changes", async (_label, kind) => {
    const { maDonHang, enrollmentId } = await placeOrder(true);
    if (kind === "lesson") {
      await prisma.lessonProgress.create({ data: { enrollmentId: enrollmentId!, lessonId, status: "in_progress" } });
    } else {
      await prisma.attendanceRecord.create({ data: { enrollmentId: enrollmentId!, cohortSessionId: sessionId, status: "present", source: "zoom_webhook" } });
    }

    const res = await withdraw(maDonHang);

    expect(res.status).toBe(409);
    expect(res.json?.error?.code).toBe("WEBSITE_ORDER_IN_USE");
    await expect(enrollmentStatus(enrollmentId!)).resolves.toBe("active");
    await expect(auditRows(enrollmentId!)).resolves.toHaveLength(0);
  });

  it("an order hnca never received ⇒ 404 WEBSITE_ORDER_NOT_FOUND", async () => {
    const res = await withdraw(nextId("WW-NONE"));
    expect(res.status).toBe(404);
    expect(res.json?.error?.code).toBe("WEBSITE_ORDER_NOT_FOUND");
  });

  it("a free order parked as needs_review ⇒ 409 WEBSITE_ORDER_NOT_WITHDRAWABLE and the inbox row is untouched", async () => {
    const { maDonHang, enrollmentId } = await placeOrder(true, { ma_lop: nextId("WW-NO-COHORT") });
    expect(enrollmentId).toBeNull();

    const res = await withdraw(maDonHang);

    expect(res.status).toBe(409);
    expect(res.json?.error).toMatchObject({ code: "WEBSITE_ORDER_NOT_WITHDRAWABLE", details: { ly_do: "order_not_processed" } });
    await expect(prisma.websiteOrderInbox.findUniqueOrThrow({ where: { maDonHang }, select: { trangThai: true } })).resolves.toEqual({
      trangThai: "needs_review",
    });
  });

  it("an enrollment staff already moved to another status ⇒ 409 WEBSITE_ORDER_NOT_WITHDRAWABLE", async () => {
    const { maDonHang, enrollmentId } = await placeOrder(true);
    await prisma.enrollment.update({ where: { id: enrollmentId! }, data: { status: "completed" } });

    const res = await withdraw(maDonHang);

    expect(res.status).toBe(409);
    expect(res.json?.error).toMatchObject({ code: "WEBSITE_ORDER_NOT_WITHDRAWABLE", details: { ly_do: "enrollment_status" } });
    await expect(enrollmentStatus(enrollmentId!)).resolves.toBe("completed");
  });

  it("a wrong signature, another secret or a stale timestamp ⇒ 401 and nothing changes", async () => {
    const { maDonHang, enrollmentId } = await placeOrder(true);
    const raw = JSON.stringify({ ma_don_hang: maDonHang, ly_do: "test_order" });
    const now = Math.floor(Date.now() / 1000);

    const results = [
      await post(withdrawRoute(maDonHang), raw, { signature: "0".repeat(64) }),
      await post(withdrawRoute(maDonHang), raw, { timestamp: String(now), signature: signWebsiteOrder(`${SECRET}-other`, String(now), Buffer.from(raw)) }),
      await post(withdrawRoute(maDonHang), raw, { timestamp: String(now - 3600) }),
    ];

    expect(results.map((r) => r.status)).toEqual([401, 401, 401]);
    expect(results[0].json?.error?.code).toBe("INVALID_SIGNATURE");
    await expect(enrollmentStatus(enrollmentId!)).resolves.toBe("active");
  });

  it("body ma_don_hang different from the path, or an unknown ly_do ⇒ 422 and nothing changes", async () => {
    const { maDonHang, enrollmentId } = await placeOrder(true);
    const other = await placeOrder(true);

    const mismatch = await withdraw(maDonHang, "test_order", { bodyMa: other.maDonHang });
    const badReason = await withdraw(maDonHang, "khach_doi_y");

    expect(mismatch.status).toBe(422);
    expect(mismatch.json?.error?.details).toEqual({ fields: [{ field: "ma_don_hang", code: "path_mismatch" }] });
    expect(badReason.status).toBe(422);
    await expect(enrollmentStatus(enrollmentId!)).resolves.toBe("active");
    await expect(enrollmentStatus(other.enrollmentId!)).resolves.toBe("active");
  });

  it("logs carry no name, email or phone of any order", () => {
    const leaked = capturedLogs.filter((line) => [...sensitiveValues].some((value) => line.includes(value)));
    expect(leaked).toEqual([]);
    expect(capturedLogs.some((line) => line.includes("website order withdraw outcome=withdrawn reason=test_order"))).toBe(true);
  });
});
