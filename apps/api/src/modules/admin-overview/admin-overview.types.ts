export interface RunningCohort {
  id: string;
  code: string;
  title: string;
  course_title: string;
  delivery_mode: string;
  status: string;
  capacity: number;
  active_enrollments: number;
}

export interface UpcomingSession {
  id: string;
  cohort_id: string;
  cohort_code: string;
  session_date: string;
  lesson_title: string;
}

export interface RecentAttendance {
  session_id: string;
  cohort_id: string;
  cohort_code: string;
  session_date: string;
  lesson_title: string;
  attended_count: number;
  enrolled_count: number;
}

export interface AdminOverview {
  generated_at: string;
  running_cohorts: RunningCohort[];
  upcoming_sessions: UpcomingSession[];
  recent_attendance: RecentAttendance[];
  attention: {
    sessions_missing_venue: Array<{ session_id: string; cohort_id: string; cohort_code: string; session_date: string }>;
    open_sessions_without_deadline: Array<{ session_id: string; cohort_id: string; cohort_code: string; assignment_title: string }>;
    learners_without_class: { count: number; sample: Array<{ user_id: string; display_name: string }> };
    cohorts_without_documents: Array<{ cohort_id: string; cohort_code: string; title: string }>;
  };
}

export interface LearnerWithoutClassItem {
  user_id: string;
  ho_ten: string;
  email: string | null;
  sdt: string | null;
  last_enrollment: { cohort_id: string; cohort_code: string; status: string } | null;
}

export interface LearnersWithoutClassPage {
  items: LearnerWithoutClassItem[];
  nextAfterId: bigint | null;
}
