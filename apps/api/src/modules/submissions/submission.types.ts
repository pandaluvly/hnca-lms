import type { Prisma } from "@prisma/client";

/**
 * `assignment_submissions.status` — CHECK `assignment_submissions_status_check_v2` (migration 033).
 * `superseded`: bản đang chờ chấm đã bị học viên nộp lại; bản thay mang cùng `attempt_no`.
 */
export const SUBMISSION_STATUSES = [
  "submitted",
  "needs_revision",
  "passed",
  "superseded",
] as const;
export type SubmissionStatus = (typeof SUBMISSION_STATUSES)[number];

/**
 * Staff may read prior work for these non-terminal enrollment states. Keeping
 * the policy named here prevents the staff query from silently diverging from
 * the equivalent student read policy.
 */
export const STAFF_READABLE_SUBMISSION_ENROLLMENT_STATUSES = [
  "active",
  "completed",
  "suspended",
] as const;

/** `submission_reviews.status` — CHECK constraint migration 005 dòng 84 (không có 'submitted'). */
export const REVIEW_STATUSES = ["needs_revision", "passed"] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

/**
 * Context của `assignments.id` + `lessons.curriculum_version_id` — cần để
 * tìm đúng enrollment active của actor (join theo `cohorts.curriculum_version_id`,
 * KHÔNG phải `course_id` — một course có thể có nhiều curriculum_version,
 * một cohort bị khoá vào ĐÚNG MỘT version, migration 003 dòng 25).
 */
export interface AssignmentContextRecord {
  id: bigint;
  maxAttempts: number;
  lessonId: bigint;
  curriculumVersionId: bigint;
}

/**
 * Enrollment active của actor khớp đúng curriculum_version của assignment,
 * kèm `assignment_deadline` HIỆU LỰC (đọc/tính qua `cohort_sessions` +
 * `cohorts`/`lessons` — CONTRA-PENDING giống B9: `§12` Read-only
 * Dependencies của `SubmissionsModule` chỉ liệt `enrollments, assignments,
 * upload_intents`, KHÔNG liệt `cohort_sessions`/`cohorts` tường minh.
 * `§14`/`SPEC-web` v4.8 §8 lại đóng băng "Gắn is_late = now > deadline" mà
 * không có cách nào evaluate nếu không đọc `cohort_sessions.assignment_deadline`.
 * Đọc trực tiếp bằng `$queryRaw` ngay trong `SubmissionsRepository` (không
 * import `CohortsRepository`/`EnrollmentRepository`), cùng precedent B8/B9
 * đã lập.
 *
 * D15 (Plan C task 3, `.dely-dispatch/prompt-C-T3.md`): với lớp `self_paced`, giá trị này
 * không còn là `cohort_sessions.assignment_deadline` thô nữa — dùng chung
 * `EFFECTIVE_ASSIGNMENT_DEADLINE_SQL` (`cohorts/effective-deadline.sql.ts`), tính riêng theo
 * `enrollments.activated_at` của CHÍNH enrollment này. Lớp `live` không đổi.
 */
export interface ActiveEnrollmentForAssignmentRecord {
  enrollmentId: bigint;
  cohortId: bigint;
  assignmentDeadline: Date | null;
}

export interface SubmissionAttemptsSummary {
  /** Số lượt đã dùng — không tính bản `superseded` (bản thay mang cùng `attempt_no`). */
  attemptsCount: number;
  /** Tổng số dòng lịch sử, kể cả bản `superseded` — cùng con số web gửi ở `attempts_seen` (D29). */
  rowsCount: number;
  hasPendingReview: boolean;
  /** Đã có lượt `passed` — không nộp thêm (DC nộp lại khi chờ chấm H5). */
  hasPassed: boolean;
  /** Bản đang chờ chấm (nếu có) — đích của "Nộp lại" khi chờ chấm. */
  pending: { id: bigint; attemptNo: number } | null;
}

/**
 * D23 (`.ai/DR-web-hoc-vien-v1.md` §8, `.ai/PLAN-web-hoc-vien-G.md` task 4) — kết quả của
 * `SubmissionsService.resolveSubmissionContext` (phần ĐỌC + HEAD R2, KHÔNG transaction): input
 * công khai cho `SubmissionsService.writeSubmission` (phần GHI, nhận `tx` TỪ NGOÀI). Kiểu này
 * tách RIÊNG (export) vì ranh giới transaction giờ nằm ở CALLER, không còn bên trong một hàm
 * duy nhất: route Web (`submitAssignment`) tự mở `$transaction` của chính nó; route Bot
 * (`BotGatewayIngressService.submitAssignmentViaBot`) gọi `resolveSubmissionContext` TRƯỚC khi mở
 * `this.prisma.$transaction` của NÓ, rồi truyền `resolved` vào `writeSubmission` bên trong
 * transaction đó — không có bản sao logic nào khác cho bot.
 */
