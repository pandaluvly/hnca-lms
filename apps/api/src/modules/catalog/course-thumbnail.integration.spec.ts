import "reflect-metadata";
import { Logger, Module } from "@nestjs/common";
import type { INestApplication } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { PrismaClient } from "@prisma/client";
import { Test } from "@nestjs/testing";
import { PrismaModule } from "../../common/database/prisma.module";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaExceptionFilter } from "../../common/filters/hnca-exception.filter";
import { AuthGuard } from "../../common/guards/auth.guard";
import { CohortResourceGuard } from "../../common/guards/cohort-resource.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { AuthService } from "../auth/auth.service";
import { HNCA_AUTH } from "../auth/auth.tokens";
import { SESSION_VERIFIER_PORT, type SessionVerifierPort, type VerifiedSession } from "../auth/session-verifier.port";
import { CohortsService } from "../cohorts/cohorts.service";
import { CoursesController } from "../curriculum/courses.controller";
import { CurriculumRepository } from "../curriculum/curriculum.repository";
import { CurriculumService } from "../curriculum/curriculum.service";
import type { AdminCourseResponseDto } from "../curriculum/curriculum.types";
import { EnrollmentRepository } from "../enrollment/enrollment.repository";
import { EnrollmentService } from "../enrollment/enrollment.service";
import { MeController } from "../me/me.controller";
import { ThuVienAccessService } from "../thu-vien/thu-vien-access.service";
import { NotificationsService } from "../notifications/notifications.service";
import { AdminCoursesController } from "../programs/admin-courses.controller";
import { MAX_COURSE_THUMBNAIL_BYTES } from "../storage/course-thumbnail";
import { StorageService } from "../storage/storage.service";
import { SubmissionsService } from "../submissions/submissions.service";
import { UsersModule } from "../users/users.module";
import { AdminCourseThumbnailController, CatalogController, type CatalogCourseDto } from "./catalog.controller";
import { CatalogRepository, THUMBNAIL_LOCK_TIMEOUT_MS } from "./catalog.repository";

const DATABASE_URL = process.env.DATABASE_URL;
const COOKIE = "hnca-thumbnail-session";
const sessions = new Map<string, VerifiedSession>();
const fakeAuth = { $context: Promise.resolve({ authCookies: { sessionToken: { name: COOKIE } } }) };
const fakeVerifier: SessionVerifierPort = { verifySession: async (token) => sessions.get(token) ?? null };

function assertTestDatabase(url: string | undefined): void {
  const dbName = /\/([^/?]+)(\?.*)?$/.exec(url ?? "")?.[1];
  if (!dbName || dbName === "hnca" || !dbName.toLowerCase().includes("test")) throw new Error("course thumbnail integration requires a test DATABASE_URL");
}
if (!DATABASE_URL) throw new Error("course-thumbnail.integration.spec.ts requires DATABASE_URL; do not skip this test.");
assertTestDatabase(DATABASE_URL);

/** R2 giả: test tự đặt object nào "đã có" trên kho và HEAD trả gì. URL ký mang TTL để kiểm. */
const objects = new Map<string, { sizeBytes: number; contentType: string | null }>();
const headedKeys: string[] = [];
let headFails = false;
let deleteFails = false;
let deleteReturnsEmpty = false;
let deleteDelayMs = 0;
const deletedKeys: string[] = [];
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  return { promise: new Promise<void>((done) => { resolve = done; }), resolve };
}
let deleteBlock: { key: string; started: ReturnType<typeof deferred>; release: ReturnType<typeof deferred> } | null = null;
/** Mọi key đã được ký GET — để chứng minh key lạ không bao giờ tới R2. */
const signedKeys: string[] = [];
const fakeStorage = {
  signDownloadUrl: async (key: string, ttl: number) => {
    signedKeys.push(key);
    return `https://r2.test/get/${key}?ttl=${ttl}`;
  },
  signUploadUrl: async (key: string, contentType: string) => ({
    url: `https://r2.test/put/${key}?ct=${encodeURIComponent(contentType)}`,
    expiresAt: new Date("2026-10-04T10:15:00.000Z"),
  }),
  headObject: async (key: string) => {
    headedKeys.push(key);
    if (headFails) throw new Error("network down");
    return objects.get(key) ?? null;
  },
  deleteObjects: async (keys: readonly string[]) => {
    if (deleteFails) throw new Error("network down");
    deletedKeys.push(...keys);
    const block = deleteBlock;
    if (block !== null && keys.includes(block.key)) {
      block.started.resolve();
      await block.release.promise;
    }
    if (deleteDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, deleteDelayMs));
    if (deleteReturnsEmpty) return [];
    for (const key of keys) objects.delete(key);
    return [...keys];
  },
} as unknown as StorageService;

