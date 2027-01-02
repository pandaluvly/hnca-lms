import "reflect-metadata";
import type { INestApplication, LoggerService } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadChaosDb01Env } from "../../common/config/chaos-db-01-env";
import { signWebsiteOrder } from "./website-order-signature.guard";

/**
 * `POST /v1/integrations/website/orders` end to end: the real `AppModule` booted with the same
 * `HNCA_APP_OPTIONS` as `main.ts`, a real TCP listener, a real PostgreSQL test database.
 * `.ai/DR-website-paid-orders.md`, one block per decision.
 */

const DATABASE_URL = process.env.DATABASE_URL;

function assertTestDatabase(databaseUrl: string): void {
  const database = /\/([^/?]+)(?:\?.*)?$/.exec(databaseUrl)?.[1];
  if (!database || database === "hnca" || !database.toLowerCase().includes("test")) {
    throw new Error("website-orders.integration.spec.ts requires DATABASE_URL for an explicitly named test database.");
  }
}

if (!DATABASE_URL) throw new Error("website-orders.integration.spec.ts requires DATABASE_URL for an explicitly named test database.");
assertTestDatabase(DATABASE_URL);

jest.mock("better-auth", () => ({
  betterAuth: jest.fn(() => ({
    api: {},
    handler: jest.fn(),
    $context: Promise.resolve({ authCookies: { sessionToken: { name: "website-orders-test-session-token" } } }),
  })),
}));

jest.mock("@hnca/assistant", () => ({
  ...jest.requireActual("@hnca/assistant"),
  buildSystemPrompt: jest.fn().mockReturnValue("SYSTEM PROMPT (mocked for Jest)"),
  buildAssistantErrorCopy: jest.fn().mockReturnValue("mock: assistant error"),
  WEB_TOOL_DESCRIPTIONS: {},
  WEB_TOOL_NAMES: {},
}));

const SECRET = "website-orders-integration-secret-0123456789";
const ROUTE = "/v1/integrations/website/orders";

/** Every line any Nest `Logger` (Prisma error events included) or the console writes while the suite runs. */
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

/** Values that must never appear in a log line (`Logs carry no PII`). */
const sensitiveValues = new Set<string>();
function remember<T extends string>(value: T): T {
  sensitiveValues.add(value);
  return value;
}

async function bootApp(): Promise<{ app: INestApplication; baseUrl: string }> {
  const { AppModule, HNCA_APP_OPTIONS } = await import("../../app.module.js");
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication(HNCA_APP_OPTIONS);
  app.useLogger(capturingLogger);
  app.setGlobalPrefix("v1", { exclude: ["health", "health/{*path}"] });
  await app.init();
  await app.listen(0);
  const address = app.getHttpServer().address();
  const port = typeof address === "object" && address ? address.port : address;
  return { app, baseUrl: `http://127.0.0.1:${port}` };
}

