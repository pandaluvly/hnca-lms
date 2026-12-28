import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { PrismaClient } from "@prisma/client";
import { recomputeLessonProgress } from "./lesson-progress.repository";

const DATABASE_URL = process.env.DATABASE_URL;

function assertTestDatabase(databaseUrl: string | undefined): asserts databaseUrl is string {
  const databaseName = /\/([^/?]+)(?:\?.*)?$/.exec(databaseUrl ?? "")?.[1];
  if (!databaseName || databaseName === "hnca" || !databaseName.toLowerCase().includes("test")) {
    throw new Error("lesson progress integration test requires an explicitly named test DATABASE_URL.");
  }
}

assertTestDatabase(DATABASE_URL);

type SubmissionSignal = "none" | "submitted" | "needs_revision" | "passed";
type CompletionPolicy = "video_only" | "video_and_submission" | "submission_passed" | "manual";

describe("recomputeLessonProgress — PostgreSQL thật", () => {
  const prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let courseId: bigint;
  let versionId: bigint;
  let selfPacedCohortId: bigint;
  let liveCohortId: bigint;
  let selfPacedEnrollmentId: bigint;
  let liveEnrollmentId: bigint;
  let orderIndex = 0;

  async function createLesson(input: {
    policy: CompletionPolicy;
    video: boolean;
    assignment: boolean;
    cohortId?: bigint;
  }): Promise<{ lessonId: bigint; assignmentId: bigint | null }> {
    orderIndex += 1;
    const lesson = await prisma.lesson.create({
      data: {
        curriculumVersionId: versionId,
        orderIndex,
        title: `Lesson progress ${orderIndex}`,
        completionPolicy: input.policy,
        videoId: input.video ? `video-${suffix}-${orderIndex}` : null,
        assignment: input.assignment
          ? { create: { title: `Assignment ${orderIndex}`, promptMarkdown: "Nộp bài." } }
          : undefined,
      },
      include: { assignment: true },
    });
    if (input.cohortId) {
      await prisma.cohortSession.create({
        data: {
          cohortId: input.cohortId,
          lessonId: lesson.id,
          sessionDate: new Date(),
          calendarEventUid: `lesson-progress-${suffix}-${orderIndex}@hnca.test`,
        },
      });
    }
    return { lessonId: lesson.id, assignmentId: lesson.assignment?.id ?? null };
  }

  async function addSignals(input: {
    enrollmentId: bigint;
    lessonId: bigint;
    assignmentId: bigint | null;
    video: boolean;
    submission: SubmissionSignal;
  }): Promise<void> {
    if (input.video) {
      await prisma.lessonProgress.upsert({
        where: { enrollmentId_lessonId: { enrollmentId: input.enrollmentId, lessonId: input.lessonId } },
        create: { enrollmentId: input.enrollmentId, lessonId: input.lessonId, videoPercent: 95 },
        update: { videoPercent: 95 },
      });
    }
    if (input.submission !== "none" && input.assignmentId !== null) {
      await prisma.assignmentSubmission.create({
        data: {
          enrollmentId: input.enrollmentId,
          assignmentId: input.assignmentId,
          attemptNo: 1,
          submissionText: "Bài làm hợp lệ.",
          status: input.submission,
        },
      });
    }
  }

  async function recordLiveAttendance(lessonId: bigint, status: "present" | "late" = "present"): Promise<void> {
    const session = await prisma.cohortSession.findFirstOrThrow({ where: { cohortId: liveCohortId, lessonId } });
    await prisma.attendanceRecord.create({
      data: { enrollmentId: liveEnrollmentId, cohortSessionId: session.id, status },
    });
  }

  beforeAll(async () => {
    const course = await prisma.course.create({
      data: { slug: `lesson-progress-${suffix}`, title: "Lesson progress integration" },
    });
    courseId = course.id;
    versionId = (await prisma.curriculumVersion.create({
      data: { courseId, versionCode: `v-${suffix}`, title: "Version" },
    })).id;
    selfPacedCohortId = (await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `LP-SP-${suffix}`,
        title: "Self paced",
        startDate: new Date(),
        deliveryMode: "self_paced",
      },
    })).id;
    liveCohortId = (await prisma.cohort.create({
      data: {
        courseId,
        curriculumVersionId: versionId,
        code: `LP-LIVE-${suffix}`,
        title: "Live",
        startDate: new Date(),
        deliveryMode: "live",
      },
    })).id;
    const [selfPacedUser, liveUser] = await Promise.all([
      prisma.nguoiDung.create({ data: { email: `lp-self-${suffix}@example.test`, hoTen: "Self paced" } }),
      prisma.nguoiDung.create({ data: { email: `lp-live-${suffix}@example.test`, hoTen: "Live" } }),
    ]);
    selfPacedEnrollmentId = (await prisma.enrollment.create({
      data: { userId: selfPacedUser.id, cohortId: selfPacedCohortId, status: "active", activatedAt: new Date() },
    })).id;
    liveEnrollmentId = (await prisma.enrollment.create({
      data: { userId: liveUser.id, cohortId: liveCohortId, status: "active", activatedAt: new Date() },
    })).id;
  });

  afterAll(async () => {
    await prisma.submissionReview.deleteMany({ where: { submission: { enrollment: { cohortId: { in: [selfPacedCohortId, liveCohortId] } } } } });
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
    await prisma.nguoiDung.deleteMany({ where: { email: { contains: suffix } } });
    await prisma.$disconnect();
  });

  const combinations: Array<{ video: boolean; submission: SubmissionSignal }> = [
    { video: false, submission: "none" },
    { video: true, submission: "none" },
    { video: false, submission: "submitted" },
    { video: true, submission: "submitted" },
    { video: false, submission: "passed" },
    { video: true, submission: "passed" },
  ];

  test("repository locks the progress row before reading signals", () => {
    const source = readFileSync(join(__dirname, "lesson-progress.repository.ts"), "utf8");
    expect(source).toMatch(/WHERE enrollment_id = \$\{enrollmentId\} AND lesson_id = \$\{lessonId\}\s+FOR UPDATE/);
  });

  test.each((["video_only", "video_and_submission", "submission_passed", "manual"] as CompletionPolicy[]).flatMap((policy) =>
    combinations.map((signals) => ({ policy, ...signals })),
  ))("bảng quy tắc $policy: V=$video, submission=$submission", async ({ policy, video, submission }) => {
    const { lessonId, assignmentId } = await createLesson({ policy, video: true, assignment: true });
    await addSignals({ enrollmentId: selfPacedEnrollmentId, lessonId, assignmentId, video, submission });
    const actual = await prisma.$transaction((tx) => recomputeLessonProgress(tx, selfPacedEnrollmentId, lessonId));
    const expected = policy === "video_only"
      ? video ? "completed" : submission !== "none" ? "in_progress" : "not_started"
      : policy === "video_and_submission"
        ? video && submission !== "none" ? "completed" : video || submission !== "none" ? "in_progress" : "not_started"
        : policy === "submission_passed"
          ? submission === "passed" ? "completed" : video || submission !== "none" ? "in_progress" : "not_started"
          : video || submission !== "none" ? "in_progress" : "not_started";
    expect(actual.status).toBe(expected);
  });

  const missingComponentCases = [
    { label: "không video, có assignment", video: false, assignment: true },
    { label: "có video, không assignment", video: true, assignment: false },
    { label: "không video, không assignment", video: false, assignment: false },
  ];

  test.each((['self_paced', 'live'] as const).flatMap((deliveryMode) =>
    (["video_only", "video_and_submission", "submission_passed", "manual"] as CompletionPolicy[]).flatMap((policy) =>
      missingComponentCases.map((components) => ({ deliveryMode, policy, ...components })),
    ),
  ))("bảng quy tắc $deliveryMode: $label với $policy", async ({ deliveryMode, policy, video, assignment }) => {
    const enrollmentId = deliveryMode === "live" ? liveEnrollmentId : selfPacedEnrollmentId;
    const { lessonId, assignmentId } = await createLesson({
      policy,
      video,
      assignment,
      cohortId: deliveryMode === "live" ? liveCohortId : undefined,
    });
    if (deliveryMode === "live") {
      await recordLiveAttendance(lessonId);
    } else if (video) {
      await addSignals({ enrollmentId, lessonId, assignmentId, video: true, submission: "none" });
    }

    const actual = await prisma.$transaction((tx) => recomputeLessonProgress(tx, enrollmentId, lessonId));
    const hasSignal = deliveryMode === "live" || video;
    const expected = policy === "video_only"
      ? "completed"
      : policy === "video_and_submission"
        ? assignment ? hasSignal ? "in_progress" : "not_started" : "completed"
        : policy === "submission_passed"
          ? assignment ? hasSignal ? "in_progress" : "not_started" : "completed"
          : hasSignal ? "in_progress" : "not_started";
    expect(actual.status).toBe(expected);
  });

  test("lớp live dùng attendance present hoặc late thay V", async () => {
    const { lessonId } = await createLesson({ policy: "video_only", video: true, assignment: false, cohortId: liveCohortId });
    expect((await prisma.$transaction((tx) => recomputeLessonProgress(tx, liveEnrollmentId, lessonId))).status).toBe("not_started");
    const session = await prisma.cohortSession.findFirstOrThrow({ where: { cohortId: liveCohortId, lessonId } });
    await prisma.attendanceRecord.create({ data: { enrollmentId: liveEnrollmentId, cohortSessionId: session.id, status: "late" } });
    expect((await prisma.$transaction((tx) => recomputeLessonProgress(tx, liveEnrollmentId, lessonId))).status).toBe("completed");
  });

  test("không hạ completed và giữ completed_at", async () => {
    const { lessonId } = await createLesson({ policy: "video_and_submission", video: true, assignment: true });
    const completedAt = new Date("2026-10-05T00:00:00.000Z");
    await prisma.lessonProgress.create({ data: { enrollmentId: selfPacedEnrollmentId, lessonId, status: "completed", completedAt } });
    const result = await prisma.$transaction((tx) => recomputeLessonProgress(tx, selfPacedEnrollmentId, lessonId));
    expect(result).toEqual({ status: "completed", completedAt });
  });

  test("needs_revision đạt S nhưng không đạt passed, và không hạ completed", async () => {
    const revisionCompletes = await createLesson({ policy: "video_and_submission", video: true, assignment: true });
    await addSignals({
      enrollmentId: selfPacedEnrollmentId,
      lessonId: revisionCompletes.lessonId,
      assignmentId: revisionCompletes.assignmentId,
      video: true,
      submission: "needs_revision",
    });
    expect((await prisma.$transaction((tx) => recomputeLessonProgress(tx, selfPacedEnrollmentId, revisionCompletes.lessonId))).status)
      .toBe("completed");

    const revisionDoesNotPass = await createLesson({ policy: "submission_passed", video: false, assignment: true });
    await addSignals({
      enrollmentId: selfPacedEnrollmentId,
      lessonId: revisionDoesNotPass.lessonId,
      assignmentId: revisionDoesNotPass.assignmentId,
      video: false,
      submission: "needs_revision",
    });
    expect((await prisma.$transaction((tx) => recomputeLessonProgress(tx, selfPacedEnrollmentId, revisionDoesNotPass.lessonId))).status)
      .toBe("in_progress");

    const completedAt = new Date("2026-10-05T00:00:00.000Z");
    const stickyCompleted = await createLesson({ policy: "video_and_submission", video: true, assignment: true });
    await prisma.lessonProgress.create({
      data: { enrollmentId: selfPacedEnrollmentId, lessonId: stickyCompleted.lessonId, status: "completed", completedAt },
    });
    await addSignals({
      enrollmentId: selfPacedEnrollmentId,
      lessonId: stickyCompleted.lessonId,
      assignmentId: stickyCompleted.assignmentId,
      video: false,
      submission: "needs_revision",
    });
    expect(await prisma.$transaction((tx) => recomputeLessonProgress(tx, selfPacedEnrollmentId, stickyCompleted.lessonId)))
      .toEqual({ status: "completed", completedAt });
  });

  test("hai recompute song song hợp nhất video và bài nộp từ trạng thái chưa có progress", async () => {
    const { lessonId, assignmentId } = await createLesson({ policy: "video_and_submission", video: true, assignment: true });
    expect(await prisma.lessonProgress.count({ where: { enrollmentId: selfPacedEnrollmentId, lessonId } })).toBe(0);
    const first = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    const second = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    let arrivals = 0;
    let releaseBarrier!: () => void;
    const barrier = new Promise<void>((resolve) => { releaseBarrier = resolve; });
    const waitForPeer = async () => {
      arrivals += 1;
      if (arrivals === 2) releaseBarrier();
      await barrier;
    };
    try {
      const a = first.$transaction(async (tx) => {
        await tx.$executeRaw`
          INSERT INTO lop_hoc.lesson_progress (enrollment_id, lesson_id, video_percent)
          VALUES (${selfPacedEnrollmentId}, ${lessonId}, 95)
          ON CONFLICT (enrollment_id, lesson_id) DO UPDATE
          SET video_percent = GREATEST(lop_hoc.lesson_progress.video_percent, EXCLUDED.video_percent)
        `;
        await waitForPeer();
        return recomputeLessonProgress(tx, selfPacedEnrollmentId, lessonId);
      });
      const b = second.$transaction(async (tx) => {
        await tx.assignmentSubmission.create({
          data: { enrollmentId: selfPacedEnrollmentId, assignmentId: assignmentId!, attemptNo: 1, submissionText: "Song song." },
        });
        await waitForPeer();
        return recomputeLessonProgress(tx, selfPacedEnrollmentId, lessonId);
      });
      await Promise.all([a, b]);
      const rows = await prisma.lessonProgress.findMany({ where: { enrollmentId: selfPacedEnrollmentId, lessonId } });
      expect(rows).toEqual([expect.objectContaining({ status: "completed", videoPercent: 95, completedAt: expect.any(Date) })]);
    } finally {
      await first.$disconnect();
      await second.$disconnect();
    }
  }, 20_000);

  test("hai recompute song song khóa row đã có trước khi hợp nhất video và bài nộp", async () => {
    const { lessonId, assignmentId } = await createLesson({ policy: "video_and_submission", video: true, assignment: true });
    await prisma.lessonProgress.create({
      data: { enrollmentId: selfPacedEnrollmentId, lessonId, status: "in_progress", videoPercent: 0 },
    });
    const first = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    const second = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    let submissionWritten!: () => void;
    let firstRecomputed!: () => void;
    let secondEnteredRecompute!: () => void;
    let secondBackendReady!: () => void;
    let releaseFirst!: () => void;
    let secondBackendPid: number | undefined;
    const submissionReady = new Promise<void>((resolve) => { submissionWritten = resolve; });
    const firstComputed = new Promise<void>((resolve) => { firstRecomputed = resolve; });
    const secondAtBarrier = new Promise<void>((resolve) => { secondEnteredRecompute = resolve; });
    const secondBackend = new Promise<void>((resolve) => { secondBackendReady = resolve; });
    const releaseFirstTransaction = new Promise<void>((resolve) => { releaseFirst = resolve; });
    try {
      const a = first.$transaction(async (tx) => {
        await tx.lessonProgress.update({
          where: { enrollmentId_lessonId: { enrollmentId: selfPacedEnrollmentId, lessonId } },
          data: { videoPercent: 95 },
        });
        await submissionReady;
        const result = await recomputeLessonProgress(tx, selfPacedEnrollmentId, lessonId);
        firstRecomputed();
        await releaseFirstTransaction;
        return result;
      });
      const b = second.$transaction(async (tx) => {
        const backendRows = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
        secondBackendPid = backendRows[0]?.pid;
        secondBackendReady();
        await tx.assignmentSubmission.create({
          data: { enrollmentId: selfPacedEnrollmentId, assignmentId: assignmentId!, attemptNo: 1, submissionText: "Song song có khóa." },
        });
        submissionWritten();
        await firstComputed;
        secondEnteredRecompute();
        return recomputeLessonProgress(tx, selfPacedEnrollmentId, lessonId);
      });
      await secondBackend;
      await secondAtBarrier;
      if (secondBackendPid === undefined) throw new Error("second transaction backend pid missing");
      const observer = new Client({ connectionString: DATABASE_URL });
      await observer.connect();
      let blockedQuery: string | null = null;
      try {
        const deadline = Date.now() + 10_000;
        while (Date.now() < deadline) {
          const activity = await observer.query<{ wait_event_type: string | null; query: string | null }>(
            "SELECT wait_event_type, query FROM pg_stat_activity WHERE pid = $1",
            [secondBackendPid],
          );
          const query = activity.rows[0]?.query ?? null;
          if (activity.rows[0]?.wait_event_type === "Lock" && query?.includes("lop_hoc.lesson_progress")) {
            blockedQuery = query;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      } finally {
        await observer.end();
      }
      releaseFirst();
      await Promise.all([a, b]);
      const rows = await prisma.lessonProgress.findMany({ where: { enrollmentId: selfPacedEnrollmentId, lessonId } });
      expect(rows).toEqual([expect.objectContaining({ status: "completed", videoPercent: 95, completedAt: expect.any(Date) })]);
      expect(blockedQuery).toContain("FROM lop_hoc.lesson_progress");
    } finally {
      await first.$disconnect();
      await second.$disconnect();
    }
  }, 20_000);

  test("migration backfill derives live attendance and submissions from valid existing rows", async () => {
    const live = await createLesson({ policy: "video_only", video: true, assignment: false, cohortId: liveCohortId });
    const submitted = await createLesson({ policy: "video_and_submission", video: false, assignment: true });
    const passed = await createLesson({ policy: "submission_passed", video: true, assignment: true });
    const liveSession = await prisma.cohortSession.findFirstOrThrow({ where: { cohortId: liveCohortId, lessonId: live.lessonId } });
    await prisma.attendanceRecord.create({ data: { enrollmentId: liveEnrollmentId, cohortSessionId: liveSession.id, status: "present" } });
    await prisma.assignmentSubmission.create({ data: { enrollmentId: selfPacedEnrollmentId, assignmentId: submitted.assignmentId!, attemptNo: 1, submissionText: "Đã nộp." } });
    await prisma.assignmentSubmission.create({ data: { enrollmentId: selfPacedEnrollmentId, assignmentId: passed.assignmentId!, attemptNo: 1, submissionText: "Đã qua.", status: "passed" } });
    const sql = readFileSync(join(process.cwd(), "../../db/migrations/049_backfill_lesson_progress.sql"), "utf8");
    const client = new Client({ connectionString: DATABASE_URL });
    await client.connect();
    await client.query(sql);
    await client.end();
    const rows = await prisma.lessonProgress.findMany({
      where: { OR: [
        { enrollmentId: liveEnrollmentId, lessonId: live.lessonId },
        { enrollmentId: selfPacedEnrollmentId, lessonId: submitted.lessonId },
        { enrollmentId: selfPacedEnrollmentId, lessonId: passed.lessonId },
      ] },
      select: { enrollmentId: true, lessonId: true, status: true },
    });
    expect(rows).toEqual(expect.arrayContaining([
      { enrollmentId: liveEnrollmentId, lessonId: live.lessonId, status: "completed" },
      { enrollmentId: selfPacedEnrollmentId, lessonId: submitted.lessonId, status: "completed" },
      { enrollmentId: selfPacedEnrollmentId, lessonId: passed.lessonId, status: "completed" },
    ]));
  });
});
