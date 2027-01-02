import "reflect-metadata";
import { Module } from "@nestjs/common";
import type { INestApplication } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import { PrismaModule } from "../../common/database/prisma.module";
import { HncaExceptionFilter } from "../../common/filters/hnca-exception.filter";
import { encodeCursor } from "../../common/utils/cursor.util";
import { AuthService } from "../auth/auth.service";
import { HNCA_AUTH } from "../auth/auth.tokens";
import { SESSION_VERIFIER_PORT, type SessionVerifierPort, type VerifiedSession } from "../auth/session-verifier.port";
import { UsersModule } from "../users/users.module";
import { AdminLearnersWithoutClassController, AdminOverviewController } from "./admin-overview.controller";
import { AdminOverviewRepository } from "./admin-overview.repository";
import { AdminOverviewService } from "./admin-overview.service";

/**
 * `GET /v1/admin/learners-without-class` — HTTP thật qua `AuthGuard` + `RbacGuard` thật, đọc PostgreSQL
 * thật. Harness cùng kiểu `admin-overview.integration.spec.ts`. Mỗi ca lọc kết quả về các học viên do
 * chính test tạo, vì DB test dùng chung có thể còn học viên của suite khác.
 */

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL || !/\/[^/?]*test[^/?]*(?:\?.*)?$/i.test(DATABASE_URL) || /\/hnca(?:\?.*)?$/i.test(DATABASE_URL)) {
  throw new Error("learners-without-class.integration.spec.ts requires an explicitly named test DATABASE_URL.");
}

const COOKIE = "hnca-learners-without-class-session";
const sessions = new Map<string, VerifiedSession>();
const fakeAuth = { $context: Promise.resolve({ authCookies: { sessionToken: { name: COOKIE } } }) };
const sessionVerifier: SessionVerifierPort = { async verifySession(token) { return sessions.get(token) ?? null; } };

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), PrismaModule, UsersModule],
  controllers: [AdminOverviewController, AdminLearnersWithoutClassController],
  providers: [
    AuthService, AdminOverviewRepository, AdminOverviewService,
    { provide: HNCA_AUTH, useValue: fakeAuth },
    { provide: SESSION_VERIFIER_PORT, useValue: sessionVerifier },
  ],
})
class LearnersWithoutClassHarnessModule {}

interface Item {
  user_id: string;
  ho_ten: string;
  email: string | null;
  sdt: string | null;
  last_enrollment: { cohort_id: string; cohort_code: string; status: string } | null;
}
type ListBody = { success: boolean; next_cursor?: string | null; data?: Item[]; error?: { code?: string } };

