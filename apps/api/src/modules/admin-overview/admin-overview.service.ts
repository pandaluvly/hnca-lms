import { Injectable } from "@nestjs/common";
import { AdminOverviewRepository } from "./admin-overview.repository";
import type { AdminOverview, LearnersWithoutClassPage } from "./admin-overview.types";

/** Ghép các lát dữ liệu chỉ đọc của overview thành response contract. */
@Injectable()
export class AdminOverviewService {
  constructor(private readonly repository: AdminOverviewRepository) {}

  async getOverview(): Promise<AdminOverview> {
    const [running, upcoming, recentAttendance, missingVenue, openDeadline, learnersCount, learnersSample, noDocuments] = await Promise.all([
      this.repository.listRunningCohorts(),
      this.repository.listUpcomingSessions(),
      this.repository.listRecentAttendance(),
      this.repository.listSessionsMissingVenue(),
      this.repository.listOpenSessionsWithoutDeadline(),
      this.repository.countLearnersWithoutClass(),
      this.repository.listLearnerWithoutClassSample(),
      this.repository.listCohortsWithoutDocuments(),
    ]);
    // Sĩ số buổi lấy đúng `active_enrollments` của lớp trong `running_cohorts`; buổi của lớp không có ở đó bị bỏ.
    const enrolledByCohort = new Map(running.map((row) => [row.id, Number(row.active_enrollments)]));
    return {
      generated_at: new Date().toISOString(),
      running_cohorts: running.map((row) => ({ ...row, id: row.id.toString(), active_enrollments: Number(row.active_enrollments) })),
      upcoming_sessions: upcoming.map((row) => ({
        id: row.id.toString(), cohort_id: row.cohort_id.toString(), cohort_code: row.cohort_code,
        session_date: row.session_date.toISOString(), lesson_title: row.lesson_title,
      })),
      recent_attendance: recentAttendance.flatMap((row) => {
        const enrolled = enrolledByCohort.get(row.cohort_id);
        if (enrolled === undefined) return [];
        return [{
          session_id: row.session_id.toString(), cohort_id: row.cohort_id.toString(), cohort_code: row.cohort_code,
          session_date: row.session_date.toISOString(), lesson_title: row.lesson_title,
          attended_count: Number(row.attended_count), enrolled_count: enrolled,
        }];
      }),
      attention: {
        sessions_missing_venue: missingVenue.map((row) => ({
          session_id: row.session_id.toString(), cohort_id: row.cohort_id.toString(), cohort_code: row.cohort_code,
          session_date: row.session_date.toISOString(),
        })),
        open_sessions_without_deadline: openDeadline.map((row) => ({
          session_id: row.session_id.toString(), cohort_id: row.cohort_id.toString(), cohort_code: row.cohort_code,
          assignment_title: row.assignment_title,
        })),
        learners_without_class: {
          count: Number(learnersCount),
          sample: learnersSample.map((row) => ({ user_id: row.user_id.toString(), display_name: row.display_name })),
        },
        cohorts_without_documents: noDocuments.map((row) => ({
          cohort_id: row.cohort_id.toString(), cohort_code: row.cohort_code, title: row.title,
        })),
      },
    };
  }

  /** Một trang học viên chưa có lớp; lấy dư một dòng để biết còn trang sau hay không. */
  async listLearnersWithoutClass(afterId: bigint | null, limit: number): Promise<LearnersWithoutClassPage> {
    const rows = await this.repository.listLearnersWithoutClass(afterId, limit + 1);
    const page = rows.slice(0, limit);
    return {
      items: page.map((row) => ({
        user_id: row.user_id.toString(),
        ho_ten: row.ho_ten,
        email: row.email,
        sdt: row.sdt,
        last_enrollment:
          row.last_cohort_id === null
            ? null
            : { cohort_id: row.last_cohort_id.toString(), cohort_code: row.last_cohort_code ?? "", status: row.last_status ?? "" },
      })),
      nextAfterId: rows.length > limit ? page[page.length - 1].user_id : null,
    };
  }
}
