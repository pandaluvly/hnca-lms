import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../common/database/prisma.service";
import type { RepositoryContext } from "../../common/database/base.repository";
import { EFFECTIVE_ASSIGNMENT_DEADLINE_SQL } from "../cohorts/effective-deadline.sql";
import { ASSIGNMENT_CURRICULUM_VERSION_SQL, ASSIGNMENT_VISIBLE_TO_STUDENT_SQL } from "./assignment-visibility.sql";
import { STAFF_READABLE_SUBMISSION_ENROLLMENT_STATUSES } from "./submission.types";
import type {
  ActiveEnrollmentForAssignmentRecord,
  AssignmentContextRecord,
  AssignmentSubmissionDraftRecord,
  CreateReviewInput,
  CreateReviewResult,
  CreateSubmissionInput,
  CreateSubmissionResult,
  OpenAssignmentRecord,
  GroupOpenAssignmentRecord,
  ReviewStatus,
  SubmissionAttemptsSummary,
  SubmissionForReviewRecord,
  SubmissionHistoryRecord,
  SubmissionStatus,
  StaffSubmissionDetailRecord,
  StaffCohortSubmissionRecord,
  UploadIntentForAttachRecord,
  UpsertDraftInput,
} from "./submission.types";

function staffCohortLatestSubmissionsWhere(cohortId: bigint, status: SubmissionStatus): Prisma.Sql {
  const statuses = Prisma.join([...STAFF_READABLE_SUBMISSION_ENROLLMENT_STATUSES]);
  return Prisma.sql`
    WHERE e.cohort_id = ${cohortId}
      AND e.status IN (${statuses})
      AND s.status = ${status}
      AND NOT EXISTS (
        SELECT 1 FROM lop_hoc.assignment_submissions newer
        WHERE newer.enrollment_id = s.enrollment_id
          AND newer.assignment_id = s.assignment_id
          AND newer.attempt_no > s.attempt_no
      )
  `;
}

/**
 * Physical writer của `lop_hoc.assignment_submissions`, `submission_reviews`
 * (nhánh `hnca-api`, §4) — logical consumer `SubmissionsModule` (§12). B10
 * chưa chạm `quick_feedback_templates` (không có command nào cho bảng đó
 * được freeze ở `§14`). Field allowlist tường minh mọi query — không
 * `SELECT *`.
 */
