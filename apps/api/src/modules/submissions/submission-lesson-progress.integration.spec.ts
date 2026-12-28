import { PrismaClient } from "@prisma/client";
import { EnrollmentRepository } from "../enrollment/enrollment.repository";
import { EnrollmentService } from "../enrollment/enrollment.service";
import type { AuditWriterService } from "../audit/audit-writer.service";
import type { OutboxWriterService } from "../events/outbox-writer.service";
import { StorageRepository } from "../storage/storage.repository";
import type { R2Client } from "../storage/r2.client";
import { StorageService } from "../storage/storage.service";
import { SubmissionsRepository } from "./submissions.repository";
import { SubmissionsService } from "./submissions.service";

const DATABASE_URL = process.env.DATABASE_URL;

function assertTestDatabase(databaseUrl: string | undefined): asserts databaseUrl is string {
  const databaseName = /\/([^/?]+)(?:\?.*)?$/.exec(databaseUrl ?? "")?.[1];
  if (!databaseName || databaseName === "hnca" || !databaseName.toLowerCase().includes("test")) {
    throw new Error("submission lesson-progress integration test requires an explicitly named test DATABASE_URL.");
  }
}

assertTestDatabase(DATABASE_URL);

const fakeR2Client = {
  createPresignedPutUrl: async () => "https://r2.test.local/put",
  createPresignedGetUrl: async () => "https://r2.test.local/get",
  headObject: async () => null,
} as unknown as R2Client;
const fakeOutbox = { emit: async () => undefined } as unknown as OutboxWriterService;
const fakeAudit = { write: async () => undefined } as unknown as AuditWriterService;
const AUDIT_CONTEXT = { actorId: 0n, kenh: "web", ipAddress: null, userAgent: null } as never;

function makeSubmissionsService(prisma: PrismaClient): SubmissionsService {
  return new SubmissionsService(
    prisma as never,
    new SubmissionsRepository(prisma as never),
    new StorageService(new StorageRepository(prisma as never), fakeR2Client),
    fakeOutbox,
    fakeAudit,
  );
}

