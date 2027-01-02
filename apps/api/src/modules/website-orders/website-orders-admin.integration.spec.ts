import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import { loadChaosDb01Env } from "../../common/config/chaos-db-01-env";
import { SESSION_VERIFIER_PORT, type SessionVerifierPort, type VerifiedSession } from "../auth/session-verifier.port";
import { signWebsiteOrder } from "./website-order-signature.guard";

/**
 * `/v1/admin/website-orders` end to end (`.ai/DR-website-orders-needs-review.md` §3): the real `AppModule`
 * with the same `HNCA_APP_OPTIONS` as `main.ts`, a real TCP listener, a real PostgreSQL test database.
 * Orders are parked through the real partner route; only the Better Auth session check is faked.
 * `.ai/PLAN-website-orders-needs-review.md` Acceptance rows "Admin RBAC" through "da-xu-ly", plus the
 * row-lock timeout (409 `CONCURRENT_REQUEST_IN_PROGRESS`), the `da_xu_ly` list filter and partner replays
 * after a staff command.
 */

const DATABASE_URL = process.env.DATABASE_URL;
const database = /\/([^/?]+)(?:\?.*)?$/.exec(DATABASE_URL ?? "")?.[1];
if (!DATABASE_URL || !database || database === "hnca" || !database.toLowerCase().includes("test")) {
  throw new Error("website-orders-admin.integration.spec.ts requires DATABASE_URL for an explicitly named test database.");
}

const SESSION_COOKIE = "website-orders-admin-test-session";

jest.mock("better-auth", () => ({
  betterAuth: jest.fn(() => ({
    api: {},
    handler: jest.fn(),
    $context: Promise.resolve({ authCookies: { sessionToken: { name: "website-orders-admin-test-session" } } }),
  })),
}));

jest.mock("@hnca/assistant", () => ({
  ...jest.requireActual("@hnca/assistant"),
  buildSystemPrompt: jest.fn().mockReturnValue("SYSTEM PROMPT (mocked for Jest)"),
  buildAssistantErrorCopy: jest.fn().mockReturnValue("mock: assistant error"),
  WEB_TOOL_DESCRIPTIONS: {},
  WEB_TOOL_NAMES: {},
}));

