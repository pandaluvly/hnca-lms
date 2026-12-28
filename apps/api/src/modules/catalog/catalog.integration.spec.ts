import "reflect-metadata";
import { Module } from "@nestjs/common";
import type { INestApplication } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { PrismaClient } from "@prisma/client";
import { Test } from "@nestjs/testing";
import { PrismaModule } from "../../common/database/prisma.module";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaExceptionFilter } from "../../common/filters/hnca-exception.filter";
import { AuthGuard } from "../../common/guards/auth.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { AuthService } from "../auth/auth.service";
import { HNCA_AUTH } from "../auth/auth.tokens";
import { SESSION_VERIFIER_PORT, type SessionVerifierPort, type VerifiedSession } from "../auth/session-verifier.port";
import { CurriculumRepository } from "../curriculum/curriculum.repository";
import { EnrollmentRepository } from "../enrollment/enrollment.repository";
import { EnrollmentService } from "../enrollment/enrollment.service";
import { CurriculumService } from "../curriculum/curriculum.service";
import type { AdminCourseResponseDto } from "../curriculum/curriculum.types";
import { AdminCoursesController } from "../programs/admin-courses.controller";
import { StorageService } from "../storage/storage.service";
import { UsersModule } from "../users/users.module";
import { AdminCourseCatalogFlagController, CatalogController, type CatalogCourseDto } from "./catalog.controller";
import { CatalogRepository } from "./catalog.repository";

const DATABASE_URL = process.env.DATABASE_URL;
const COOKIE = "hnca-catalog-session";
const sessions = new Map<string, VerifiedSession>();
const fakeAuth = { $context: Promise.resolve({ authCookies: { sessionToken: { name: COOKIE } } }) };
const fakeVerifier: SessionVerifierPort = { verifySession: async (token) => sessions.get(token) ?? null };
/** Đường đọc có ảnh bìa ký presigned GET; DB test dùng chung có thể có course đã gắn ảnh. */
const fakeStorage = { signDownloadUrl: async (key: string) => `https://r2.test/get/${key}` } as unknown as StorageService;

function assertTestDatabase(url: string | undefined): void {
  const dbName = /\/([^/?]+)(\?.*)?$/.exec(url ?? "")?.[1];
  if (!dbName || dbName === "hnca" || !dbName.toLowerCase().includes("test")) throw new Error("catalog integration requires a test DATABASE_URL");
}
if (!DATABASE_URL) throw new Error("catalog.integration.spec.ts requires DATABASE_URL; do not skip this test.");
assertTestDatabase(DATABASE_URL);

/**
 * Controller, guard, repository thật trên PostgreSQL; chỉ Better Auth là giả. `GET /v1/admin/courses` là
 * R-26 (`AdminCoursesController` của programs); outbox/audit rỗng vì đường đọc đó không chạm tới, storage chỉ ký URL ảnh bìa,
 * `EnrollmentService` chỉ dùng phần đếm chỗ đã chiếm thật.
 */
@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), PrismaModule, UsersModule],
  controllers: [CatalogController, AdminCourseCatalogFlagController, AdminCoursesController],
  providers: [
    AuthGuard, RbacGuard, AuthService, CatalogRepository, CurriculumRepository,
    {
      provide: CurriculumService,
      useFactory: (prisma: PrismaService, repo: CurriculumRepository) =>
        new CurriculumService(
          prisma, repo, {} as never, {} as never, fakeStorage,
          new EnrollmentService(prisma, new EnrollmentRepository(prisma), {} as never, {} as never, {} as never, {} as never),
        ),
      inject: [PrismaService, CurriculumRepository],
    },
    { provide: StorageService, useValue: fakeStorage },
    { provide: HNCA_AUTH, useValue: fakeAuth },
    { provide: SESSION_VERIFIER_PORT, useValue: fakeVerifier },
  ],
})
class CatalogHarnessModule {}

