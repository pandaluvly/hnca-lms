import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { deriveLessonProgress } from "./lesson-progress.rules";

type ProgressRow = {
  id: bigint;
  status: string;
  video_percent: number;
  completed_at: Date | null;
};

type LessonSignals = {
  completion_policy: string;
  delivery_mode: string;
  has_video: boolean;
  has_assignment: boolean;
  has_attendance: boolean;
  has_submission: boolean;
  has_passed_submission: boolean;
};

export type RecomputedLessonProgress = {
  status: "not_started" | "in_progress" | "completed";
  completedAt: Date | null;
};

/** Recompute one lesson from the signals visible in the caller's transaction. */
export async function recomputeLessonProgress(
  tx: PrismaTransactionClient,
  enrollmentId: bigint,
  lessonId: bigint,
): Promise<RecomputedLessonProgress> {
  const existingProgressRows = await tx.$queryRaw<ProgressRow[]>`
    SELECT id, status, video_percent, completed_at
    FROM lop_hoc.lesson_progress
    WHERE enrollment_id = ${enrollmentId} AND lesson_id = ${lessonId}
    FOR UPDATE
  `;
  let progress = existingProgressRows[0];
  if (!progress) {
    await tx.$executeRaw`
      INSERT INTO lop_hoc.lesson_progress (enrollment_id, lesson_id)
      VALUES (${enrollmentId}, ${lessonId})
      ON CONFLICT (enrollment_id, lesson_id) DO NOTHING
    `;
    const insertedProgressRows = await tx.$queryRaw<ProgressRow[]>`
      SELECT id, status, video_percent, completed_at
      FROM lop_hoc.lesson_progress
      WHERE enrollment_id = ${enrollmentId} AND lesson_id = ${lessonId}
      FOR UPDATE
    `;
    progress = insertedProgressRows[0];
  }
  if (!progress) throw new Error("lesson progress row missing after upsert");

  if (progress.status === "completed") {
    return { status: "completed", completedAt: progress.completed_at };
  }

  const signalRows = await tx.$queryRaw<LessonSignals[]>`
    SELECT
      l.completion_policy,
      c.delivery_mode,
      l.video_id IS NOT NULL AS has_video,
      EXISTS (SELECT 1 FROM lop_hoc.assignments a WHERE a.lesson_id = l.id) AS has_assignment,
      EXISTS (
        SELECT 1
        FROM lop_hoc.attendance_records ar
        JOIN lop_hoc.cohort_sessions cs ON cs.id = ar.cohort_session_id
        WHERE ar.enrollment_id = e.id
          AND cs.cohort_id = e.cohort_id
          AND cs.lesson_id = l.id
          AND ar.status IN ('present', 'late')
      ) AS has_attendance,
      EXISTS (
        SELECT 1
        FROM lop_hoc.assignment_submissions s
        JOIN lop_hoc.assignments a ON a.id = s.assignment_id
        WHERE s.enrollment_id = e.id
          AND a.lesson_id = l.id
          AND s.status <> 'draft'
      ) AS has_submission,
      EXISTS (
        SELECT 1
        FROM lop_hoc.assignment_submissions s
        JOIN lop_hoc.assignments a ON a.id = s.assignment_id
        WHERE s.enrollment_id = e.id
          AND a.lesson_id = l.id
          AND s.status = 'passed'
      ) AS has_passed_submission
    FROM lop_hoc.enrollments e
    JOIN lop_hoc.cohorts c ON c.id = e.cohort_id
    JOIN lop_hoc.lessons l ON l.id = ${lessonId}
    WHERE e.id = ${enrollmentId}
  `;
  const signals = signalRows[0];
  if (!signals) throw new Error("enrollment or lesson missing while recomputing progress");

  const { status } = deriveLessonProgress({
    completionPolicy: signals.completion_policy,
    deliveryMode: signals.delivery_mode,
    hasVideo: signals.has_video,
    hasAssignment: signals.has_assignment,
    hasAttendance: signals.has_attendance,
    hasSubmission: signals.has_submission,
    hasPassedSubmission: signals.has_passed_submission,
    videoPercent: progress.video_percent,
  });

  const rows = await tx.$queryRaw<Array<{ status: RecomputedLessonProgress["status"]; completed_at: Date | null }>>`
    UPDATE lop_hoc.lesson_progress
    SET status = ${status},
        completed_at = CASE WHEN ${status} = 'completed' THEN now() ELSE NULL END,
        last_accessed_at = now()
    WHERE id = ${progress.id}
    RETURNING status, completed_at
  `;
  const row = rows[0];
  if (!row) throw new Error("lesson progress row missing while updating");
  return { status: row.status, completedAt: row.completed_at };
}
