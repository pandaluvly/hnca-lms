import { PrismaClient } from "@prisma/client";
import { AuditWriterService } from "../audit/audit-writer.service";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { EnrollmentRepository } from "./enrollment.repository";
import { EnrollmentService } from "./enrollment.service";

const DATABASE_URL = process.env.DATABASE_URL;

function assertTestDatabase(databaseUrl: string | undefined): asserts databaseUrl is string {
  const databaseName = /\/([^/?]+)(?:\?.*)?$/.exec(databaseUrl ?? "")?.[1];
  if (!databaseName || databaseName === "hnca" || !databaseName.toLowerCase().includes("test")) {
    throw new Error("manual lesson progress integration test requires an explicitly named test DATABASE_URL.");
  }
}

assertTestDatabase(DATABASE_URL);

describe("EnrollmentService.completeManualLessonProgress — PostgreSQL thật", () => {
  const prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const service = new EnrollmentService(
    prisma as never,
    new EnrollmentRepository(prisma as never),
    {} as never,
    {} as never,
    new AuditWriterService(),
    {} as never,
  );
  const auditContext = (actorId: bigint) => ({ actorId, kenh: "web" as const, ipAddress: null, userAgent: "test" });
  let courseId: bigint;
  let versionId: bigint;
  let foreignVersionId: bigint;
  let cohortId: bigint;
  let otherCohortId: bigint;
  let studentId: bigint;
  let enrollmentId: bigint;
  let otherEnrollmentId: bigint;
  let assignedTrainerId: bigint;
  let wrongTrainerId: bigint;
  let manualLessonId: bigint;
  let unreleasedManualLessonId: bigint;
  let nonManualLessonId: bigint;

  beforeAll(async () => {
    courseId = (await prisma.course.create({ data: { slug: `manual-progress-${suffix}`, title: "Manual progress" } })).id;
    versionId = (await prisma.curriculumVersion.create({ data: { courseId, versionCode: `v-${suffix}`, title: "Version" } })).id;
    foreignVersionId = (await prisma.curriculumVersion.create({ data: { courseId, versionCode: `foreign-${suffix}`, title: "Foreign version" } })).id;
    cohortId = (await prisma.cohort.create({ data: { courseId, curriculumVersionId: versionId, code: `MP-${suffix}`, title: "Manual progress", startDate: new Date(), deliveryMode: "self_paced" } })).id;
    otherCohortId = (await prisma.cohort.create({ data: { courseId, curriculumVersionId: versionId, code: `MP-OTHER-${suffix}`, title: "Other", startDate: new Date(), deliveryMode: "self_paced" } })).id;
    const [student, assignedTrainer, wrongTrainer] = await Promise.all([
      prisma.nguoiDung.create({ data: { email: `mp-student-${suffix}@example.test`, hoTen: "Student" } }),
      prisma.nguoiDung.create({ data: { email: `mp-trainer-${suffix}@example.test`, hoTen: "Assigned trainer" } }),
      prisma.nguoiDung.create({ data: { email: `mp-wrong-${suffix}@example.test`, hoTen: "Wrong trainer" } }),
    ]);
    studentId = student.id;
    assignedTrainerId = assignedTrainer.id;
    wrongTrainerId = wrongTrainer.id;
    enrollmentId = (await prisma.enrollment.create({ data: { userId: studentId, cohortId, status: "active", activatedAt: new Date() } })).id;
    otherEnrollmentId = (await prisma.enrollment.create({ data: { userId: studentId, cohortId: otherCohortId, status: "active", activatedAt: new Date() } })).id;
    await prisma.trainerAssignment.createMany({ data: [
      { trainerId: assignedTrainerId, cohortId },
      { trainerId: wrongTrainerId, cohortId: otherCohortId },
    ] });
    const [manual, unreleasedManual, nonManual] = await Promise.all([
      prisma.lesson.create({ data: { curriculumVersionId: versionId, orderIndex: 1, title: "Manual", completionPolicy: "manual" } }),
      prisma.lesson.create({ data: { curriculumVersionId: versionId, orderIndex: 2, title: "Unreleased manual", completionPolicy: "manual" } }),
      prisma.lesson.create({ data: { curriculumVersionId: versionId, orderIndex: 3, title: "Video", completionPolicy: "video_only", videoId: `video-${suffix}` } }),
    ]);
    manualLessonId = manual.id;
    unreleasedManualLessonId = unreleasedManual.id;
    nonManualLessonId = nonManual.id;
    await prisma.cohortSession.createMany({ data: [
      { cohortId, lessonId: manualLessonId, sessionDate: new Date(), calendarEventUid: `mp-manual-${suffix}`, releasedAt: new Date(Date.now() - 60_000) },
      { cohortId, lessonId: unreleasedManualLessonId, sessionDate: new Date(), calendarEventUid: `mp-unreleased-${suffix}` },
      { cohortId, lessonId: nonManualLessonId, sessionDate: new Date(), calendarEventUid: `mp-video-${suffix}`, releasedAt: new Date(Date.now() - 60_000) },
    ] });
  });

  afterAll(async () => {
    await prisma.lessonProgress.deleteMany({ where: { enrollmentId: { in: [enrollmentId, otherEnrollmentId] } } });
    await prisma.trainerAssignment.deleteMany({ where: { cohortId: { in: [cohortId, otherCohortId] } } });
    await prisma.cohortSession.deleteMany({ where: { cohortId: { in: [cohortId, otherCohortId] } } });
    await prisma.enrollment.deleteMany({ where: { id: { in: [enrollmentId, otherEnrollmentId] } } });
    await prisma.cohort.deleteMany({ where: { id: { in: [cohortId, otherCohortId] } } });
    await prisma.lesson.deleteMany({ where: { curriculumVersionId: versionId } });
    await prisma.curriculumVersion.deleteMany({ where: { id: { in: [versionId, foreignVersionId] } } });
    await prisma.course.delete({ where: { id: courseId } });
    await prisma.$disconnect();
  });

  test("trainer đúng cohort hoàn thành manual, tăng R-02, audit và lặp giữ nguyên completed_at", async () => {
    const before = await service.listMyEnrollments(studentId, null);
    const first = await service.completeManualLessonProgress(cohortId, manualLessonId, enrollmentId, assignedTrainerId, false, auditContext(assignedTrainerId));
    const after = await service.listMyEnrollments(studentId, null);
    expect(first).toEqual({ status: "completed", completed_at: expect.any(String) });
    expect(after.find((row) => row.id === enrollmentId)?.progress.lessonsCompleted)
      .toBe((before.find((row) => row.id === enrollmentId)?.progress.lessonsCompleted ?? 0) + 1);
    const repeat = await service.completeManualLessonProgress(cohortId, manualLessonId, enrollmentId, assignedTrainerId, false, auditContext(assignedTrainerId));
    expect(repeat.completed_at).toBe(first.completed_at);
    expect(await prisma.auditLog.count({ where: { actorId: assignedTrainerId, action: "web.lesson_progress.manual_complete", resourceId: enrollmentId } })).toBe(2);
  });

  test("trainer thuộc cohort khác bị từ chối và không tạo progress", async () => {
    await expect(service.completeManualLessonProgress(cohortId, nonManualLessonId, enrollmentId, wrongTrainerId, false, auditContext(wrongTrainerId)))
      .rejects.toMatchObject({ code: "NOT_ASSIGNED" } satisfies Partial<HncaException>);
    expect(await prisma.lessonProgress.count({ where: { enrollmentId, lessonId: nonManualLessonId } })).toBe(0);
  });

  test("enrollment của cohort khác là 404 và không tạo row", async () => {
    await expect(service.completeManualLessonProgress(cohortId, manualLessonId, otherEnrollmentId, assignedTrainerId, false, auditContext(assignedTrainerId)))
      .rejects.toMatchObject({ code: "LESSON_NOT_FOUND" } satisfies Partial<HncaException>);
    expect(await prisma.lessonProgress.count({ where: { enrollmentId: otherEnrollmentId, lessonId: manualLessonId } })).toBe(0);
  });

  test("admin không cần được phân lớp vẫn hoàn thành manual", async () => {
    const result = await service.completeManualLessonProgress(cohortId, manualLessonId, enrollmentId, wrongTrainerId, true, auditContext(wrongTrainerId));
    expect(result.status).toBe("completed");
  });

  test("lesson ở curriculum version khác là 404 và không tạo row", async () => {
    const foreignLesson = await prisma.lesson.create({ data: { curriculumVersionId: foreignVersionId, orderIndex: 1, title: "Foreign", completionPolicy: "manual" } });
    await expect(service.completeManualLessonProgress(cohortId, foreignLesson.id, enrollmentId, assignedTrainerId, false, auditContext(assignedTrainerId)))
      .rejects.toMatchObject({ code: "LESSON_NOT_FOUND" } satisfies Partial<HncaException>);
    expect(await prisma.lessonProgress.count({ where: { enrollmentId, lessonId: foreignLesson.id } })).toBe(0);
    await prisma.lesson.delete({ where: { id: foreignLesson.id } });
  });

  test("lesson chưa release hoặc không manual bị từ chối và không tạo row", async () => {
    await expect(service.completeManualLessonProgress(cohortId, unreleasedManualLessonId, enrollmentId, assignedTrainerId, false, auditContext(assignedTrainerId)))
      .rejects.toMatchObject({ code: "LESSON_NOT_RELEASED" } satisfies Partial<HncaException>);
    await expect(service.completeManualLessonProgress(cohortId, nonManualLessonId, enrollmentId, assignedTrainerId, false, auditContext(assignedTrainerId)))
      .rejects.toMatchObject({ code: "LESSON_NOT_MANUAL" } satisfies Partial<HncaException>);
    expect(await prisma.lessonProgress.count({ where: { enrollmentId, lessonId: { in: [unreleasedManualLessonId, nonManualLessonId] } } })).toBe(0);
  });
});
