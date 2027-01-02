import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import { loadChaosDb01Env } from "../../common/config/chaos-db-01-env";
import { SESSION_VERIFIER_PORT, type SessionVerifierPort, type VerifiedSession } from "../auth/session-verifier.port";

/**
 * `GET /v1/admin/learner-hub-counts` qua `AppModule` thật (dây nối module: `AdminOverviewModule` lấy
 * `WebsiteOrdersAdminService` và `ZaloLinkService` từ module của chúng), PostgreSQL thật; chỉ phần kiểm
 * session của Better Auth là giả. Mỗi số phải bằng đúng số dòng danh sách của trang đích, và tăng đúng
 * bằng số fixture "đang chờ" của chính test, không tăng vì fixture ở trạng thái khác.
 *
 * Ba số là số toàn bảng, mà các file spec khác chạy song song trên cùng DB và tạo/xoá học viên, đơn,
 * yêu cầu Zalo bất cứ lúc nào. Vì vậy mỗi phép so được thử lại tối đa `ATTEMPTS` lần và chỉ cần một cửa
 * sổ không ai chen vào: hàm đếm sai thì lệch ở mọi lần thử, nên phép thử lại không che được lỗi thật.
 */

const ATTEMPTS = 8;

const DATABASE_URL = process.env.DATABASE_URL;
const database = /\/([^/?]+)(?:\?.*)?$/.exec(DATABASE_URL ?? "")?.[1];
if (!DATABASE_URL || !database || database === "hnca" || !database.toLowerCase().includes("test")) {
  throw new Error("learner-hub-counts.integration.spec.ts requires DATABASE_URL for an explicitly named test database.");
}

const SESSION_COOKIE = "learner-hub-counts-test-session";

jest.mock("better-auth", () => ({
  betterAuth: jest.fn(() => ({
    api: {},
    handler: jest.fn(),
    $context: Promise.resolve({ authCookies: { sessionToken: { name: "learner-hub-counts-test-session" } } }),
  })),
}));

jest.mock("@hnca/assistant", () => ({
  ...jest.requireActual("@hnca/assistant"),
  buildSystemPrompt: jest.fn().mockReturnValue("SYSTEM PROMPT (mocked for Jest)"),
  buildAssistantErrorCopy: jest.fn().mockReturnValue("mock: assistant error"),
  WEB_TOOL_DESCRIPTIONS: {},
  WEB_TOOL_NAMES: {},
}));

const tag = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const sessions = new Map<string, VerifiedSession>();
const sessionVerifier: SessionVerifierPort = {
  async verifySession(token) {
    return sessions.get(token) ?? null;
  },
};

interface Counts {
  website_orders_needs_review: number;
  learners_without_class: number;
  zalo_link_requests_pending: number;
}
interface Envelope {
  success?: boolean;
  next_cursor?: string | null;
  data?: unknown;
  error?: { code?: string };
}