describe("GET /v1/admin/learners-without-class — HTTP + PostgreSQL thật", () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let baseUrl: string;
  const tag = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const tokens = { admin: "lwc-admin", super: "lwc-super", trainer: "lwc-trainer", mentor: "lwc-mentor", student: "lwc-student" };
  const created = { users: [] as bigint[], courses: [] as bigint[], versions: [] as bigint[], cohorts: [] as bigint[] };
  const learner = {} as Record<"never" | "withdrawn" | "suspended" | "twoEnrollments" | "tie" | "active" | "pending" | "trainer", bigint>;
  let cohortX: { id: bigint; code: string };
  let cohortY: { id: bigint; code: string };
  let firstId: bigint;
  const mine = () => new Set(Object.values(learner).map((id) => id.toString()));

  async function createUser(label: string, role: "student" | "trainer" | "academic_admin" | "super_admin" | "mentor") {
    const user = await prisma.nguoiDung.create({
      data: { email: `lwc-${label}-${tag}@example.test`, hoTen: `LWC ${label}`, authUserId: `lwc-auth-${label}-${tag}`, roles: { create: { role } } },
    });
    created.users.push(user.id);
    return user;
  }

  async function createCohort(label: string) {
    const course = await prisma.course.create({ data: { slug: `lwc-${label}-${tag}`, title: `LWC course ${label}` } });
    const version = await prisma.curriculumVersion.create({ data: { courseId: course.id, versionCode: `lwc-${label}-${tag}`, title: `LWC version ${label}` } });
    const cohort = await prisma.cohort.create({
      data: { courseId: course.id, curriculumVersionId: version.id, code: `LWC-${label}-${tag}`, title: `LWC cohort ${label}`, startDate: new Date() },
    });
    created.courses.push(course.id); created.versions.push(version.id); created.cohorts.push(cohort.id);
    return { id: cohort.id, code: cohort.code };
  }

  function enroll(userId: bigint, cohortId: bigint, status: string, enrolledAt: string) {
    return prisma.enrollment.create({
      data: { userId, cohortId, status, enrolledAt: new Date(enrolledAt), activatedAt: status === "pending" ? null : new Date(enrolledAt) },
    });
  }

  async function list(token: string | null, query = "") {
    const headers: Record<string, string> = {};
    if (token) headers.Cookie = `${COOKIE}=${token}`;
    const response = await fetch(`${baseUrl}/v1/admin/learners-without-class${query}`, { headers });
    return { status: response.status, json: (await response.json()) as ListBody };
  }

  async function overviewCount(): Promise<number> {
    const response = await fetch(`${baseUrl}/v1/admin/overview`, { headers: { Cookie: `${COOKIE}=${tokens.admin}` } });
    const body = (await response.json()) as { data: { attention: { learners_without_class: { count: number } } } };
    return body.data.attention.learners_without_class.count;
  }

  /** Đi hết các trang bằng cursor, trả mọi item theo thứ tự nhận được. */
  async function listAll(limit: number, from?: string): Promise<{ items: Item[]; pages: number }> {
    const items: Item[] = [];
    let cursor = from;
    let pages = 0;
    do {
      const result = await list(tokens.admin, `?limit=${limit}${cursor ? `&cursor=${cursor}` : ""}`);
      expect(result.status).toBe(200);
      pages += 1;
      items.push(...result.json.data!);
      cursor = result.json.next_cursor ?? undefined;
      expect(pages).toBeLessThan(10_000);
    } while (cursor);
    return { items, pages };
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [LearnersWithoutClassHarnessModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new HncaExceptionFilter());
    app.setGlobalPrefix("v1", { exclude: ["health", "health/{*path}"] });
    await app.init();
    await app.listen(0);
    const address = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : address}`;
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });

    const actors = [[tokens.admin, "academic_admin"], [tokens.super, "super_admin"], [tokens.trainer, "trainer"], [tokens.mentor, "mentor"], [tokens.student, "student"]] as const;
    for (const [token, role] of actors) {
      const user = await createUser(`actor-${role}`, role);
      sessions.set(token, { authUserId: user.authUserId!, verifiedEmail: user.email });
    }

    cohortX = await createCohort("x");
    cohortY = await createCohort("y");
    const users = {
      never: await createUser("never", "student"),
      withdrawn: await createUser("withdrawn", "student"),
      suspended: await createUser("suspended", "student"),
      twoEnrollments: await createUser("two", "student"),
      tie: await createUser("tie", "student"),
      active: await createUser("active", "student"),
      pending: await createUser("pending", "student"),
      trainer: await createUser("trainer-only", "trainer"),
    };
    for (const [key, user] of Object.entries(users)) learner[key as keyof typeof learner] = user.id;
    firstId = users.never.id;
    await prisma.$executeRaw`UPDATE he_thong.nguoi_dung SET sdt = '0912345678' WHERE id = ${users.withdrawn.id}`;

    await enroll(users.withdrawn.id, cohortX.id, "withdrawn", "2026-03-01T00:00:00.000Z");
    await enroll(users.suspended.id, cohortX.id, "suspended", "2026-03-01T00:00:00.000Z");
    await enroll(users.twoEnrollments.id, cohortX.id, "withdrawn", "2026-02-01T00:00:00.000Z");
    await enroll(users.twoEnrollments.id, cohortY.id, "deferred", "2026-04-01T00:00:00.000Z");
    // Cùng enrolled_at: bản có id lớn hơn là "mới nhất".
    await enroll(users.tie.id, cohortX.id, "completed", "2026-05-01T00:00:00.000Z");
    await enroll(users.tie.id, cohortY.id, "refunded", "2026-05-01T00:00:00.000Z");
    await enroll(users.active.id, cohortX.id, "active", "2026-03-01T00:00:00.000Z");
    await enroll(users.pending.id, cohortX.id, "pending", "2026-03-01T00:00:00.000Z");
  }, 60_000);

  afterAll(async () => {
    await prisma.enrollment.deleteMany({ where: { cohortId: { in: created.cohorts } } }).catch(() => undefined);
    await prisma.cohort.deleteMany({ where: { id: { in: created.cohorts } } }).catch(() => undefined);
    await prisma.curriculumVersion.deleteMany({ where: { id: { in: created.versions } } }).catch(() => undefined);
    await prisma.course.deleteMany({ where: { id: { in: created.courses } } }).catch(() => undefined);
    await prisma.userRole.deleteMany({ where: { userId: { in: created.users } } }).catch(() => undefined);
    await prisma.nguoiDung.deleteMany({ where: { id: { in: created.users } } }).catch(() => undefined);
    await prisma.$disconnect();
    await app.close();
  });

  test("chỉ học viên role student không có ghi danh pending/active; trainer, người đang học, đang chờ bị loại", async () => {
    const { items } = await listAll(100, encodeCursor({ id: firstId - BigInt(1) }));
    const ids = items.map((item) => item.user_id).filter((id) => mine().has(id));
    expect(ids).toEqual([learner.never, learner.withdrawn, learner.suspended, learner.twoEnrollments, learner.tie].map(String));
    for (const excluded of [learner.active, learner.pending, learner.trainer]) expect(ids).not.toContain(excluded.toString());
  });

  test("last_enrollment là ghi danh mới nhất (enrolled_at DESC, id DESC) bất kể trạng thái; chưa từng có lớp ⇒ null", async () => {
    const { items } = await listAll(100, encodeCursor({ id: firstId - BigInt(1) }));
    const byId = new Map(items.map((item) => [item.user_id, item]));

    expect(byId.get(learner.never.toString())).toMatchObject({ ho_ten: "LWC never", sdt: null, last_enrollment: null });
    expect(byId.get(learner.never.toString())!.email).toBe(`lwc-never-${tag}@example.test`);
    expect(byId.get(learner.withdrawn.toString())).toMatchObject({
      sdt: "0912345678",
      last_enrollment: { cohort_id: cohortX.id.toString(), cohort_code: cohortX.code, status: "withdrawn" },
    });
    expect(byId.get(learner.suspended.toString())!.last_enrollment).toEqual({ cohort_id: cohortX.id.toString(), cohort_code: cohortX.code, status: "suspended" });
    expect(byId.get(learner.twoEnrollments.toString())!.last_enrollment).toEqual({ cohort_id: cohortY.id.toString(), cohort_code: cohortY.code, status: "deferred" });
    expect(byId.get(learner.tie.toString())!.last_enrollment).toEqual({ cohort_id: cohortY.id.toString(), cohort_code: cohortY.code, status: "refunded" });
  });

  test("phân trang keyset theo user_id: limit 1 đi hết các trang, không trùng, không sót, tăng dần", async () => {
    const { items, pages } = await listAll(1, encodeCursor({ id: firstId - BigInt(1) }));
    expect(pages).toBeGreaterThanOrEqual(5);
    const ids = items.map((item) => BigInt(item.user_id));
    expect(new Set(ids.map(String)).size).toBe(ids.length);
    expect(ids).toEqual([...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
    expect(ids.filter((id) => mine().has(id.toString()))).toEqual([learner.never, learner.withdrawn, learner.suspended, learner.twoEnrollments, learner.tie]);

    const first = await list(tokens.admin, `?limit=1&cursor=${encodeCursor({ id: firstId - BigInt(1) })}`);
    expect(first.json.data).toHaveLength(1);
    expect(first.json.next_cursor).not.toBeNull();
    const second = await list(tokens.admin, `?limit=1&cursor=${first.json.next_cursor}`);
    expect(second.json.data).toHaveLength(1);
    expect(BigInt(second.json.data![0]!.user_id)).toBeGreaterThan(BigInt(first.json.data![0]!.user_id));
  });

  test("tổng số trong danh sách bằng count của overview (cùng một định nghĩa 'chưa có lớp')", async () => {
    // Cả hai số đếm phủ toàn DB, và suite khác chạy song song tạo/xoá học viên. Chỉ so khi count của
    // overview ngay trước và ngay sau khi duyệt hết danh sách bằng nhau — DB đứng yên trong cửa sổ đó.
    const attempts: Array<{ before: number; list: number; after: number }> = [];
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const before = await overviewCount();
      const { items } = await listAll(100);
      const after = await overviewCount();
      attempts.push({ before, list: items.length, after });
      if (before === after) {
        expect(items.length).toBe(before);
        return;
      }
      await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error(`Không có cửa sổ yên nào để so danh sách với count của overview: ${JSON.stringify(attempts)}`);
  });

  test("limit ngoài 1..100 hoặc cursor hỏng ⇒ 400 VALIDATION_FAILED", async () => {
    for (const query of ["?limit=0", "?limit=101", "?limit=abc", "?cursor=khong-phai-cursor", "?extra=1"]) {
      const result = await list(tokens.admin, query);
      expect(result.status).toBe(400);
      expect(result.json.error?.code).toBe("VALIDATION_FAILED");
    }
  });

  test("vai: academic_admin và super_admin ⇒ 200; trainer/mentor/student ⇒ 403; không cookie ⇒ 401", async () => {
    expect((await list(tokens.admin)).status).toBe(200);
    expect((await list(tokens.super)).status).toBe(200);
    for (const token of [tokens.trainer, tokens.mentor, tokens.student]) {
      const result = await list(token);
      expect(result.status).toBe(403);
      expect(result.json.error?.code).toBe("FORBIDDEN");
    }
    expect((await list(null)).status).toBe(401);
  });
});
