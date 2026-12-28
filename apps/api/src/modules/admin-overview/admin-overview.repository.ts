import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../common/database/prisma.service";

interface RunningCohortRow {
  id: bigint;
  code: string;
  title: string;
  course_title: string;
  delivery_mode: string;
  status: string;
  capacity: number;
  active_enrollments: bigint;
}

interface UpcomingSessionRow {
  id: bigint;
  cohort_id: bigint;
  cohort_code: string;
  session_date: Date;
  lesson_title: string;
}

interface RecentAttendanceRow {
  session_id: bigint;
  cohort_id: bigint;
  cohort_code: string;
  session_date: Date;
  lesson_title: string;
  attended_count: bigint;
}

interface MissingVenueRow {
  session_id: bigint;
  cohort_id: bigint;
  cohort_code: string;
  session_date: Date;
}

interface OpenDeadlineRow {
  session_id: bigint;
  cohort_id: bigint;
  cohort_code: string;
  assignment_title: string;
}

interface LearnerRow {
  user_id: bigint;
  display_name: string;
}

interface CohortWithoutDocumentsRow {
  cohort_id: bigint;
  cohort_code: string;
  title: string;
}

/**
 * "Lớp đang mở" của tổng quan: lớp đã mở đăng ký, sắp khai giảng hoặc đang học. `draft`, `completed`,
 * `archived` không vào. Mọi truy vấn lọc lớp dưới đây dùng đúng hằng này để sĩ số điểm danh và các khối
 * "Cần chú ý" cùng một tập lớp.
 */
const OVERVIEW_COHORT_STATUSES: string[] = ["enrollment_open", "upcoming", "in_progress"];

/**
 * Định nghĩa DUY NHẤT của "học viên chưa có lớp", trên bảng `he_thong.nguoi_dung` có alias `u`: có
 * role `student` và không có ghi danh `pending`/`active`. Khối đếm và khối mẫu của tổng quan, cùng
 * danh sách `GET /v1/admin/learners-without-class`, đều nhúng đúng mảnh này.
 */
export const LEARNER_WITHOUT_CLASS_PREDICATE = Prisma.sql`
  EXISTS (SELECT 1 FROM he_thong.user_roles role WHERE role.user_id = u.id AND role.role = 'student')
  AND NOT EXISTS (
    SELECT 1 FROM lop_hoc.enrollments enrollment
     WHERE enrollment.user_id = u.id AND enrollment.status IN ('pending', 'active')
  )`;

export interface LearnerWithoutClassRow {
  user_id: bigint;
  ho_ten: string;
  email: string | null;
  sdt: string | null;
  last_cohort_id: bigint | null;
  last_cohort_code: string | null;
  last_status: string | null;
}

/** Các truy vấn read-model cho trang tổng quan quản trị; tất cả đều chỉ đọc. */
@Injectable()
export class AdminOverviewRepository {
  constructor(private readonly prisma: PrismaService) {}

  async listRunningCohorts(): Promise<RunningCohortRow[]> {
    return this.prisma.$queryRaw<RunningCohortRow[]>`
      SELECT c.id, c.code, c.title, course.title AS course_title, c.delivery_mode, c.status, c.capacity,
             COUNT(e.id) FILTER (WHERE e.status = 'active') AS active_enrollments
        FROM lop_hoc.cohorts c
        JOIN lop_hoc.courses course ON course.id = c.course_id
        LEFT JOIN lop_hoc.enrollments e ON e.cohort_id = c.id
       WHERE c.status = ANY(${OVERVIEW_COHORT_STATUSES}::text[])
       GROUP BY c.id, course.id
       ORDER BY c.start_date ASC, c.id ASC`;
  }

  async listUpcomingSessions(): Promise<UpcomingSessionRow[]> {
    return this.prisma.$queryRaw<UpcomingSessionRow[]>`
      SELECT cs.id, c.id AS cohort_id, c.code AS cohort_code, cs.session_date, lesson.title AS lesson_title
        FROM lop_hoc.cohort_sessions cs
        JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
        JOIN lop_hoc.lessons lesson ON lesson.id = cs.lesson_id
       WHERE c.status = ANY(${OVERVIEW_COHORT_STATUSES}::text[])
         AND cs.status <> 'cancelled'
         AND cs.session_date >= now()
         AND cs.session_date < now() + INTERVAL '7 days'
       ORDER BY cs.session_date ASC, cs.id ASC`;
  }

  /** Buổi đã bắt đầu trong 7 ngày qua của lớp đang mở (`OVERVIEW_COHORT_STATUSES`); số có mặt = điểm danh `present`/`late`. */
  async listRecentAttendance(): Promise<RecentAttendanceRow[]> {
    return this.prisma.$queryRaw<RecentAttendanceRow[]>`
      SELECT cs.id AS session_id, c.id AS cohort_id, c.code AS cohort_code, cs.session_date, lesson.title AS lesson_title,
             COUNT(record.id) FILTER (WHERE record.status IN ('present', 'late')) AS attended_count
        FROM lop_hoc.cohort_sessions cs
        JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
        JOIN lop_hoc.lessons lesson ON lesson.id = cs.lesson_id
        LEFT JOIN lop_hoc.attendance_records record ON record.cohort_session_id = cs.id
       WHERE c.status = ANY(${OVERVIEW_COHORT_STATUSES}::text[])
         AND cs.status <> 'cancelled'
         AND cs.session_date <= now()
         AND cs.session_date > now() - INTERVAL '7 days'
       GROUP BY cs.id, c.id, lesson.id
       ORDER BY cs.session_date DESC, cs.id DESC
       LIMIT 10`;
  }

