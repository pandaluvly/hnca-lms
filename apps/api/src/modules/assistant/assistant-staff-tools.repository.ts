import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../common/database/prisma.service";

export interface StaffCohortMatch { id: bigint; code: string; title: string; }

export interface StaffDirectoryEntry {
  ho_ten: string;
  vai_tro: string[];
  lop_phu_trach: Array<{ code: string; title: string; vai_tro_lop: string }>;
}

/** Lớp staff được tra: `all` cho nhóm Zalo nội bộ và quản trị; `trainer` chỉ các lớp có dòng
 * `lop_hoc.trainer_assignments` của người đó. Scope luôn do server tính, không nhận từ model. */
export type StaffCohortScope = { kind: "all" } | { kind: "trainer"; trainerId: bigint };

export const ALL_COHORTS_SCOPE: StaffCohortScope = { kind: "all" };

function cohortScopeSql(cohortIdColumn: Prisma.Sql, scope: StaffCohortScope): Prisma.Sql {
  if (scope.kind === "all") return Prisma.sql`TRUE`;
  return Prisma.sql`EXISTS (SELECT 1 FROM lop_hoc.trainer_assignments ta WHERE ta.cohort_id = ${cohortIdColumn} AND ta.trainer_id = ${scope.trainerId})`;
}