export interface ResolvedSubmissionContext {
  enrollment: ActiveEnrollmentForAssignmentRecord;
  lessonId: bigint;
  /** Lượt dự kiến lúc đọc — `writeSubmission` quyết lại trong transaction sau khi giữ khoá. */
  attemptNo: number;
  maxAttempts: number;
  filesMeta: Prisma.InputJsonValue | null;
  verifiedUploadIds: string[];
}

/**
 * Đọc `upload_intents` — Read-only Dependency tường minh của
 * `SubmissionsModule` (§12), nên `SubmissionsRepository` tự query trực tiếp
 * (KHÔNG qua `StorageService`/`StorageRepository`) — chỉ phần GHI (CAS
 * attach) mới bắt buộc đi qua Facade `StorageService` (§3.2, §16.2).
 */
export interface UploadIntentForAttachRecord {
  id: bigint;
  uploadId: string;
  userId: bigint;
  assignmentId: bigint;
  /**
   * D20 (`.ai/DR-web-hoc-vien-v1.md` §8, Plan G task 2) — lớp mà vé upload đã ghi lúc xin
   * (`upload_intents.cohort_id`, cột có sẵn, không đổi schema). `verifyUploads` so field này với
   * `cohortId` của lượt nộp đang xử lý; khác lớp ⇒ từ chối như một upload không hợp lệ
   * (`UPLOAD_INTENT_UNVERIFIED`) — "vé upload phải cùng lớp với lượt nộp".
   */
  cohortId: bigint;
  fileName: string;
  expectedMime: string;
  expectedSizeBytes: bigint;
  storageKey: string;
  status: string;
  expiresAt: Date;
}

export interface CreateSubmissionInput {
  enrollmentId: bigint;
  assignmentId: bigint;
  attemptNo: number;
  submissionText: string | null;
  externalUrl: string | null;
  filesMeta: Prisma.InputJsonValue | null;
  isLate: boolean;
  /** Cột `link_access_unverified` (migration 032); vắng mặt ⇒ `false`. */
  linkAccessUnverified?: boolean;
}

export interface CreateSubmissionResult {
  id: bigint;
  attemptNo: number;
  status: SubmissionStatus;
  isLate: boolean;
  submittedAt: Date;
}

/**
 * Kết quả predicate "Staff chấm bài" (§12.3) — JOIN
 * `assignment_submissions -> enrollments -> trainer_assignments`. `null`
 * nghĩa là 0 row: hoặc submission không tồn tại, hoặc actor không được gán
 * cohort đó — CỐ Ý không phân biệt hai trường hợp (§12.3 nguyên tắc 2:
 * "0 row = từ chối, không bao giờ fallback"; tránh lộ tồn tại submission
 * cho staff không có quyền).
 */
export interface SubmissionForReviewRecord {
  id: bigint;
  status: SubmissionStatus;
  enrollmentId: bigint;
  lessonId: bigint;
}

export interface StaffCohortSubmissionRecord {
  id: bigint;
  status: SubmissionStatus;
  attemptNo: number;
  isLate: boolean;
  submittedAt: Date;
  assignmentId: bigint;
  assignmentTitle: string;
  sessionId: bigint | null;
  sessionDate: Date | null;
  studentUserId: bigint;
  studentHoTen: string;
}

export interface StaffCohortSubmissionDto {
  id: string;
  status: SubmissionStatus;
  attempt_no: number;
  is_late: boolean;
  submitted_at: string;
  assignment: { id: string; title: string };
  session: { id: string; session_date: string } | null;
  student: { user_id: string; ho_ten: string };
}

export interface StaffSubmissionDetailRecord {
  id: bigint;
  status: SubmissionStatus;
  enrollmentId: bigint;
  cohortId: bigint;
  assignmentId: bigint;
  lessonId: bigint;
  attemptNo: number;
  isLate: boolean;
  submittedAt: Date;
  submissionText: string | null;
  externalUrl: string | null;
  filesMeta: Prisma.JsonValue | null;
  assignment: {
    title: string;
    promptMarkdown: string;
    maxScore: Prisma.Decimal;
    passingScore: Prisma.Decimal;
    maxAttempts: number;
  };
  cohort: { code: string; title: string };
  student: { userId: bigint; hoTen: string };
}