@Injectable()
export class SubmissionsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findAssignmentContext(
    assignmentId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<AssignmentContextRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.assignment.findUnique({
      where: { id: assignmentId },
      select: {
        id: true,
        maxAttempts: true,
        lessonId: true,
        lesson: { select: { curriculumVersionId: true } },
      },
    });
    if (!row) return null;
    return {
      id: row.id,
      maxAttempts: row.maxAttempts,
      lessonId: row.lessonId,
      curriculumVersionId: row.lesson.curriculumVersionId,
    };
  }

  /**
   * Enrollment của actor khớp `curriculum_version_id` của assignment (không
   * phải `course_id` — xem docstring `ActiveEnrollmentForAssignmentRecord`),
   * kèm `assignment_deadline` HIỆU LỰC của đúng buổi ứng với `lessons.id = lessonId`.
   *
   * Remediation A-T2 (finding "Important" — enrollment statuses lệch
   * P-STUDENT): `enrollmentStatuses` giờ TRUYỀN TỪ CALLER thay vì hardcode
   * `"active"` — luồng nộp bài (`SubmissionsService.resolveSubmissionContext`, dùng chung cho
   * `submitAssignment` Web lẫn `BotGatewayIngressService.submitAssignmentViaBot`, D23)
   * vẫn truyền `["active"]` (không đổi hành vi), R-06
   * (`getMySubmissionHistory`) truyền P-STUDENT đầy đủ
   * (`P_STUDENT_ENROLLMENT_STATUSES`, `submissions.service.ts`). `status: {
   * in: ... }` vẫn là một mệnh đề trong WHERE của chính câu query — không
   * phải lọc ở tầng application.
   *
   * D15 (`.dely-dispatch/prompt-C-T3.md`) — viết lại từ Prisma ORM sang
   * `$queryRaw` để dùng CHUNG `EFFECTIVE_ASSIGNMENT_DEADLINE_SQL` (Plan C task 3): lớp `live`
   * ra CÙNG giá trị `cs.assignment_deadline` như bản Prisma cũ (Bot — `submitAssignmentViaBot`,
   * `HIGH` risk ở impact analysis — chỉ chạm lớp `live`, hành vi giữ nguyên byte-for-byte); lớp
   * `self_paced` ra hạn tính riêng theo `e.activated_at` của CHÍNH enrollment này. `LEFT JOIN`
   * (không `INNER`) với `cohort_sessions` — một enrollment hợp lệ không bao giờ được làm biến
   * mất chỉ vì buổi của lesson đó chưa được tạo (dữ liệu hỏng hiếm gặp), cùng tinh thần bản Prisma
   * cũ (`cohort.sessions[0]?.assignmentDeadline ?? null` — mảng rỗng không làm enrollment biến mất).
   *
   * D20 (`.ai/DR-web-hoc-vien-v1.md` §8, Plan G task 2) — thêm `cohortId: bigint | null`. Trước
   * bản này câu `LIMIT 1` KHÔNG có `ORDER BY` nào: một học viên có HAI enrollment `active` cùng
   * `curriculumVersionId` (vd K12 live + khoá tự học cùng giáo trình) ra kết quả PHỤ THUỘC kế
   * hoạch truy vấn của Postgres, không tất định — bài/hạn có thể rơi nhầm lớp giữa hai lần gọi
   * giống hệt nhau. `cohortId !== null` (client khai rõ lớp — web LUÔN gửi, D20) ⇒ thêm
   * `AND e.cohort_id = :cohortId` vào WHERE; `UNIQUE(user_id, cohort_id)` (migration 003) đảm bảo
   * tối đa 1 dòng khớp nên `ORDER BY` dưới không đổi kết quả case này — 0 dòng ⇒ `null`, caller
   * (`doSubmitAssignment`/`createUploadIntentForMyAssignment`/`getMySubmissionHistory`) ném lỗi
   * hiện có, KHÔNG rơi sang lớp khác (đúng luật D20 "không có / không đủ điều kiện ⇒ lỗi như hiện
   * nay"). `cohortId === null` (client cũ không khai lớp) ⇒ luật tất định Panda chốt: lớp `live`
   * trước `self_paced` (`c.delivery_mode = 'live'` sắp trước, so bằng chuỗi vì chỉ có hai giá trị
   * CHECK migration 016 cho phép), rồi enrollment kích hoạt GẦN NHẤT (`e.activated_at DESC`,
   * `NULLS LAST` — enrollment lý thuyết chưa có `activated_at` dù `status='active'` không bị rơi
   * khỏi kết quả, chỉ xếp sau), cuối cùng `e.id DESC` (khoá phụ tất định, "id lớn nhất"). **D23**
   * (`.ai/DR-web-hoc-vien-v1.md` §8, `.ai/PLAN-web-hoc-vien-G.md` task 4, sửa 12/09/2026) — câu cũ
   * ở đây ghi "bot luôn gọi với `cohortId: null`, không đổi bot-gateway" là SAI, đã sửa: Bot
   * (`BotGatewayIngressService.submitAssignmentViaBot`) giờ FORWARD `cohort_id` nó nhận từ client
   * xuống `SubmissionsService.resolveSubmissionContext`, gọi lại CHÍNH hàm này với `cohortId` THẬT
   * (không phải `null`) — y hệt nhánh `cohortId !== null` ở trên, KHÔNG rơi sang lớp khác. Nhánh
   * tất định (`cohortId === null`) ở đây giờ chỉ còn phục vụ client cũ chưa khai lớp (nếu có), không
   * còn là đường đi MẶC ĐỊNH của bot nữa.
   */
  async findActiveEnrollmentForAssignment(
    userId: bigint,
    curriculumVersionId: bigint,
    lessonId: bigint,
    cohortId: bigint | null,
    enrollmentStatuses: readonly string[],
    ctx: RepositoryContext = {},
  ): Promise<ActiveEnrollmentForAssignmentRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const statusList = Prisma.join(enrollmentStatuses as string[]);
    const cohortFilter =
      cohortId !== null ? Prisma.sql`AND e.cohort_id = ${cohortId}` : Prisma.empty;

    const rows = await client.$queryRaw<
      Array<{
        enrollment_id: bigint;
        cohort_id: bigint;
        assignment_deadline: Date | null;
      }>
    >`
      SELECT
        e.id AS enrollment_id,
        e.cohort_id AS cohort_id,
        ${EFFECTIVE_ASSIGNMENT_DEADLINE_SQL} AS assignment_deadline
      FROM lop_hoc.enrollments e
      JOIN lop_hoc.cohorts c ON c.id = e.cohort_id
      JOIN lop_hoc.lessons l ON l.id = ${lessonId}
      LEFT JOIN lop_hoc.cohort_sessions cs
        ON cs.cohort_id = e.cohort_id AND cs.lesson_id = ${lessonId}
      WHERE e.user_id = ${userId}
        AND e.status IN (${statusList})
        AND c.curriculum_version_id = ${curriculumVersionId}
        ${cohortFilter}
      ORDER BY
        CASE WHEN c.delivery_mode = 'live' THEN 0 ELSE 1 END ASC,
        e.activated_at DESC NULLS LAST,
        e.id DESC
      LIMIT 1
    `;
    const row = rows[0];
    if (!row) return null;
    return {
      enrollmentId: row.enrollment_id,
      cohortId: row.cohort_id,
      assignmentDeadline: row.assignment_deadline,
    };
  }

  /**
   * Đếm lượt đã dùng (bỏ bản `superseded`), tổng số dòng lịch sử, và bản đang chờ chấm (nếu có).
   * Luồng nộp bài giữ `pending` duy nhất: mọi lượt ghi đi qua khoá `lockAssignmentSubmissionDraft`.
   */
  async findAttemptsSummary(
    enrollmentId: bigint,
    assignmentId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<SubmissionAttemptsSummary> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.assignmentSubmission.findMany({
      where: { enrollmentId, assignmentId },
      orderBy: [{ attemptNo: "desc" }, { id: "desc" }],
      select: { id: true, attemptNo: true, status: true },
    });
    const pending = rows.find((r) => r.status === "submitted");
    return {
      attemptsCount: rows.filter((r) => r.status !== "superseded").length,
      rowsCount: rows.length,
      hasPendingReview: pending !== undefined,
      hasPassed: rows.some((r) => r.status === "passed"),
      pending: pending ? { id: pending.id, attemptNo: pending.attemptNo } : null,
    };
  }

  /**
   * Bản đang chờ chấm có ĐÚNG nội dung này (chữ, link, không tệp) — lượt nộp lặp lại (mạng gửi lại,
   * hai tab) trả về chính bản đó thay vì tạo bản thay giống hệt.
   */
  async findIdenticalPendingSubmission(
    enrollmentId: bigint,
    assignmentId: bigint,
    submissionText: string | null,
    externalUrl: string | null,
    ctx: RepositoryContext = {},
  ): Promise<CreateSubmissionResult | null> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.assignmentSubmission.findFirst({
      where: {
        enrollmentId,
        assignmentId,
        status: "submitted",
        submissionText,
        externalUrl,
        filesMeta: { equals: Prisma.DbNull },
      },
      select: { id: true, attemptNo: true, status: true, isLate: true, submittedAt: true },
    });
    if (!row) return null;
    return {
      id: row.id,
      attemptNo: row.attemptNo,
      status: row.status as SubmissionStatus,
      isLate: row.isLate,
      submittedAt: row.submittedAt,
    };
  }

  /** Ghi cờ `link_access_unverified` cho bài nộp đang chờ chấm (`status = 'submitted'`). */
  async setPendingLinkAccessUnverified(id: bigint, value: boolean, ctx: RepositoryContext = {}): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    const result = await client.assignmentSubmission.updateMany({
      where: { id, status: "submitted" },
      data: { linkAccessUnverified: value },
    });
    return result.count;
  }

  /**
   * CAS `submitted -> superseded` cho bản đang chờ chấm khi học viên nộp lại. Cùng dòng với CAS
   * chấm bài (`updateSubmissionStatusCas`) nên hai bên tuần tự hoá bằng khoá dòng: bên nào commit
   * trước thì bên kia thấy `status` đã đổi và nhận 0 dòng.
   */
  async supersedeSubmissionCas(id: bigint, ctx: RepositoryContext = {}): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    const result = await client.assignmentSubmission.updateMany({
      where: { id, status: "submitted" },
      data: { status: "superseded", supersededAt: new Date() },
    });
    return result.count;
  }

  /** Khoá dòng bài nộp (`FOR UPDATE`) trước khi chấm — chờ lượt nộp lại đang giữ dòng này. */
  async lockSubmissionRow(id: bigint, ctx: RepositoryContext = {}): Promise<void> {
    const client = ctx.tx ?? this.prisma;
    await client.$queryRaw`
      SELECT id FROM lop_hoc.assignment_submissions WHERE id = ${id} FOR UPDATE
    `;
  }

  /**
   * Read-only Dependency tường minh (§12) — query trực tiếp `upload_intents`,
   * KHÔNG qua `StorageRepository`. Chỉ trả field cần cho verify + build
   * `files_meta`; `storage_key` CÓ trong record (cần để dựng `files_meta`
   * dùng cho presigned GET sau này, §14b.3 R-06) nhưng KHÔNG BAO GIỜ được
   * `SubmissionsController` trả về response — chỉ đi vào cột DB.
   */
  async findUploadsForVerification(
    uploadIds: string[],
    ctx: RepositoryContext = {},
  ): Promise<UploadIntentForAttachRecord[]> {
    if (uploadIds.length === 0) return [];
    const client = ctx.tx ?? this.prisma;
    const rows = await client.uploadIntent.findMany({
      where: { uploadId: { in: uploadIds } },
      select: {
        id: true,
        uploadId: true,
        userId: true,
        assignmentId: true,
        // D20 — cần để `SubmissionsService.verifyUploads` so với `cohortId` của lượt nộp đang xử
        // lý ("vé upload phải cùng lớp với lượt nộp").
        cohortId: true,
        fileName: true,
        expectedMime: true,
        expectedSizeBytes: true,
        storageKey: true,
        status: true,
        expiresAt: true,
      },
    });
    return rows;
  }

  async createSubmission(
    input: CreateSubmissionInput,
    ctx: RepositoryContext = {},
  ): Promise<CreateSubmissionResult> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.assignmentSubmission.create({
      data: {
        enrollmentId: input.enrollmentId,
        assignmentId: input.assignmentId,
        attemptNo: input.attemptNo,
        submissionText: input.submissionText,
        externalUrl: input.externalUrl,
        filesMeta: input.filesMeta ?? undefined,
        isLate: input.isLate,
        linkAccessUnverified: input.linkAccessUnverified ?? false,
        status: "submitted",
      },
      select: {
        id: true,
        attemptNo: true,
        status: true,
        isLate: true,
        submittedAt: true,
      },
    });
    return {
      id: row.id,
      attemptNo: row.attemptNo,
      status: row.status as SubmissionStatus,
      isLate: row.isLate,
      submittedAt: row.submittedAt,
    };
  }

  /**
   * Predicate "Staff chấm bài" (§12.3) — JOIN
   * `assignment_submissions -> enrollments -> trainer_assignments` trong
   * MỆNH ĐỀ WHERE (không fetch-rồi-lọc). `null` = 0 row = từ chối, xem
   * docstring `SubmissionForReviewRecord`.
   */
  async findSubmissionForReview(
    submissionId: bigint,
    actorTrainerId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<SubmissionForReviewRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.assignmentSubmission.findFirst({
      where: this.staffSubmissionWhere(submissionId, actorTrainerId, false),
      select: {
        id: true,
        status: true,
        enrollmentId: true,
        assignment: { select: { lessonId: true } },
      },
    });
    if (!row) return null;
    return {
      id: row.id,
      status: row.status as SubmissionStatus,
      enrollmentId: row.enrollmentId,
      lessonId: row.assignment.lessonId,
    };
  }

  async findStaffSubmissionDetail(
    submissionId: bigint,
    actorUserId: bigint,
    isAdminBypass: boolean,
  ): Promise<StaffSubmissionDetailRecord | null> {
    const row = await this.prisma.assignmentSubmission.findFirst({
      where: this.staffSubmissionWhere(submissionId, actorUserId, isAdminBypass),
      select: {
        id: true,
        status: true,
        enrollmentId: true,
        assignmentId: true,
        attemptNo: true,
        isLate: true,
        submittedAt: true,
        submissionText: true,
        externalUrl: true,
        filesMeta: true,
        enrollment: {
          select: {
            cohortId: true,
            user: { select: { id: true, hoTen: true } },
            cohort: { select: { code: true, title: true } },
          },
        },
        assignment: {
          select: {
            lessonId: true,
            title: true,
            promptMarkdown: true,
            maxScore: true,
            passingScore: true,
            maxAttempts: true,
          },
        },
      },
    });
    if (!row) return null;
    return {
      id: row.id,
      status: row.status as SubmissionStatus,
      enrollmentId: row.enrollmentId,
      cohortId: row.enrollment.cohortId,
      assignmentId: row.assignmentId,
      lessonId: row.assignment.lessonId,
      attemptNo: row.attemptNo,
      isLate: row.isLate,
      submittedAt: row.submittedAt,
      submissionText: row.submissionText,
      externalUrl: row.externalUrl,
      filesMeta: row.filesMeta,
      assignment: row.assignment,
      cohort: row.enrollment.cohort,
      student: { userId: row.enrollment.user.id, hoTen: row.enrollment.user.hoTen },
    };
  }

  async findCohortSessionForSubmission(
    cohortId: bigint,
    lessonId: bigint,
  ): Promise<{ id: bigint; sessionDate: Date } | null> {
    const row = await this.prisma.cohortSession.findFirst({
      where: { cohortId, lessonId },
      select: { id: true, sessionDate: true },
    });
    return row;
  }

  async isTrainerAssignedToCohort(
    actorUserId: bigint,
    cohortId: bigint,
  ): Promise<boolean> {
    const row = await this.prisma.trainerAssignment.findFirst({
      where: { trainerId: actorUserId, cohortId },
      select: { id: true },
    });
    return row !== null;
  }

  private staffSubmissionWhere(
    submissionId: bigint,
    actorUserId: bigint,
    isAdminBypass: boolean,
  ): Prisma.AssignmentSubmissionWhereInput {
    return {
      id: submissionId,
      ...(isAdminBypass
        ? {}
        : {
            enrollment: {
              cohort: {
                trainerAssignments: { some: { trainerId: actorUserId } },
              },
            },
          }),
    };
  }

  async findLatestStaffCohortSubmissions(
    cohortId: bigint,
    status: SubmissionStatus,
    limitPlusOne: number,
    cursor: { submittedAt: Date; id: bigint } | null,
  ): Promise<StaffCohortSubmissionRecord[]> {
    const ascending = status === "submitted";
    const cursorPredicate =
      cursor === null
        ? Prisma.empty
        : ascending
          ? Prisma.sql`AND (s.submitted_at, s.id) > (${cursor.submittedAt}, ${cursor.id})`
          : Prisma.sql`AND (s.submitted_at, s.id) < (${cursor.submittedAt}, ${cursor.id})`;
    const direction = ascending ? Prisma.sql`ASC` : Prisma.sql`DESC`;

    const rows = await this.prisma.$queryRaw<
      Array<{
        id: bigint;
        status: string;
        attempt_no: number;
        is_late: boolean;
        submitted_at: Date;
        assignment_id: bigint;
        assignment_title: string;
        session_id: bigint | null;
        session_date: Date | null;
        student_user_id: bigint;
        student_ho_ten: string;
      }>
    >`
      SELECT s.id, s.status, s.attempt_no, s.is_late, s.submitted_at,
             a.id AS assignment_id, a.title AS assignment_title,
             cs.id AS session_id, cs.session_date,
             u.id AS student_user_id, u.ho_ten AS student_ho_ten
      FROM lop_hoc.assignment_submissions s
      JOIN lop_hoc.enrollments e ON e.id = s.enrollment_id
      JOIN lop_hoc.cohorts c ON c.id = e.cohort_id
      JOIN lop_hoc.assignments a ON a.id = s.assignment_id
      JOIN lop_hoc.lessons l ON l.id = a.lesson_id ${ASSIGNMENT_CURRICULUM_VERSION_SQL}
      LEFT JOIN lop_hoc.cohort_sessions cs
        ON cs.cohort_id = c.id AND cs.lesson_id = l.id
      JOIN he_thong.nguoi_dung u ON u.id = e.user_id
      ${staffCohortLatestSubmissionsWhere(cohortId, status)}
        ${cursorPredicate}
      ORDER BY s.submitted_at ${direction}, s.id ${direction}
      LIMIT ${limitPlusOne}
    `;

    return rows.map((row) => ({
      id: row.id,
      status: row.status as SubmissionStatus,
      attemptNo: row.attempt_no,
      isLate: row.is_late,
      submittedAt: row.submitted_at,
      assignmentId: row.assignment_id,
      assignmentTitle: row.assignment_title,
      sessionId: row.session_id,
      sessionDate: row.session_date,
      studentUserId: row.student_user_id,
      studentHoTen: row.student_ho_ten,
    }));
  }

  async countLatestStaffCohortSubmissions(cohortId: bigint, status: SubmissionStatus): Promise<number> {
    const rows = await this.prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT count(*)::bigint AS count
      FROM lop_hoc.assignment_submissions s
      JOIN lop_hoc.enrollments e ON e.id = s.enrollment_id
      JOIN lop_hoc.cohorts c ON c.id = e.cohort_id
      JOIN lop_hoc.assignments a ON a.id = s.assignment_id
      JOIN lop_hoc.lessons l ON l.id = a.lesson_id ${ASSIGNMENT_CURRICULUM_VERSION_SQL}
      ${staffCohortLatestSubmissionsWhere(cohortId, status)}
    `;
    return Number(rows[0]?.count ?? 0n);
  }

  /** INV-013 backstop — `uq_review_one_per_submission` (migration 005 dòng 94-95). */
  async createReview(
    input: CreateReviewInput,
    ctx: RepositoryContext = {},
  ): Promise<CreateReviewResult> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.submissionReview.create({
      data: {
        submissionId: input.submissionId,
        reviewerId: input.reviewerId,
        status: input.status,
        score: input.score,
        feedbackText: input.feedbackText,
      },
      select: { id: true },
    });
    return { id: row.id };
  }

  /**
   * B14 (API-BOT-11) — `cohortId: null` -> mọi enrollment (của các trạng
   * thái trong `enrollmentStatuses`) của user (nhiều cohort); `cohortId` cụ
   * thể -> lọc đúng 1 cohort, TRẢ VỀ `null` nếu 0 enrollment khớp (caller
   * ánh xạ `403 NOT_ENROLLED` — CHỈ khi client CHỈ ĐỊNH `cohort_id`, không
   * phải khi user không có enrollment nào cả — case đó trả mảng rỗng, không
   * phải lỗi). `Assignment.lessonId` là `@unique` (1 assignment / lesson)
   * nên `JOIN` không tạo trùng dòng — mỗi lesson tối đa 1 assignment.
   *
   * Remediation A-T2 (finding "Blocking" — gate release/curriculum-version
   * làm ở JavaScript sau khi fetch, vi phạm §8b.2 + review bar): bản này
   * viết lại HOÀN TOÀN bằng MỘT câu `$queryRaw` — release-policy gate
   * (`release_policy <> 'locked' AND released_at IS NOT NULL AND
   * released_at <= now()`) VÀ curriculum-version-equality gate (`l
   * .curriculum_version_id = c.curriculum_version_id`) đều nằm NGAY trong
   * `JOIN`/`WHERE` của câu SQL — không còn fetch-rồi-lọc ở JS. Cùng khuôn
   * `CohortsRepository.findStudentSessionDetail` (T1, R-40): CTE-free ở đây
   * vì không cần `CASE WHEN` che field (route này vốn CHỈ trả assignment đã
   * qua gate, không có nhánh "che nhưng vẫn trả buổi").
   *
   * `enrollmentStatuses` TRUYỀN TỪ CALLER (finding "Important" — enrollment
   * status lệch P-STUDENT): Bot (`getOpenAssignments`) truyền
   * `["active"]` — HÀNH VI GIỮ NGUYÊN byte-for-byte; Web (`getMyAssignments`,
   * R-05) truyền `P_STUDENT_ENROLLMENT_STATUSES` (`SPEC-web.md` §8b dòng
   * ~1381: `active|completed|suspended`). `Prisma.join` dựng `IN (...)`
   * tham số hoá — không nội suy chuỗi.
   *
   * Remediation A-T2-split (finding "Ordering", scoped re-review sau
   * `5c03b92`): bản đầu dùng `ORDER BY e.id ASC, a.id ASC` để tái tạo thứ tự
   * NGẦM ĐỊNH của bản Prisma gốc (nhóm theo `enrollment.id` rồi `assignment.id`
   * tăng dần) — không có route nào lúc đó freeze thứ tự bằng văn bản.
   *
   * D19 (`.ai/DR-web-hoc-vien-v1.md` §8, Plan G task 1) THAY THẾ thứ tự trên:
   * Panda chốt "theo hạn nộp gần nhất" — `ORDER BY <hạn hiệu lực> ASC NULLS
   * LAST, l.order_index ASC, a.id ASC`. Hạn hiệu lực = CHÍNH biểu thức
   * `EFFECTIVE_ASSIGNMENT_DEADLINE_SQL` đang tính cột `deadline` ngay dưới
   * (D15) — không phải biểu thức song song, nên hạn hiển thị và hạn dùng để
   * sắp xếp luôn khớp nhau kể cả với lớp `self_paced` (hạn theo từng
   * `e.activated_at`). Bài KHÔNG có hạn xếp SAU (`NULLS LAST`), rồi theo thứ
   * tự bài học trong giáo trình (`l.order_index`, khoá đã JOIN sẵn ở trên),
   * cuối cùng `a.id` làm khoá phụ tất định. Bot (`getOpenAssignments`,
   * API-BOT-11) và R-05 (`getMyAssignments`) dùng CHUNG câu query này nên
   * thừa hưởng cùng thứ tự mới — không cần tham số hoá riêng.
   *
   * D15 (`.dely-dispatch/prompt-C-T3.md`, Plan C task 3) — `deadline` giờ dùng CHUNG
   * `EFFECTIVE_ASSIGNMENT_DEADLINE_SQL` thay vì đọc thẳng `cs.assignment_deadline`: lớp `live`
   * ra CÙNG giá trị như trước (Bot `getOpenAssignments`/API-BOT-11 chỉ phục vụ lớp `live` — D15
   * "Ngoài tầm": bot Telegram chưa có cho lớp tự học — nên route Bot không đổi hành vi); lớp
   * `self_paced` ra hạn tính riêng theo `e.activated_at` của TỪNG học viên (R-05 web đọc field
   * này qua `getMyAssignments` bên dưới).
   *
   * CONTRA-PENDING (review_diff B14, Panda xác nhận 2026-08-21): literal
   * `"not_submitted"` cho case "chưa có submission nào" — SPEC-api §13.2
   * Response Field Provenance Matrix (API-BOT-11 `status`) ghi
   * "UNSPECIFIED exact no-submission literal; do not invent enum value"
   * (`assignment_submissions.status` CHECK constraint, migration 005, chỉ
   * có `'submitted'|'needs_revision'|'passed'` — không có case "chưa nộp"
   * vì đó là "không có row", không phải giá trị cột). Field `status:
   * string` (bắt buộc, §13.2) vẫn cần một literal để Bot phân biệt "còn
   * phải nộp" khỏi "đã nộp" — Panda chọn giữ `"not_submitted"`, chờ SPEC-api
   * đóng băng chính thức vào Response Field Provenance Matrix ở lần cập
   * nhật tiếp theo.
   */
  async findOpenAssignmentsForUser(
    userId: bigint,
    cohortId: bigint | null,
    enrollmentStatuses: readonly string[],
    ctx: RepositoryContext = {},
  ): Promise<OpenAssignmentRecord[] | null> {
    const client = ctx.tx ?? this.prisma;

    if (cohortId !== null) {
      // Existence check RIÊNG chỉ để phân biệt "user KHÔNG có enrollment nào
      // ở cohort này" (`null`, caller -> 403) khỏi "có enrollment nhưng 0
      // assignment nào qua gate" (mảng rỗng, không phải lỗi) — bản thân câu
      // WHERE này KHÔNG phải nơi gate release/curriculum-version chạy (đó là
      // câu $queryRaw dưới), nên không vi phạm review bar.
      const hasEnrollment = await client.enrollment.findFirst({
        where: { userId, cohortId, status: { in: enrollmentStatuses as string[] } },
        select: { id: true },
      });
      if (!hasEnrollment) return null;
    }

    const statusList = Prisma.join(enrollmentStatuses as string[]);
    const cohortFilter =
      cohortId !== null ? Prisma.sql`AND e.cohort_id = ${cohortId}` : Prisma.empty;

    const rows = await client.$queryRaw<
      Array<{
        assignment_id: bigint;
        cohort_id: bigint;
        session_id: bigint;
        title: string;
        max_attempts: number;
        deadline: Date | null;
        current_attempts: bigint;
        latest_submission_id: bigint | null;
        latest_attempt_no: number | null;
        latest_status: string | null;
        latest_submitted_at: Date | null;
        latest_is_late: boolean | null;
      }>
    >`
      SELECT
        a.id AS assignment_id,
        e.cohort_id AS cohort_id,
        cs.id AS session_id,
        a.title AS title,
        a.max_attempts AS max_attempts,
        ${EFFECTIVE_ASSIGNMENT_DEADLINE_SQL} AS deadline,
        COALESCE(agg.current_attempts, 0) AS current_attempts,
        latest.id AS latest_submission_id,
        latest.attempt_no AS latest_attempt_no,
        latest.status AS latest_status,
        latest.submitted_at AS latest_submitted_at,
        latest.is_late AS latest_is_late
      FROM lop_hoc.enrollments e
      JOIN lop_hoc.cohorts c ON c.id = e.cohort_id
      JOIN lop_hoc.cohort_sessions cs ON cs.cohort_id = e.cohort_id
      JOIN lop_hoc.lessons l ON l.id = cs.lesson_id ${ASSIGNMENT_CURRICULUM_VERSION_SQL}
      JOIN lop_hoc.assignments a ON a.lesson_id = l.id
      LEFT JOIN LATERAL (
        SELECT count(*) AS current_attempts
        FROM lop_hoc.assignment_submissions s
        WHERE s.enrollment_id = e.id AND s.assignment_id = a.id
          AND s.status <> 'superseded'
      ) agg ON true
      LEFT JOIN LATERAL (
        SELECT s.id, s.attempt_no, s.status, s.submitted_at, s.is_late
        FROM lop_hoc.assignment_submissions s
        WHERE s.enrollment_id = e.id AND s.assignment_id = a.id
          AND s.status <> 'superseded'
        ORDER BY s.attempt_no DESC
        LIMIT 1
      ) latest ON true
      WHERE e.user_id = ${userId}
        AND e.status IN (${statusList})
        ${cohortFilter}
        ${ASSIGNMENT_VISIBLE_TO_STUDENT_SQL}
      ORDER BY ${EFFECTIVE_ASSIGNMENT_DEADLINE_SQL} ASC NULLS LAST, l.order_index ASC, a.id ASC
    `;

    return rows.map((r) => ({
      assignmentId: r.assignment_id,
      cohortId: r.cohort_id,
      sessionId: r.session_id,
      title: r.title,
      deadline: r.deadline,
      maxAttempts: r.max_attempts,
      currentAttempts: Number(r.current_attempts),
      status: (r.latest_status as SubmissionStatus | null) ?? "not_submitted",
      latestSubmission:
        r.latest_submission_id !== null
          ? {
              id: r.latest_submission_id,
              attemptNo: r.latest_attempt_no as number,
              status: r.latest_status as SubmissionStatus,
              submittedAt: r.latest_submitted_at as Date,
              isLate: r.latest_is_late as boolean,
            }
          : null,
    }));
  }

  /** Class-wide assignment read after the group route has authorized membership.  There is no
   * enrollment/submission join, so this result cannot accidentally carry per-user state. */
  async findOpenAssignmentsForCohort(
    cohortId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<GroupOpenAssignmentRecord[]> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ title: string; deadline: Date | null }>>`
      SELECT a.title, cs.assignment_deadline AS deadline
      FROM lop_hoc.cohorts c
      JOIN lop_hoc.cohort_sessions cs ON cs.cohort_id = c.id
      JOIN lop_hoc.lessons l ON l.id = cs.lesson_id ${ASSIGNMENT_CURRICULUM_VERSION_SQL}
      JOIN lop_hoc.assignments a ON a.lesson_id = l.id
      WHERE c.id = ${cohortId}
        ${ASSIGNMENT_VISIBLE_TO_STUDENT_SQL}
      ORDER BY cs.assignment_deadline ASC NULLS LAST, l.order_index ASC, a.id ASC
    `;
    return rows;
  }

  /** CAS `UPDATE assignment_submissions SET status=:status WHERE id=:id AND status='submitted'`. */
  async updateSubmissionStatusCas(
    id: bigint,
    newStatus: ReviewStatus,
    ctx: RepositoryContext = {},
  ): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    const result = await client.assignmentSubmission.updateMany({
      where: { id, status: "submitted" },
      data: { status: newStatus },
    });
    return result.count;
  }

  /**
   * B-WEB-T2 (`PLAN-web-hoc-vien-A-api` Việc 2, R-06) — toàn bộ attempt của
   * MỘT assignment, gated bằng `enrollmentId` (caller
   * `SubmissionsService.getMySubmissionHistory` đã tự resolve enrollment
   * ACTIVE của actor khớp curriculum của assignment TRƯỚC khi gọi hàm này —
   * cùng 2 bước `findAssignmentContext` +
   * `findActiveEnrollmentForAssignment` mà `doSubmitAssignment` đã dùng,
   * §8b.2 nguyên tắc 1: predicate nằm trong WHERE của chính câu query, ở
   * đây là `enrollmentId` chỉ có thể là enrollment CỦA actor).
   *
   * `reviews` là quan hệ 1-N ở Prisma nhưng DDL ép 1-1
   * (`uq_review_one_per_submission`, migration 005) — `take: 1` chỉ để khớp
   * kiểu dữ liệu, không phải giới hạn nghiệp vụ thật.
   */
  async findMySubmissionsForAssignment(
    enrollmentId: bigint,
    assignmentId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<SubmissionHistoryRecord[]> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.assignmentSubmission.findMany({
      where: { enrollmentId, assignmentId },
      // Bản `superseded` đứng ngay trước bản thay nó (cùng `attempt_no`, id nhỏ hơn).
      orderBy: [{ attemptNo: "asc" }, { id: "asc" }],
      select: {
        id: true,
        attemptNo: true,
        status: true,
        submissionText: true,
        externalUrl: true,
        linkAccessUnverified: true,
        filesMeta: true,
        isLate: true,
        submittedAt: true,
        reviews: {
          take: 1,
          select: {
            status: true,
            score: true,
            feedbackText: true,
            reviewedAt: true,
            reviewer: { select: { hoTen: true } },
          },
        },
      },
    });
    return rows.map((r) => {
      const review = r.reviews[0];
      return {
        id: r.id,
        attemptNo: r.attemptNo,
        status: r.status as SubmissionStatus,
        submissionText: r.submissionText,
        externalUrl: r.externalUrl,
        linkAccessUnverified: r.linkAccessUnverified,
        filesMeta: r.filesMeta,
        isLate: r.isLate,
        submittedAt: r.submittedAt,
        review: review
          ? {
              status: review.status as ReviewStatus,
              score: review.score,
              feedbackText: review.feedbackText,
              reviewedAt: review.reviewedAt,
              reviewerHoTen: review.reviewer.hoTen,
            }
          : null,
      };
    });
  }

  /**
   * D29 (`.ai/DR-web-hoc-vien-v1.md` §10, `.ai/PLAN-web-hoc-vien-H.md` Task H4, 12/09/2026 tối) —
   * khoá `pg_advisory_xact_lock` GẮN THEO TRANSACTION cho ĐÚNG MỘT cặp `(enrollment_id,
   * assignment_id)`: tự giải phóng khi `tx` commit HOẶC rollback, không bao giờ cần unlock tay —
   * khác hẳn `pg_try_advisory_lock`/`pg_advisory_unlock` (session-scoped, non-blocking) mà
   * `apps/worker/src/db/tx.ts` dùng cho cron. Đây là dạng CHỜ (blocking), không phải `try` — đúng ý
   * D29 "PUT phải CHỜ nếu tx nộp bài đang giữ khoá", không phải bỏ qua một nhịp như worker.
   *
   * MỘT hàm DUY NHẤT dẫn xuất + giữ khoá — gọi từ CẢ HAI đường theo đúng D29 ("cùng một hàm dẫn
   * xuất ở cả hai đường, không viết hai bản"):
   *  1. `SubmissionsService.putMyAssignmentDraft` — TRƯỚC khi đếm số lượt nộp thật + ghi/xoá nháp.
   *  2. `SubmissionsService.writeSubmission` — TRƯỚC khi xoá nháp (web lẫn bot, hàm dùng chung).
   *
   * Dùng `pg_advisory_xact_lock(key1 int, key2 int)` (dạng HAI khoá 32-bit, không phải dạng một
   * khoá 64-bit) — không gian khoá của overload hai-tham-số này TÁCH BIỆT HOÀN TOÀN khỏi overload
   * một-tham-số worker đang dùng (tài liệu Postgres: hai overload không bao giờ trùng nhau), nên
   * không cần lo đụng độ với khoá cron. `hashtext(...::text)` tất định (cùng chuỗi luôn ra cùng
   * `int4`, mọi phiên Postgres, không cần bảng ánh xạ) — dùng CHUỖI thập phân của từng id làm input
   * thay vì ép id thẳng sang `int4` (id là `BIGINT`, có thể vượt biên `int4` trên dữ liệu lớn; ép
   * thẳng sẽ tràn số ÂM THẦM và làm hai id khác nhau trùng khoá).
   */
  async lockAssignmentSubmissionDraft(
    enrollmentId: bigint,
    assignmentId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<void> {
    const client = ctx.tx ?? this.prisma;
    await client.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtext(${enrollmentId.toString()}), hashtext(${assignmentId.toString()}))
    `;
  }

  /**
   * D27 (`.ai/DR-web-hoc-vien-v1.md` §9, migration 017) — đọc nháp CỦA ĐÚNG enrollment (khoá
   * theo `(enrollment_id, assignment_id)`, không phải `user_id` trần — D20: một học viên có thể
   * có hai enrollment active cùng giáo trình, mỗi lớp một nháp riêng). Caller
   * (`SubmissionsService`) đã resolve `enrollmentId` qua gate dùng chung với nộp bài TRƯỚC khi
   * gọi hàm này — không có `user_id`/id trần nào ở đây để client chạm resource của người khác.
   */
  async findDraft(
    enrollmentId: bigint,
    assignmentId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<AssignmentSubmissionDraftRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.assignmentSubmissionDraft.findUnique({
      where: { enrollmentId_assignmentId: { enrollmentId, assignmentId } },
      select: { submissionText: true, externalUrl: true, updatedAt: true },
    });
    if (!row) return null;
    return {
      submissionText: row.submissionText,
      externalUrl: row.externalUrl,
      updatedAt: row.updatedAt,
    };
  }

  /**
   * `PUT /v1/me/assignments/:id/draft` khi ÍT NHẤT một trong hai trường không rỗng — ghi đè
   * NGUYÊN VĂN cả hai cột, KHÔNG giữ giá trị cũ của trường kia (D27: "không gộp"). Caller đã
   * quyết định gọi `upsertDraft` (không phải `deleteDraft`) dựa trên "cả hai trường rỗng" — hàm
   * này không tự kiểm lại điều đó.
   *
   * **D29 (`.ai/DR-web-hoc-vien-v1.md` §10, `.ai/PLAN-web-hoc-vien-H.md` Task H4) — hàm này KHÔNG
   * TỰ AN TOÀN, caller BẮT BUỘC đã làm hai việc TRƯỚC khi gọi tới đây, trong CÙNG một
   * `$transaction`:** (1) giữ khoá `lockAssignmentSubmissionDraft` cho ĐÚNG `(enrollment_id,
   * assignment_id)` này; (2) đếm số lượt nộp thật và so khớp `attempts_seen` (client gửi lên) —
   * lệch thì caller phải NÉM `DRAFT_STALE` và KHÔNG BAO GIỜ gọi tới `upsertDraft`. Đây không còn
   * "ai lưu sau thắng" tuyệt đối như D27 gốc: một PUT tới sau vẫn có thể bị caller chặn TRƯỚC khi
   * gọi hàm này, nếu `attempts_seen` của nó đã cũ so với một lượt nộp bài xảy ra xen giữa. Duy
   * nhất `SubmissionsService.putMyAssignmentDraft` gọi hàm này — xem docstring ở đó cho trình tự
   * đầy đủ.
   *
   * `upsert` theo khoá composite `(enrollment_id, assignment_id)` — UNIQUE migration 017 đảm bảo
   * đúng MỘT nháp cho mỗi cặp, PUT hai lần liên tiếp là UPDATE lần hai, không tạo dòng mới.
   */
  async upsertDraft(
    input: UpsertDraftInput,
    ctx: RepositoryContext = {},
  ): Promise<void> {
    const client = ctx.tx ?? this.prisma;
    await client.assignmentSubmissionDraft.upsert({
      where: {
        enrollmentId_assignmentId: {
          enrollmentId: input.enrollmentId,
          assignmentId: input.assignmentId,
        },
      },
      create: {
        enrollmentId: input.enrollmentId,
        assignmentId: input.assignmentId,
        submissionText: input.submissionText,
        externalUrl: input.externalUrl,
      },
      update: {
        submissionText: input.submissionText,
        externalUrl: input.externalUrl,
      },
    });
  }

  /**
   * Xoá nháp của ĐÚNG `(enrollment_id, assignment_id)` — dùng CHUNG cho hai đường, CẢ HAI đều
   * phải giữ khoá `lockAssignmentSubmissionDraft` cho ĐÚNG cặp này TRONG CÙNG `tx`, NGAY TRƯỚC
   * khi gọi hàm này (D29, `.ai/DR-web-hoc-vien-v1.md` §10, `.ai/PLAN-web-hoc-vien-H.md` Task H4 —
   * hàm này tự nó KHÔNG khoá gì, chỉ `DELETE` trần):
   *  1. `PUT .../draft` khi client gửi cả hai trường rỗng VÀ `attempts_seen` khớp số lượt nộp
   *     thật đếm được TRONG khoá (D27: "cả hai trường rỗng ⇒ xoá"; D29: lệch thì
   *     `SubmissionsService.putMyAssignmentDraft` ném `DRAFT_STALE`, KHÔNG BAO GIỜ gọi tới đây).
   *  2. `SubmissionsService.writeSubmission` — nộp bài THÀNH CÔNG giữ khoá RỒI xoá nháp TRONG
   *     CÙNG `tx` ghi bài nộp (nộp thất bại KHÔNG bao giờ gọi tới đây — `writeSubmission` chỉ gọi
   *     hàm này SAU khi `createSubmission`/CAS attach/outbox đã ghi xong, không phải trước; VÀ chỉ
   *     SAU khi đã giữ khoá — đảo hai bước này để lộ ra ghi ma "attempt vừa nộp, nháp vẫn còn"
   *     nếu một PUT khác ghi nháp đúng vào khoảng hở giữa lúc xoá và lúc khoá).
   *
   * `deleteMany` (không phải `delete`) — 0 nháp cũng hợp lệ (chưa từng lưu nháp nào), không ném
   * lỗi "record not found".
   */
  async deleteDraft(
    enrollmentId: bigint,
    assignmentId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<void> {
    const client = ctx.tx ?? this.prisma;
    await client.assignmentSubmissionDraft.deleteMany({
      where: { enrollmentId, assignmentId },
    });
  }
}
