export const LESSON_PROGRESS_STATUSES = ["not_started", "in_progress", "completed"] as const;
export type LessonProgressStatus = (typeof LESSON_PROGRESS_STATUSES)[number];

export const LESSON_PROGRESS_MISSING = ["video", "submission", "passed", "manual"] as const;
export type LessonProgressMissing = (typeof LESSON_PROGRESS_MISSING)[number];

export type LessonProgressSignals = {
  completionPolicy: string;
  deliveryMode: string;
  hasVideo: boolean;
  hasAssignment: boolean;
  hasAttendance: boolean;
  hasSubmission: boolean;
  hasPassedSubmission: boolean;
  videoPercent: number;
  existingStatus?: string;
};

export type DerivedLessonProgress = {
  status: LessonProgressStatus;
  missing: readonly LessonProgressMissing[];
};

/**
 * One completion-policy rule for command recomputation and student read models.
 * A stored completed row is sticky; every other state is derived from current signals.
 */
export function deriveLessonProgress(signals: LessonProgressSignals): DerivedLessonProgress {
  if (signals.existingStatus === "completed") return { status: "completed", missing: [] };

  const videoSatisfied = signals.deliveryMode === "live"
    ? signals.hasAttendance
    : !signals.hasVideo || signals.videoPercent >= 90;
  const submissionSatisfied = !signals.hasAssignment || signals.hasSubmission;
  const passedSatisfied = !signals.hasAssignment || signals.hasPassedSubmission;
  const missing: LessonProgressMissing[] = signals.completionPolicy === "video_only"
    ? (videoSatisfied ? [] : ["video"])
    : signals.completionPolicy === "video_and_submission"
      ? [...(videoSatisfied ? [] : ["video"] as const), ...(submissionSatisfied ? [] : ["submission"] as const)]
      : signals.completionPolicy === "submission_passed"
        ? (passedSatisfied ? [] : ["passed"])
        : ["manual"];
  const hasSignal = (signals.deliveryMode === "live"
    ? signals.hasAttendance
    : signals.hasVideo && signals.videoPercent > 0)
    || signals.hasSubmission
    || signals.hasPassedSubmission;

  return { status: missing.length === 0 ? "completed" : hasSignal ? "in_progress" : "not_started", missing };
}
