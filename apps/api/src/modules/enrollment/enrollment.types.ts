import type { Prisma } from "@prisma/client";

/** `enrollments.status` — CHECK constraint db/migrations/003 dòng 96-100. */
export const ENROLLMENT_STATUSES = [
  "pending",
  "active",
  "suspended",
  "withdrawn",
  "deferred",
  "transferred",
  "completed",
  "refunded",
] as const;
export type EnrollmentStatus = (typeof ENROLLMENT_STATUSES)[number];

/**
 * Context cần cho cả 2 command B9. `courseId`/`session3Date` join qua
 * `cohorts` (Read-only Dependency đã khai ở §12 cho `EnrollmentModule`) và
 * `cohorts.sessions` + `lessons.order_index = 3` (Buổi 3).
 *
 * LƯU Ý CONTRA-PENDING: `§12` Module Specifications liệt Read-only
 * Dependencies của `EnrollmentModule` là `cohorts, orders` — KHÔNG liệt
 * `cohort_sessions`/`lessons` tường minh. `§14` lại đóng băng precondition
 * cần đúng dữ liệu đó ("≥ Buổi 3" cho defer, REF-01 "trước khi Buổi 3 bắt
 * đầu" cho refund) mà không có cách nào khác để evaluate. Đọc theo cùng
 * precedent B8 đã lập (`CohortWithCurriculumStatusRecord` đọc
 * `curriculum_versions.status` qua Prisma relation mà không import
 * Repository của module khác — §14b.1: "ownership matrix chỉ ràng buộc
 * write", không ràng buộc read qua Prisma relation trong chính Repository
 * của module gọi). Đây là read xuyên quan hệ Prisma (`Cohort -> sessions ->
 * lesson`), KHÔNG import `CohortsRepository`. Nếu Panda muốn siết chặt hơn,
 * cần bổ sung `cohort_sessions`/`lessons` vào bảng §12 Read-only Dependencies
 * của `EnrollmentModule` — chưa tự sửa SPEC-api ở đây (RULES: agent không tự
 * sửa spec).
 */
export interface EnrollmentWithContextRecord {
  id: bigint;
  userId: bigint;
  cohortId: bigint;
  orderId: bigint | null;
  status: EnrollmentStatus;
  courseId: bigint;
  /** `cohort_sessions.session_date` của buổi có `lessons.order_index = 3`. `null` nếu cohort chưa có buổi 3 trong lịch (chưa từng xảy ra trong vận hành bình thường — coi là bất thường). */
  session3Date: Date | null;
}

export interface CreateEnrollmentDeferralInput {
  fromEnrollmentId: bigint;
  reason: string;
  expiresAt: Date;
  approvedBy: bigint;
}

export interface RefundEnrollmentInput {
  reason: string;
}

export interface DeferEnrollmentInput {
  reason: string;
  /** Panda quyết định (phiên B9): academic_admin tự nhập, không có công thức tự tính — xem `defer-enrollment.dto.ts`. */
  creditAmount: Prisma.Decimal;
  expiresAt: Date;
}

/** Response DTO — BigInt/Date đã serialize sang string, an toàn cho JSON. */
export interface EnrollmentActionResponseDto {
  id: string;
  status: EnrollmentStatus;
}

/** B13 (`BotGatewayModule`, API-BOT-01 `allowed_contexts` assembly) — cohort của một active enrollment, kèm `cohorts.code` cho response field `cohort_code`. */
export interface ActiveEnrollmentCohortRecord {
  cohortId: bigint;
  cohortCode: string;
}

/** Một lớp học viên đang ghi danh `active` kèm khoá của lớp — phạm vi tài liệu Bé Thông được tra
 * (`.ai/DC-be-thong-tai-lieu-khoa-lop.md` H2). `courseId` lấy từ `curriculum_versions.course_id`. */
export interface ActiveKnowledgeScopeRecord {
  cohortId: bigint;
  cohortCode: string;
  courseId: bigint;
}

export interface StudentProgressRecord {
  cohortId: bigint;
  cohortCode: string;
  totalSessions: number;
  attendedSessions: number;
  totalAssignments: number;
  passedAssignments: number;
}

export interface StudentProgressResult {
  progress: {
    cohort_id: number;
    cohort_code: string;
    total_sessions: number;
    attended_sessions: number;
    total_assignments: number;
    passed_assignments: number;
    pending_assignments: number;
    attendance_rate_percent: number;
  };
}

/** Entitlement đã resolve cho một tín hiệu player của chính học viên. */
export interface LessonVideoProgressTargetRecord {
  enrollmentId: bigint;
  isReleased: boolean;
}

export interface LessonVideoProgressResponseDto {
  status: "not_started" | "in_progress" | "completed";
  video_percent: number;
  completed_at: string | null;
}

