import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import { loadChaosDb01Env } from "../../common/config/chaos-db-01-env";
import { configureHttpApp } from "../../configure-http-app";
import { SESSION_VERIFIER_PORT, type SessionVerifierPort, type VerifiedSession } from "../auth/session-verifier.port";
import { signWebsiteOrder } from "../website-orders/website-order-signature.guard";

/**
 * `audit_logs.ip_address` sau Cloudflare → Traefik → hnca-api, với `TRUST_PROXY_HOPS=2` như PROD.
 *
 * App dựng bằng `AppModule` + `configureHttpApp` (đúng hàm `main.ts` gọi để đặt `trust proxy`), listener
 * TCP thật, PostgreSQL test thật. Socket của request là 127.0.0.1, đóng vai Traefik. Ghi audit qua route
 * quản trị thật `POST /v1/admin/website-orders/:id/da-xu-ly`; chỉ phần kiểm session Better Auth là giả.
 *
 *  - Qua Cloudflare: `X-Forwarded-For: <...>, <edge Cloudflare>` + `CF-Connecting-IP` ⇒ audit ghi `CF-Connecting-IP`,
 *    kể cả khi phần trái của XFF bị bịa (`resolveClientIp`, DC-ip-that-sau-cloudflare §8).
 *  - Qua edge mà thiếu `CF-Connecting-IP` ⇒ `null`, không lấy XFF.
 *  - Request nội bộ không qua Cloudflare: XFF một địa chỉ do Traefik ghi ⇒ audit ghi địa chỉ đó.
 */

const DATABASE_URL = process.env.DATABASE_URL;
const database = /\/([^/?]+)(?:\?.*)?$/.exec(DATABASE_URL ?? "")?.[1];
if (!DATABASE_URL || !database || database === "hnca" || !database.toLowerCase().includes("test")) {
  throw new Error("audit-ip-cloudflare.integration.spec.ts requires DATABASE_URL for an explicitly named test database.");
}

const SESSION_COOKIE = "audit-ip-cloudflare-test-session";

jest.mock("better-auth", () => ({
  betterAuth: jest.fn(() => ({
    api: {},
    handler: jest.fn(),
    $context: Promise.resolve({ authCookies: { sessionToken: { name: "audit-ip-cloudflare-test-session" } } }),
  })),
}));

jest.mock("@hnca/assistant", () => ({
  ...jest.requireActual("@hnca/assistant"),
  buildSystemPrompt: jest.fn().mockReturnValue("SYSTEM PROMPT (mocked for Jest)"),
  buildAssistantErrorCopy: jest.fn().mockReturnValue("mock: assistant error"),
  WEB_TOOL_DESCRIPTIONS: {},
  WEB_TOOL_NAMES: {},
}));

const SECRET = "audit-ip-cloudflare-integration-secret-0123456789";
const CLIENT_IP = "198.51.100.23";
const DIRECT_CLIENT_IP = "198.51.100.24";
const FAKE_IP = "1.2.3.4";
/** Thuộc dải edge Cloudflare 172.64.0.0/13. */
const CLOUDFLARE_EDGE_IP = "172.70.1.1";
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
let seq = 0;
const nextId = (label: string): string => `${label}-${suffix}-${++seq}`;

const sessions = new Map<string, VerifiedSession>();
const sessionVerifier: SessionVerifierPort = {
  async verifySession(token) {
    return sessions.get(token) ?? null;
  },
};

