import "reflect-metadata";
import { PrismaClient } from "@prisma/client";
import type { PrismaService } from "../../common/database/prisma.service";
import { EnrollmentRepository } from "../enrollment/enrollment.repository";
import { EnrollmentService } from "../enrollment/enrollment.service";
import { CurriculumRepository } from "./curriculum.repository";
import { CurriculumService } from "./curriculum.service";
import type { StorageService } from "../storage/storage.service";
import type { AdminCourseResponseDto } from "./curriculum.types";

const DATABASE_URL = process.env.DATABASE_URL;

function assertTestDatabase(url: string | undefined): void {
  const dbName = /\/([^/?]+)(\?.*)?$/.exec(url ?? "")?.[1];
  if (!dbName || dbName === "hnca" || !dbName.toLowerCase().includes("test")) {
    throw new Error("admin-course-cohorts integration requires a test DATABASE_URL");
  }
}
if (!DATABASE_URL) throw new Error("admin-course-cohorts.integration.spec.ts requires DATABASE_URL; do not skip this test.");
assertTestDatabase(DATABASE_URL);

/**
 * R-26 (DR D5): mỗi dòng course kèm `cohorts[]`, `enrolled_count` là số chỗ đã chiếm theo INV-006
 * của enrollment (`active`/`suspended` + giữ chỗ còn hạn trong `dang_ky.orders`). PostgreSQL thật;
 * `PrismaClient` bật sự kiện `query` để đếm mọi câu SQL một trang phát ra.
 */