describe("T4 — bài nộp/chấm recompute lesson progress trên PostgreSQL thật", () => {
  const prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
  const submissions = makeSubmissionsService(prisma);
  const enrollmentRepo = new EnrollmentRepository(prisma as never);
  const enrollmentService = new EnrollmentService(
    prisma as never,
    enrollmentRepo,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const assignmentIds: bigint[] = [];
  let lessonOrder = 0;
  let courseId: bigint;
  let versionId: bigint;
  let cohortId: bigint;
  let studentId: bigint;
  let trainerId: bigint;
  let enrollmentId: bigint;

  async function createAssignment(input: {
    completionPolicy: "video_and_submission" | "submission_passed";
    hasVideo: boolean;
  }): Promise<{ assignmentId: bigint; lessonId: bigint }> {
    lessonOrder += 1;
    const lesson = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionId,
        orderIndex: lessonOrder,
        title: `T4 lesson ${lessonOrder}`,
        videoId: input.hasVideo ? `t4-video-${suffix}-${lessonOrder}` : null,
        completionPolicy: input.completionPolicy,
        assignment: {
          create: {
            title: `T4 assignment ${lessonOrder}`,
            promptMarkdown: "Nộp bài T4.",
            maxAttempts: 2,
          },
        },
      },
      include: { assignment: true },
    });
    await prisma.cohortSession.create({
      data: {
        cohortId,
        lessonId: lesson.id,
        sessionDate: new Date(Date.now() - 3 * 60 * 60 * 1000),
        durationMinutes: 120,
        releasePolicy: "manual_open",
        releasedAt: new Date(Date.now() - 60 * 60 * 1000),
        calendarEventUid: `t4-${suffix}-${lessonOrder}@hnca.test`,
      },
    });
    assignmentIds.push(lesson.assignment!.id);
    return { assignmentId: lesson.assignment!.id, lessonId: lesson.id };
  }

  function submit(assignmentId: bigint, text: string) {
    return submissions.submitAssignment(assignmentId, studentId, {
      uploadIds: [],
      submissionText: text,
      externalUrl: null,
      cohortId,
    });
  }

  function review(service: SubmissionsService, submissionId: string, status: "passed" | "needs_revision") {
    return service.reviewSubmission(
      BigInt(submissionId),
      trainerId,
      { status, score: null, feedbackText: "Nhận xét T4." } as never,
      AUDIT_CONTEXT,
    );
  }

  async function progressOf(lessonId: bigint) {
    return prisma.lessonProgress.findUniqueOrThrow({
      where: { enrollmentId_lessonId: { enrollmentId, lessonId } },
    });
  }

  beforeAll(async () => {
    courseId = (await prisma.course.create({
      data: { slug: `t4-progress-${suffix}`, title: "T4 submission progress" },
    })).id;
    versionId = (await prisma.curriculumVersion.create({
      data: { courseId, versionCode: `v1-${suffix}`, title: "T4 version" },
    })).id;
    cohortId = (await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `T4-${suffix}`,
        title: "T4 cohort",
        startDate: new Date(),
        deliveryMode: "self_paced",
      },
    })).id;
    studentId = (await prisma.nguoiDung.create({
      data: {
        email: `t4-student-${suffix}@example.test`,
        hoTen: "T4 student",
        roles: { create: { role: "student" } },
      },
    })).id;
    trainerId = (await prisma.nguoiDung.create({
      data: {
        email: `t4-trainer-${suffix}@example.test`,
        hoTen: "T4 trainer",
        roles: { create: { role: "trainer" } },
      },
    })).id;
    enrollmentId = (await prisma.enrollment.create({
      data: { userId: studentId, cohortId, status: "active", activatedAt: new Date() },
    })).id;
    await prisma.trainerAssignment.create({ data: { trainerId, cohortId, role: "lead_trainer" } });
  });

  afterAll(async () => {
    await prisma.submissionReview.deleteMany({ where: { submission: { enrollmentId } } });
    await prisma.assignmentSubmissionDraft.deleteMany({ where: { enrollmentId } });
    await prisma.assignmentSubmission.deleteMany({ where: { enrollmentId } });
    await prisma.lessonProgress.deleteMany({ where: { enrollmentId } });
    await prisma.cohortSession.deleteMany({ where: { cohortId } });
    await prisma.trainerAssignment.deleteMany({ where: { cohortId } });
    await prisma.enrollment.deleteMany({ where: { id: enrollmentId } });
    await prisma.cohort.deleteMany({ where: { id: cohortId } });
    await prisma.assignment.deleteMany({ where: { id: { in: assignmentIds } } });
    await prisma.lesson.deleteMany({ where: { curriculumVersionId: versionId } });
    await prisma.curriculumVersion.deleteMany({ where: { id: versionId } });
    await prisma.course.deleteMany({ where: { id: courseId } });
    await prisma.userRole.deleteMany({ where: { userId: { in: [studentId, trainerId] } } });
    await prisma.nguoiDung.deleteMany({ where: { id: { in: [studentId, trainerId] } } });
    await prisma.$disconnect();
  });

  test("video_and_submission: video ≥90 rồi nộp bài ⇒ completed và R-02 lessons_completed tăng đúng một", async () => {
    const { assignmentId, lessonId } = await createAssignment({
      completionPolicy: "video_and_submission",
      hasVideo: true,
    });
    const before = await enrollmentRepo.findMyEnrollments(studentId, null);
    const beforeCompleted = before.find((row) => row.id === enrollmentId)?.progress.lessonsCompleted;

    await enrollmentService.recordLessonVideoProgress(studentId, cohortId, lessonId, {
      videoPositionSec: 95,
      videoPercent: 95,
    });
    expect((await progressOf(lessonId)).status).toBe("in_progress");

    await submit(assignmentId, "Bài nộp có video hoàn tất.");
    expect((await progressOf(lessonId)).status).toBe("completed");

    const after = await enrollmentRepo.findMyEnrollments(studentId, null);
    expect(after.find((row) => row.id === enrollmentId)?.progress.lessonsCompleted).toBe(beforeCompleted! + 1);
  });

  test("nộp nháp không tính tín hiệu S", async () => {
    const { assignmentId, lessonId } = await createAssignment({
      completionPolicy: "video_and_submission",
      hasVideo: true,
    });
    await enrollmentService.recordLessonVideoProgress(studentId, cohortId, lessonId, {
      videoPositionSec: 95,
      videoPercent: 95,
    });

    await submissions.putMyAssignmentDraft(studentId, assignmentId, cohortId, {
      attemptsSeen: 0,
      submissionText: "Chỉ là nháp.",
      externalUrl: null,
    });

    expect((await progressOf(lessonId)).status).toBe("in_progress");
    expect(await prisma.assignmentSubmission.count({ where: { enrollmentId, assignmentId } })).toBe(0);
  });

  test("submission_passed: chấm passed ⇒ completed", async () => {
    const { assignmentId, lessonId } = await createAssignment({
      completionPolicy: "submission_passed",
      hasVideo: false,
    });
    const created = await submit(assignmentId, "Chờ chấm passed.");
    expect((await progressOf(lessonId)).status).toBe("in_progress");

    await review(submissions, created.submissionId, "passed");
    expect((await progressOf(lessonId)).status).toBe("completed");
  });

  test("submission_passed: chấm needs_revision ⇒ không completed", async () => {
    const { assignmentId, lessonId } = await createAssignment({
      completionPolicy: "submission_passed",
      hasVideo: false,
    });
    const created = await submit(assignmentId, "Chờ yêu cầu sửa.");

    await review(submissions, created.submissionId, "needs_revision");
    expect((await progressOf(lessonId)).status).toBe("in_progress");
  });

  test("đã completed rồi chấm needs_revision vẫn completed", async () => {
    const { assignmentId, lessonId } = await createAssignment({
      completionPolicy: "video_and_submission",
      hasVideo: true,
    });
    await enrollmentService.recordLessonVideoProgress(studentId, cohortId, lessonId, {
      videoPositionSec: 95,
      videoPercent: 95,
    });
    const created = await submit(assignmentId, "Đủ video và bài nộp.");
    expect((await progressOf(lessonId)).status).toBe("completed");

    await review(submissions, created.submissionId, "needs_revision");
    expect((await progressOf(lessonId)).status).toBe("completed");
  });

  test("song song chấm và báo video ⇒ đúng một lesson_progress completed", async () => {
    const { assignmentId, lessonId } = await createAssignment({
      completionPolicy: "video_and_submission",
      hasVideo: true,
    });
    const created = await submit(assignmentId, "Bài nộp song song.");
    const reviewPrisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    const reviewService = makeSubmissionsService(reviewPrisma);
    try {
      await Promise.all([
        review(reviewService, created.submissionId, "passed"),
        enrollmentService.recordLessonVideoProgress(studentId, cohortId, lessonId, {
          videoPositionSec: 95,
          videoPercent: 95,
        }),
      ]);
    } finally {
      await reviewPrisma.$disconnect();
    }

    const rows = await prisma.lessonProgress.findMany({ where: { enrollmentId, lessonId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "completed", videoPercent: 95 });
  });
});
