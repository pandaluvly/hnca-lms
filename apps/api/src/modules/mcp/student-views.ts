import type { StudentCohortSessionRecord } from "../cohorts/cohorts.types";
import type { CohortsService } from "../cohorts/cohorts.service";
import type { MyEnrollmentRecord } from "../enrollment/enrollment.types";

/** Một trang của `CohortsService.listStudentSessions` (tối đa của R-03). */
const SESSION_PAGE_SIZE = 100;
/** Trần số trang đọc cho một lớp — 1000 buổi, xa hơn mọi lớp thật. */
const SESSION_MAX_PAGES = 10;

/**
 * Một buổi học trong lịch của học viên, che theo đúng luật của `GET /v1/me/cohorts/:id/sessions`
 * (R-03): buổi chưa release vẫn hiện nhưng tên bài rút gọn "Buổi N" và không có thông tin vào lớp
 * (`meeting_*`); `recording_set_at` đã được câu SQL gate; `location` không qua cổng release.
 */
export interface StudentSessionView {
  id: string;
  session_date: string;
  end_time: string;
  duration_minutes: number;
  status: string;
  is_released: boolean;
  lesson: { id: string; order_index: number; title: string };
  assignment_deadline: string | null;
  meeting_provider: string | null;
  meeting_url: string | null;
  meeting_passcode: string | null;
  recording_set_at: string | null;
  location: { name: string; address: string | null; map_url: string | null } | null;
}

export function toStudentSessionView(r: StudentCohortSessionRecord): StudentSessionView {
  return {
    id: r.id.toString(),
    session_date: r.sessionDate.toISOString(),
    end_time: new Date(r.sessionDate.getTime() + r.durationMinutes * 60_000).toISOString(),
    duration_minutes: r.durationMinutes,
    status: r.status,
    is_released: r.isReleased,
    lesson: {
      id: r.lesson.id.toString(),
      order_index: r.lesson.orderIndex,
      title: r.isReleased ? r.lesson.title : `Buổi ${r.lesson.orderIndex}`,
    },
    assignment_deadline: r.assignmentDeadline?.toISOString() ?? null,
    meeting_provider: r.isReleased ? r.meetingProvider : null,
    meeting_url: r.isReleased ? r.meetingUrl : null,
    meeting_passcode: r.isReleased ? r.meetingPasscode : null,
    recording_set_at: r.recordingSetAt?.toISOString() ?? null,
    location:
      r.locationName === null
        ? null
        : { name: r.locationName, address: r.locationAddress, map_url: r.locationMapUrl },
  };
}

/**
 * Toàn bộ lịch của học viên ở một lớp, lật hết các trang của `listStudentSessions` (vị từ
 * enrollment nằm trong chính câu SQL của nó; lớp không phải của học viên ⇒ `COHORT_NOT_FOUND`).
 */
export async function loadStudentSchedule(
  cohorts: CohortsService,
  userId: bigint,
  cohortId: bigint,
): Promise<StudentSessionView[]> {
  const out: StudentSessionView[] = [];
  let cursor: { sessionDate: Date; id: bigint } | null = null;
  for (let page = 0; page < SESSION_MAX_PAGES; page += 1) {
    const { rows, nextCursor } = await cohorts.listStudentSessions(userId, cohortId, SESSION_PAGE_SIZE, cursor);
    out.push(...rows.map(toStudentSessionView));
    if (nextCursor === null) break;
    cursor = nextCursor;
  }
  return out;
}

export function toEnrollmentView(r: MyEnrollmentRecord) {
  return {
    id: r.id.toString(),
    status: r.status,
    enrolled_at: r.enrolledAt.toISOString(),
    activated_at: r.activatedAt?.toISOString() ?? null,
    cohort: {
      id: r.cohort.id.toString(),
      code: r.cohort.code,
      title: r.cohort.title,
      status: r.cohort.status,
      delivery_mode: r.cohort.deliveryMode,
      start_date: r.cohort.startDate.toISOString().slice(0, 10),
      timezone: r.cohort.timezone,
      course: { id: r.cohort.course.id.toString(), slug: r.cohort.course.slug, title: r.cohort.course.title },
    },
    progress: {
      lessons_total: r.progress.lessonsTotal,
      lessons_completed: r.progress.lessonsCompleted,
      assignments_total: r.progress.assignmentsTotal,
      assignments_passed: r.progress.assignmentsPassed,
    },
  };
}