export interface StaffSubmissionDetailDto {
  id: string;
  status: SubmissionStatus;
  attempt_no: number;
  is_late: boolean;
  submitted_at: string;
  submission_text: string | null;
  external_url: string | null;
  /** `true` ⇒ hệ thống chưa kiểm được link `external_url` có mở công khai được không. */
  link_access_unverified: boolean;
  files: SubmissionFileDto[];
  review: StaffSubmissionHistoryDto["review"];
  assignment: {
    id: string;
    title: string;
    prompt_markdown: string;
    max_score: string;
    passing_score: string;
    max_attempts: number;
  };
  cohort: { id: string; code: string; title: string };
  session: { id: string; session_date: string } | null;
  student: { user_id: string; ho_ten: string };
  history: StaffSubmissionHistoryDto[];
  can_review: boolean;
}

export interface StaffSubmissionHistoryDto {
  id: string;
  attempt_no: number;
  status: SubmissionStatus;
  submission_text: string | null;
  external_url: string | null;
  link_access_unverified: boolean;
  files: SubmissionFileDto[];
  is_late: boolean;
  submitted_at: string;
  review: {
    status: ReviewStatus;
    score: string | null;
    feedback_text: string;
    reviewed_at: string;
    reviewer_ho_ten: string;
  } | null;
}

export interface CreateReviewInput {
  submissionId: bigint;
  reviewerId: bigint;
  status: ReviewStatus;
  score: Prisma.Decimal | null;
  feedbackText: string;
}

export interface CreateReviewResult {
  id: bigint;
}

/**
 * Attempt mới nhất của một assignment (theo `attempt_no` cao nhất) — B-WEB-T2
 * (`PLAN-web-hoc-vien-A-api` Việc 2, R-05) cần đủ field này để dựng
 * `latest_submission` trong response, không chỉ `status` như bản gốc B14 (Bot)
 * dùng cho `current_attempts`/`status`.
 */
export interface LatestSubmissionRecord {
  id: bigint;
  attemptNo: number;
  status: SubmissionStatus;
  submittedAt: Date;
  isLate: boolean;
}

/** Response DTO chung cho cả 2 command — BigInt/Date đã serialize sang string. */
export interface SubmitAssignmentResponseDto {
  submissionId: string;
  attemptNo: number;
  status: SubmissionStatus;
  isLate: boolean;
  submittedAt: string;
}

export interface ReviewSubmissionResponseDto {
  id: string;
  status: SubmissionStatus;
}

// ---------------------------------------------------------------------------
// B14 (API-BOT-11) — GET /v1/bot/assignments/open
// ---------------------------------------------------------------------------

/**
 * `status` — SPEC-api §13.2 Response literal chỉ ghi `status: string` (KHÔNG
 * enum, KHÔNG Response Field Provenance Matrix cho route này) — tự chọn suy
 * ra từ attempt gần nhất (`assignment_submissions.status` của `attemptNo`
 * cao nhất), fallback `"not_submitted"` khi chưa nộp lần nào. CONTRA-PENDING
 * nếu SPEC sau này freeze vocabulary khác.
 */
export interface OpenAssignmentRecord {
  assignmentId: bigint;
  cohortId: bigint;
  title: string;
  deadline: Date | null;
  maxAttempts: number;
  currentAttempts: number;
  status: SubmissionStatus | "not_submitted";
  // B-WEB-T2 — thêm CHO R-05 web, KHÔNG đổi field cũ ở trên (Bot API-BOT-11
  // vẫn đọc nguyên `currentAttempts`/`status`, không đọc hai field dưới).
  // `sessionId` LUÔN resolve được: assignment chỉ lọt qua
  // `relevantAssignments` khi lesson của nó có một `cohort_session` khớp
  // trong CHÍNH cohort đang xét (điều kiện `releasedLessonIds`), nên map
  // `sessionIdByLesson` (cùng cohort) luôn có entry — không cần `| null`.
  sessionId: bigint;
  latestSubmission: LatestSubmissionRecord | null;
}

export interface OpenAssignmentResponseDto {
  assignment_id: number;
  cohort_id: number;
  title: string;
  deadline: string | null;
  is_overdue: boolean;
  max_attempts: number;
  current_attempts: number;
  status: string;
}

/** Public class-group shape.  It intentionally has no submission or attempt fields. */
export interface GroupOpenAssignmentRecord {
  title: string;
  deadline: Date | null;
}