describe("audit_logs.ip_address sau Cloudflare (configureHttpApp thật, PostgreSQL thật)", () => {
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

  /** Một đơn website bị giữ `cohort_full` (lớp sức chứa 1 đã có người), trả id hộp nhận đơn. */
  async function parkOrder(): Promise<bigint> {
    const code = nextId("AIP-COHORT");
    const cohort = await prisma.cohort.create({
      data: { courseId, curriculumVersionId: versionId, code, title: `AIP ${code}`, startDate: new Date(), status: "enrollment_open", capacity: 1 },
    });
    cohortIds.push(cohort.id);
    const holder = await prisma.nguoiDung.create({ data: { email: `aip.seat.${nextId("u")}@gmail.com`, hoTen: "Seat holder" } });
    userIds.push(holder.id);
    await prisma.enrollment.create({ data: { userId: holder.id, cohortId: cohort.id, status: "active", activatedAt: new Date() } });

    const email = `aip.buyer.${nextId("e")}@gmail.com`;
    buyerEmails.push(email);
    const body = {
      ma_don_hang: nextId("AIP"),
      trang_thai: "da_thanh_toan",
      ma_lop: code,
      gia_niem_yet: 2_000_000,
      giam_gia: 0,
      so_tien_da_thanh_toan: 2_000_000,
      phuong_thuc_thanh_toan: "chuyen_khoan",
      thoi_diem_thanh_toan: "2026-10-02T10:00:00+07:00",
      ho_ten: `Người Mua ${suffix} ${seq}`,
      email,
      sdt: `09${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`,
      dong_y_xu_ly_du_lieu: true,
    };
    const raw = JSON.stringify(body);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const res = await fetch(`${baseUrl}/v1/integrations/website/orders`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-hnca-timestamp": timestamp,
        "x-hnca-signature": signWebsiteOrder(SECRET, timestamp, Buffer.from(raw, "utf8")),
      },
      body: raw,
    });
    expect(res.status).toBe(202);
    const row = await prisma.websiteOrderInbox.findUniqueOrThrow({ where: { maDonHang: body.ma_don_hang } });
    expect(row.trangThai).toBe("needs_review");
    return row.id;
  }

  /** Admin đóng đơn qua route thật với `X-Forwarded-For` cho trước, trả `ip_address` của dòng audit. */
  async function resolveWithForwardedFor(xff: string, cfConnectingIp?: string): Promise<string | null> {
    const id = await parkOrder();
    const res = await fetch(`${baseUrl}/v1/admin/website-orders/${id}/da-xu-ly`, {
      method: "POST",
      headers: {
        cookie: `${SESSION_COOKIE}=admin`,
        "content-type": "application/json",
        "x-forwarded-for": xff,
        ...(cfConnectingIp ? { "cf-connecting-ip": cfConnectingIp } : {}),
      },
      body: JSON.stringify({ ghi_chu: "đã xử lý ngoài hệ thống" }),
    });
    expect(res.status).toBe(200);
    const rows = await prisma.auditLog.findMany({ where: { resourceType: "website_order", resourceId: id } });
    expect(rows).toHaveLength(1);
    return rows[0].ipAddress;
  }

  beforeAll(async () => {
    const env = loadChaosDb01Env();
    savedEnv = new Map([...Object.keys(env), "WEBSITE_WEBHOOK_SECRET", "TRUST_PROXY_HOPS"].map((key) => [key, process.env[key]]));
    Object.assign(process.env, { ...env, DATABASE_URL, WEBSITE_WEBHOOK_SECRET: SECRET, TRUST_PROXY_HOPS: "2" });
    for (const method of ["log", "info", "warn", "debug"] as const) {
      consoleSpies.push(jest.spyOn(console, method).mockImplementation(() => undefined));
    }

    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    courseId = (await prisma.course.create({ data: { slug: `aip-course-${suffix}`, title: "AIP course" } })).id;
    versionId = (await prisma.curriculumVersion.create({ data: { courseId, versionCode: `aip-${suffix}`, title: "AIP" } })).id;
    const admin = await prisma.nguoiDung.create({
      data: {
        email: `aip-admin-${suffix}@example.test`,
        hoTen: "AIP admin",
        authUserId: `aip-auth-admin-${suffix}`,
        roles: { create: { role: "academic_admin" } },
      },
    });
    userIds.push(admin.id);
    sessions.set("admin", { authUserId: admin.authUserId as string, verifiedEmail: admin.email });

    const { AppModule, HNCA_APP_OPTIONS } = await import("../../app.module.js");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SESSION_VERIFIER_PORT)
      .useValue(sessionVerifier)
      .compile();
    app = moduleRef.createNestApplication(HNCA_APP_OPTIONS);
    configureHttpApp(app);
    await app.init();
    await app.listen(0, "127.0.0.1");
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

  test("qua Cloudflare: XFF '<client>, <edge>' + CF-Connecting-IP ⇒ audit ghi CF-Connecting-IP", async () => {
    expect(await resolveWithForwardedFor(`${CLIENT_IP}, ${CLOUDFLARE_EDGE_IP}`, CLIENT_IP)).toBe(CLIENT_IP);
  });

  test("qua Cloudflare với XFF bịa ⇒ audit ghi CF-Connecting-IP, không ghi giá trị bịa", async () => {
    expect(await resolveWithForwardedFor(`${FAKE_IP}, ${CLIENT_IP}, ${CLOUDFLARE_EDGE_IP}`, CLIENT_IP)).toBe(CLIENT_IP);
  });

  test("hop Cloudflare mà thiếu CF-Connecting-IP ⇒ audit ghi null, không lấy XFF", async () => {
    expect(await resolveWithForwardedFor(`${FAKE_IP}, ${CLOUDFLARE_EDGE_IP}`)).toBeNull();
  });

  test("request nội bộ không qua Cloudflare: XFF một địa chỉ ⇒ audit ghi đúng địa chỉ đó", async () => {
    expect(await resolveWithForwardedFor(DIRECT_CLIENT_IP)).toBe(DIRECT_CLIENT_IP);
  });
});