describe("GET /v1/admin/learner-hub-counts through AppModule (real PostgreSQL)", () => {
  let app: INestApplication;
  let baseUrl: string;
  let prisma: PrismaClient;
  let savedEnv: Map<string, string | undefined>;
  let cohortId: bigint;
  const consoleSpies: jest.SpyInstance[] = [];
  const created = { users: [] as bigint[], courses: [] as bigint[], versions: [] as bigint[], cohorts: [] as bigint[], inbox: [] as bigint[], zalo: [] as bigint[] };
  let adminId: bigint;

  async function call(path: string, token: string | null): Promise<{ status: number; json: Envelope; cacheControl: string | null }> {
    const headers: Record<string, string> = {};
    if (token) headers.cookie = `${SESSION_COOKIE}=${token}`;
    const response = await fetch(`${baseUrl}/v1${path}`, { headers });
    return { status: response.status, json: (await response.json()) as Envelope, cacheControl: response.headers.get("cache-control") };
  }

  async function counts(): Promise<Counts> {
    const result = await call("/admin/learner-hub-counts", "admin");
    expect(result.status).toBe(200);
    return result.json.data as Counts;
  }

  /** Đi hết cursor của một danh sách đích, trả tổng số dòng. */
  async function listTotal(path: string): Promise<number> {
    let total = 0;
    let cursor: string | null = null;
    let pages = 0;
    do {
      const separator = path.includes("?") ? "&" : "?";
      const result = await call(`${path}${cursor === null ? "" : `${separator}cursor=${encodeURIComponent(cursor)}`}`, "admin");
      expect(result.status).toBe(200);
      total += (result.json.data as unknown[]).length;
      cursor = result.json.next_cursor ?? null;
      pages += 1;
      expect(pages).toBeLessThan(10_000);
    } while (cursor !== null);
    return total;
  }

  async function createUser(label: string, role: string) {
    const user = await prisma.nguoiDung.create({
      data: { email: `lhc-${label}-${tag}@example.test`, hoTen: `LHC ${label}`, authUserId: `lhc-auth-${label}-${tag}`, roles: { create: { role } } },
    });
    created.users.push(user.id);
    return user;
  }

  async function inbox(label: string, data: Record<string, unknown>) {
    const row = await prisma.websiteOrderInbox.create({
      data: { maDonHang: `LHC-${label}-${tag}`, payload: { ma_lop: `LHC-${tag}` }, payloadHash: `hash-${label}-${tag}`, ...data },
    });
    created.inbox.push(row.id);
  }

  async function zaloRequest(label: string, status: "pending" | "approved" | "rejected") {
    const rows = await prisma.$queryRaw<Array<{ id: bigint }>>`
      INSERT INTO he_thong.zalo_link_requests (zalo_user_id, sdt_khai, status, resolved_at, resolved_by)
      VALUES (${`lhc-zalo-${label}-${tag}`}, '0912000111', ${status},
              ${status === "pending" ? null : new Date()}::timestamptz, ${status === "pending" ? null : adminId}::bigint)
      RETURNING id`;
    created.zalo.push(rows[0]!.id);
  }

  beforeAll(async () => {
    const env = loadChaosDb01Env();
    savedEnv = new Map(Object.keys(env).map((key) => [key, process.env[key]]));
    Object.assign(process.env, { ...env, DATABASE_URL });
    for (const method of ["log", "info", "warn", "debug"] as const) {
      consoleSpies.push(jest.spyOn(console, method).mockImplementation(() => undefined));
    }
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });

    for (const [role, token] of [["student", "student"], ["trainer", "trainer"], ["mentor", "mentor"], ["academic_admin", "admin"], ["super_admin", "super"]] as const) {
      const user = await createUser(`actor-${role}`, role);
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
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : address}`;

    const course = await prisma.course.create({ data: { slug: `lhc-${tag}`, title: "LHC course" } });
    const version = await prisma.curriculumVersion.create({ data: { courseId: course.id, versionCode: `lhc-${tag}`, title: "LHC" } });
    const cohort = await prisma.cohort.create({
      data: { courseId: course.id, curriculumVersionId: version.id, code: `LHC-${tag}`, title: "LHC cohort", startDate: new Date() },
    });
    created.courses.push(course.id); created.versions.push(version.id); created.cohorts.push(cohort.id);
    cohortId = cohort.id;
    // Boot cả `AppModule` (thăm dò Qdrant, nạp mọi module) có thể mất vài chục giây trên máy bận.
  }, 180_000);

  /** Một lô fixture, nhãn có hậu tố `batch` để mỗi lần thử là một lô mới. */
  async function addBatch(batch: number) {
    const b = `b${batch}`;
    // Học viên: 2 chưa có lớp (chưa từng ghi danh; chỉ còn ghi danh đã rút), 2 đang có lớp (active, pending),
    // 1 trainer không có ghi danh — chỉ 2 người đầu được đếm.
    await createUser(`never-${b}`, "student");
    const withdrawn = await createUser(`withdrawn-${b}`, "student");
    const active = await createUser(`active-${b}`, "student");
    const pending = await createUser(`pending-${b}`, "student");
    await createUser(`trainer-only-${b}`, "trainer");
    await prisma.enrollment.create({ data: { userId: withdrawn.id, cohortId, status: "withdrawn", activatedAt: new Date() } });
    await prisma.enrollment.create({ data: { userId: active.id, cohortId, status: "active", activatedAt: new Date() } });
    await prisma.enrollment.create({ data: { userId: pending.id, cohortId, status: "pending" } });

    // Đơn website: 2 `needs_review`; `received`, `processed`, `resolved` không được đếm.
    await inbox(`review-1-${b}`, { trangThai: "needs_review", lyDoReview: "cohort_full" });
    await inbox(`review-2-${b}`, { trangThai: "needs_review", lyDoReview: "cohort_not_found" });
    await inbox(`received-${b}`, { trangThai: "received" });
    await inbox(`processed-${b}`, { trangThai: "processed", processedAt: new Date() });
    await inbox(`resolved-${b}`, {
      trangThai: "resolved", lyDoReview: "cohort_full", resolvedAt: new Date(), resolvedBy: adminId, ghiChuXuLy: "Đã gọi học viên",
    });

    // Yêu cầu Zalo: 3 `pending`; `approved`, `rejected` không được đếm.
    await zaloRequest(`p1-${b}`, "pending");
    await zaloRequest(`p2-${b}`, "pending");
    await zaloRequest(`p3-${b}`, "pending");
    await zaloRequest(`ok-${b}`, "approved");
    await zaloRequest(`no-${b}`, "rejected");
  }

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM he_thong.zalo_link_requests WHERE id = ANY(${created.zalo}::bigint[])`.catch(() => undefined);
    await prisma.websiteOrderInbox.deleteMany({ where: { id: { in: created.inbox } } }).catch(() => undefined);
    await prisma.enrollment.deleteMany({ where: { cohortId: { in: created.cohorts } } }).catch(() => undefined);
    await prisma.cohort.deleteMany({ where: { id: { in: created.cohorts } } }).catch(() => undefined);
    await prisma.curriculumVersion.deleteMany({ where: { id: { in: created.versions } } }).catch(() => undefined);
    await prisma.course.deleteMany({ where: { id: { in: created.courses } } }).catch(() => undefined);
    await prisma.userRole.deleteMany({ where: { userId: { in: created.users } } }).catch(() => undefined);
    await prisma.nguoiDung.deleteMany({ where: { id: { in: created.users } } }).catch(() => undefined);
    await prisma.$disconnect();
    await app?.close();
    for (const [key, value] of savedEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    for (const spy of consoleSpies) spy.mockRestore();
  });

  test("mỗi số tăng đúng bằng số fixture đang chờ của test, trạng thái khác không làm tăng", async () => {
    const expected = { website_orders_needs_review: 2, learners_without_class: 2, zalo_link_requests_pending: 3 };
    let delta: Counts | undefined;
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const before = await counts();
      await addBatch(attempt);
      const after = await counts();
      delta = {
        website_orders_needs_review: after.website_orders_needs_review - before.website_orders_needs_review,
        learners_without_class: after.learners_without_class - before.learners_without_class,
        zalo_link_requests_pending: after.zalo_link_requests_pending - before.zalo_link_requests_pending,
      };
      if (JSON.stringify(delta) === JSON.stringify(expected)) break;
    }
    expect(delta).toEqual(expected);
  }, 120_000);

  test("mỗi số bằng đúng số dòng của danh sách ở trang đích", async () => {
    let observed: { first: Counts; lists: Counts; summary: number; last: Counts } | undefined;
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const first = await counts();
      const lists: Counts = {
        website_orders_needs_review: await listTotal("/admin/website-orders?trang_thai=needs_review&limit=100"),
        learners_without_class: await listTotal("/admin/learners-without-class?limit=100"),
        zalo_link_requests_pending: await listTotal("/admin/zalo-link-requests?status=pending"),
      };
      const summary = (((await call("/admin/website-orders/summary", "admin")).json.data) as { needs_review: number }).needs_review;
      const last = await counts();
      observed = { first, lists, summary, last };
      // Chỉ đánh giá cửa sổ mà số đầu và số cuối trùng nhau.
      if (JSON.stringify(first) === JSON.stringify(last) && JSON.stringify(lists) === JSON.stringify(first) && summary === first.website_orders_needs_review) break;
    }
    expect(observed?.lists).toEqual(observed?.first);
    expect(observed?.summary).toBe(observed?.first.website_orders_needs_review);
    expect(observed?.last).toEqual(observed?.first);
  }, 120_000);

  test("shape chỉ có ba số nguyên không âm; không lưu cache", async () => {
    const result = await call("/admin/learner-hub-counts", "super");
    expect(result.status).toBe(200);
    expect(result.cacheControl).toBe("private, no-store");
    expect(Object.keys(result.json.data as object).sort()).toEqual(["learners_without_class", "website_orders_needs_review", "zalo_link_requests_pending"]);
    for (const value of Object.values(result.json.data as Counts)) {
      expect(Number.isInteger(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(0);
    }
  });

  test("cổng vai: không session ⇒ 401; student, trainer, mentor ⇒ 403; academic_admin, super_admin ⇒ 200", async () => {
    expect((await call("/admin/learner-hub-counts", null)).status).toBe(401);
    for (const token of ["student", "trainer", "mentor"]) {
      const result = await call("/admin/learner-hub-counts", token);
      expect(result.status).toBe(403);
      expect(result.json.data).toBeUndefined();
    }
    for (const token of ["admin", "super"]) expect((await call("/admin/learner-hub-counts", token)).status).toBe(200);
  });
});