@Injectable()
export class AssistantStaffToolsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async listCohorts(scope: StaffCohortScope = ALL_COHORTS_SCOPE) {
    return this.prisma.$queryRaw<Array<{ id: bigint; code: string; title: string; status: string; start_date: Date; end_date: Date | null; enrolled_count: bigint }>>`
      SELECT c.id, c.code, c.title, c.status, c.start_date, c.end_date, count(e.id) AS enrolled_count
      FROM lop_hoc.cohorts c
      LEFT JOIN lop_hoc.enrollments e ON e.cohort_id = c.id AND e.status IN ('active', 'completed', 'suspended')
      WHERE ${cohortScopeSql(Prisma.sql`c.id`, scope)}
      GROUP BY c.id ORDER BY c.start_date DESC, c.id DESC
    `;
  }

  async findCohortMatches(term: string, scope: StaffCohortScope = ALL_COHORTS_SCOPE): Promise<StaffCohortMatch[]> {
    return this.prisma.$queryRaw<StaffCohortMatch[]>`
      SELECT id, code, title FROM lop_hoc.cohorts
      WHERE (code ILIKE ${`%${term}%`} OR title ILIKE ${`%${term}%`}) AND ${cohortScopeSql(Prisma.sql`lop_hoc.cohorts.id`, scope)}
      ORDER BY start_date DESC, id DESC LIMIT 10
    `;
  }

  async findCohortById(id: bigint, scope: StaffCohortScope = ALL_COHORTS_SCOPE): Promise<StaffCohortMatch | null> {
    const rows = await this.prisma.$queryRaw<StaffCohortMatch[]>`
      SELECT id, code, title FROM lop_hoc.cohorts WHERE id = ${id} AND ${cohortScopeSql(Prisma.sql`lop_hoc.cohorts.id`, scope)}
    `;
    return rows[0] ?? null;
  }

  async listSessions(cohortId: bigint, now: Date) {
    const sap_toi = await this.prisma.$queryRaw<Array<{ title: string; start_time: Date; end_time: Date; status: string }>>`
      SELECT l.title, cs.session_date AS start_time,
             cs.session_date + (cs.duration_minutes * interval '1 minute') AS end_time, cs.status
      FROM lop_hoc.cohort_sessions cs JOIN lop_hoc.lessons l ON l.id = cs.lesson_id
      WHERE cs.cohort_id = ${cohortId} AND cs.session_date >= ${now}
      ORDER BY cs.session_date ASC, cs.id ASC LIMIT 30
    `;
    const da_hoc_gan_day = await this.prisma.$queryRaw<Array<{ title: string; start_time: Date; end_time: Date; status: string }>>`
      SELECT l.title, cs.session_date AS start_time,
             cs.session_date + (cs.duration_minutes * interval '1 minute') AS end_time, cs.status
      FROM lop_hoc.cohort_sessions cs JOIN lop_hoc.lessons l ON l.id = cs.lesson_id
      WHERE cs.cohort_id = ${cohortId} AND cs.session_date < ${now}
      ORDER BY cs.session_date DESC, cs.id DESC LIMIT 5
    `;
    return { sap_toi, da_hoc_gan_day };
  }

  async listAssignments(cohortId: bigint) {
    return this.prisma.$queryRaw<Array<{ title: string; deadline: Date | null; submitted_count: bigint; missing_count: bigint; missing_students: string[] }>>`
      WITH enrollments AS (
        SELECT e.id, u.ho_ten FROM lop_hoc.enrollments e JOIN he_thong.nguoi_dung u ON u.id = e.user_id
        WHERE e.cohort_id = ${cohortId} AND e.status IN ('active', 'completed', 'suspended')
      ), assignments AS (
        SELECT a.id, a.title, cs.assignment_deadline AS deadline
        FROM lop_hoc.assignments a
        JOIN lop_hoc.lessons l ON l.id = a.lesson_id
        JOIN lop_hoc.cohorts c ON c.curriculum_version_id = l.curriculum_version_id
        LEFT JOIN lop_hoc.cohort_sessions cs ON cs.cohort_id = c.id AND cs.lesson_id = a.lesson_id
        WHERE c.id = ${cohortId}
      )
      SELECT a.title, a.deadline, count(DISTINCT s.enrollment_id) AS submitted_count,
             count(e.id) FILTER (WHERE s.enrollment_id IS NULL) AS missing_count,
             COALESCE(array_agg(e.ho_ten ORDER BY e.ho_ten) FILTER (WHERE s.enrollment_id IS NULL), ARRAY[]::text[]) AS missing_students
      FROM assignments a LEFT JOIN enrollments e ON TRUE
      LEFT JOIN lop_hoc.assignment_submissions s ON s.assignment_id = a.id AND s.enrollment_id = e.id
      GROUP BY a.id, a.title, a.deadline ORDER BY a.deadline NULLS LAST, a.id
    `;
  }

  async listStudents(cohortId: bigint) {
    return this.prisma.$queryRaw<Array<{ ho_ten: string; sdt: string | null; email: string; enrollment_status: string; lessons_completed: bigint; lessons_total: bigint }>>`
      SELECT u.ho_ten, u.sdt, u.email, e.status AS enrollment_status,
             count(lp.lesson_id) FILTER (WHERE lp.status = 'completed') AS lessons_completed,
             (SELECT count(*) FROM lop_hoc.lessons l WHERE l.curriculum_version_id = c.curriculum_version_id) AS lessons_total
      FROM lop_hoc.enrollments e JOIN he_thong.nguoi_dung u ON u.id = e.user_id
      JOIN lop_hoc.cohorts c ON c.id = e.cohort_id
      LEFT JOIN lop_hoc.lesson_progress lp ON lp.enrollment_id = e.id
      WHERE e.cohort_id = ${cohortId} AND e.status IN ('active', 'completed', 'suspended')
      GROUP BY u.id, e.id, c.curriculum_version_id ORDER BY u.ho_ten, u.id
    `;
  }

  /** Tìm học viên theo họ tên, SĐT hoặc email, trả liên hệ và lớp; chỉ các lớp trong `scope`. */
  async findStudents(term: string, scope: StaffCohortScope = ALL_COHORTS_SCOPE) {
    return this.prisma.$queryRaw<Array<{ ho_ten: string; sdt: string | null; email: string; cohort_code: string; cohort_title: string }>>`
      SELECT u.ho_ten, u.sdt, u.email, c.code AS cohort_code, c.title AS cohort_title
      FROM he_thong.nguoi_dung u
      JOIN lop_hoc.enrollments e ON e.user_id = u.id AND e.status IN ('active', 'completed', 'suspended')
      JOIN lop_hoc.cohorts c ON c.id = e.cohort_id
      WHERE (u.ho_ten ILIKE ${`%${term}%`} OR u.sdt ILIKE ${`%${term}%`} OR u.email ILIKE ${`%${term}%`})
        AND ${cohortScopeSql(Prisma.sql`c.id`, scope)}
      ORDER BY u.ho_ten, c.start_date DESC LIMIT 50
    `;
  }

  /** Danh bạ đội ngũ: người dùng đang hoạt động có vai trò staff, kèm lớp phụ trách. Không chọn
   * SĐT/email. `term` khớp họ tên hoặc mã/tên một lớp người đó phụ trách; `null` liệt kê tất cả. */
  async findStaffDirectory(term: string | null): Promise<StaffDirectoryEntry[]> {
    const pattern = term === null ? null : `%${term}%`;
    return this.prisma.$queryRaw<StaffDirectoryEntry[]>`
      WITH staff AS (
        SELECT u.id, u.ho_ten, array_agg(r.role ORDER BY r.role) AS vai_tro
        FROM he_thong.nguoi_dung u
        JOIN he_thong.user_roles r ON r.user_id = u.id
          AND r.role IN ('trainer', 'mentor', 'academic_admin', 'finance_admin', 'super_admin')
        WHERE u.is_active
        GROUP BY u.id, u.ho_ten
      )
      SELECT s.ho_ten, s.vai_tro,
             COALESCE(json_agg(json_build_object('code', c.code, 'title', c.title, 'vai_tro_lop', ta.role)
                      ORDER BY c.start_date DESC, c.id DESC) FILTER (WHERE c.id IS NOT NULL), '[]'::json) AS lop_phu_trach
      FROM staff s
      LEFT JOIN lop_hoc.trainer_assignments ta ON ta.trainer_id = s.id
      LEFT JOIN lop_hoc.cohorts c ON c.id = ta.cohort_id
      WHERE ${pattern}::text IS NULL
         OR s.ho_ten ILIKE ${pattern}
         OR EXISTS (
           SELECT 1 FROM lop_hoc.trainer_assignments ta2 JOIN lop_hoc.cohorts c2 ON c2.id = ta2.cohort_id
           WHERE ta2.trainer_id = s.id AND (c2.code ILIKE ${pattern} OR c2.title ILIKE ${pattern})
         )
      GROUP BY s.id, s.ho_ten, s.vai_tro
      ORDER BY s.ho_ten, s.id LIMIT 50
    `;
  }
}
