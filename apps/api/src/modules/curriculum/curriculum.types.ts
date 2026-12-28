import type { Prisma } from "@prisma/client";

/**
 * `curriculum_versions.status` — CHECK constraint db/migrations/002 dòng 35.
 * Union ép compile-time thay vì `string` trần, cùng pattern với `HncaRole`.
 */
export const CURRICULUM_VERSION_STATUSES = [
  "draft",
  "published",
  "archived",
] as const;
export type CurriculumVersionStatus =
  (typeof CURRICULUM_VERSION_STATUSES)[number];

export interface CurriculumVersionRecord {
  id: bigint;
  courseId: bigint;
  versionCode: string;
  title: string;
  status: CurriculumVersionStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface LessonChildAssignment {
  title: string;
  promptMarkdown: string;
  maxScore: Prisma.Decimal;
  passingScore: Prisma.Decimal;
  maxAttempts: number;
}

export interface LessonChildResource {
  title: string;
  resourceType: string;
  storageKey: string | null;
  externalUrl: string | null;
  fileSizeBytes: bigint | null;
}

/**
 * Một lesson nguồn kèm toàn bộ con cháu cần deep-clone (§14
 * `POST /v1/curriculum-versions/:id/clone`) — Assignment 1-1 optional,
 * LessonResource 1-N.
 */
export interface LessonWithChildrenRecord {
  orderIndex: number;
  title: string;
  description: string | null;
  videoProvider: string;
  videoId: string | null;
  completionPolicy: string;
  assignment: LessonChildAssignment | null;
  resources: LessonChildResource[];
}

export interface CreateCurriculumVersionInput {
  courseId: bigint;
  versionCode: string;
  title: string;
}

export interface CreateLessonInput {
  curriculumVersionId: bigint;
  orderIndex: number;
  title: string;
  description: string | null;
  videoProvider: string;
  videoId: string | null;
  completionPolicy: string;
}

export interface CreateAssignmentInput extends LessonChildAssignment {
  lessonId: bigint;
}

export interface CreateLessonResourceInput extends LessonChildResource {
  lessonId: bigint;
}

/** Response DTO — BigInt/Date đã serialize sang string, an toàn cho JSON. */
export interface CurriculumVersionResponseDto {
  id: string;
  courseId: string;
  versionCode: string;
  title: string;
  status: CurriculumVersionStatus;
  createdAt: string;
  updatedAt: string;
}

export interface CloneCurriculumVersionInput {
  versionCode: string;
  title?: string;
}

export interface ActiveCurriculumEnrollmentRecord {
  cohortId: bigint;
  curriculumVersionId: bigint;
}

export interface ReleasedLessonResourcesRecord {
  lessonTitle: string;
  resources: Array<{
    title: string;
    resourceType: string;
    storageKey: string | null;
    externalUrl: string | null;
  }>;
}

export interface LessonResourcesResult {
  session_order: number;
  lesson_title: string;
  resources: Array<{ title: string; resource_type: string; url: string }>;
}

// ---------------------------------------------------------------------------
// GET /v1/me/cohort-sessions/:id (DR-web-hoc-vien-v1 D2, PLAN-web-hoc-vien-A-api
// Việc 1) — biến thể theo sessionId của `getLessonResources`/`AssignmentRecord`,
// dùng khi CALLER (`CohortsService`) đã tự xác nhận buổi released bằng predicate
// `SPEC-web §8b.4` B (`l.curriculum_version_id = c.curriculum_version_id`).
// ---------------------------------------------------------------------------

export interface LessonResourceRecord {
  id: bigint;
  title: string;
  resourceType: string;
  storageKey: string | null;
  externalUrl: string | null;
  fileSizeBytes: bigint | null;
}

/** R-15 shape: `download_url`+`expires_at` (private), hoặc `external_url` (`external_link`). */
export interface SessionResourceDto {
  id: number;
  title: string;
  resource_type: string;
  file_size_bytes: number | null;
  download_url?: string;
  external_url?: string;
  expires_at?: string;
}

/** Assignment 1-1 của lesson — KHÔNG mang `deadline` (cột đó nằm ở `cohort_sessions`, module Cohorts). */
export interface AssignmentSummaryRecord {
  id: bigint;
  title: string;
  promptMarkdown: string;
  maxAttempts: number;
}

export interface CurriculumContextRecord {
  cohortId: bigint;
  curriculumVersionId: bigint;
  versionTag: string;
  releasedSessions: number[];
}

export interface CurriculumContextCacheResult {
  cohort_id: number;
  curriculum_version_id: number;
  version_tag: string;
  released_sessions: number[];
  cache_digest: string;
}

/**
 * B-RAG (API-BOT-24) — nguồn dữ liệu cho `RagQueryService.queryKnowledge`
 * (`docs/spec/07. SPEC-rag.md` §5, KHÔNG bao gồm điều kiện enrollment — caller
 * PHẢI tự kiểm `EnrollmentService.hasActiveEnrollment` riêng để phân biệt
 * `NOT_ENROLLED` vs `LOCKED_CURRICULUM_ACCESS`, xem docstring
 * `CurriculumRepository.findAllowedLessonIdsForRag`). `allowedLessonIds`
 * rỗng nghĩa là cohort tồn tại (và actor active enrollment, theo check
 * riêng) nhưng KHÔNG có session nào released/unlocked — LOCKED_CURRICULUM_ACCESS.
 */
/** Phạm vi tài liệu Bé Thông của MỘT lớp: chính lớp đó + khoá của lớp
 * (`.ai/DC-be-thong-tai-lieu-khoa-lop.md` H4). */
export interface CohortKnowledgeScopeRecord {
  cohortId: bigint;
  cohortCode: string;
  courseId: bigint;
}

export interface RagAllowedLessonsRecord {
  curriculumVersionId: bigint;
  allowedLessonIds: bigint[];
}

// ---------------------------------------------------------------------------
// 7 lệnh khai sinh dữ liệu — lát A (lệnh 1-4), SPEC-web §8 v4.11 + §8a.
// ---------------------------------------------------------------------------

export interface CreateCourseInput {
  slug: string;
  title: string;
  description: string | null;
  programId: bigint | null;
  sortOrder: number;
}

export interface CourseRecord {
  id: bigint;
  slug: string;
  title: string;
  description: string | null;
  thumbnailKey: string | null;
  programId: bigint | null;
  sortOrder: number;
  isPublished: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/** Một dòng R-26: course kèm cờ "hiện trên trang Khóa học" và số lớp `enrollment_open`/`upcoming`. */
export interface AdminCourseRecord extends CourseRecord {
  hienTrenDanhMuc: boolean;
  openCohorts: number;
}

export interface CourseResponseDto {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  thumbnailKey: string | null;
  programId: string | null;
  sortOrder: number;
  isPublished: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Một lớp của course trong cây course → lớp của `/quan-tri` (R-26). */
export interface AdminCourseCohortRecord {
  id: bigint;
  courseId: bigint;
  code: string;
  title: string;
  status: string;
  deliveryMode: string;
  capacity: number;
}

/** `enrolled_count` là số chỗ đã chiếm theo INV-006 (`EnrollmentService.countConsumedSeatsByCohort`). */
export interface AdminCourseCohortDto {
  id: string;
  code: string;
  title: string;
  status: string;
  delivery_mode: string;
  capacity: number;
  enrolled_count: number;
}

export interface AdminCourseResponseDto extends CourseResponseDto {
  /** Presigned GET ảnh bìa (TTL `COURSE_THUMBNAIL_URL_TTL_SECONDS`); `null` khi chưa có ảnh. */
  thumbnailUrl: string | null;
  hien_tren_danh_muc: boolean;
  open_cohorts: number;
  cohorts: AdminCourseCohortDto[];
}

export interface LessonRecord {
  id: bigint;
  curriculumVersionId: bigint;
  orderIndex: number;
  title: string;
  description: string | null;
  videoProvider: string;
  videoId: string | null;
  completionPolicy: string;
  createdAt: Date;
}

export interface LessonResponseDto {
  id: string;
  curriculumVersionId: string;
  orderIndex: number;
  title: string;
  description: string | null;
  videoProvider: string;
  videoId: string | null;
  completionPolicy: string;
  createdAt: string;
}

/**
 * Lesson kèm status của version chứa nó — một query, đủ để
 * `POST /v1/lessons/:id/assignment` phân biệt 3 nhánh lỗi đã freeze
 * (404 lesson không có · 409 CURRICULUM_NOT_DRAFT · 409
 * ASSIGNMENT_ALREADY_EXISTS) mà không phải đọc thêm vòng nào.
 */
export interface LessonWithVersionStatusRecord {
  id: bigint;
  curriculumVersionId: bigint;
  versionStatus: CurriculumVersionStatus;
  hasAssignment: boolean;
}

export interface AssignmentRecord {
  id: bigint;
  lessonId: bigint;
  title: string;
  promptMarkdown: string;
  maxScore: Prisma.Decimal;
  passingScore: Prisma.Decimal;
  maxAttempts: number;
  createdAt: Date;
}

/**
 * `maxScore`/`passingScore` serialize thành STRING, không phải `number`:
 * `NUMERIC(4,2)` là decimal chính xác, còn IEEE-754 thì không — trả number là
 * tự mở đường cho 5.1 hiện thành 5.0999999. Cùng lý do BigInt trả string.
 */
export interface AssignmentResponseDto {
  id: string;
  lessonId: string;
  title: string;
  promptMarkdown: string;
  maxScore: string;
  passingScore: string;
  maxAttempts: number;
  createdAt: string;
}

/**
 * Một bài học học viên được đọc (tool MCP `get_lesson`): bài của phiên bản lớp mình đang ghim,
 * đã release cho lớp đó; hoặc bất kỳ bài nào của phiên bản được cấp thêm cho lớp
 * (`lop_hoc.cohort_curriculum_access`). `access` cho biết đi qua đường nào.
 */
export interface StudentLessonRecord {
  id: bigint;
  curriculumVersionId: bigint;
  versionCode: string;
  versionTitle: string;
  courseTitle: string;
  orderIndex: number;
  title: string;
  description: string | null;
  videoProvider: string | null;
  videoId: string | null;
  access: "released_in_own_cohort" | "granted_version";
  resources: LessonResourceRecord[];
  assignment: {
    id: bigint;
    title: string;
    promptMarkdown: string;
    maxScore: Prisma.Decimal;
    passingScore: Prisma.Decimal;
    maxAttempts: number;
  } | null;
}

export interface StudentLessonDto {
  id: string;
  curriculum_version: { id: string; version_code: string; title: string };
  course_title: string;
  order_index: number;
  title: string;
  description: string | null;
  video: { provider: string | null; id: string } | null;
  access: StudentLessonRecord["access"];
  resources: SessionResourceDto[];
  assignment: {
    id: string;
    title: string;
    prompt_markdown: string;
    max_score: string;
    passing_score: string;
    max_attempts: number;
  } | null;
}