/**
 * Controller, guard, repository thật trên PostgreSQL; Better Auth và R2 giả. Ba đường đọc có ảnh bìa
 * (`/v1/catalog/courses`, `/v1/me/enrollments`, `/v1/admin/courses`), ba lệnh ảnh bìa của quản trị và
 * `POST /v1/courses` (lệnh tạo khoá không được là đường ghi `thumbnail_key`).
 */
@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), PrismaModule, UsersModule],
  controllers: [CatalogController, AdminCourseThumbnailController, AdminCoursesController, MeController, CoursesController],
  providers: [
    AuthGuard, RbacGuard, CohortResourceGuard, AuthService, CatalogRepository, CurriculumRepository, ThuVienAccessService,
    {
      provide: EnrollmentService,
      useFactory: (prisma: PrismaService) =>
        new EnrollmentService(prisma, new EnrollmentRepository(prisma), {} as never, {} as never, {} as never, {} as never),
      inject: [PrismaService],
    },
    {
      provide: CurriculumService,
      useFactory: (prisma: PrismaService, repo: CurriculumRepository, enrollment: EnrollmentService) =>
        new CurriculumService(prisma, repo, {} as never, {} as never, fakeStorage, enrollment),
      inject: [PrismaService, CurriculumRepository, EnrollmentService],
    },
    { provide: StorageService, useValue: fakeStorage },
    { provide: CohortsService, useValue: {} },
    { provide: SubmissionsService, useValue: {} },
    { provide: NotificationsService, useValue: {} },
    { provide: HNCA_AUTH, useValue: fakeAuth },
    { provide: SESSION_VERIFIER_PORT, useValue: fakeVerifier },
  ],
})
class ThumbnailHarnessModule {}