/** Response của lệnh staff xác nhận lesson policy `manual`. */
export interface ManualLessonCompletionResponseDto {
  status: "completed";
  completed_at: string;
}

/** Entitlement của một enrollment cụ thể trong cohort/version trước khi staff hoàn thành lesson. */
export interface ManualLessonProgressTargetRecord {
  enrollmentId: bigint;
  isReleased: boolean;
  completionPolicy: string;
}

/**
 * Một dòng của R-02 `GET /v1/me/enrollments` (`SPEC-web §8b.4`).
 *
 * `progress` là aggregate — SPEC bắt buộc tính bằng **một query có `GROUP BY`**, KHÔNG phải
 * N+1 (mỗi enrollment một query đếm). Học viên học song song 2 khoá là ca thật
 * (`cross-core Kịch Bản 10`), nên N+1 ở đây nhân lên theo số lớp.
 */
export interface MyEnrollmentRecord {
  id: bigint;
  status: string;
  enrolledAt: Date;
  activatedAt: Date | null;
  cohort: {
    id: bigint;
    code: string;
    title: string;
    status: string;
    /** D15 (DR §7): `'live' | 'self_paced'`, từ `lop_hoc.cohorts.delivery_mode`. */
    deliveryMode: string;
    startDate: Date;
    timezone: string;
    course: { id: bigint; slug: string; title: string; thumbnailKey: string | null };
  };
  progress: {
    lessonsTotal: number;
    lessonsCompleted: number;
    assignmentsTotal: number;
    assignmentsPassed: number;
  };
}

// ---------------------------------------------------------------------------
// 7 lệnh khai sinh dữ liệu — lát C (lệnh 7), SPEC-web §8 v4.11 + §8a.
// ---------------------------------------------------------------------------

/** `cohorts.status` mà `POST /v1/enrollments` chấp nhận (§8, nguyên văn). */
export const ENROLLABLE_COHORT_STATUSES = [
  "enrollment_open",
  "upcoming",
  "in_progress",
] as const;

/** Row cohort ĐÃ KHOÁ (`SELECT ... FOR UPDATE`) — INV-006 điểm serialize. */
export interface LockedCohortRecord {
  id: bigint;
  status: string;
  capacity: number;
}

export interface CreateEnrollmentRowInput {
  userId: bigint;
  cohortId: bigint;
  status: EnrollmentStatus;
  dongYNhanTin: boolean;
  activatedAt: Date | null;
}

/** Ghi danh hiện có của (user, cohort), đọc `FOR UPDATE`. */
export interface LockedEnrollmentRecord {
  id: bigint;
  status: EnrollmentStatus;
}

/** Sinh viên đủ điều kiện gán lớp: có role `student`; mang email/sđt để ghi vào payload event. */
export interface AssignableStudentRecord {
  id: bigint;
  email: string;
  sdt: string | null;
}

/** Ghi danh vừa mở lại (UPDATE ... RETURNING). */
export interface ReopenedEnrollmentRecord {
  id: bigint;
  userId: bigint;
  cohortId: bigint;
  status: EnrollmentStatus;
  activatedAt: Date;
}

export interface CreatedEnrollmentRecord {
  id: bigint;
  userId: bigint;
  cohortId: bigint;
  status: EnrollmentStatus;
  enrolledAt: Date;
  activatedAt: Date | null;
}

/**
 * Response của lệnh 7. KHÔNG chứa `email`/`sdt` của học viên: §8b.3 liệt kê
 * field cấm xuất hiện trong response, và ở đây không có lý do nghiệp vụ nào
 * cần echo lại PII mà chính người gọi vừa gửi lên.
 */
export interface CreatedEnrollmentResponseDto {
  id: string;
  userId: string;
  cohortId: string;
  status: EnrollmentStatus;
  enrolledAt: string;
  activatedAt: string | null;
  /** Row `nguoi_dung` vừa được tạo mới, hay đã có sẵn từ trước. */
  userCreated: boolean;
}

/**
 * Trạng thái ghi danh cũ mà `assignExistingUser` được phép mở lại về `active`. `deferred` không có ở đây: bảo lưu đã
 * cấp tín dụng học phí (`enrollment_deferrals`, `tuition_credit_*`), mở lại thẳng sẽ giữ cả chỗ học lẫn tín dụng.
 */
export const REOPENABLE_ENROLLMENT_STATUSES = ["withdrawn", "suspended"] as const;

/** Response của `POST /v1/cohorts/:cohortId/enrollments/existing-user` (snake_case, hợp đồng T2). */
export interface AssignedExistingUserResponseDto {
  id: string;
  user_id: string;
  cohort_id: string;
  status: "active";
  activated_at: string;
  reopened: boolean;
  previous_status: EnrollmentStatus | null;
}
