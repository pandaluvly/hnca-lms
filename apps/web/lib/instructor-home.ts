import type { StaffCohort, StaffCohortSession } from "./schemas";

interface InstructorSession {
  readonly cohort: StaffCohort;
  readonly session: StaffCohortSession;
}

/** Chọn buổi giảng viên cần thấy tiếp theo từ toàn bộ các lớp còn đang hoạt động. */
export function selectInstructorSessions(
  cohorts: readonly StaffCohort[],
  sessionsByCohort: ReadonlyMap<string, readonly StaffCohortSession[]>,
  now: Date,
): { next: InstructorSession | null; upcoming: readonly InstructorSession[] } {
  const candidates = cohorts.flatMap((cohort) => {
    if (cohort.status === "completed" || cohort.status === "archived") return [];
    return (sessionsByCohort.get(cohort.id) ?? [])
      .filter((session) => session.status !== "cancelled" && new Date(session.end_time).getTime() > now.getTime())
      .map((session) => ({ cohort, session }));
  }).sort((a, b) => new Date(a.session.session_date).getTime() - new Date(b.session.session_date).getTime());

  return { next: candidates[0] ?? null, upcoming: candidates.slice(1, 4) };
}
