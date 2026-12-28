import { PrismaClient } from "@prisma/client";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { EnrollmentRepository } from "./enrollment.repository";
import { EnrollmentService } from "./enrollment.service";

const DATABASE_URL = process.env.DATABASE_URL;

function assertTestDatabase(databaseUrl: string | undefined): asserts databaseUrl is string {
  const databaseName = /\/([^/?]+)(?:\?.*)?$/.exec(databaseUrl ?? "")?.[1];
  if (!databaseName || databaseName === "hnca" || !databaseName.toLowerCase().includes("test")) {
    throw new Error("lesson video progress integration test requires an explicitly named test DATABASE_URL.");
  }
}

assertTestDatabase(DATABASE_URL);

describe("EnrollmentService.recordLessonVideoProgress — PostgreSQL thật", () => {
  const prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const service = new EnrollmentService(
    prisma as never,
    new EnrollmentRepository(prisma as never),
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  let courseId: bigint;
  let versionId: bigint;
  let otherVersionId: bigint;
  let cohortId: bigint;
  let otherCohortId: bigint;
  let studentId: bigint;
  let otherStudentId: bigint;
  let enrollmentId: bigint;
  let otherEnrollmentId: bigint;
  let releasedLessonId: bigint;
  let unreleasedLessonId: bigint;
  let foreignVersionLessonId: bigint;

  beforeAll(async () => {
    courseId = (await prisma.course.create({
      data: { slug: `lesson-video-progress-${suffix}`, title: "Lesson video progress integration" },
    })).id;
    versionId = (await prisma.curriculumVersion.create({
      data: { courseId, versionCode: `v-${suffix}`, title: "Version" },
    })).id;
    otherVersionId = (await prisma.curriculumVersion.create({
      data: { courseId, versionCode: `other-${suffix}`, title: "Other version" },
    })).id;
    cohortId = (await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `LVP-${suffix}`,
        title: "Video progress",
        startDate: new Date(),
        deliveryMode: "self_paced",
      },
    })).id;
    otherCohortId = (await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `LVP-OTHER-${suffix}`,
        title: "Video progress other cohort",
        startDate: new Date(),
        deliveryMode: "self_paced",
      },
    })).id;
    const [student, otherStudent] = await Promise.all([
      prisma.nguoiDung.create({ data: { email: `lvp-student-${suffix}@example.test`, hoTen: "Student" } }),
      prisma.nguoiDung.create({ data: { email: `lvp-other-${suffix}@example.test`, hoTen: "Other" } }),
    ]);
    studentId = student.id;
    otherStudentId = otherStudent.id;
    enrollmentId = (await prisma.enrollment.create({
      data: { userId: studentId, cohortId, status: "active", activatedAt: new Date("2026-01-01T00:00:00.000Z") },
    })).id;
    otherEnrollmentId = (await prisma.enrollment.create({
      data: { userId: studentId, cohortId: otherCohortId, status: "active", activatedAt: new Date() },
    })).id;

    const [released, unreleased, foreignVersion] = await Promise.all([
      prisma.lesson.create({
        data: {
          curriculumVersionId: versionId,
          orderIndex: 1,
          title: "Released video lesson",
          videoId: `released-${suffix}`,
          completionPolicy: "video_only",
        },
      }),
      prisma.lesson.create({
        data: {
          curriculumVersionId: versionId,
          orderIndex: 2,
          title: "Unreleased video lesson",
          videoId: `unreleased-${suffix}`,
          completionPolicy: "video_only",
        },
      }),
      prisma.lesson.create({
        data: {
          curriculumVersionId: otherVersionId,
          orderIndex: 1,
          title: "Foreign version lesson",
          videoId: `foreign-${suffix}`,
          completionPolicy: "video_only",
        },
      }),
    ]);
    releasedLessonId = released.id;
    unreleasedLessonId = unreleased.id;
    foreignVersionLessonId = foreignVersion.id;
    await prisma.cohortSession.createMany({
      data: [
        {
          cohortId,
          lessonId: releasedLessonId,
          sessionDate: new Date(),
          calendarEventUid: `released-${suffix}@hnca.test`,
          releasedAt: new Date(Date.now() - 60_000),
        },
        {
          cohortId,
          lessonId: unreleasedLessonId,
          sessionDate: new Date(),
          calendarEventUid: `unreleased-${suffix}@hnca.test`,
        },
        {
          cohortId: otherCohortId,
          lessonId: releasedLessonId,
          sessionDate: new Date(),
          calendarEventUid: `other-cohort-unreleased-${suffix}@hnca.test`,
        },
      ],
    });
  });

  afterAll(async () => {
    await prisma.lessonProgress.deleteMany({ where: { enrollmentId: { in: [enrollmentId, otherEnrollmentId] } } });
    await prisma.cohortSession.deleteMany({ where: { cohortId: { in: [cohortId, otherCohortId] } } });
    await prisma.enrollment.deleteMany({ where: { id: { in: [enrollmentId, otherEnrollmentId] } } });
    await prisma.cohort.deleteMany({ where: { id: { in: [cohortId, otherCohortId] } } });
    await prisma.lesson.deleteMany({ where: { curriculumVersionId: { in: [versionId, otherVersionId] } } });
    await prisma.curriculumVersion.deleteMany({ where: { id: { in: [versionId, otherVersionId] } } });
    await prisma.course.delete({ where: { id: courseId } });
    await prisma.nguoiDung.deleteMany({ where: { id: { in: [studentId, otherStudentId] } } });
    await prisma.$disconnect();
  });

  test("hai enrollment cùng version: heartbeat ghi đúng cohort tường minh, dùng GREATEST và recompute trong transaction", async () => {
    const first = await service.recordLessonVideoProgress(studentId, cohortId, releasedLessonId, {
      videoPositionSec: 114,
      videoPercent: 95,
    });
    expect(first).toEqual({
      status: "completed",
      video_percent: 95,
      completed_at: expect.any(String),
    });

    const second = await service.recordLessonVideoProgress(studentId, cohortId, releasedLessonId, {
      videoPositionSec: 3,
      videoPercent: 2,
    });
    expect(second).toEqual({
      status: "completed",
      video_percent: 95,
      completed_at: first.completed_at,
    });
    await service.recordLessonVideoProgress(studentId, cohortId, releasedLessonId, {
      videoPositionSec: 114,
      videoPercent: 95,
    });

    const rows = await prisma.lessonProgress.findMany({
      where: { enrollmentId, lessonId: releasedLessonId },
    });
    expect(rows).toEqual([
      expect.objectContaining({
        status: "completed",
        videoPositionSec: 114,
        videoPercent: 95,
        completedAt: expect.any(Date),
      }),
    ]);
    expect(await prisma.lessonProgress.count({ where: { enrollmentId: otherEnrollmentId, lessonId: releasedLessonId } })).toBe(0);
  });

  test("lesson chưa release trả 409 và không tạo progress", async () => {
    await expect(
      service.recordLessonVideoProgress(studentId, cohortId, unreleasedLessonId, { videoPositionSec: 1, videoPercent: 1 }),
    ).rejects.toMatchObject({ code: "LESSON_NOT_RELEASED" } satisfies Partial<HncaException>);
    expect(await prisma.lessonProgress.count({ where: { enrollmentId, lessonId: unreleasedLessonId } })).toBe(0);
  });

  test("lesson đã release ở lớp khác vẫn trả 409 khi cohort đang xem chưa release", async () => {
    await expect(
      service.recordLessonVideoProgress(studentId, otherCohortId, releasedLessonId, { videoPositionSec: 1, videoPercent: 1 }),
    ).rejects.toMatchObject({ code: "LESSON_NOT_RELEASED" } satisfies Partial<HncaException>);
    expect(await prisma.lessonProgress.count({ where: { enrollmentId: otherEnrollmentId, lessonId: releasedLessonId } })).toBe(0);
  });

  test("người ngoài lớp hoặc lesson thuộc version khác trả 404, không ghi row", async () => {
    await expect(
      service.recordLessonVideoProgress(otherStudentId, cohortId, releasedLessonId, { videoPositionSec: 1, videoPercent: 1 }),
    ).rejects.toMatchObject({ code: "LESSON_NOT_FOUND" } satisfies Partial<HncaException>);
    await expect(
      service.recordLessonVideoProgress(studentId, cohortId, foreignVersionLessonId, { videoPositionSec: 1, videoPercent: 1 }),
    ).rejects.toMatchObject({ code: "LESSON_NOT_FOUND" } satisfies Partial<HncaException>);
    expect(await prisma.lessonProgress.count({ where: { lessonId: foreignVersionLessonId } })).toBe(0);
  });
});