describe("POST /v1/integrations/website/orders through AppModule (real PostgreSQL)", () => {
  let appA: INestApplication;
  let appB: INestApplication;
  let baseUrlA: string;
  let baseUrlB: string;
  let prisma: PrismaClient;
  let savedEnv: Map<string, string | undefined>;
  const consoleSpies: jest.SpyInstance[] = [];

  let courseId: bigint;
  let versionId: bigint;
  const cohortIds: bigint[] = [];
  let openCohortCode: string;
  let openCohortId: bigint;
  let draftCohortCode: string;
  let fullCohortCode: string;
  let fullCohortId: bigint;
  const seededUserIds: bigint[] = [];
  const buyerEmails: string[] = [];

  async function seedUser(email: string, hoTen: string, sdt: string | null): Promise<bigint> {
    const user = await prisma.nguoiDung.create({ data: { email, hoTen, sdt } });
    seededUserIds.push(user.id);
    return user.id;
  }

  async function seedCohort(code: string, status: string, capacity: number): Promise<bigint> {
    const cohort = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code,
        title: `WO cohort ${code}`,
        startDate: new Date(),
        status,
        capacity,
      },
    });
    cohortIds.push(cohort.id);
    return cohort.id;
  }

  function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    const email = remember(`wo.buyer.${suffix}.${++seq}@gmail.com`);
    buyerEmails.push(email);
    return {
      ma_don_hang: nextId("WO"),
      trang_thai: "da_thanh_toan",
      ma_lop: openCohortCode,
      ten_chuong_trinh: "Khoá Cơ Bản",
      gia_niem_yet: 3_500_000,
      giam_gia: 500_000,
      ma_giam_gia: "THANG10",
      so_tien_da_thanh_toan: 3_000_000,
      phuong_thuc_thanh_toan: "chuyen_khoan",
      thoi_diem_thanh_toan: "2026-10-02T14:30:00+07:00",
      ho_ten: remember(`Nguyễn Văn Mua ${suffix} ${seq}`),
      email,
      sdt: remember(randomPhone()),
      dong_y_xu_ly_du_lieu: true,
      utm_source: "facebook",
      ...overrides,
    };
  }

  interface ResponseJson {
    success?: boolean;
    data?: unknown;
    error?: { code?: string; details?: { fields?: unknown } };
  }

  interface SendOptions {
    baseUrl?: string;
    timestamp?: string;
    signature?: string | null;
    signedBody?: string;
    headers?: Record<string, string>;
  }

  async function send(rawBody: string, options: SendOptions = {}): Promise<{ status: number; text: string; json: ResponseJson | null }> {
    const timestamp = options.timestamp ?? String(Math.floor(Date.now() / 1000));
    const signature =
      options.signature === undefined
        ? signWebsiteOrder(SECRET, timestamp, Buffer.from(options.signedBody ?? rawBody, "utf8"))
        : options.signature;
    const headers: Record<string, string> = { "content-type": "application/json", ...options.headers };
    if (options.timestamp !== "omit") headers["x-hnca-timestamp"] = timestamp;
    if (signature !== null) headers["x-hnca-signature"] = signature;
    if (options.timestamp === "omit") delete headers["x-hnca-timestamp"];
    const response = await fetch(`${options.baseUrl ?? baseUrlA}${ROUTE}`, { method: "POST", headers, body: rawBody });
    const text = await response.text();
    let json: ResponseJson | null = null;
    try {
      json = JSON.parse(text) as ResponseJson;
    } catch {
      json = null;
    }
    return { status: response.status, text, json };
  }

  const inboxCount = (maDonHang: string) => prisma.websiteOrderInbox.count({ where: { maDonHang } });
  const orderCount = (maDonHang: string) => prisma.order.count({ where: { orderCode: `WEB-${maDonHang}` } });
  const userCount = (email: string) =>
    prisma.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM he_thong.nguoi_dung WHERE lower(trim(email)) = lower(trim(${email}))`.then(
      (rows) => Number(rows[0]?.n ?? 0n),
    );
  const userDanhXung = (userId: bigint) =>
    prisma
      .$queryRaw<Array<{ danh_xung: "anh" | "chi" | null }>>`
        SELECT danh_xung FROM he_thong.nguoi_dung WHERE id = ${userId}
      `
      .then((rows) => rows[0]?.danh_xung ?? null);
  const outboxCountForCohort = (cohortId: bigint) =>
    prisma.outboxEvent.count({
      where: { eventType: "enrollment.created", payloadJson: { path: ["cohort_id"], equals: cohortId.toString() } },
    });

  beforeAll(async () => {
    const env = loadChaosDb01Env();
    savedEnv = new Map([...Object.keys(env), "WEBSITE_WEBHOOK_SECRET"].map((key) => [key, process.env[key]]));
    Object.assign(process.env, { ...env, DATABASE_URL, WEBSITE_WEBHOOK_SECRET: SECRET });

    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      consoleSpies.push(jest.spyOn(console, method).mockImplementation(captureArgs));
    }

    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    const course = await prisma.course.create({ data: { slug: `wo-course-${suffix}`, title: "WO course" } });
    courseId = course.id;
    const version = await prisma.curriculumVersion.create({
      data: { courseId, versionCode: `wo-${suffix}`, title: "WO version" },
    });
    versionId = version.id;

    openCohortCode = nextId("WO-OPEN");
    openCohortId = await seedCohort(openCohortCode, "enrollment_open", 100);
    draftCohortCode = nextId("WO-DRAFT");
    await seedCohort(draftCohortCode, "draft", 100);
    fullCohortCode = nextId("WO-FULL");
    fullCohortId = await seedCohort(fullCohortCode, "enrollment_open", 1);
    const seatHolder = await seedUser(remember(`wo.seat.${suffix}@gmail.com`), remember(`Seat Holder ${suffix}`), null);
    await prisma.enrollment.create({ data: { userId: seatHolder, cohortId: fullCohortId, status: "active", activatedAt: new Date() } });

    ({ app: appA, baseUrl: baseUrlA } = await bootApp());
    ({ app: appB, baseUrl: baseUrlB } = await bootApp());
  }, 120_000);

  afterAll(async () => {
    await appA?.close();
    await appB?.close();
    for (const spy of consoleSpies) spy.mockRestore();

    const buyers = await prisma.nguoiDung.findMany({
      where: { email: { in: buyerEmails, mode: "insensitive" } },
      select: { id: true },
    });
    const userIds = [...new Set([...buyers.map((b) => b.id), ...seededUserIds])];
    await prisma.outboxEvent
      .deleteMany({ where: { eventType: "enrollment.created", aggregateId: { in: (await prisma.enrollment.findMany({ where: { cohortId: { in: cohortIds } }, select: { id: true } })).map((e) => e.id) } } })
      .catch(() => undefined);
    await prisma.websiteOrderInbox.deleteMany({ where: { maDonHang: { contains: suffix } } }).catch(() => undefined);
    await prisma.enrollment.deleteMany({ where: { cohortId: { in: cohortIds } } }).catch(() => undefined);
    await prisma.order.deleteMany({ where: { cohortId: { in: cohortIds } } }).catch(() => undefined);
    await prisma.userRole.deleteMany({ where: { userId: { in: userIds } } }).catch(() => undefined);
    await prisma.nguoiDung.deleteMany({ where: { id: { in: userIds } } }).catch(() => undefined);
    await prisma.cohort.deleteMany({ where: { id: { in: cohortIds } } }).catch(() => undefined);
    await prisma.curriculumVersion.deleteMany({ where: { id: versionId } }).catch(() => undefined);
    await prisma.course.deleteMany({ where: { id: courseId } }).catch(() => undefined);
    await prisma.$disconnect();

    for (const [key, value] of savedEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("boots with the same app options as main.ts", () => {
    const mainSource = readFileSync(join(__dirname, "../../main.ts"), "utf8");
    expect(mainSource).toMatch(/NestFactory\.create\(AppModule,\s*\{\s*\.\.\.HNCA_APP_OPTIONS,/);
  });

  describe("signature", () => {
    it("missing headers, wrong signature or a stale timestamp ⇒ 401 and nothing is written", async () => {
      const body = payload();
      const raw = JSON.stringify(body);
      const maDonHang = body.ma_don_hang as string;
      // Each timestamp is taken at its own send and sits an hour outside the ±300 s window; the exact
      // edge is covered with a frozen clock below.
      const nowSeconds = (): number => Math.floor(Date.now() / 1000);

      const missingSignature = await send(raw, { signature: null });
      const missingTimestamp = await send(raw, { timestamp: "omit" });
      const signedAt = String(nowSeconds());
      const wrongSecret = await send(raw, {
        timestamp: signedAt,
        signature: signWebsiteOrder(`${SECRET}-other`, signedAt, Buffer.from(raw)),
      });
      const garbage = await send(raw, { signature: "0".repeat(64) });
      const stalePast = await send(raw, { timestamp: String(nowSeconds() - 3600) });
      const staleFuture = await send(raw, { timestamp: String(nowSeconds() + 3600) });

      expect([missingSignature, missingTimestamp, wrongSecret, garbage, stalePast, staleFuture].map((r) => r.status)).toEqual([
        401, 401, 401, 401, 401, 401,
      ]);
      expect(wrongSecret.json?.error?.code).toBe("INVALID_SIGNATURE");
      await expect(inboxCount(maDonHang)).resolves.toBe(0);
      await expect(orderCount(maDonHang)).resolves.toBe(0);
      await expect(userCount(body.email as string)).resolves.toBe(0);
    });

    it("timestamp window edge with a frozen clock: ±300 s passes the guard, ±301 s ⇒ 401", async () => {
      // An invalid body: a request that passes the guard stops at validation (422), so nothing is
      // written and 422 vs 401 tells whether the guard accepted the timestamp.
      const raw = JSON.stringify({ probe: "timestamp-window" });
      const frozenSeconds = 1_790_000_000;
      const clock = jest.spyOn(Date, "now").mockReturnValue(frozenSeconds * 1000 + 999);
      try {
        const statuses: Record<string, number> = {};
        for (const offset of [-301, -300, 300, 301]) {
          statuses[String(offset)] = (await send(raw, { timestamp: String(frozenSeconds + offset) })).status;
        }
        expect(statuses).toEqual({ "-301": 401, "-300": 422, "300": 422, "301": 401 });
      } finally {
        clock.mockRestore();
      }
    });

    it("the signature covers the exact bytes: re-spaced or re-ordered JSON under the original signature ⇒ 401", async () => {
      const body = payload();
      const signedRaw = JSON.stringify(body);
      const reSpaced = JSON.stringify(body, null, 2);
      const reOrdered = JSON.stringify(Object.fromEntries(Object.entries(body).reverse()));

      const spaced = await send(reSpaced, { signedBody: signedRaw });
      const ordered = await send(reOrdered, { signedBody: signedRaw });

      expect([spaced.status, ordered.status]).toEqual([401, 401]);
      await expect(inboxCount(body.ma_don_hang as string)).resolves.toBe(0);
    });
  });

  describe("validation", () => {
    it.each([
      ["so_tien_da_thanh_toan ≠ gia_niem_yet − giam_gia", { so_tien_da_thanh_toan: 3_100_000 }, "so_tien_da_thanh_toan", "amount_mismatch"],
      ["non-Gmail email", { email: remember(`wo.buyer.${suffix}@yahoo.com`) }, "email", "not_gmail"],
      ["Gmail look-alike domain", { email: remember(`wo.buyer.${suffix}@gmail.com.vn`) }, "email", "not_gmail"],
      ["consent false", { dong_y_xu_ly_du_lieu: false }, "dong_y_xu_ly_du_lieu", "invalid_literal"],
      ["fractional VND", { gia_niem_yet: 3_500_000.5, so_tien_da_thanh_toan: 3_000_000.5 }, "gia_niem_yet", "invalid_type"],
      ["negative VND", { giam_gia: -1, so_tien_da_thanh_toan: 3_500_001 }, "giam_gia", "too_small"],
      ["VND above NUMERIC(12,2)", { gia_niem_yet: 10_000_000_000, giam_gia: 0, so_tien_da_thanh_toan: 10_000_000_000 }, "gia_niem_yet", "too_big"],
      ["trang_thai not da_thanh_toan", { trang_thai: "cho_thanh_toan" }, "trang_thai", "invalid_literal"],
      ["missing ma_lop", { ma_lop: undefined }, "ma_lop", "invalid_type"],
      ["thoi_diem_thanh_toan without offset", { thoi_diem_thanh_toan: "2026-10-02T14:30:00" }, "thoi_diem_thanh_toan", "invalid_string"],
    ])("%s ⇒ 422 naming the field, no rows, no value echoed", async (_label, overrides, field, code) => {
      const body = payload(overrides as Record<string, unknown>);
      const response = await send(JSON.stringify(body));

      expect(response.status).toBe(422);
      expect(response.json?.error?.code).toBe("UNPROCESSABLE_ENTITY");
      expect(response.json?.error?.details?.fields).toEqual(expect.arrayContaining([{ field, code }]));
      for (const value of [body.email, body.sdt, body.ho_ten, body.trang_thai]) {
        if (typeof value === "string" && value !== "da_thanh_toan") expect(response.text).not.toContain(value);
      }
      await expect(inboxCount(body.ma_don_hang as string)).resolves.toBe(0);
      await expect(orderCount(body.ma_don_hang as string)).resolves.toBe(0);
      await expect(userCount(body.email as string)).resolves.toBe(0);
    });
  });

  describe("happy path", () => {
    it("201: student, paid WEB- order, active enrollment, processed inbox with the full payload, one event", async () => {
      const body = payload({
        hinh_thuc_hoc: "online",
        ma_giao_dich: "FT26275XXXXX",
        truong_moi_cua_doi_tac: { a: [1, 2] },
        dong_y_nhan_tin: true,
        danh_xung: "chi",
      });
      const maDonHang = body.ma_don_hang as string;
      // Pretty-printed with non-ASCII text: the signature is over these exact bytes.
      const response = await send(JSON.stringify(body, null, 2));

      expect(response.status).toBe(201);
      expect(response.json).toEqual({
        success: true,
        data: { ma_don_hang: maDonHang, trang_thai: "processed", ly_do_review: null },
      });

      const user = await prisma.nguoiDung.findFirstOrThrow({
        where: { email: body.email as string },
        include: { roles: true },
      });
      expect(user.hoTen).toBe(body.ho_ten);
      expect(user.sdt).toBe(body.sdt);
      await expect(userDanhXung(user.id)).resolves.toBe("chi");
      expect(user.authUserId).toBeNull();
      expect(user.roles.map((r) => r.role)).toEqual(["student"]);

      const order = await prisma.order.findUniqueOrThrow({ where: { orderCode: `WEB-${maDonHang}` } });
      expect(order).toMatchObject({
        cohortId: openCohortId,
        userId: user.id,
        status: "paid",
        couponCode: "THANG10",
        customerName: body.ho_ten,
        customerEmail: body.email,
        customerPhone: body.sdt,
        currency: "VND",
      });
      expect(order.listPrice.toNumber()).toBe(3_500_000);
      expect(order.discountAmount.toNumber()).toBe(500_000);
      expect(order.finalAmount.toNumber()).toBe(3_000_000);
      expect(order.paidAt?.toISOString()).toBe(new Date("2026-10-02T14:30:00+07:00").toISOString());

      const enrollments = await prisma.enrollment.findMany({ where: { userId: user.id } });
      expect(enrollments).toHaveLength(1);
      expect(enrollments[0]).toMatchObject({
        cohortId: openCohortId,
        status: "active",
        orderId: order.id,
        dongYNhanTin: true,
      });
      expect(enrollments[0]?.activatedAt).not.toBeNull();

      const inbox = await prisma.websiteOrderInbox.findUniqueOrThrow({ where: { maDonHang } });
      expect(inbox).toMatchObject({ trangThai: "processed", lyDoReview: null, orderId: order.id });
      expect(inbox.processedAt).not.toBeNull();
      expect(inbox.payload).toEqual(body);

      const events = await prisma.outboxEvent.findMany({
        where: { eventType: "enrollment.created", aggregateId: enrollments[0]!.id },
      });
      expect(events).toHaveLength(1);
      expect(events[0]?.payloadJson).toEqual({
        enrollment_id: enrollments[0]!.id.toString(),
        user_id: user.id.toString(),
        cohort_id: openCohortId.toString(),
        status: "active",
        email: body.email,
        sdt: body.sdt,
      });
      expect(await prisma.paymentAllocation.count({ where: { orderId: order.id } })).toBe(0);
    });

    it("an existing user (email differs only in case/space) is reused and keeps their name, phone and honorific", async () => {
      const storedEmail = remember(`WO.Existing.${suffix}@Gmail.com`);
      const oldName = remember(`Tên Cũ ${suffix}`);
      const oldPhone = remember(randomPhone());
      const existingId = await seedUser(storedEmail, oldName, oldPhone);
      await prisma.$executeRaw`UPDATE he_thong.nguoi_dung SET danh_xung = 'anh' WHERE id = ${existingId}`;
      const body = payload({ email: remember(`  ${storedEmail.toLowerCase()} `), danh_xung: "chi" });

      const response = await send(JSON.stringify(body));

      expect(response.status).toBe(201);
      await expect(userCount(storedEmail)).resolves.toBe(1);
      const user = await prisma.nguoiDung.findUniqueOrThrow({ where: { id: existingId }, include: { roles: true } });
      expect(user.hoTen).toBe(oldName);
      expect(user.sdt).toBe(oldPhone);
      await expect(userDanhXung(existingId)).resolves.toBe("anh");
      expect(user.roles.map((r) => r.role)).toContain("student");
      const order = await prisma.order.findUniqueOrThrow({ where: { orderCode: `WEB-${body.ma_don_hang as string}` } });
      expect(order.userId).toBe(existingId);
      await expect(prisma.enrollment.count({ where: { userId: existingId, cohortId: openCohortId, orderId: order.id } })).resolves.toBe(1);
    });

    it("an existing user with no honorific receives a valid one from the paid order", async () => {
      const email = remember(`wo.no-honorific.${suffix}@gmail.com`);
      const existingId = await seedUser(email, remember(`Chưa Chọn ${suffix}`), null);
      const body = payload({ email, danh_xung: "anh" });

      const response = await send(JSON.stringify(body));

      expect(response.status).toBe(201);
      await expect(userDanhXung(existingId)).resolves.toBe("anh");
    });

    it.each([
      ["absent", {}],
      ["null", { danh_xung: null }],
      ["unrecognized", { danh_xung: "ba" }],
    ])("an %s honorific is ignored while the order is processed", async (_caseName, override) => {
      const body = payload(override);

      const response = await send(JSON.stringify(body));

      expect(response.status).toBe(201);
      const user = await prisma.nguoiDung.findFirstOrThrow({ where: { email: body.email as string } });
      await expect(userDanhXung(user.id)).resolves.toBeNull();
    });

    it("for an existing student, enrollment.created carries the stored email and phone, not the partner's", async () => {
      const storedEmail = remember(`WO.Event.${suffix}@Gmail.com`);
      const storedPhone = remember(randomPhone());
      const existingId = await seedUser(storedEmail, remember(`Tên Lưu ${suffix}`), storedPhone);
      const body = payload({ email: remember(` ${storedEmail.toLowerCase()}  `), sdt: remember(randomPhone()) });

      const response = await send(JSON.stringify(body));

      expect(response.status).toBe(201);
      const enrollment = await prisma.enrollment.findFirstOrThrow({ where: { userId: existingId, cohortId: openCohortId } });
      const events = await prisma.outboxEvent.findMany({ where: { eventType: "enrollment.created", aggregateId: enrollment.id } });
      expect(events).toHaveLength(1);
      expect(events[0]?.payloadJson).toEqual({
        enrollment_id: enrollment.id.toString(),
        user_id: existingId.toString(),
        cohort_id: openCohortId.toString(),
        status: "active",
        email: storedEmail,
        sdt: storedPhone,
      });
    });
  });

  describe("idempotency", () => {
    it("the same payload again, through another app instance and with keys re-ordered ⇒ 200 with the stored outcome, no duplicates", async () => {
      const body = payload({ dong_y_nhan_tin: true });
      const maDonHang = body.ma_don_hang as string;
      const first = await send(JSON.stringify(body), { baseUrl: baseUrlA });
      const userAfterFirst = await prisma.nguoiDung.findFirstOrThrow({ where: { email: body.email as string } });
      await prisma.enrollment.updateMany({
        where: { userId: userAfterFirst.id, cohortId: openCohortId },
        data: { dongYNhanTin: false },
      });
      const replay = await send(JSON.stringify(Object.fromEntries(Object.entries(body).reverse())), { baseUrl: baseUrlB });

      expect(first.status).toBe(201);
      expect(replay.status).toBe(200);
      expect(replay.json?.data).toEqual({ ma_don_hang: maDonHang, trang_thai: "processed", ly_do_review: null });
      await expect(inboxCount(maDonHang)).resolves.toBe(1);
      await expect(orderCount(maDonHang)).resolves.toBe(1);
      await expect(userCount(body.email as string)).resolves.toBe(1);
      const enrollment = await prisma.enrollment.findFirstOrThrow({ where: { userId: userAfterFirst.id } });
      expect(enrollment.dongYNhanTin).toBe(false);
    });

    it("đơn không gửi consent giữ false thay vì tự suy diễn đã đồng ý", async () => {
      const body = payload();
      const falseBody = payload({ dong_y_nhan_tin: false });
      const [response, falseResponse] = await Promise.all([send(JSON.stringify(body)), send(JSON.stringify(falseBody))]);

      expect(response.status).toBe(201);
      expect(falseResponse.status).toBe(201);
      const user = await prisma.nguoiDung.findFirstOrThrow({ where: { email: body.email as string } });
      const enrollment = await prisma.enrollment.findFirstOrThrow({ where: { userId: user.id, cohortId: openCohortId } });
      expect(enrollment.dongYNhanTin).toBe(false);
      const falseUser = await prisma.nguoiDung.findFirstOrThrow({ where: { email: falseBody.email as string } });
      const falseEnrollment = await prisma.enrollment.findFirstOrThrow({ where: { userId: falseUser.id, cohortId: openCohortId } });
      expect(falseEnrollment.dongYNhanTin).toBe(false);
    });

    it("a replay of a needs_review order ⇒ 200 with the stored reason", async () => {
      const body = payload({ ma_lop: nextId("WO-NO-SUCH-CLASS") });
      const first = await send(JSON.stringify(body), { baseUrl: baseUrlA });
      const replay = await send(JSON.stringify(body), { baseUrl: baseUrlB });

      expect([first.status, replay.status]).toEqual([202, 200]);
      expect(replay.json?.data).toEqual({ ma_don_hang: body.ma_don_hang, trang_thai: "needs_review", ly_do_review: "cohort_not_found" });
      await expect(inboxCount(body.ma_don_hang as string)).resolves.toBe(1);
    });

    it("the same ma_don_hang with a different payload ⇒ 409, the stored order is untouched", async () => {
      const body = payload();
      const maDonHang = body.ma_don_hang as string;
      const first = await send(JSON.stringify(body));
      const changed = await send(JSON.stringify({ ...body, ho_ten: remember(`Người Khác ${suffix}`) }));

      expect(first.status).toBe(201);
      expect(changed.status).toBe(409);
      expect(changed.json?.error?.code).toBe("IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD");
      const inbox = await prisma.websiteOrderInbox.findUniqueOrThrow({ where: { maDonHang } });
      expect(inbox.payload).toEqual(body);
      await expect(orderCount(maDonHang)).resolves.toBe(1);
    });

    it("5 concurrent identical requests ⇒ exactly one inbox row, order and enrollment, no 5xx", async () => {
      const body = payload();
      const maDonHang = body.ma_don_hang as string;
      const raw = JSON.stringify(body);
      const responses = await Promise.all(
        [0, 1, 2, 3, 4].map((i) => send(raw, { baseUrl: i % 2 === 0 ? baseUrlA : baseUrlB })),
      );
      const statuses = responses.map((r) => r.status).sort();

      expect(statuses).toEqual([200, 200, 200, 200, 201]);
      await expect(inboxCount(maDonHang)).resolves.toBe(1);
      await expect(orderCount(maDonHang)).resolves.toBe(1);
      await expect(userCount(body.email as string)).resolves.toBe(1);
      const user = await prisma.nguoiDung.findFirstOrThrow({ where: { email: body.email as string } });
      const enrollments = await prisma.enrollment.findMany({ where: { userId: user.id } });
      expect(enrollments).toHaveLength(1);
      await expect(
        prisma.outboxEvent.count({ where: { eventType: "enrollment.created", aggregateId: enrollments[0]!.id } }),
      ).resolves.toBe(1);
    });
  });

  describe("business conflicts park the order", () => {
    async function expectParked(body: Record<string, unknown>, reason: string, cohortId: bigint | null): Promise<void> {
      const outboxBefore = cohortId === null ? 0 : await outboxCountForCohort(cohortId);
      const enrollmentsBefore = cohortId === null ? 0 : await prisma.enrollment.count({ where: { cohortId } });
      const usersBefore = await userCount(body.email as string);

      const response = await send(JSON.stringify(body));

      expect(response.status).toBe(202);
      expect(response.json?.data).toEqual({ ma_don_hang: body.ma_don_hang, trang_thai: "needs_review", ly_do_review: reason });
      const inbox = await prisma.websiteOrderInbox.findUniqueOrThrow({ where: { maDonHang: body.ma_don_hang as string } });
      expect(inbox).toMatchObject({ trangThai: "needs_review", lyDoReview: reason, orderId: null });
      expect(inbox.payload).toEqual(body);
      await expect(orderCount(body.ma_don_hang as string)).resolves.toBe(0);
      await expect(userCount(body.email as string)).resolves.toBe(usersBefore);
      if (cohortId !== null) {
        await expect(prisma.enrollment.count({ where: { cohortId } })).resolves.toBe(enrollmentsBefore);
        await expect(outboxCountForCohort(cohortId)).resolves.toBe(outboxBefore);
      }
    }

    it("unknown ma_lop ⇒ cohort_not_found", async () => {
      await expectParked(payload({ ma_lop: nextId("WO-UNKNOWN") }), "cohort_not_found", null);
    });

    it("cohort in draft ⇒ cohort_not_enrollable", async () => {
      await expectParked(payload({ ma_lop: draftCohortCode }), "cohort_not_enrollable", cohortIds[1]!);
    });

    it("cohort full ⇒ cohort_full, and the buyer is not created", async () => {
      await expectParked(payload({ ma_lop: fullCohortCode }), "cohort_full", fullCohortId);
    });

    it("phone owned by another user (other notation) ⇒ phone_taken, no 500, buyer not created", async () => {
      const ownerPhone = remember(randomPhone());
      await seedUser(remember(`wo.phone.owner.${suffix}@gmail.com`), remember(`Chủ Số ${suffix}`), ownerPhone);
      await expectParked(payload({ sdt: remember(`+84 ${ownerPhone.slice(1)}`) }), "phone_taken", openCohortId);
    });

    it("buyer already enrolled in that cohort ⇒ already_enrolled, no second order or honorific write survives the savepoint rollback", async () => {
      const email = remember(`wo.enrolled.${suffix}@gmail.com`);
      const userId = await seedUser(email, remember(`Đã Học ${suffix}`), null);
      await prisma.enrollment.create({ data: { userId, cohortId: openCohortId, status: "active", activatedAt: new Date() } });
      // No `student` role yet: provisioning, then the conditional honorific update, run before the
      // enrollment check, so both are business writes that the savepoint rollback must discard.
      await expectParked(payload({ email, danh_xung: "chi" }), "already_enrolled", openCohortId);
      await expect(prisma.enrollment.count({ where: { userId } })).resolves.toBe(1);
      await expect(prisma.userRole.count({ where: { userId } })).resolves.toBe(0);
      await expect(userDanhXung(userId)).resolves.toBeNull();
    });
  });

  // Runs last: every path above has written its log lines by now.
  it("no log line carries an email, phone or name the partner sent", () => {
    expect(capturedLogs.some((line) => line.includes("website order outcome=created"))).toBe(true);
    expect(capturedLogs.some((line) => line.includes("website order outcome=parked status=needs_review reason=phone_taken"))).toBe(true);
    expect(capturedLogs.some((line) => line.includes("website order rejected reason=bad_signature"))).toBe(true);
    const leaks: string[] = [];
    for (const value of sensitiveValues) {
      const needles = [value.trim(), value.trim().toLowerCase(), value.replace(/[^0-9]/g, "").length >= 9 ? value.replace(/[^0-9]/g, "") : null];
      for (const needle of needles) {
        if (needle && capturedLogs.some((line) => line.toLowerCase().includes(needle.toLowerCase()))) leaks.push(needle);
      }
    }
    expect(leaks).toEqual([]);
  });
});