describe("R-26 — cohorts dưới mỗi course quản trị (PostgreSQL thật)", () => {
  let prisma: PrismaClient;
  let service: CurriculumService;
  let queries = 0;
  const sfx = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const ids = {
    programs: [] as bigint[], courses: [] as bigint[], versions: [] as bigint[],
    cohorts: [] as bigint[], users: [] as bigint[], orders: [] as bigint[],
  };
  let courseA: bigint;
  let coSeats: bigint, coSelfPaced: bigint;
  let programOne: bigint, programThree: bigint;
  const threeCourses: bigint[] = [];

  const mkProgram = async (label: string) => {
    const p = await prisma.program.create({ data: { slug: `acc-${label}-${sfx}`, title: `Chương trình ${label}` } });
    ids.programs.push(p.id);
    return p.id;
  };
  const mkCourse = async (label: string, programId: bigint) => {
    const c = await prisma.course.create({ data: { slug: `acc-${label}-${sfx}`, title: `Khoá ${label}`, programId } });
    const v = await prisma.curriculumVersion.create({ data: { courseId: c.id, versionCode: `acc-${label}-${sfx}`, title: label } });
    ids.courses.push(c.id); ids.versions.push(v.id);
    return { course: c.id, version: v.id };
  };
  const mkCohort = async (
    k: { course: bigint; version: bigint },
    label: string,
    opts: { status: string; start: string; capacity?: number },
  ) => {
    const co = await prisma.cohort.create({
      data: {
        courseId: k.course, curriculumVersionId: k.version, code: `ACC-${label}-${sfx}`, title: `Lớp ${label}`,
        startDate: new Date(opts.start), status: opts.status, capacity: opts.capacity ?? 30,
      },
    });
    ids.cohorts.push(co.id);
    return co.id;
  };
  const mkUser = async (label: string) => {
    const u = await prisma.nguoiDung.create({ data: { email: `acc-${label}-${sfx}@example.test`, hoTen: label } });
    ids.users.push(u.id);
    return u.id;
  };
  const enroll = async (cohortId: bigint, label: string, status: string) => {
    const activatedAt = status === "pending" ? null : new Date();
    await prisma.enrollment.create({ data: { userId: await mkUser(label), cohortId, status, activatedAt } });
  };
  const reserve = async (cohortId: bigint, label: string, reservedUntil: Date) => {
    const o = await prisma.order.create({
      data: {
        orderCode: `ACC-${label}-${sfx}`, cohortId, customerName: label, customerEmail: `acc-o-${label}-${sfx}@example.test`,
        customerPhone: "0900000000", listPrice: "1000000", finalAmount: "1000000", status: "pending_payment", reservedUntil,
      },
    });
    ids.orders.push(o.id);
  };

  /** Số câu SQL mà `run` phát ra trên client này. */
  async function countQueries<T>(run: () => Promise<T>): Promise<{ result: T; queries: number }> {
    const before = queries;
    const result = await run();
    return { result, queries: queries - before };
  }

  beforeAll(async () => {
    const client = new PrismaClient({
      datasources: { db: { url: DATABASE_URL } },
      log: [{ emit: "event", level: "query" }],
    });
    client.$on("query", () => { queries += 1; });
    prisma = client;
    const db = prisma as unknown as PrismaService;
    const enrollmentService = new EnrollmentService(
      db, new EnrollmentRepository(db), {} as never, {} as never, {} as never, {} as never,
    );
    // Storage chỉ ký URL ảnh bìa; DB test dùng chung có thể có course đã gắn ảnh.
    const storage = { signDownloadUrl: async (key: string) => `https://r2.test/get/${key}` } as unknown as StorageService;
    service = new CurriculumService(db, new CurriculumRepository(db), {} as never, {} as never, storage, enrollmentService);

    const programA = await mkProgram("a");
    const a = await mkCourse("a", programA);
    courseA = a.course;
    coSeats = await mkCohort(a, "seats", { status: "enrollment_open", start: "2026-11-02", capacity: 25 });
    coSelfPaced = await mkCohort(a, "self", { status: "draft", start: "2026-12-07", capacity: 40 });
    await prisma.$executeRaw`UPDATE lop_hoc.cohorts SET delivery_mode = 'self_paced' WHERE id = ${coSelfPaced}`;
    // Lớp "seats": 1 active + 1 suspended + 1 giữ chỗ còn hạn = 3. Ghi danh `withdrawn` và giữ chỗ đã
    // hết hạn không chiếm chỗ.
    await enroll(coSeats, "active", "active");
    await enroll(coSeats, "suspended", "suspended");
    await enroll(coSeats, "withdrawn", "withdrawn");
    await reserve(coSeats, "live", new Date(Date.now() + 60 * 60 * 1000));
    await reserve(coSeats, "expired", new Date(Date.now() - 60 * 60 * 1000));
    // Lớp tự học: 1 active; `pending` chưa chiếm chỗ.
    await enroll(coSelfPaced, "self-active", "active");
    await enroll(coSelfPaced, "self-pending", "pending");

    programOne = await mkProgram("one");
    await mkCohort(await mkCourse("one", programOne), "one", { status: "enrollment_open", start: "2026-11-03" });
    programThree = await mkProgram("three");
    for (const label of ["t1", "t2", "t3"]) {
      const k = await mkCourse(label, programThree);
      threeCourses.push(k.course);
      await mkCohort(k, `${label}-x`, { status: "enrollment_open", start: "2026-11-04" });
      await mkCohort(k, `${label}-y`, { status: "upcoming", start: "2026-11-05" });
    }
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.order.deleteMany({ where: { id: { in: ids.orders } } });
    await prisma.enrollment.deleteMany({ where: { cohortId: { in: ids.cohorts } } });
    await prisma.cohort.deleteMany({ where: { id: { in: ids.cohorts } } });
    await prisma.curriculumVersion.deleteMany({ where: { id: { in: ids.versions } } });
    await prisma.course.deleteMany({ where: { id: { in: ids.courses } } });
    await prisma.program.deleteMany({ where: { id: { in: ids.programs } } });
    await prisma.nguoiDung.deleteMany({ where: { id: { in: ids.users } } });
    await prisma.$disconnect();
  });

  const rowOf = (rows: AdminCourseResponseDto[], id: bigint) => rows.find((r) => r.id === id.toString());

  it("course có hai lớp trả đủ cả hai, enrolled_count theo số chỗ đã chiếm của INV-006", async () => {
    const page = await service.listAdminCourses(1, courseA - 1n);
    const row = rowOf(page.rows, courseA);
    expect(row?.cohorts).toEqual([
      {
        id: coSeats.toString(), code: `ACC-seats-${sfx}`, title: "Lớp seats", status: "enrollment_open",
        delivery_mode: "live", capacity: 25, enrolled_count: 3,
      },
      {
        id: coSelfPaced.toString(), code: `ACC-self-${sfx}`, title: "Lớp self", status: "draft",
        delivery_mode: "self_paced", capacity: 40, enrolled_count: 1,
      },
    ]);
    // Phân trang R-26 và hai trường của thẻ danh mục giữ nguyên.
    expect(page.nextCursor).toBe(courseA);
    expect(row).toMatchObject({ hien_tren_danh_muc: false, open_cohorts: 1 });
  });

  it("MCP list_courses theo program trả cùng cohorts[]", async () => {
    const rows = await service.listAdminProgramCourses(ids.programs[0]);
    const viaPage = rowOf((await service.listAdminCourses(1, courseA - 1n)).rows, courseA);
    expect(rowOf(rows, courseA)?.cohorts).toEqual(viaPage?.cohorts);
  });

  it("course không có lớp nào trả cohorts rỗng", async () => {
    const empty = await mkCourse("empty", programOne);
    const page = await service.listAdminCourses(1, empty.course - 1n);
    expect(rowOf(page.rows, empty.course)?.cohorts).toEqual([]);
  });

  it("số câu SQL một trang không tăng theo số dòng hay số lớp", async () => {
    const one = await countQueries(() => service.listAdminProgramCourses(programOne));
    const three = await countQueries(() => service.listAdminProgramCourses(programThree));
    expect(one.result.length).toBeGreaterThanOrEqual(1);
    expect(three.result).toHaveLength(3);
    expect(three.result.every((r) => r.cohorts.length === 2)).toBe(true);
    expect(three.queries).toBe(one.queries);

    const small = await countQueries(() => service.listAdminCourses(1, threeCourses[0] - 1n));
    const large = await countQueries(() => service.listAdminCourses(3, threeCourses[0] - 1n));
    expect(large.result.rows.map((r) => r.id)).toContain(threeCourses[1].toString());
    expect(large.queries).toBe(small.queries);
  });
});
