import { PrismaClient } from "@prisma/client";
import { CohortsRepository } from "./cohorts.repository";

const DATABASE_URL = process.env.DATABASE_URL;

function assertTestDatabase(url: string | undefined): void {
  const name = /\/([^/?]+)(?:\?.*)?$/.exec(url ?? "")?.[1];
  if (!name || name === "hnca" || !name.toLowerCase().includes("test")) {
    throw new Error("student-lesson-progress-read-model.integration.spec.ts requires an unambiguous test DATABASE_URL");
  }
}

if (!DATABASE_URL) throw new Error("student-lesson-progress-read-model.integration.spec.ts requires DATABASE_URL");
assertTestDatabase(DATABASE_URL);

describe("student lesson progress read model — PostgreSQL thật", () => {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let prisma: PrismaClient;
  let repo: CohortsRepository;
  let courseId: bigint;
  let versionId: bigint;
  let selfPacedCohortId: bigint;
  let liveCohortId: bigint;
  let selfPacedStudentId: bigint;
  let liveStudentId: bigint;
  let selfPacedEnrollmentId: bigint;
  let liveEnrollmentId: bigint;

  async function createLesson(input: {
    cohortId: bigint;
    orderIndex: number;
    policy: "video_only" | "video_and_submission" | "submission_passed" | "manual";
    video: boolean;
    assignment: boolean;
  }) {
    const lesson = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionId,
        orderIndex: input.orderIndex,
        title: `Read model ${input.orderIndex}`,
        completionPolicy: input.policy,
        videoId: input.video ? `video-${suffix}-${input.orderIndex}` : null,
        assignment: input.assignment ? { create: { title: `Assignment ${input.orderIndex}`, promptMarkdown: "Nộp bài." } } : undefined,
      },
      include: { assignment: true },
    });
    const session = await prisma.cohortSession.create({
      data: {
        cohortId: input.cohortId,
        lessonId: lesson.id,
        sessionDate: new Date("2026-10-01T00:00:00.000Z"),
        calendarEventUid: `read-model-${suffix}-${input.cohortId}-${input.orderIndex}@hnca.test`,
        releasedAt: new Date("2026-09-01T00:00:00.000Z"),
      },
    });
    return { lesson, session };
  }

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    repo = new CohortsRepository(prisma as never);
    courseId = (await prisma.course.create({ data: { slug: `read-model-${suffix}`, title: "Read model" } })).id;
    versionId = (await prisma.curriculumVersion.create({
      data: { courseId, versionCode: `v-${suffix}`, title: "Version" },
    })).id;
    selfPacedCohortId = (await prisma.cohort.create({
      data: { courseId, curriculumVersionId: versionId, code: `RM-SP-${suffix}`, title: "Self paced", startDate: new Date(), deliveryMode: "self_paced" },
    })).id;
    liveCohortId = (await prisma.cohort.create({
      data: { courseId, curriculumVersionId: versionId, code: `RM-LIVE-${suffix}`, title: "Live", startDate: new Date(), deliveryMode: "live" },
    })).id;
    selfPacedStudentId = (await prisma.nguoiDung.create({ data: { email: `read-sp-${suffix}@example.test`, hoTen: "Self paced" } })).id;
    liveStudentId = (await prisma.nguoiDung.create({ data: { email: `read-live-${suffix}@example.test`, hoTen: "Live" } })).id;
    selfPacedEnrollmentId = (await prisma.enrollment.create({
      data: { userId: selfPacedStudentId, cohortId: selfPacedCohortId, status: "active", activatedAt: new Date() },
    })).id;
    liveEnrollmentId = (await prisma.enrollment.create({
      data: { userId: liveStudentId, cohortId: liveCohortId, status: "active", activatedAt: new Date() },
    })).id;
  });

  afterAll(async () => {
    await prisma.assignmentSubmission.deleteMany({ where: { enrollmentId: { in: [selfPacedEnrollmentId, liveEnrollmentId] } } });
    await prisma.attendanceRecord.deleteMany({ where: { enrollmentId: { in: [selfPacedEnrollmentId, liveEnrollmentId] } } });
    await prisma.lessonProgress.deleteMany({ where: { enrollmentId: { in: [selfPacedEnrollmentId, liveEnrollmentId] } } });
    await prisma.cohortSession.deleteMany({ where: { cohortId: { in: [selfPacedCohortId, liveCohortId] } } });
    await prisma.enrollment.deleteMany({ where: { id: { in: [selfPacedEnrollmentId, liveEnrollmentId] } } });
    await prisma.cohort.deleteMany({ where: { id: { in: [selfPacedCohortId, liveCohortId] } } });
    await prisma.assignment.deleteMany({ where: { lesson: { curriculumVersionId: versionId } } });
    await prisma.lesson.deleteMany({ where: { curriculumVersionId: versionId } });
    await prisma.curriculumVersion.delete({ where: { id: versionId } });
    await prisma.course.delete({ where: { id: courseId } });
    await prisma.nguoiDung.deleteMany({ where: { id: { in: [selfPacedStudentId, liveStudentId] } } });
    await prisma.$disconnect();
  });

  test("R-03 trả trạng thái thật theo từng bài, không suy từ aggregate; bài 2 xong trước vẫn tiếp bài 1", async () => {
    const missingVideo = await createLesson({ cohortId: selfPacedCohortId, orderIndex: 1, policy: "video_only", video: true, assignment: false });
    const completedOutOfOrder = await createLesson({ cohortId: selfPacedCohortId, orderIndex: 2, policy: "video_only", video: true, assignment: false });
    const missingSubmission = await createLesson({ cohortId: selfPacedCohortId, orderIndex: 3, policy: "video_and_submission", video: true, assignment: true });
    const missingPassed = await createLesson({ cohortId: selfPacedCohortId, orderIndex: 4, policy: "submission_passed", video: false, assignment: true });
    const manual = await createLesson({ cohortId: selfPacedCohortId, orderIndex: 5, policy: "manual", video: false, assignment: false });
    const noVideoNoAssignment = await createLesson({ cohortId: selfPacedCohortId, orderIndex: 6, policy: "video_and_submission", video: false, assignment: false });

    await prisma.lessonProgress.create({ data: { enrollmentId: selfPacedEnrollmentId, lessonId: completedOutOfOrder.lesson.id, status: "completed", completedAt: new Date() } });
    await prisma.lessonProgress.create({ data: { enrollmentId: selfPacedEnrollmentId, lessonId: missingSubmission.lesson.id, videoPercent: 95 } });
    await prisma.assignmentSubmission.create({ data: { enrollmentId: selfPacedEnrollmentId, assignmentId: missingPassed.lesson.assignment!.id, attemptNo: 1, submissionText: "Đã nộp", status: "submitted" } });

    const rows = await repo.findStudentSessions(selfPacedStudentId, selfPacedCohortId, 50, null);
    expect(rows.map((row) => ({ order: row.lesson.orderIndex, progress: row.lessonProgress }))).toEqual([
      { order: 1, progress: { status: "not_started", missing: ["video"] } },
      { order: 2, progress: { status: "completed", missing: [] } },
      { order: 3, progress: { status: "in_progress", missing: ["submission"] } },
      { order: 4, progress: { status: "in_progress", missing: ["passed"] } },
      { order: 5, progress: { status: "not_started", missing: ["manual"] } },
      { order: 6, progress: { status: "completed", missing: [] } },
    ]);
    expect(rows.find((row) => row.lessonProgress.status !== "completed")?.lesson.id).toBe(missingVideo.lesson.id);
    expect(manual.session.id).toBeDefined();
    expect(noVideoNoAssignment.session.id).toBeDefined();
  });

  test("lớp live dùng điểm danh thay V và R-40 trả cùng missing", async () => {
    const liveLesson = await createLesson({ cohortId: liveCohortId, orderIndex: 7, policy: "video_only", video: true, assignment: false });
    await prisma.attendanceRecord.create({ data: { enrollmentId: liveEnrollmentId, cohortSessionId: liveLesson.session.id, status: "late" } });

    const [listRow, detail] = await Promise.all([
      repo.findStudentSessions(liveStudentId, liveCohortId, 50, null),
      repo.findStudentSessionDetail(liveStudentId, liveLesson.session.id),
    ]);
    expect(listRow[0]?.lessonProgress).toEqual({ status: "completed", missing: [] });
    expect(detail?.lessonProgress).toEqual({ status: "completed", missing: [] });
  });
});