  async listSessionsMissingVenue(): Promise<MissingVenueRow[]> {
    return this.prisma.$queryRaw<MissingVenueRow[]>`
      SELECT cs.id AS session_id, c.id AS cohort_id, c.code AS cohort_code, cs.session_date
        FROM lop_hoc.cohort_sessions cs
        JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
       WHERE c.status = ANY(${OVERVIEW_COHORT_STATUSES}::text[])
         AND c.delivery_mode = 'live'
         AND cs.status <> 'cancelled'
         AND cs.session_date >= now()
         AND cs.session_date < now() + INTERVAL '7 days'
         AND btrim(COALESCE(cs.meeting_url, '')) = ''
         AND btrim(COALESCE(cs.location_name, '')) = ''
       ORDER BY cs.session_date ASC, cs.id ASC`;
  }

  async listOpenSessionsWithoutDeadline(): Promise<OpenDeadlineRow[]> {
    return this.prisma.$queryRaw<OpenDeadlineRow[]>`
      SELECT cs.id AS session_id, c.id AS cohort_id, c.code AS cohort_code, assignment.title AS assignment_title
        FROM lop_hoc.cohort_sessions cs
        JOIN lop_hoc.cohorts c ON c.id = cs.cohort_id
       JOIN lop_hoc.assignments assignment ON assignment.lesson_id = cs.lesson_id
       WHERE c.status = ANY(${OVERVIEW_COHORT_STATUSES}::text[])
         AND cs.released_at IS NOT NULL
         AND cs.assignment_deadline IS NULL
       ORDER BY cs.session_date ASC, cs.id ASC`;
  }

  async countLearnersWithoutClass(): Promise<bigint> {
    const rows = await this.prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT COUNT(*) AS count
        FROM he_thong.nguoi_dung u
       WHERE ${LEARNER_WITHOUT_CLASS_PREDICATE}`;
    return rows[0]?.count ?? BigInt(0);
  }

  async listLearnerWithoutClassSample(): Promise<LearnerRow[]> {
    return this.prisma.$queryRaw<LearnerRow[]>`
      SELECT u.id AS user_id, u.ho_ten AS display_name
        FROM he_thong.nguoi_dung u
       WHERE ${LEARNER_WITHOUT_CLASS_PREDICATE}
       ORDER BY u.id ASC
       LIMIT 20`;
  }

  /**
   * Một trang danh sách học viên chưa có lớp, keyset theo `u.id` tăng dần (`afterId` = id cuối của
   * trang trước). `last_*` là ghi danh mới nhất của người đó, bất kể trạng thái. Lấy `limit` dòng.
   */
  async listLearnersWithoutClass(afterId: bigint | null, limit: number): Promise<LearnerWithoutClassRow[]> {
    return this.prisma.$queryRaw<LearnerWithoutClassRow[]>`
      SELECT u.id AS user_id, u.ho_ten, u.email, u.sdt,
             latest.cohort_id AS last_cohort_id, latest.cohort_code AS last_cohort_code, latest.status AS last_status
        FROM he_thong.nguoi_dung u
        LEFT JOIN LATERAL (
          SELECT e.cohort_id, c.code AS cohort_code, e.status
            FROM lop_hoc.enrollments e
            JOIN lop_hoc.cohorts c ON c.id = e.cohort_id
           WHERE e.user_id = u.id
           ORDER BY e.enrolled_at DESC, e.id DESC
           LIMIT 1
        ) latest ON TRUE
       WHERE ${LEARNER_WITHOUT_CLASS_PREDICATE}
         AND (${afterId}::bigint IS NULL OR u.id > ${afterId}::bigint)
       ORDER BY u.id ASC
       LIMIT ${limit}`;
  }

  async listCohortsWithoutDocuments(): Promise<CohortWithoutDocumentsRow[]> {
    return this.prisma.$queryRaw<CohortWithoutDocumentsRow[]>`
      SELECT c.id AS cohort_id, c.code AS cohort_code, c.title
        FROM lop_hoc.cohorts c
       WHERE c.status = ANY(${OVERVIEW_COHORT_STATUSES}::text[])
         AND NOT EXISTS (
           SELECT 1
             FROM lop_hoc.knowledge_documents document
            WHERE document.deleted_at IS NULL
              AND document.ingest_status = 'ingested'
              AND (
                (document.scope = 'cohort' AND document.cohort_id = c.id)
                OR (document.scope = 'course' AND document.course_id = c.course_id)
              )
         )
       ORDER BY c.start_date ASC, c.id ASC`;
  }
}
