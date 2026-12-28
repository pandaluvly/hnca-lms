import { PrismaClient } from "@prisma/client";
import { AssistantStaffToolsRepository } from "./assistant-staff-tools.repository";

const databaseUrl = process.env.DATABASE_URL;

const runWhenDatabase = databaseUrl ? describe : describe.skip;

runWhenDatabase("AssistantStaffToolsRepository — ghi danh theo trạng thái, Postgres thật", () => {
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  const repository = new AssistantStaffToolsRepository(prisma as never);
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const names = {
    active: `Hocvien Active ${suffix}`,
    suspended: `Hocvien Suspended ${suffix}`,
    completed: `Hocvien Completed ${suffix}`,
    withdrawn: `Hocvien Withdrawn ${suffix}`,
    pending: `Hocvien Pending ${suffix}`,
  };
  let courseId: bigint;
  let cohortId: bigint;
  const userIds: bigint[] = [];

  beforeAll(async () => {
    await prisma.$connect();
    const course = await prisma.course.create({ data: { slug: `course-staff-repo-${suffix}`, title: "Course staff repo" } });
    courseId = course.id;
    const curriculumVersion = await prisma.curriculumVersion.create({ data: { courseId, versionCode: `v1-${suffix}`, title: "V1" } });
    const cohort = await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: curriculumVersion.id,
        code: `STAFF-REPO-${suffix}`,
        title: `Lớp staff repo ${suffix}`,
        startDate: new Date("2026-01-01T00:00:00.000Z"),
      },
    });
    cohortId = cohort.id;
    const seeded: Array<[keyof typeof names, string]> = [
      ["active", "active"],
      ["suspended", "suspended"],
      ["completed", "completed"],
      ["withdrawn", "withdrawn"],
      ["pending", "pending"],
    ];
    for (const [key, status] of seeded) {
      const user = await prisma.nguoiDung.create({ data: { email: `staff-repo-${key}-${suffix}@test.local`, hoTen: names[key] } });
      userIds.push(user.id);
      await prisma.enrollment.create({
        data: {
          userId: user.id,
          cohortId,
          status,
          activatedAt: status === "active" || status === "completed" ? new Date() : null,
          completedAt: status === "completed" ? new Date() : null,
        },
      });
    }
  });

  afterAll(async () => {
    await prisma.enrollment.deleteMany({ where: { cohortId } });
    await prisma.cohort.delete({ where: { id: cohortId } });
    await prisma.curriculumVersion.deleteMany({ where: { courseId } });
    await prisma.course.delete({ where: { id: courseId } });
    await prisma.nguoiDung.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  it("listStudents chỉ trả ghi danh active|completed|suspended, bỏ withdrawn và pending", async () => {
    const rows = await repository.listStudents(cohortId);
    expect(rows.map((row) => row.ho_ten).sort()).toEqual([names.active, names.suspended, names.completed].sort());
  });

  it("listStudents vẫn trả ghi danh suspended kèm trạng thái", async () => {
    const rows = await repository.listStudents(cohortId);
    expect(rows.find((row) => row.ho_ten === names.suspended)?.enrollment_status).toBe("suspended");
  });

  it("findStudents không báo học viên đã rút (withdrawn) là thuộc lớp", async () => {
    expect(await repository.findStudents(names.withdrawn)).toEqual([]);
    expect(await repository.findStudents(names.pending)).toEqual([]);
  });

  it("findStudents vẫn tìm thấy học viên active, suspended và completed kèm lớp", async () => {
    for (const name of [names.active, names.suspended, names.completed]) {
      const rows = await repository.findStudents(name);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.cohort_code).toBe(`STAFF-REPO-${suffix}`);
    }
  });
});