describe("Trang Khóa học — danh mục học viên + công tắc quản trị (PostgreSQL + guard thật)", () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let baseUrl: string;
  const ids = { courses: [] as bigint[], versions: [] as bigint[], cohorts: [] as bigint[], users: [] as bigint[] };
  let courseOn: bigint, courseOff: bigint;
  let coOpen: bigint, coUpcoming: bigint, coRunning: bigint;
  const tokens = { student: "cat-student", other: "cat-other", admin: "cat-admin", trainer: "cat-trainer" };

  async function call(token: string | null, method: string, path: string, body?: unknown) {
    const headers: Record<string, string> = {};
    if (token) headers.Cookie = `${COOKIE}=${token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(`${baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  }
  const myCourses = async (token = tokens.student) =>
    ((await call(token, "GET", "/v1/catalog/courses")).json.data as CatalogCourseDto[]).filter((c) => ids.courses.includes(BigInt(c.id)));

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [CatalogHarnessModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new HncaExceptionFilter());
    app.setGlobalPrefix("v1");
    await app.init(); await app.listen(0);
    const address = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : address}`;
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    const sfx = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const mkCourse = async (label: string, listed: boolean) => {
      const c = await prisma.course.create({ data: { slug: `cat-${label}-${sfx}`, title: `Khoá ${label}`, description: `Giới thiệu ${label}`, hienTrenDanhMuc: listed } });
      const v = await prisma.curriculumVersion.create({ data: { courseId: c.id, versionCode: `cat-${label}-${sfx}`, title: label } });
      ids.courses.push(c.id); ids.versions.push(v.id);
      return { course: c.id, version: v.id };
    };
    const on = await mkCourse("on", true);
    const off = await mkCourse("off", false);
    courseOn = on.course; courseOff = off.course;
    const mkCohort = async (k: { course: bigint; version: bigint }, label: string, status: string, start: string) => {
      const co = await prisma.cohort.create({ data: { courseId: k.course, curriculumVersionId: k.version, code: `CAT-${label}-${sfx}`, title: `Lớp ${label}`, startDate: new Date(start), status } });
      ids.cohorts.push(co.id);
      return co.id;
    };
    coOpen = await mkCohort(on, "open", "enrollment_open", "2026-11-02");
    coUpcoming = await mkCohort(on, "upcoming", "upcoming", "2026-12-07");
    await mkCohort(on, "draft", "draft", "2026-11-01");
    coRunning = await mkCohort(on, "running", "in_progress", "2026-09-01");
    await mkCohort(off, "off", "enrollment_open", "2026-11-03");
    // Giá: lớp mở có giá đang hiệu lực + một giá cũ đã tắt; lớp sắp mở không có giá.
    await prisma.cohortPrice.create({ data: { cohortId: coOpen, priceAmount: "1500000", isActive: false } });
    await prisma.cohortPrice.create({ data: { cohortId: coOpen, priceAmount: "1990000", isActive: true } });

    const mk = async (label: string, role: "student" | "academic_admin" | "trainer") => {
      const u = await prisma.nguoiDung.create({ data: { email: `cat-${label}-${sfx}@example.test`, hoTen: label, authUserId: `cat-${label}-${sfx}`, roles: { create: { role } } } });
      ids.users.push(u.id);
      return u;
    };
    const student = await mk("student", "student");
    const other = await mk("other", "student");
    const admin = await mk("admin", "academic_admin");
    const trainer = await mk("trainer", "trainer");
    // Học viên đang học lớp đang chạy của course bật; người kia chỉ có ghi danh đã kết thúc.
    await prisma.enrollment.create({ data: { userId: student.id, cohortId: coRunning, status: "active", activatedAt: new Date() } });
    await prisma.enrollment.create({ data: { userId: other.id, cohortId: coOpen, status: "completed", activatedAt: new Date() } });
    for (const [t, u] of [[tokens.student, student], [tokens.other, other], [tokens.admin, admin], [tokens.trainer, trainer]] as const) {
      sessions.set(t, { authUserId: u.authUserId!, verifiedEmail: u.email });
    }
  }, 60_000);

  afterAll(async () => {
    sessions.clear();
    if (prisma) {
      await prisma.enrollment.deleteMany({ where: { cohortId: { in: ids.cohorts } } });
      await prisma.cohortPrice.deleteMany({ where: { cohortId: { in: ids.cohorts } } });
      await prisma.cohort.deleteMany({ where: { id: { in: ids.cohorts } } });
      await prisma.curriculumVersion.deleteMany({ where: { id: { in: ids.versions } } });
      await prisma.course.deleteMany({ where: { id: { in: ids.courses } } });
      await prisma.userRole.deleteMany({ where: { userId: { in: ids.users } } });
      await prisma.nguoiDung.deleteMany({ where: { id: { in: ids.users } } });
      await prisma.$disconnect();
    }
    if (app) await app.close();
  });

  test("chỉ course đã bật; chỉ lớp enrollment_open/upcoming; giá is_active hoặc null", async () => {
    const list = await myCourses();
    expect(list.map((c) => c.id)).toEqual([Number(courseOn)]);
    const [c] = list;
    expect(c).toMatchObject({ title: "Khoá on", description: "Giới thiệu on", thumbnailUrl: null });
    expect(c!.cohorts.map((co) => co.id)).toEqual([Number(coOpen), Number(coUpcoming)]);
    expect(c!.cohorts[0]).toEqual({
      id: Number(coOpen), code: expect.stringMatching(/^CAT-open-/), title: "Lớp open", delivery_mode: "live",
      start_date: "2026-11-02", timezone: "Asia/Ho_Chi_Minh", status: "enrollment_open",
      price: { amount: "1990000.00", currency: "VND" },
    });
    expect(c!.cohorts[1]!.price).toBeNull();
    expect(JSON.stringify(list)).not.toMatch(/capacity|email/);
  });

  test("landing_url: theo slug khóa — co-ban có URL landing, slug khác là null", async () => {
    // `courses.slug` UNIQUE và `khao-sat.integration.spec.ts` cũng dùng khóa `co-ban` trên cùng DB test, chạy
    // song song: mượn bản có sẵn (bật cờ danh mục rồi trả lại); chỉ tự tạo khi chưa có, và chỉ xoá khi chưa ai
    // gắn lớp / phiên bản giáo trình vào nó.
    let existing = await prisma.course.findUnique({ where: { slug: "co-ban" }, select: { id: true, hienTrenDanhMuc: true } });
    let created = false;
    if (existing === null) {
      try {
        const c = await prisma.course.create({ data: { slug: "co-ban", title: "Khoá Cơ bản", hienTrenDanhMuc: true } });
        existing = { id: c.id, hienTrenDanhMuc: true };
        created = true;
      } catch {
        existing = await prisma.course.findUnique({ where: { slug: "co-ban" }, select: { id: true, hienTrenDanhMuc: true } });
      }
    }
    const coBan = existing!;
    try {
      if (!coBan.hienTrenDanhMuc) await prisma.course.update({ where: { id: coBan.id }, data: { hienTrenDanhMuc: true } });
      const all = (await call(tokens.student, "GET", "/v1/catalog/courses")).json.data as CatalogCourseDto[];
      expect(all.find((c) => c.id === Number(coBan.id))?.landing_url).toBe("https://coban.hungnghiepcungai.com");
      expect(all.find((c) => c.id === Number(courseOn))?.landing_url).toBeNull();
    } finally {
      if (created) {
        await prisma.$executeRaw`DELETE FROM lop_hoc.courses c WHERE c.id = ${coBan.id}
          AND NOT EXISTS (SELECT 1 FROM lop_hoc.cohorts WHERE course_id = c.id)
          AND NOT EXISTS (SELECT 1 FROM lop_hoc.curriculum_versions WHERE course_id = c.id)`.catch(() => undefined);
      } else if (!coBan.hienTrenDanhMuc) {
        await prisma.course.update({ where: { id: coBan.id }, data: { hienTrenDanhMuc: false } }).catch(() => undefined);
      }
    }
  });

  test("my_cohort_id: chỉ ghi danh active của CHÍNH người hỏi", async () => {
    expect((await myCourses(tokens.student))[0]!.my_cohort_id).toBe(Number(coRunning));
    expect((await myCourses(tokens.other))[0]!.my_cohort_id).toBeNull();
  });

  test("không có vai học viên ⇒ 403; khách ⇒ 401", async () => {
    expect((await call(tokens.trainer, "GET", "/v1/catalog/courses")).status).toBe(403);
    expect((await call(null, "GET", "/v1/catalog/courses")).status).toBe(401);
  });

  /** Đi hết cursor R-26 (`limit=100`), chỉ giữ course của bài này. */
  async function adminCourses(): Promise<AdminCourseResponseDto[]> {
    const all: AdminCourseResponseDto[] = [];
    let cursor: string | null = null;
    do {
      const res = await call(tokens.admin, "GET", `/v1/admin/courses?limit=100${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`);
      expect(res.status).toBe(200);
      expect(res.json).toHaveProperty("next_cursor");
      all.push(...(res.json.data as AdminCourseResponseDto[]));
      cursor = res.json.next_cursor as string | null;
    } while (cursor !== null);
    return all.filter((c) => ids.courses.includes(BigInt(c.id)));
  }

  test("R-26: READ-CACHE-01 — Cache-Control: private, no-store", async () => {
    const res = await fetch(`${baseUrl}/v1/admin/courses?limit=1`, { headers: { Cookie: `${COOKIE}=${tokens.admin}` } });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  test("R-26: một route, phân trang cursor; mỗi dòng có cờ danh mục và số lớp mở/sắp mở", async () => {
    const first = await call(tokens.admin, "GET", "/v1/admin/courses?limit=1");
    expect(first.status).toBe(200);
    expect(first.json.data).toHaveLength(1);
    expect(typeof first.json.next_cursor).toBe("string");
    const second = await call(tokens.admin, "GET", `/v1/admin/courses?limit=1&cursor=${encodeURIComponent(first.json.next_cursor)}`);
    expect(BigInt(second.json.data[0].id)).toBeGreaterThan(BigInt(first.json.data[0].id));

    const mine = await adminCourses();
    expect(mine.map((c) => c.id)).toEqual([courseOn.toString(), courseOff.toString()]);
    expect(mine[0]).toEqual({
      id: courseOn.toString(), slug: expect.stringMatching(/^cat-on-/), title: "Khoá on", description: "Giới thiệu on",
      thumbnailKey: null, thumbnailUrl: null, programId: null, sortOrder: 0, isPublished: true,
      createdAt: expect.any(String), updatedAt: expect.any(String),
      hien_tren_danh_muc: true, open_cohorts: 2,
      // Mọi lớp, theo ngày khai giảng; `completed` của người kia không chiếm chỗ.
      cohorts: [
        expect.objectContaining({ id: coRunning.toString(), status: "in_progress", enrolled_count: 1 }),
        expect.objectContaining({ status: "draft", enrolled_count: 0 }),
        {
          id: coOpen.toString(), code: expect.stringMatching(/^CAT-open-/), title: "Lớp open", status: "enrollment_open",
          delivery_mode: "live", capacity: 30, enrolled_count: 0,
        },
        expect.objectContaining({ id: coUpcoming.toString(), status: "upcoming", enrolled_count: 0 }),
      ],
    });
    expect(mine[1]).toMatchObject({ hien_tren_danh_muc: false, open_cohorts: 1 });
  });

  test("quản trị bật/tắt course: GET admin thấy cờ; bật xong học viên thấy; tắt lại thì mất", async () => {
    const before = await adminCourses();
    expect(before.find((c) => c.id === courseOff.toString())).toMatchObject({ hien_tren_danh_muc: false, open_cohorts: 1 });
    expect(before.find((c) => c.id === courseOn.toString())).toMatchObject({ hien_tren_danh_muc: true, open_cohorts: 2 });

    const on = await call(tokens.admin, "PATCH", `/v1/admin/courses/${courseOff}/danh-muc`, { hien_tren_danh_muc: true });
    expect(on).toEqual({ status: 200, json: { success: true, data: { id: Number(courseOff), hien_tren_danh_muc: true } } });
    expect((await myCourses()).map((c) => c.id)).toEqual([Number(courseOn), Number(courseOff)]);

    expect((await adminCourses()).find((c) => c.id === courseOff.toString())?.hien_tren_danh_muc).toBe(true);
    await call(tokens.admin, "PATCH", `/v1/admin/courses/${courseOff}/danh-muc`, { hien_tren_danh_muc: false });
    expect((await myCourses()).map((c) => c.id)).toEqual([Number(courseOn)]);
    expect((await call(tokens.admin, "PATCH", "/v1/admin/courses/999999999/danh-muc", { hien_tren_danh_muc: true })).status).toBe(404);
    expect((await call(tokens.admin, "PATCH", `/v1/admin/courses/${courseOff}/danh-muc`, { hien_tren_danh_muc: "yes" })).status).toBe(400);
  });

  test("công tắc chỉ cho quản trị: giảng viên, học viên 403; khách 401", async () => {
    for (const token of [tokens.trainer, tokens.student]) {
      expect((await call(token, "GET", "/v1/admin/courses")).status).toBe(403);
      expect((await call(token, "PATCH", `/v1/admin/courses/${courseOff}/danh-muc`, { hien_tren_danh_muc: true })).status).toBe(403);
    }
    expect((await call(null, "GET", "/v1/admin/courses")).status).toBe(401);
    const row = await prisma.course.findUnique({ where: { id: courseOff }, select: { hienTrenDanhMuc: true } });
    expect(row?.hienTrenDanhMuc).toBe(false);
  });
});