const SECRET = "website-orders-admin-integration-secret-0123456789";
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
let seq = 0;
const nextId = (label: string): string => `${label}-${suffix}-${++seq}`;
function randomPhone(): string {
  return `09${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
}

const sessions = new Map<string, VerifiedSession>();
const sessionVerifier: SessionVerifierPort = {
  async verifySession(token) {
    return sessions.get(token) ?? null;
  },
};

interface Json {
  success?: boolean;
  next_cursor?: string | null;
  data?: Record<string, unknown> & { needs_review?: number };
  error?: { code?: string };
}

describe("/v1/admin/website-orders through AppModule (real PostgreSQL)", () => {
  let app: INestApplication;
  let baseUrl: string;
  let prisma: PrismaClient;
  let savedEnv: Map<string, string | undefined>;
  const consoleSpies: jest.SpyInstance[] = [];

  let courseId: bigint;
  let versionId: bigint;
  const cohortIds: bigint[] = [];
  const userIds: bigint[] = [];
  const buyerEmails: string[] = [];
  let adminId: bigint;
  let openCohortCode: string;

  async function seedCohort(status: string, capacity: number): Promise<{ id: bigint; code: string }> {
    const code = nextId("WOA-COHORT");
    const cohort = await prisma.cohort.create({
      data: { courseId, curriculumVersionId: versionId, code, title: `WOA ${code}`, startDate: new Date(), status, capacity },
    });
    cohortIds.push(cohort.id);
    return { id: cohort.id, code };
  }

  /** A cohort of capacity 1 whose only seat is taken, so a website order for it parks as `cohort_full`. */
  async function seedFullCohort(): Promise<{ id: bigint; code: string }> {
    const cohort = await seedCohort("enrollment_open", 1);
    const holder = await prisma.nguoiDung.create({
      data: { email: `woa.seat.${nextId("u")}@gmail.com`, hoTen: "Seat holder" },
    });
    userIds.push(holder.id);
    await prisma.enrollment.create({ data: { userId: holder.id, cohortId: cohort.id, status: "active", activatedAt: new Date() } });
    return cohort;
  }

  function orderBody(maLop: string): Record<string, unknown> {
    const email = `woa.buyer.${nextId("e")}@gmail.com`;
    buyerEmails.push(email);
    return {
      ma_don_hang: nextId("WOA"),
      trang_thai: "da_thanh_toan",
      ma_lop: maLop,
      gia_niem_yet: 2_000_000,
      giam_gia: 0,
      so_tien_da_thanh_toan: 2_000_000,
      phuong_thuc_thanh_toan: "chuyen_khoan",
      thoi_diem_thanh_toan: "2026-10-02T10:00:00+07:00",
      ho_ten: `Người Mua ${suffix} ${seq}`,
      email,
      sdt: randomPhone(),
      dong_y_xu_ly_du_lieu: true,
    };
  }

  /** Sends a signed partner request; a second call with the same body is a replay. */
  async function sendOrder(body: Record<string, unknown>): Promise<{ status: number; json: Json }> {
    const raw = JSON.stringify(body);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const response = await fetch(`${baseUrl}/v1/integrations/website/orders`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-hnca-timestamp": timestamp,
        "x-hnca-signature": signWebsiteOrder(SECRET, timestamp, Buffer.from(raw, "utf8")),
      },
      body: raw,
    });
    return { status: response.status, json: (await response.json()) as Json };
  }

  async function postOrder(body: Record<string, unknown>): Promise<number> {
    return (await sendOrder(body)).status;
  }

  /** Parks an order through the partner route and returns its inbox id. */
  async function park(cohortCode: string): Promise<{ id: bigint; body: Record<string, unknown> }> {
    const body = orderBody(cohortCode);
    expect(await postOrder(body)).toBe(202);
    const row = await prisma.websiteOrderInbox.findUniqueOrThrow({ where: { maDonHang: body.ma_don_hang as string } });
    return { id: row.id, body };
  }

  async function call(method: string, path: string, token: string | null, body?: unknown): Promise<{ status: number; json: Json }> {
    const headers: Record<string, string> = {};
    if (token) headers.cookie = `${SESSION_COOKIE}=${token}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${baseUrl}/v1/admin/website-orders${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, json: (await response.json()) as Json };
  }

  const auditRows = (inboxId: bigint) =>
    prisma.auditLog.findMany({ where: { resourceType: "website_order", resourceId: inboxId }, orderBy: { id: "asc" } });

  beforeAll(async () => {
    const env = loadChaosDb01Env();
    savedEnv = new Map([...Object.keys(env), "WEBSITE_WEBHOOK_SECRET"].map((key) => [key, process.env[key]]));
    Object.assign(process.env, { ...env, DATABASE_URL, WEBSITE_WEBHOOK_SECRET: SECRET });
    for (const method of ["log", "info", "warn", "debug"] as const) {
      consoleSpies.push(jest.spyOn(console, method).mockImplementation(() => undefined));
    }

    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    const course = await prisma.course.create({ data: { slug: `woa-course-${suffix}`, title: "WOA course" } });
    courseId = course.id;
    const version = await prisma.curriculumVersion.create({ data: { courseId, versionCode: `woa-${suffix}`, title: "WOA" } });
    versionId = version.id;
    openCohortCode = (await seedCohort("enrollment_open", 100)).code;

    for (const [role, token] of [["student", "student"], ["trainer", "trainer"], ["academic_admin", "admin"], ["super_admin", "super"]] as const) {
      const user = await prisma.nguoiDung.create({
        data: {
          email: `woa-${role}-${suffix}@example.test`,
          hoTen: `WOA ${role}`,
          authUserId: `woa-auth-${role}-${suffix}`,
          roles: { create: { role } },
        },
      });
      userIds.push(user.id);
      if (role === "academic_admin") adminId = user.id;
      sessions.set(token, { authUserId: user.authUserId as string, verifiedEmail: user.email });
    }

    const { AppModule, HNCA_APP_OPTIONS } = await import("../../app.module.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SESSION_VERIFIER_PORT)
      .useValue(sessionVerifier)
      .compile();
    app = moduleRef.createNestApplication(HNCA_APP_OPTIONS);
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
    const buyers = await prisma.nguoiDung.findMany({ where: { email: { in: buyerEmails, mode: "insensitive" } }, select: { id: true } });
    const allUsers = [...new Set([...buyers.map((b) => b.id), ...userIds])];
    const enrollmentIds = (await prisma.enrollment.findMany({ where: { cohortId: { in: cohortIds } }, select: { id: true } })).map((e) => e.id);
    await prisma.outboxEvent.deleteMany({ where: { eventType: "enrollment.created", aggregateId: { in: enrollmentIds } } }).catch(() => undefined);
    await prisma.websiteOrderInbox.deleteMany({ where: { maDonHang: { contains: suffix } } }).catch(() => undefined);
    await prisma.enrollment.deleteMany({ where: { cohortId: { in: cohortIds } } }).catch(() => undefined);
    await prisma.order.deleteMany({ where: { cohortId: { in: cohortIds } } }).catch(() => undefined);
    await prisma.userRole.deleteMany({ where: { userId: { in: allUsers } } }).catch(() => undefined);
    await prisma.nguoiDung.deleteMany({ where: { id: { in: allUsers } } }).catch(() => undefined);
    await prisma.cohort.deleteMany({ where: { id: { in: cohortIds } } }).catch(() => undefined);
    await prisma.curriculumVersion.deleteMany({ where: { id: versionId } }).catch(() => undefined);
    await prisma.course.deleteMany({ where: { id: courseId } }).catch(() => undefined);
    await prisma.$disconnect();
    for (const [key, value] of savedEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  describe("RBAC", () => {
    test.each(["student", "trainer"])("%s receives 403 on every route and changes nothing", async (token) => {
      const cohort = await seedFullCohort();
      const parked = await park(cohort.code);
      const requests: Array<[string, string, unknown?]> = [
        ["GET", ""],
        ["GET", "/summary"],
        ["GET", `/${parked.id}`],
        ["POST", `/${parked.id}/xu-ly-lai`],
        ["POST", `/${parked.id}/da-xu-ly`, { ghi_chu: "không được phép" }],
      ];
      for (const [method, path, body] of requests) {
        const res = await call(method, path, token, body);
        expect([method, path, res.status, res.json.error?.code]).toEqual([method, path, 403, "FORBIDDEN"]);
      }
      const row = await prisma.websiteOrderInbox.findUniqueOrThrow({ where: { id: parked.id } });
      expect(row.trangThai).toBe("needs_review");
      expect(await auditRows(parked.id)).toHaveLength(0);
    });

    test("no session ⇒ 401", async () => {
      expect((await call("GET", "", null)).status).toBe(401);
    });

    test("super_admin is allowed", async () => {
      expect((await call("GET", "/summary", "super")).status).toBe(200);
    });
  });

  describe("reads", () => {
    test("list defaults to needs_review, newest first, with payload fields; all/processed filters; cursor pages", async () => {
      const cohort = await seedFullCohort();
      const older = await park(cohort.code);
      const newer = await park(cohort.code);
      const processedBody = orderBody(openCohortCode);
      expect(await postOrder(processedBody)).toBe(201);

      const res = await call("GET", "?limit=100", "admin");
      expect(res.status).toBe(200);
      const rows = res.json.data as unknown as Array<Record<string, unknown>>;
      expect(rows.every((r) => r.trang_thai === "needs_review")).toBe(true);
      const ids = rows.map((r) => r.id);
      expect(ids.indexOf(newer.id.toString())).toBeLessThan(ids.indexOf(older.id.toString()));
      expect(rows.find((r) => r.id === newer.id.toString())).toMatchObject({
        ma_don_hang: newer.body.ma_don_hang,
        ma_lop: cohort.code,
        ho_ten: newer.body.ho_ten,
        email: newer.body.email,
        sdt: newer.body.sdt,
        so_tien_da_thanh_toan: 2_000_000,
        ly_do_review: "cohort_full",
        resolved_at: null,
        staff_notified_at: null,
      });

      const processed = await call("GET", "?trang_thai=processed&limit=100", "admin");
      const processedRows = processed.json.data as unknown as Array<Record<string, unknown>>;
      expect(processedRows.some((r) => r.ma_don_hang === processedBody.ma_don_hang)).toBe(true);
      expect(processedRows.every((r) => r.trang_thai === "processed")).toBe(true);
      const all = await call("GET", "?trang_thai=all&limit=100", "admin");
      const allCodes = (all.json.data as unknown as Array<Record<string, unknown>>).map((r) => r.ma_don_hang);
      expect(allCodes).toEqual(expect.arrayContaining([processedBody.ma_don_hang, newer.body.ma_don_hang]));

      const first = await call("GET", "?limit=1", "admin");
      expect(first.json.next_cursor).toEqual(expect.any(String));
      const second = await call("GET", `?limit=1&cursor=${first.json.next_cursor}`, "admin");
      const firstId = BigInt((first.json.data as unknown as Array<{ id: string }>)[0]!.id);
      const secondId = BigInt((second.json.data as unknown as Array<{ id: string }>)[0]!.id);
      expect(secondId < firstId).toBe(true);

      expect((await call("GET", "?trang_thai=bogus", "admin")).status).toBe(400);
    });

    test("da_xu_ly lists processed (also by xu-ly-lai) and resolved orders, never needs_review", async () => {
      const waiting = await park((await seedFullCohort()).code);
      const resolved = await park((await seedFullCohort()).code);
      const reprocessCohort = await seedFullCohort();
      const reprocessed = await park(reprocessCohort.code);
      expect((await call("POST", `/${resolved.id}/da-xu-ly`, "admin", { ghi_chu: "Đã hoàn tiền" })).status).toBe(200);
      await prisma.cohort.update({ where: { id: reprocessCohort.id }, data: { capacity: 2 } });
      expect((await call("POST", `/${reprocessed.id}/xu-ly-lai`, "admin")).status).toBe(200);

      const res = await call("GET", "?trang_thai=da_xu_ly&limit=100", "admin");

      expect(res.status).toBe(200);
      const rows = res.json.data as unknown as Array<Record<string, unknown>>;
      expect(rows.every((r) => r.trang_thai === "processed" || r.trang_thai === "resolved")).toBe(true);
      const byId = new Map(rows.map((r) => [r.id, r.trang_thai]));
      expect(byId.get(reprocessed.id.toString())).toBe("processed");
      expect(byId.get(resolved.id.toString())).toBe("resolved");
      expect(byId.has(waiting.id.toString())).toBe(false);
    });

    test("summary counts needs_review rows", async () => {
      const res = await call("GET", "/summary", "admin");
      expect(res.status).toBe(200);
      expect(res.json.data?.needs_review).toBe(await prisma.websiteOrderInbox.count({ where: { trangThai: "needs_review" } }));
    });

    test("detail carries the full payload; unknown id 404; malformed id 400", async () => {
      const cohort = await seedFullCohort();
      const parked = await park(cohort.code);
      const res = await call("GET", `/${parked.id}`, "admin");
      expect(res.status).toBe(200);
      expect(res.json.data).toMatchObject({ id: parked.id.toString(), payload: parked.body, ghi_chu_xu_ly: null, resolved_by: null, order_id: null });
      expect((await call("GET", "/999999999999", "admin")).status).toBe(404);
      expect((await call("GET", "/abc", "admin")).status).toBe(400);
    });
  });

  describe("xu-ly-lai", () => {
    test("after staff raise capacity, reprocessing creates the order, the enrollment and the event", async () => {
      const cohort = await seedFullCohort();
      const parked = await park(cohort.code);
      await prisma.cohort.update({ where: { id: cohort.id }, data: { capacity: 2 } });

      const res = await call("POST", `/${parked.id}/xu-ly-lai`, "admin");

      expect(res.status).toBe(200);
      expect(res.json.data).toMatchObject({ trang_thai: "processed", ly_do_review: null, order_id: expect.any(String) });
      const order = await prisma.order.findUniqueOrThrow({ where: { orderCode: `WEB-${parked.body.ma_don_hang as string}` } });
      expect(order).toMatchObject({ status: "paid", cohortId: cohort.id, customerEmail: parked.body.email });
      expect(res.json.data?.order_id).toBe(order.id.toString());
      const enrollments = await prisma.enrollment.findMany({ where: { cohortId: cohort.id, orderId: order.id } });
      expect(enrollments).toHaveLength(1);
      expect(enrollments[0]?.status).toBe("active");
      expect(await prisma.outboxEvent.count({ where: { eventType: "enrollment.created", aggregateId: enrollments[0]!.id } })).toBe(1);
      const inbox = await prisma.websiteOrderInbox.findUniqueOrThrow({ where: { id: parked.id } });
      expect(inbox).toMatchObject({ trangThai: "processed", lyDoReview: null, orderId: order.id });

      const audits = await auditRows(parked.id);
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        actorId: adminId,
        kenh: "web",
        action: "web.website_order.reprocess",
        beforeState: { trang_thai: "needs_review", ly_do_review: "cohort_full" },
        afterState: { trang_thai: "processed", ly_do_review: null, order_id: order.id.toString() },
      });
    });

    test("reprocess preserves news consent stored in a needs_review payload", async () => {
      const cohort = await seedFullCohort();
      const body = orderBody(cohort.code);
      body.dong_y_nhan_tin = true;
      expect(await postOrder(body)).toBe(202);
      const parked = await prisma.websiteOrderInbox.findUniqueOrThrow({ where: { maDonHang: body.ma_don_hang as string } });
      expect(parked).toMatchObject({ trangThai: "needs_review", payload: expect.objectContaining({ dong_y_nhan_tin: true }) });
      await prisma.cohort.update({ where: { id: cohort.id }, data: { capacity: 2 } });

      expect((await call("POST", `/${parked.id}/xu-ly-lai`, "admin")).status).toBe(200);

      const order = await prisma.order.findUniqueOrThrow({ where: { orderCode: `WEB-${body.ma_don_hang as string}` } });
      const enrollment = await prisma.enrollment.findFirstOrThrow({ where: { cohortId: cohort.id, orderId: order.id } });
      expect(enrollment.dongYNhanTin).toBe(true);
    });

    test("only from needs_review: a processed order answers 409 and writes no audit", async () => {
      const body = orderBody(openCohortCode);
      expect(await postOrder(body)).toBe(201);
      const row = await prisma.websiteOrderInbox.findUniqueOrThrow({ where: { maDonHang: body.ma_don_hang as string } });
      const res = await call("POST", `/${row.id}/xu-ly-lai`, "admin");
      expect([res.status, res.json.error?.code]).toEqual([409, "INVALID_STATE_TRANSITION"]);
      expect(await auditRows(row.id)).toHaveLength(0);
      expect((await call("POST", "/999999999999/xu-ly-lai", "admin")).status).toBe(404);
    });

    test("two concurrent reprocess calls ⇒ one 200, one 409, exactly one order and enrollment", async () => {
      const cohort = await seedFullCohort();
      const parked = await park(cohort.code);
      await prisma.cohort.update({ where: { id: cohort.id }, data: { capacity: 2 } });

      const results = await Promise.all([
        call("POST", `/${parked.id}/xu-ly-lai`, "admin"),
        call("POST", `/${parked.id}/xu-ly-lai`, "admin"),
      ]);

      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await prisma.order.count({ where: { orderCode: `WEB-${parked.body.ma_don_hang as string}` } })).toBe(1);
      expect(await prisma.enrollment.count({ where: { cohortId: cohort.id, orderId: { not: null } } })).toBe(1);
      const inbox = await prisma.websiteOrderInbox.findUniqueOrThrow({ where: { id: parked.id } });
      expect(inbox.trangThai).toBe("processed");
      expect(await auditRows(parked.id)).toHaveLength(1);
    });

    test("a partner replay of an order xu-ly-lai processed reports processed with no reason", async () => {
      const cohort = await seedFullCohort();
      const parked = await park(cohort.code);
      await prisma.cohort.update({ where: { id: cohort.id }, data: { capacity: 2 } });
      expect((await call("POST", `/${parked.id}/xu-ly-lai`, "admin")).status).toBe(200);

      const replay = await sendOrder(parked.body);

      expect(replay.status).toBe(200);
      expect(replay.json.data).toEqual({ ma_don_hang: parked.body.ma_don_hang, trang_thai: "processed", ly_do_review: null });
      expect(await prisma.order.count({ where: { orderCode: `WEB-${parked.body.ma_don_hang as string}` } })).toBe(1);
    });

    test("still conflicting ⇒ stays needs_review with the new reason and both alert columns reset", async () => {
      const cohort = await seedFullCohort();
      const parked = await park(cohort.code);
      await prisma.websiteOrderInbox.update({
        where: { id: parked.id },
        data: { staffNotifiedAt: new Date(), staffAlertAttemptedAt: new Date() },
      });
      await prisma.cohort.update({ where: { id: cohort.id }, data: { status: "draft", capacity: 10 } });

      const res = await call("POST", `/${parked.id}/xu-ly-lai`, "admin");

      expect(res.status).toBe(200);
      expect(res.json.data).toMatchObject({ trang_thai: "needs_review", ly_do_review: "cohort_not_enrollable", order_id: null });
      const inbox = await prisma.websiteOrderInbox.findUniqueOrThrow({ where: { id: parked.id } });
      expect(inbox).toMatchObject({
        trangThai: "needs_review",
        lyDoReview: "cohort_not_enrollable",
        staffNotifiedAt: null,
        staffAlertAttemptedAt: null,
        orderId: null,
      });
      expect(await prisma.order.count({ where: { orderCode: `WEB-${parked.body.ma_don_hang as string}` } })).toBe(0);
      const audits = await auditRows(parked.id);
      expect(audits.map((a) => [a.action, a.afterState])).toEqual([
        ["web.website_order.reprocess", { trang_thai: "needs_review", ly_do_review: "cohort_not_enrollable", order_id: null }],
      ]);
    });
  });

  describe("inbox row lock", () => {
    /** Holds the inbox row lock in another transaction (as the Zalo alert loop does while sending). */
    async function holdingRowLock<T>(id: bigint, during: () => Promise<T>): Promise<T> {
      return prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM dang_ky.website_order_inbox WHERE id = ${id} FOR UPDATE`;
          return during();
        },
        { timeout: 30_000 },
      );
    }

    /** Resolves once another backend is waiting on a row lock of the inbox table (or after 5 s). */
    async function waitForInboxLockWaiter(): Promise<void> {
      for (let i = 0; i < 100; i += 1) {
        const [row] = await prisma.$queryRaw<Array<{ n: number }>>`
          SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%website_order_inbox%FOR UPDATE%'
        `;
        if ((row?.n ?? 0) > 0) return;
        await new Promise((r) => setTimeout(r, 50));
      }
    }

    test("a lock held past the timeout ⇒ both commands answer 409 CONCURRENT_REQUEST_IN_PROGRESS fast and change nothing", async () => {
      const cohort = await seedFullCohort();
      const parked = await park(cohort.code);
      await prisma.cohort.update({ where: { id: cohort.id }, data: { capacity: 2 } });

      const timed = async (method: string, path: string, body?: unknown) => {
        const started = Date.now();
        const res = await call(method, path, "admin", body);
        return { status: res.status, code: res.json.error?.code, ms: Date.now() - started };
      };
      const [reprocess, resolve] = await holdingRowLock(parked.id, async () => [
        await timed("POST", `/${parked.id}/xu-ly-lai`),
        await timed("POST", `/${parked.id}/da-xu-ly`, { ghi_chu: "Đã xử lý" }),
      ]);

      for (const res of [reprocess, resolve]) {
        expect([res!.status, res!.code]).toEqual([409, "CONCURRENT_REQUEST_IN_PROGRESS"]);
        expect(res!.ms).toBeLessThan(4_500);
      }
      const row = await prisma.websiteOrderInbox.findUniqueOrThrow({ where: { id: parked.id } });
      expect(row).toMatchObject({ trangThai: "needs_review", resolvedAt: null, orderId: null });
      expect(await auditRows(parked.id)).toHaveLength(0);
    }, 30_000);

    test("a lock released within the timeout ⇒ the command waits for it and succeeds", async () => {
      const cohort = await seedFullCohort();
      const parked = await park(cohort.code);

      const { pending } = await holdingRowLock(parked.id, async () => {
        const request = call("POST", `/${parked.id}/da-xu-ly`, "admin", { ghi_chu: "Đã xử lý" });
        await waitForInboxLockWaiter();
        await new Promise((r) => setTimeout(r, 300));
        return { pending: request };
      });
      const res = await pending;

      expect(res.status).toBe(200);
      expect((await prisma.websiteOrderInbox.findUniqueOrThrow({ where: { id: parked.id } })).trangThai).toBe("resolved");
    }, 30_000);
  });

  describe("da-xu-ly", () => {
    test("rejects a missing, blank or over-long note and changes nothing", async () => {
      const cohort = await seedFullCohort();
      const parked = await park(cohort.code);
      for (const body of [{}, { ghi_chu: "" }, { ghi_chu: " \n\t " }, { ghi_chu: "x".repeat(1001) }, { ghi_chu: "ok", extra: 1 }]) {
        const res = await call("POST", `/${parked.id}/da-xu-ly`, "admin", body);
        expect([JSON.stringify(body).slice(0, 30), res.status, res.json.error?.code]).toEqual([JSON.stringify(body).slice(0, 30), 400, "VALIDATION_FAILED"]);
      }
      const row = await prisma.websiteOrderInbox.findUniqueOrThrow({ where: { id: parked.id } });
      expect(row).toMatchObject({ trangThai: "needs_review", resolvedAt: null, resolvedBy: null, ghiChuXuLy: null });
      expect(await auditRows(parked.id)).toHaveLength(0);
    });

    test("resolves with the trimmed note, the actor and an audit row; a second call is 409", async () => {
      const cohort = await seedFullCohort();
      const parked = await park(cohort.code);

      const res = await call("POST", `/${parked.id}/da-xu-ly`, "admin", { ghi_chu: "  Đã hoàn tiền cho khách  " });

      expect(res.status).toBe(200);
      expect(res.json.data).toMatchObject({ trang_thai: "resolved", ly_do_review: "cohort_full", order_id: null });
      const row = await prisma.websiteOrderInbox.findUniqueOrThrow({ where: { id: parked.id } });
      expect(row).toMatchObject({ trangThai: "resolved", lyDoReview: "cohort_full", resolvedBy: adminId, ghiChuXuLy: "Đã hoàn tiền cho khách" });
      expect(row.resolvedAt).not.toBeNull();
      const audits = await auditRows(parked.id);
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        actorId: adminId,
        kenh: "web",
        action: "web.website_order.resolve",
        reason: "Đã hoàn tiền cho khách",
        beforeState: { trang_thai: "needs_review", ly_do_review: "cohort_full" },
        afterState: { trang_thai: "resolved", ly_do_review: "cohort_full" },
      });

      const detail = await call("GET", `/${parked.id}`, "admin");
      expect(detail.json.data).toMatchObject({ ghi_chu_xu_ly: "Đã hoàn tiền cho khách", resolved_by: { id: adminId.toString(), ho_ten: "WOA academic_admin" } });

      const again = await call("POST", `/${parked.id}/da-xu-ly`, "admin", { ghi_chu: "lần hai" });
      expect([again.status, again.json.error?.code]).toEqual([409, "INVALID_STATE_TRANSITION"]);
      expect((await call("POST", `/${parked.id}/xu-ly-lai`, "admin")).status).toBe(409);
      expect(await auditRows(parked.id)).toHaveLength(1);
    });

    test("a partner replay of a resolved order still reports needs_review", async () => {
      const cohort = await seedFullCohort();
      const parked = await park(cohort.code);
      expect((await call("POST", `/${parked.id}/da-xu-ly`, "admin", { ghi_chu: "Đã xử lý" })).status).toBe(200);

      const replay = await sendOrder(parked.body);
      expect(replay.status).toBe(200);
      expect(replay.json.data).toEqual({
        ma_don_hang: parked.body.ma_don_hang,
        trang_thai: "needs_review",
        ly_do_review: "cohort_full",
      });
    });
  });
});
