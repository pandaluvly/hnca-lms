export interface ProgramRecord {
  id: bigint;
  slug: string;
  title: string;
  description: string | null;
  isPublished: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProgramDto {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  isPublished: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CohortEnrollmentStatsDto {
  id: string;
  code: string;
  title: string;
  status: string;
  capacity: number;
  /** Số enrollment theo từng `enrollments.status`; trạng thái không có row nào ⇒ 0. */
  enrollmentsByStatus: Record<string, number>;
  /**
   * Số chỗ đã chiếm theo INV-006 (`EnrollmentService.countConsumedSeatsByCohort`): enrollment
   * `active`/`suspended` cộng suất đang giữ chờ thanh toán còn hạn. Cùng số với `enrolled_count` của R-26.
   */
  seatsTaken: number;
  /** `capacity − seatsTaken`, không âm. */
  seatsLeft: number;
}

export interface CourseEnrollmentStatsDto {
  id: string;
  slug: string;
  title: string;
  cohorts: CohortEnrollmentStatsDto[];
}

export interface ProgramEnrollmentStatsDto {
  id: string;
  slug: string;
  title: string;
  courses: CourseEnrollmentStatsDto[];
}

export interface EnrollmentStatsDto {
  programs: ProgramEnrollmentStatsDto[];
  /** Course chưa gắn program nào (`courses.program_id IS NULL`). */
  coursesWithoutProgram: CourseEnrollmentStatsDto[];
}

/** Một học viên trong danh sách lớp: chỉ tên hiển thị và trạng thái enrollment. */
export interface CohortStudentDto {
  name: string;
  status: string;
}
