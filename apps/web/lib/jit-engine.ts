/**
 * JIT engine — chọn đúng một việc quan trọng nhất từ lịch học, bài tập và tiến độ.
 *
 * Đây là hàm thuần: `now` luôn do caller truyền vào, còn component chỉ render
 * `JitResult`. Quyền vào lớp vẫn thuộc về `is_released` do server trả về.
 */

import { SESSION_RELEASE_LEAD_MINUTES } from "@hnca/shared";

import { isSelfPaced, resolveNextLesson } from "./delivery-mode";
import { RECORDING_NEW_WINDOW_MS } from "./todo";
import type { CohortSession, MyAssignment, MyEnrollment } from "./schemas";

type JITState =
  | "class-live"
  | "class-starting"
  | "deadline"
  | "feedback"
  | "assignment"
  | "new-material"
  | "continue-lesson"
  | "next-session"
  | "idle";

export const STARTING_WINDOW_MINUTES = SESSION_RELEASE_LEAD_MINUTES;

export type QuickAction =
  | { readonly kind: "link"; readonly label: string; readonly href: string }
  | { readonly kind: "ask"; readonly label: string; readonly prompt: string };

export interface LearnerContext {
  readonly enrollment: MyEnrollment;
  readonly sessions: readonly CohortSession[];
  readonly assignments: readonly MyAssignment[];
}

export interface JitResult {
  readonly state: JITState;
  readonly session: CohortSession | null;
  readonly assignment: MyAssignment | null;
  readonly lesson: CohortSession | null;
  readonly minutesUntilStart: number | null;
  readonly minutesUntilDeadline: number | null;
  readonly canJoin: boolean;
  readonly quickActions: readonly QuickAction[];
}

const MINUTE_MS = 60_000;

function endOf(session: CohortSession): number {
  return new Date(session.end_time).getTime();
}

function startOf(session: CohortSession): number {
  return new Date(session.session_date).getTime();
}

/** Trang nộp bài riêng của bài tập — hero và quick action bài tập trỏ thẳng vào đây. */
export function assignmentHref(cohortId: number, assignment: MyAssignment): string {
  return `/lop-cua-toi/${cohortId}/bai-tap/${assignment.assignment_id}`;
}

function sessionHref(cohortId: number, session: CohortSession): string {
  return `/lop-cua-toi/${cohortId}/buoi/${session.id}`;
}

function findCurrentSession(sessions: readonly CohortSession[], nowMs: number): CohortSession | null {
  return (
    sessions
      .filter((session) => endOf(session) > nowMs)
      .sort((a, b) => startOf(a) - startOf(b))[0] ?? null
  );
}

function byDeadline(a: MyAssignment, b: MyAssignment): number {
  const left = a.deadline === null ? Number.POSITIVE_INFINITY : new Date(a.deadline).getTime();
  const right = b.deadline === null ? Number.POSITIVE_INFINITY : new Date(b.deadline).getTime();
  return left - right || a.assignment_id - b.assignment_id;
}

function pickDeadline(assignments: readonly MyAssignment[], nowMs: number): MyAssignment | null {
  return (
    assignments
      .filter((assignment) => {
        if (assignment.attempts_remaining <= 0 || assignment.deadline === null) return false;
        const status = assignment.latest_submission?.status ?? null;
        const remaining = new Date(assignment.deadline).getTime() - nowMs;
        return (status === null || status === "needs_revision") && remaining > 0 && remaining <= 12 * 60 * MINUTE_MS;
      })
      .sort(byDeadline)[0] ?? null
  );
}

function pickFeedback(assignments: readonly MyAssignment[]): MyAssignment | null {
  return assignments.filter((assignment) => assignment.attempts_remaining > 0 && assignment.latest_submission?.status === "needs_revision").sort(byDeadline)[0] ?? null;
}

function pickAssignment(assignments: readonly MyAssignment[]): MyAssignment | null {
  return (
    assignments
      .filter((assignment) => assignment.attempts_remaining > 0 && assignment.latest_submission === null)
      .sort((a, b) => Number(b.is_overdue) - Number(a.is_overdue) || byDeadline(a, b))[0] ?? null
  );
}

function pickNewMaterial(sessions: readonly CohortSession[], nowMs: number): CohortSession | null {
  return (
    sessions
      .filter((session) => {
        if (session.recording_set_at === null) return false;
        const age = nowMs - new Date(session.recording_set_at).getTime();
        return age >= 0 && age <= RECORDING_NEW_WINDOW_MS;
      })
      .sort((a, b) => new Date(b.recording_set_at as string).getTime() - new Date(a.recording_set_at as string).getTime())[0] ?? null
  );
}