export interface GroupOpenAssignmentDto {
  title: string;
  deadline: string | null;
}

// ---------------------------------------------------------------------------
// B-WEB-T2 (PLAN-web-hoc-vien-A-api Việc 2, DR-web-hoc-vien-v1 D6) —
// GET /v1/me/assignments (R-05) + GET /v1/me/assignments/:id/submissions (R-06)
// ---------------------------------------------------------------------------

/**
 * Remediation A-T2 (finding "Important") — `id` là SỐ ở đây, KHÔNG phải chuỗi: mẫu JSON R-05
 * của `SPEC-web.md` (`"latest_submission": { "id": 501, ... }`) là số trần. Khác quy ước
 * `SubmitAssignmentResponseDto.submissionId`/`ReviewSubmissionResponseDto.id` (string) — hai
 * type đó là response của route GHI (`POST .../submissions`, `POST .../review`), một quy ước
 * RIÊNG không áp dụng cho route ĐỌC này.
 */
export interface MyAssignmentLatestSubmissionDto {
  id: number;
  attempt_no: number;
  status: SubmissionStatus;
  submitted_at: string;
  is_late: boolean;
}

/** Shape R-05 (`SPEC-web §8b.4`) — KHÔNG có field `status` (đó là bộ lọc query, dẫn xuất, không phải cột trả về). */
export interface MyAssignmentResponseDto {
  assignment_id: number;
  title: string;
  max_attempts: number;
  cohort_id: number;
  session_id: number;
  deadline: string | null;
  is_overdue: boolean;
  latest_submission: MyAssignmentLatestSubmissionDto | null;
  attempts_used: number;
  attempts_remaining: number;
}

/**
 * Toàn bộ attempt của actor cho MỘT assignment — repository record TRƯỚC khi ký presigned URL
 * (`filesMeta` còn nguyên `storage_key`, KHÔNG BAO GIỜ được rời repository/service mà chưa qua
 * `SubmissionsService.signSubmissionFiles`, §8b.3).
 */
export interface SubmissionHistoryRecord {
  id: bigint;
  attemptNo: number;
  status: SubmissionStatus;
  submissionText: string | null;
  externalUrl: string | null;
  /** Cột `link_access_unverified` (migration 032). */
  linkAccessUnverified: boolean;
  filesMeta: Prisma.JsonValue | null;
  isLate: boolean;
  submittedAt: Date;
  review: {
    status: ReviewStatus;
    score: Prisma.Decimal | null;
    feedbackText: string;
    reviewedAt: Date;
    reviewerHoTen: string;
  } | null;
}

export interface SubmissionFileDto {
  file_name: string;
  size_bytes: number;
  download_url: string;
  expires_at: string;
}

// ---------------------------------------------------------------------------
// D27 (`.ai/DR-web-hoc-vien-v1.md` §9, `.ai/PLAN-web-hoc-vien-H.md` Task H1) —
// GET/PUT /v1/me/assignments/:id/draft
// ---------------------------------------------------------------------------

/** Một dòng `lop_hoc.assignment_submission_drafts` — gắn theo `enrollment_id` (D20), không `user_id` trần. */
export interface AssignmentSubmissionDraftRecord {
  submissionText: string | null;
  externalUrl: string | null;
  updatedAt: Date;
}

/** Input `PUT /v1/me/assignments/:id/draft` — cả hai trường rỗng ⇒ caller (Service) xoá row. */
export interface UpsertDraftInput {
  enrollmentId: bigint;
  assignmentId: bigint;
  submissionText: string | null;
  externalUrl: string | null;
}

export interface AssignmentSubmissionDraftResponseDto {
  submission_text: string | null;
  external_url: string | null;
  updated_at: string;
}

export interface SubmissionHistoryReviewDto {
  status: ReviewStatus;
  score: string | null;
  feedback_text: string;
  reviewed_at: string;
  reviewer: { ho_ten: string };
}

/**
 * Shape R-06 (`SPEC-web §8b.4`) — một attempt. Route trả MẢNG các object này (mọi attempt).
 * Remediation A-T2 (finding "Important"): `id` là SỐ, cùng lý do `MyAssignmentLatestSubmissionDto.id`.
 */
export interface SubmissionHistoryResponseDto {
  id: number;
  attempt_no: number;
  status: SubmissionStatus;
  submission_text: string | null;
  external_url: string | null;
  files: SubmissionFileDto[];
  is_late: boolean;
  submitted_at: string;
  review: SubmissionHistoryReviewDto | null;
}