describe("Ảnh bìa khoá học — ghi thumbnail_key, trả thumbnailUrl (PostgreSQL + guard thật)", () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let baseUrl: string;
  const ids = { courses: [] as bigint[], versions: [] as bigint[], cohorts: [] as bigint[], users: [] as bigint[] };
  let course: bigint, otherCourse: bigint;
  const tokens = { student: "thumb-student", admin: "thumb-admin", superAdmin: "thumb-sa", trainer: "thumb-trainer" };

  async function call(token: string | null, method: string, path: string, body?: unknown) {
    const headers: Record<string, string> = {};
    if (token) headers.Cookie = `${COOKIE}=${token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(`${baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  }
  const dbKey = async (id = course) => (await prisma.course.findUnique({ where: { id }, select: { thumbnailKey: true } }))?.thumbnailKey;
  const catalogUrl = async () =>
    ((await call(tokens.student, "GET", "/v1/catalog/courses")).json.data as CatalogCourseDto[]).find((c) => c.id === Number(course))?.thumbnailUrl;
  const enrollmentUrl = async () =>
    ((await call(tokens.student, "GET", "/v1/me/enrollments")).json.data as Array<{ cohort: { course: { id: number; thumbnailUrl: string | null } } }>)
      .find((e) => e.cohort.course.id === Number(course))?.cohort.course.thumbnailUrl;
  async function adminUrl(): Promise<string | null | undefined> {
    let cursor: string | null = null;
    do {
      const res = await call(tokens.admin, "GET", `/v1/admin/courses?limit=100${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`);
      const row = (res.json.data as AdminCourseResponseDto[]).find((c) => c.id === course.toString());
      if (row) return row.thumbnailUrl;
      cursor = res.json.next_cursor as string | null;
    } while (cursor !== null);
    return undefined;
  }
  async function uploadUrl(token = tokens.admin, body: unknown = { mime_type: "image/png", size_bytes: 1000 }, id = course) {
    return call(token, "POST", `/v1/admin/courses/${id}/anh-bia/upload-url`, body);
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [ThumbnailHarnessModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new HncaExceptionFilter());
    app.setGlobalPrefix("v1");
    await app.init(); await app.listen(0);
    const address = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : address}`;
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    const sfx = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const mkCourse = async (label: string) => {
      const c = await prisma.course.create({ data: { slug: `thumb-${label}-${sfx}`, title: `Khoá ${label}`, hienTrenDanhMuc: true } });
      const v = await prisma.curriculumVersion.create({ data: { courseId: c.id, versionCode: `thumb-${label}-${sfx}`, title: label } });
      ids.courses.push(c.id); ids.versions.push(v.id);
      return { course: c.id, version: v.id };
    };
    const a = await mkCourse("a");
    const b = await mkCourse("b");
    course = a.course; otherCourse = b.course;
    const cohort = await prisma.cohort.create({ data: { courseId: a.course, curriculumVersionId: a.version, code: `THUMB-${sfx}`, title: "Lớp ảnh bìa", startDate: new Date("2026-09-01"), status: "in_progress" } });
    ids.cohorts.push(cohort.id);
    const mk = async (label: string, role: "student" | "academic_admin" | "super_admin" | "trainer") => {
      const u = await prisma.nguoiDung.create({ data: { email: `thumb-${label}-${sfx}@example.test`, hoTen: label, authUserId: `thumb-${label}-${sfx}`, roles: { create: { role } } } });
      ids.users.push(u.id);
      return u;
    };
    const student = await mk("student", "student");
    const admin = await mk("admin", "academic_admin");
    const superAdmin = await mk("sa", "super_admin");
    const trainer = await mk("trainer", "trainer");
    await prisma.enrollment.create({ data: { userId: student.id, cohortId: cohort.id, status: "active", activatedAt: new Date() } });
    for (const [t, u] of [[tokens.student, student], [tokens.admin, admin], [tokens.superAdmin, superAdmin], [tokens.trainer, trainer]] as const) {
      sessions.set(t, { authUserId: u.authUserId!, verifiedEmail: u.email });
    }
  }, 60_000);

  afterEach(async () => {
    objects.clear();
    headedKeys.length = 0;
    signedKeys.length = 0;
    headFails = false;
    deleteFails = false;
    deleteReturnsEmpty = false;
    deleteDelayMs = 0;
    deletedKeys.length = 0;
    deleteBlock?.release.resolve();
    deleteBlock = null;
    await prisma.course.updateMany({ where: { id: { in: ids.courses } }, data: { thumbnailKey: null } });
  });

  afterAll(async () => {
    sessions.clear();
    if (prisma) {
      await prisma.enrollment.deleteMany({ where: { cohortId: { in: ids.cohorts } } });
      await prisma.cohort.deleteMany({ where: { id: { in: ids.cohorts } } });
      await prisma.curriculumVersion.deleteMany({ where: { id: { in: ids.versions } } });
      await prisma.course.deleteMany({ where: { id: { in: ids.courses } } });
      await prisma.userRole.deleteMany({ where: { userId: { in: ids.users } } });
      await prisma.nguoiDung.deleteMany({ where: { id: { in: ids.users } } });
      await prisma.$disconnect();
    }
    if (app) await app.close();
  });

  test("chưa có ảnh bìa: cả ba response trả thumbnailUrl = null", async () => {
    expect(await dbKey()).toBeNull();
    expect(await catalogUrl()).toBeNull();
    expect(await enrollmentUrl()).toBeNull();
    expect(await adminUrl()).toBeNull();
  });

  test("xin URL → PUT lên R2 → gán: ghi thumbnail_key; ba response trả presigned GET TTL 900s; gỡ ảnh về null", async () => {
    const xin = await uploadUrl();
    expect(xin.status).toBe(200);
    const key = xin.json.data.storage_key as string;
    expect(key).toMatch(new RegExp(`^course-thumbnails/${course}/[0-9a-f-]{36}\\.png$`));
    expect(xin.json.data).toEqual({
      upload_url: `https://r2.test/put/${key}?ct=image%2Fpng`,
      storage_key: key,
      expires_at: "2026-10-04T10:15:00.000Z",
      max_size_bytes: MAX_COURSE_THUMBNAIL_BYTES,
    });
    expect(await dbKey()).toBeNull();

    objects.set(key, { sizeBytes: 1000, contentType: "image/png" });
    const gan = await call(tokens.admin, "PUT", `/v1/admin/courses/${course}/anh-bia`, { storage_key: key });
    expect(gan).toEqual({ status: 200, json: { success: true, data: { id: Number(course), thumbnailUrl: `https://r2.test/get/${key}?ttl=900` } } });
    expect(await dbKey()).toBe(key);
    expect(await dbKey(otherCourse)).toBeNull();

    const url = `https://r2.test/get/${key}?ttl=900`;
    expect(await catalogUrl()).toBe(url);
    expect(await enrollmentUrl()).toBe(url);
    expect(await adminUrl()).toBe(url);

    const go = await call(tokens.superAdmin, "DELETE", `/v1/admin/courses/${course}/anh-bia`);
    expect(go).toEqual({ status: 200, json: { success: true, data: { id: Number(course), thumbnailUrl: null } } });
    expect(await dbKey()).toBeNull();
    expect(await catalogUrl()).toBeNull();
    expect(await enrollmentUrl()).toBeNull();
    expect(await adminUrl()).toBeNull();
  });

  test("PUT thay ảnh xoá key cũ; DELETE xoá key đang gán; course chưa có ảnh không gọi xoá", async () => {
    const a = (await uploadUrl()).json.data.storage_key as string;
    const b = (await uploadUrl()).json.data.storage_key as string;
    objects.set(a, { sizeBytes: 1000, contentType: "image/png" });
    objects.set(b, { sizeBytes: 1000, contentType: "image/png" });

    expect((await call(tokens.admin, "PUT", `/v1/admin/courses/${course}/anh-bia`, { storage_key: a })).status).toBe(200);
    expect(deletedKeys).toEqual([]);
    expect((await call(tokens.admin, "PUT", `/v1/admin/courses/${course}/anh-bia`, { storage_key: b })).status).toBe(200);
    expect(deletedKeys).toEqual([a]);
    expect((await call(tokens.superAdmin, "DELETE", `/v1/admin/courses/${course}/anh-bia`)).status).toBe(200);
    expect(deletedKeys).toEqual([a, b]);

    deletedKeys.length = 0;
    expect((await call(tokens.admin, "DELETE", `/v1/admin/courses/${course}/anh-bia`)).status).toBe(200);
    expect(deletedKeys).toEqual([]);
  });

  test("xoá R2 lỗi vẫn trả 200, giữ DB mới và log enum cố định", async () => {
    const a = (await uploadUrl()).json.data.storage_key as string;
    const b = (await uploadUrl()).json.data.storage_key as string;
    objects.set(a, { sizeBytes: 1000, contentType: "image/png" });
    objects.set(b, { sizeBytes: 1000, contentType: "image/png" });
    await call(tokens.admin, "PUT", `/v1/admin/courses/${course}/anh-bia`, { storage_key: a });
    deleteFails = true;
    const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation();
    try {
      expect((await call(tokens.admin, "PUT", `/v1/admin/courses/${course}/anh-bia`, { storage_key: b })).status).toBe(200);
      expect(await dbKey()).toBe(b);
      expect(warn).toHaveBeenCalledWith("course_thumbnail_old_delete_failed");
    } finally {
      warn.mockRestore();
    }
  });

  test("R2 trả thiếu key đã xoá vẫn giữ DB mới và log enum partial", async () => {
    const a = (await uploadUrl()).json.data.storage_key as string;
    const b = (await uploadUrl()).json.data.storage_key as string;
    objects.set(a, { sizeBytes: 1000, contentType: "image/png" });
    objects.set(b, { sizeBytes: 1000, contentType: "image/png" });
    await call(tokens.admin, "PUT", `/v1/admin/courses/${course}/anh-bia`, { storage_key: a });
    deleteReturnsEmpty = true;
    const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation();
    try {
      expect((await call(tokens.admin, "PUT", `/v1/admin/courses/${course}/anh-bia`, { storage_key: b })).status).toBe(200);
      expect(await dbKey()).toBe(b);
      expect(warn).toHaveBeenCalledWith("course_thumbnail_old_delete_partial");
    } finally {
      warn.mockRestore();
    }
  });

  test("xoá R2 chậm hơn timeout mặc định vẫn commit thumbnail_key và không để DB trỏ object đã xoá", async () => {
    const a = (await uploadUrl()).json.data.storage_key as string;
    const b = (await uploadUrl()).json.data.storage_key as string;
    objects.set(a, { sizeBytes: 1000, contentType: "image/png" });
    objects.set(b, { sizeBytes: 1000, contentType: "image/png" });
    expect((await call(tokens.admin, "PUT", `/v1/admin/courses/${course}/anh-bia`, { storage_key: a })).status).toBe(200);

    deleteDelayMs = 5_500;
    expect((await call(tokens.admin, "PUT", `/v1/admin/courses/${course}/anh-bia`, { storage_key: b })).status).toBe(200);
    expect(await dbKey()).toBe(b);
    expect(objects.has(a)).toBe(false);
    expect(objects.has(b)).toBe(true);
  }, 15_000);

  test("row lock quá 5 giây trả 503, không đổi DB và không gọi xoá R2", async () => {
    const a = (await uploadUrl()).json.data.storage_key as string;
    const b = (await uploadUrl()).json.data.storage_key as string;
    objects.set(a, { sizeBytes: 1000, contentType: "image/png" });
    objects.set(b, { sizeBytes: 1000, contentType: "image/png" });
    await prisma.course.update({ where: { id: course }, data: { thumbnailKey: a } });

    const locked = deferred();
    const release = deferred();
    const holder = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM lop_hoc.courses WHERE id = ${course} FOR UPDATE`;
        locked.resolve();
        await release.promise;
      },
      { timeout: 15_000 },
    );
    await locked.promise;
    const releaseTimer = setTimeout(release.resolve, THUMBNAIL_LOCK_TIMEOUT_MS + 1_000);
    try {
      const rejected = await call(tokens.admin, "PUT", `/v1/admin/courses/${course}/anh-bia`, { storage_key: b });
      expect(rejected.status).toBe(503);
      expect(rejected.json.error.code).toBe("UPSTREAM_UNAVAILABLE");
      expect(await dbKey()).toBe(a);
      expect(headedKeys).toEqual([]);
      expect(deletedKeys).toEqual([]);
      expect(objects.has(a)).toBe(true);
      expect(objects.has(b)).toBe(true);
    } finally {
      clearTimeout(releaseTimer);
      release.resolve();
      await holder;
    }
  }, 15_000);

  test("key cũ không thuộc chính course không bao giờ thành lệnh xoá object khác", async () => {
    const foreignKey = `course-thumbnails/${otherCourse}/123e4567-e89b-12d3-a456-426614174000.png`;
    const replacement = (await uploadUrl()).json.data.storage_key as string;
    await prisma.course.update({ where: { id: course }, data: { thumbnailKey: foreignKey } });
    objects.set(replacement, { sizeBytes: 1000, contentType: "image/png" });

    expect((await call(tokens.admin, "PUT", `/v1/admin/courses/${course}/anh-bia`, { storage_key: replacement })).status).toBe(200);
    expect(await dbKey()).toBe(replacement);
    expect(deletedKeys).toEqual([]);
  });

  test("A→B giữ row lock qua xoá: PUT B→A sau đó thấy A đã mất, DB và R2 không lệch", async () => {
    const a = (await uploadUrl()).json.data.storage_key as string;
    const b = (await uploadUrl()).json.data.storage_key as string;
    for (const key of [a, b]) objects.set(key, { sizeBytes: 1000, contentType: "image/png" });
    await call(tokens.admin, "PUT", `/v1/admin/courses/${course}/anh-bia`, { storage_key: a });
    headedKeys.length = 0;
    deleteBlock = { key: a, started: deferred(), release: deferred() };

    const putB = call(tokens.admin, "PUT", `/v1/admin/courses/${course}/anh-bia`, { storage_key: b });
    await deleteBlock.started.promise;
    const putBackToA = call(tokens.admin, "PUT", `/v1/admin/courses/${course}/anh-bia`, { storage_key: a });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(headedKeys).not.toContain(a);

    deleteBlock.release.resolve();
    expect((await putB).status).toBe(200);
    const rejected = await putBackToA;
    expect(rejected.status).toBe(400);
    expect(rejected.json.error.code).toBe("FILE_NOT_VERIFIED_ON_STORAGE");
    expect(await dbKey()).toBe(b);
    expect(objects.has(b)).toBe(true);
    expect(objects.has(a)).toBe(false);
    expect(deletedKeys).toEqual([a]);
  });

  test("xin URL: chỉ jpeg/png/webp, tối đa 5 MiB; course không tồn tại ⇒ 404", async () => {
    for (const mime of ["image/jpeg", "image/webp"]) expect((await uploadUrl(tokens.admin, { mime_type: mime, size_bytes: 10 })).status).toBe(200);
    expect((await uploadUrl(tokens.admin, { mime_type: "image/svg+xml", size_bytes: 10 })).status).toBe(400);
    expect((await uploadUrl(tokens.admin, { mime_type: "image/gif", size_bytes: 10 })).status).toBe(400);
    expect((await uploadUrl(tokens.admin, { mime_type: "image/png", size_bytes: MAX_COURSE_THUMBNAIL_BYTES + 1 })).status).toBe(400);
    expect((await uploadUrl(tokens.admin, { mime_type: "image/png", size_bytes: 0 })).status).toBe(400);
    expect((await uploadUrl(tokens.admin, { mime_type: "image/png", size_bytes: 10, extra: 1 })).status).toBe(400);
    expect((await uploadUrl(tokens.admin, { mime_type: "image/png", size_bytes: 10 }, 999_999_999n)).json.error.code).toBe("COURSE_NOT_FOUND");
  });

  test("gán: key của course khác, key tự chế, file chưa lên R2 / sai loại / quá trần ⇒ 400; R2 lỗi mạng ⇒ 503; không ghi DB", async () => {
    const keyKhac = (await uploadUrl(tokens.admin, { mime_type: "image/png", size_bytes: 10 }, otherCourse)).json.data.storage_key as string;
    objects.set(keyKhac, { sizeBytes: 10, contentType: "image/png" });
    const sai = await call(tokens.admin, "PUT", `/v1/admin/courses/${course}/anh-bia`, { storage_key: keyKhac });
    expect([sai.status, sai.json.error.code]).toEqual([400, "VALIDATION_FAILED"]);
    expect((await call(tokens.admin, "PUT", `/v1/admin/courses/${course}/anh-bia`, { storage_key: `btvn/1/2/3/x.png` })).status).toBe(400);

    const key = (await uploadUrl()).json.data.storage_key as string;
    const gan = () => call(tokens.admin, "PUT", `/v1/admin/courses/${course}/anh-bia`, { storage_key: key });
    expect((await gan()).json.error.code).toBe("FILE_NOT_VERIFIED_ON_STORAGE");
    objects.set(key, { sizeBytes: 10, contentType: "image/gif" });
    expect((await gan()).json.error.code).toBe("FILE_NOT_VERIFIED_ON_STORAGE");
    objects.set(key, { sizeBytes: MAX_COURSE_THUMBNAIL_BYTES + 1, contentType: "image/png" });
    expect((await gan()).json.error.code).toBe("FILE_NOT_VERIFIED_ON_STORAGE");
    objects.set(key, { sizeBytes: 10, contentType: "image/png" });
    headFails = true;
    expect((await gan()).status).toBe(503);
    expect(await dbKey()).toBeNull();
    expect(await dbKey(otherCourse)).toBeNull();
    expect((await call(tokens.admin, "DELETE", "/v1/admin/courses/999999999/anh-bia")).status).toBe(404);
  });

  test("POST /v1/courses không nhận thumbnailKey: gửi kèm ⇒ 400, không tạo khoá; tạo thường ⇒ thumbnail_key null", async () => {
    const slug = `thumb-tao-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const bi = await call(tokens.admin, "POST", "/v1/courses", { slug, title: "Khoá tạo", thumbnailKey: "btvn/1/2/3/bai-nop.pdf" });
    expect([bi.status, bi.json.error.code]).toEqual([400, "VALIDATION_FAILED"]);
    expect(await prisma.course.count({ where: { slug } })).toBe(0);

    const tao = await call(tokens.admin, "POST", "/v1/courses", { slug, title: "Khoá tạo" });
    expect(tao.status).toBe(201);
    const id = BigInt(tao.json.data.id as string);
    ids.courses.push(id);
    expect(tao.json.data.thumbnailKey).toBeNull();
    expect(await dbKey(id)).toBeNull();
  });

  test("thumbnail_key trong DB không thuộc course-thumbnails/<id>/ của chính khoá ⇒ thumbnailUrl null ở cả ba response, không ký GET", async () => {
    const keyKhoaKhac = `course-thumbnails/${otherCourse}/123e4567-e89b-12d3-a456-426614174000.png`;
    const laKeys = [
      "btvn/1/2/3/bai-nop.pdf",
      keyKhoaKhac,
      `course-thumbnails/${course}/../../btvn/1/2/3/bai-nop.png`,
      `course-thumbnails/${course}/123e4567-e89b-12d3-a456-426614174000.pdf`,
      `course-thumbnails/${course}0/123e4567-e89b-12d3-a456-426614174000.png`,
    ];
    for (const key of laKeys) {
      await prisma.course.update({ where: { id: course }, data: { thumbnailKey: key } });
      expect(await catalogUrl()).toBeNull();
      expect(await enrollmentUrl()).toBeNull();
      expect(await adminUrl()).toBeNull();
    }
    expect(signedKeys.filter((k) => laKeys.includes(k))).toEqual([]);

    const dung = `course-thumbnails/${course}/123e4567-e89b-12d3-a456-426614174000.png`;
    await prisma.course.update({ where: { id: course }, data: { thumbnailKey: dung } });
    expect(await catalogUrl()).toBe(`https://r2.test/get/${dung}?ttl=900`);
  });

  test("chỉ quản trị: học viên, giảng viên 403; khách 401; DB không đổi", async () => {
    const key = (await uploadUrl()).json.data.storage_key as string;
    objects.set(key, { sizeBytes: 10, contentType: "image/png" });
    for (const token of [tokens.student, tokens.trainer, null]) {
      const expected = token === null ? 401 : 403;
      expect((await uploadUrl(token as string)).status).toBe(expected);
      expect((await call(token, "PUT", `/v1/admin/courses/${course}/anh-bia`, { storage_key: key })).status).toBe(expected);
      expect((await call(token, "DELETE", `/v1/admin/courses/${course}/anh-bia`)).status).toBe(expected);
    }
    expect(await dbKey()).toBeNull();
  });
});