function actionsFor(state: JITState, scheduleHref: string, targetHref?: string): readonly QuickAction[] {
  const ask = (label: string, prompt: string): QuickAction => ({ kind: "ask", label, prompt });
  const link = (label: string): QuickAction => ({ kind: "link", label, href: targetHref ?? scheduleHref });

  switch (state) {
    case "class-live":
      return [link("Xem buổi học"), ask("Hỏi Bé Thông", "Tôi cần làm gì trong buổi học này?")];
    case "class-starting":
      return [link("Xem thông tin buổi học"), ask("Chuẩn bị vào lớp", "Tôi cần chuẩn bị gì cho buổi học sắp bắt đầu?")];
    case "deadline":
      return [link("Mở bài cần nộp"), ask("Hỏi về bài nộp", "Hãy giúp tôi hoàn thành bài cần nộp này.")];
    case "feedback":
      return [link("Xem bài cần sửa"), ask("Hỏi về phản hồi", "Hãy giúp tôi sửa bài theo phản hồi.")];
    case "assignment":
      return [link("Xem bài tập"), ask("Bắt đầu làm bài", "Hãy giúp tôi bắt đầu bài tập này.")];
    case "new-material":
      return [link("Xem lại nội dung"), ask("Tóm tắt nội dung", "Hãy tóm tắt nội dung buổi học này.")];
    case "continue-lesson":
      return [link("Tiếp tục bài học"), ask("Học bài này", "Hãy giúp tôi học bài tiếp theo.")];
    case "next-session":
      return [link("Xem buổi tiếp theo"), ask("Chuẩn bị buổi học", "Tôi cần chuẩn bị gì cho buổi học tiếp theo?")];
    case "idle":
      return [{ kind: "link", label: "Xem lại lịch học", href: scheduleHref }, ask("Ôn lại khoá học", "Tôi nên ôn lại nội dung nào của khoá học?")];
  }
}

function result(
  state: JITState,
  scheduleHref: string,
  fields: Omit<JitResult, "state" | "quickActions">,
  targetHref?: string,
): JitResult {
  const primaryCardLink = state === "deadline" || state === "feedback" || state === "assignment" || state === "new-material" || state === "continue-lesson";
  const quickActions = actionsFor(state, scheduleHref, targetHref).filter(
    (action) => !primaryCardLink || action.kind !== "link" || action.href !== targetHref,
  );
  return { state, ...fields, quickActions };
}

/** Resolve the primary Home action in the agreed priority order; for live cohorts the next session wins over new material. */
export function resolveJitState(ctx: LearnerContext, now: Date): JitResult {
  const nowMs = now.getTime();
  const cohortId = ctx.enrollment.cohort.id;
  const scheduleHref = `/lop-cua-toi/${cohortId}/lich-hoc`;
  const empty = { session: null, assignment: null, lesson: null, minutesUntilStart: null, minutesUntilDeadline: null, canJoin: false } as const;

  if (!isSelfPaced(ctx.enrollment.cohort)) {
    const current = findCurrentSession(ctx.sessions, nowMs);
    if (current !== null) {
      const canJoin = current.is_released && current.meeting_url !== null;
      if (startOf(current) <= nowMs) {
        return result("class-live", scheduleHref, { ...empty, session: current, canJoin }, sessionHref(cohortId, current));
      }
      const minutesUntilStart = Math.ceil((startOf(current) - nowMs) / MINUTE_MS);
      if (minutesUntilStart <= STARTING_WINDOW_MINUTES) {
        return result("class-starting", scheduleHref, { ...empty, session: current, minutesUntilStart, canJoin }, sessionHref(cohortId, current));
      }
    }
  }

  const deadline = pickDeadline(ctx.assignments, nowMs);
  if (deadline !== null) {
    const minutesUntilDeadline = Math.ceil((new Date(deadline.deadline as string).getTime() - nowMs) / MINUTE_MS);
    return result("deadline", scheduleHref, { ...empty, assignment: deadline, minutesUntilDeadline }, assignmentHref(cohortId, deadline));
  }

  const feedback = pickFeedback(ctx.assignments);
  if (feedback !== null) return result("feedback", scheduleHref, { ...empty, assignment: feedback }, assignmentHref(cohortId, feedback));

  const assignment = pickAssignment(ctx.assignments);
  if (assignment !== null) return result("assignment", scheduleHref, { ...empty, assignment }, assignmentHref(cohortId, assignment));

  // Lớp live: buổi sắp tới đứng trước "Nội dung mới" — học viên cần biết buổi kế tiếp (nhất là buổi
  // phải đi tới lớp) hơn là ghi hình của buổi đã học.
  if (!isSelfPaced(ctx.enrollment.cohort)) {
    const next = findCurrentSession(ctx.sessions, nowMs);
    if (next !== null) {
      const minutesUntilStart = Math.ceil((startOf(next) - nowMs) / MINUTE_MS);
      return result("next-session", scheduleHref, { ...empty, session: next, minutesUntilStart }, sessionHref(cohortId, next));
    }
  }

  const material = pickNewMaterial(ctx.sessions, nowMs);
  if (material !== null) return result("new-material", scheduleHref, { ...empty, session: material }, sessionHref(cohortId, material));

  if (isSelfPaced(ctx.enrollment.cohort)) {
    const lesson = resolveNextLesson(ctx.sessions);
    if (lesson !== null) return result("continue-lesson", scheduleHref, { ...empty, lesson }, sessionHref(cohortId, lesson));
  }
  return result("idle", scheduleHref, empty);
}
