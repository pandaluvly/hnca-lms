import { createHash } from "node:crypto";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { PrismaService } from "../../common/database/prisma.service";
import type {
  PrismaTransactionClient,
  RepositoryContext,
} from "../../common/database/base.repository";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { IdempotencyRepository } from "../../common/idempotency/idempotency.repository";
import { StorageService } from "../storage/storage.service";
import {
  MAX_UPLOAD_SIZE_BYTES,
  type CreateUploadIntentResult,
  type HeadObjectResult,
} from "../storage/storage.types";
import { AuditWriterService } from "../audit/audit-writer.service";
import type { AuditContext } from "../audit/audit.types";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { recomputeLessonProgress } from "../lesson-progress/lesson-progress.repository";
import { SubmissionsRepository } from "./submissions.repository";
import type {
  ActiveEnrollmentForAssignmentRecord,
  AssignmentSubmissionDraftResponseDto,
  MyAssignmentResponseDto,
  OpenAssignmentResponseDto,
  GroupOpenAssignmentDto,
  ResolvedSubmissionContext,
  ReviewSubmissionResponseDto,
  SubmissionAttemptsSummary,
  SubmissionFileDto,
  SubmissionHistoryResponseDto,
  StaffCohortSubmissionDto,
  StaffSubmissionDetailDto,
  StaffSubmissionHistoryDto,
  SubmitAssignmentResponseDto,
  UploadIntentForAttachRecord,
} from "./submission.types";
import { computeAssignmentStatus, type AssignmentStatusFilter } from "./assignment-status.util";

/**
 * B-WEB-T2 (R-06) — shape LƯU TRONG `files_meta` JSONB, đúng object `verifyUploads` (dưới) ghi
 * khi submit. Parse LẠI khi đọc để tách `storage_key` ra ký presigned URL — `storage_key`
 * KHÔNG BAO GIỜ rời `SubmissionsService` (§8b.3). Dữ liệu do CHÍNH server ghi, nhưng JSONB không
 * gõ kiểu ở DB nên vẫn parse phòng thủ thay vì ép kiểu thẳng (`.passthrough()` ngầm định của
 * Zod object — field lạ không bị reject, chỉ field cần mới bắt buộc).
 */
const storedFileMetaSchema = z.object({
  file_name: z.string(),
  size_bytes: z.string(),
  storage_key: z.string(),
});
export const storedFilesMetaSchema = z.object({
  files: z.array(storedFileMetaSchema),
});

/**
 * Remediation A-T2 (finding "Important" — enrollment statuses lệch P-STUDENT) — hai tập trạng
 * thái `enrollments.status` DÙNG CHUNG, truyền TƯỜNG MINH xuống repository (không hardcode
 * `"active"` trong câu SQL nữa) để MỘT câu query phục vụ được cả hai actor mà KHÔNG đổi hành vi
 * của actor nào:
 *
 *  - `ACTIVE_ONLY_ENROLLMENT_STATUSES` — Bot (`getOpenAssignments`, API-BOT-11) VÀ luồng nộp bài
 *    (`resolveSubmissionContext`, dùng chung cho `submitAssignment` Web lẫn
 *    `BotGatewayIngressService.submitAssignmentViaBot`). Nộp bài mới ĐÒI enrollment
 *    đang hoạt động thật — học viên `completed`/`suspended` không nộp thêm được, đây LÀ hành vi
 *    đúng, KHÔNG đổi trong lần remediation này.
 *  - `P_STUDENT_ENROLLMENT_STATUSES` — R-05/R-06 (đọc). Nguyên văn predicate P-STUDENT,
 *    `SPEC-web.md` §8b dòng ~1381: `"AND e.status IN ('active','completed','suspended')"` —
 *    CÙNG danh sách `CohortsRepository.findStudentSessionDetail` (T1, R-40) đã dùng ở EXISTS
 *    enrollment. Học viên đã `completed`/`suspended` vẫn đọc được bài/lịch sử nộp CŨ của mình.
 */
const ACTIVE_ONLY_ENROLLMENT_STATUSES = ["active"] as const;
const P_STUDENT_ENROLLMENT_STATUSES = ["active", "completed", "suspended"] as const;

/** Một thông điệp cho mọi ca "không mở bài được": không lộ assignment có tồn tại/đã release hay chưa. */
const ASSIGNMENT_NOT_OPEN_MESSAGE = "Assignment is not open (not enrolled, not released, or not found).";

/**
 * D21 (`.ai/DR-web-hoc-vien-v1.md` §8, Plan G task 3) — tập trạng thái `upload_intents.status`
 * (migration 007) mà `verifyUploads` còn coi là "chưa dùng, đáng gọi R2 HEAD xác nhận". Bản TRƯỚC
 * D21 chỉ chấp nhận `verified` — không ai từng ghi giá trị đó (giả định sai của D5). `attached`
 * (đã dùng cho một submission khác) và `rejected` KHÔNG nằm trong tập này — vẫn gộp
 * `UPLOAD_INTENT_UNVERIFIED` như cũ.
 */
const HEAD_VERIFIABLE_UPLOAD_STATUSES: readonly string[] = [
  "pending",
  "uploaded",
  "verified",
];

export interface SubmitAssignmentInput {
  uploadIds: string[];
  submissionText: string | null;
  externalUrl: string | null;
  /**
   * D20 (`.ai/DR-web-hoc-vien-v1.md` §8, Plan G task 2) — lớp client KHAI RÕ đang nộp bài của
   * lớp nào (một học viên có thể có hai enrollment active cùng giáo trình). Web LUÔN gửi field
   * này (`SubmissionsController.submit` đọc `body.cohort_id`). **D23 (sửa 12/09/2026):** bot
   * (`BotGatewayIngressService.submitAssignmentViaBot`) NAY cũng forward `input.cohortId` (bot
   * luôn gửi field này, API-BOT-10) — câu cũ "bot không đổi, không truyền field này" là bug đã
   * đóng (integration review G, 3 điểm Blocking). `undefined`/`null` (client cũ, không khai lớp)
   * ⇒ luật tất định (`SubmissionsRepository.findActiveEnrollmentForAssignment`, `cohortId: null`).
   */
  cohortId?: bigint | null;
  /** Link nộp qua Bé Thông mà server không kiểm được quyền truy cập (`.ai/DC-nop-bai-qua-zalo.md` §2 C3). */
  linkAccessUnverified?: boolean;
}

/** Một ảnh đính kèm của trợ lý đã được assistant xác nhận thuộc chính học viên. */
export interface AssistantAttachmentImage {
  sourceKey: string;
  mimeType: string;
  fileName: string;
}

export interface SubmitFromAssistantAttachmentsInput {
  actorUserId: bigint;
  assignmentId: bigint;
  cohortId: bigint;
  images: AssistantAttachmentImage[];
  /** Định danh lượt chat học viên xác nhận nộp — khoá idempotency. */
  confirmationTurn: string;
}

export interface SubmitFromAssistantAttachmentsResult extends SubmitAssignmentResponseDto {
  replayed: boolean;
  /** Lượt ghi này thay bản đang chờ chấm (cùng lượt, bản bị thay chuyển `superseded`). Luôn `false` khi phát lại. */
  replacedPending: boolean;
  /** Lượt nộp trùng đúng nội dung bản đang chờ chấm: kết quả là chính bản đó, không tạo bản mới. */
  identicalToPending: boolean;
}

export interface SubmitFromAssistantLinkResult extends SubmitFromAssistantAttachmentsResult {
  /** Cờ `link_access_unverified` đang lưu trên bài nộp trả về. */
  linkAccessUnverified: boolean;
}

/** Hash nội dung một lượt nộp bằng ảnh (học viên, bài, lớp, tập ảnh không phụ thuộc thứ tự) —
 * `request_hash` của bản ghi idempotency: cùng lượt xác nhận mà nội dung khác ⇒ từ chối. */
export function assistantSubmitRequestHash(input: SubmitFromAssistantAttachmentsInput): string {
  return createHash("sha256")
    .update(JSON.stringify({
      actor: input.actorUserId.toString(),
      assignment: input.assignmentId.toString(),
      cohort: input.cohortId.toString(),
      sources: input.images.map((image) => image.sourceKey).sort(),
    }))
    .digest("hex");
}

const ASSISTANT_SUBMIT_IDEMPOTENCY_SERVICE = "assistant" as const;
const ASSISTANT_SUBMIT_IDEMPOTENCY_ROUTE = "nop_bai_bang_anh";
const ASSISTANT_LINK_SUBMIT_IDEMPOTENCY_ROUTE = "nop_bai_bang_link";

/** Định danh một lượt nộp link để tra phát lại — không gồm kết quả kiểm link. */
export type AssistantLinkSubmitKey = Omit<SubmitFromAssistantLinkInput, "linkAccessUnverified">;

export interface SubmitFromAssistantLinkInput {
  actorUserId: bigint;
  assignmentId: bigint;
  cohortId: bigint;
  /** Link đã qua `kiemTraLinkNopBai` với kết quả `ok`, `blocked` hoặc `timeout`. */
  externalUrl: string;
  /** `true` khi kết quả kiểm link là `blocked`/`timeout`. */
  linkAccessUnverified: boolean;
  /** Định danh lượt chat học viên xác nhận nộp — khoá idempotency. */
  confirmationTurn: string;
}

/** `request_hash` của một lượt nộp link: học viên, bài, lớp, link. Không gồm kết quả kiểm link —
 * gọi lại cùng lượt mà lần kiểm sau ra kết quả khác vẫn phát lại đúng bài nộp cũ. */
export function assistantLinkSubmitRequestHash(input: AssistantLinkSubmitKey): string {
  return createHash("sha256")
    .update(JSON.stringify({
      actor: input.actorUserId.toString(),
      assignment: input.assignmentId.toString(),
      cohort: input.cohortId.toString(),
      url: input.externalUrl,
    }))
    .digest("hex");
}

export interface ReviewSubmissionInput {
  status: "needs_revision" | "passed";
  feedbackText: string;
  score: Prisma.Decimal | null;
}

/** Input cho `createUploadIntentForMyAssignment` — B-WEB-T3 (DR-web-hoc-vien-v1 D5). */
export interface CreateUploadIntentForMyAssignmentInput {
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
}

/**
 * Application Service cho 2 command `SubmissionsModule` freeze ở SPEC-api
 * §14 / SPEC-web v4.8 §8:
 *   - `POST /v1/assignments/:id/submissions` (Actor `student`)
 *   - `POST /v1/submissions/:id/review` (Actor `mentor`/`trainer`)
 *
 * Cả hai Class A theo §7, generic Web idempotency (CONTRA-14) vẫn tắt —
 * cùng quy ước B7-B9: domain check + business write + outbox write trong
 * MỘT `prisma.$transaction`.
 *
 * `submitAssignment` là command ĐẦU TIÊN ghi cả `SubmissionsModule`
 * (`assignment_submissions`) LẪN bảng của `StorageModule`
 * (`upload_intents`, CAS attach) trong cùng transaction — gọi qua
 * `StorageService` (Exported Application Facade, §3.2), TRUYỀN CHUNG `tx`,
 * cùng pattern `CommercialService` (B9).
 *
 * `reviewSubmission` là route ĐẦU TIÊN thật sự cần predicate ownership
 * "Staff chấm bài" (§12.3) — KHÔNG có Actor admin nào bypass được (Actor Tối
 * Thiểu của route này chỉ `mentor`/`trainer`, không phải
 * `academic_admin`/`finance_admin`/`super_admin` — dòng bypass ở §12.3 chỉ
 * áp dụng cho predicate "Staff chạm resource của cohort" đầu tiên, không nói
 * rõ áp dụng cho predicate thứ 3 này; đọc fail-closed: enforce cho MỌI
 * actor gọi route, không suy diễn thêm bypass).
 *
 * B14 thêm `getOpenAssignments` (API-BOT-11, read-only) và (khi đó) `submitAssignmentInTx` — biến
 * thể cho `BotGatewayIngressService` chạy TRỌN cả đọc lẫn ghi bên trong `tx` do bot mở. D23 (Plan
 * G task 4, sửa 12/09/2026) THAY hàm đó bằng hai hàm công khai tách rời theo ranh giới transaction
 * (xem docstring `resolveSubmissionContext`/`writeSubmission` dưới) — `submitAssignmentInTx` đã bị
 * xoá, không còn tồn tại.
 */
interface AttemptPlan {
  attemptNo: number;
  /** Bản đang chờ chấm sẽ bị thay; `null` ⇒ lượt mới. */
  supersedeId: bigint | null;
}

/**
 * Luật lượt nộp (DC nộp lại khi chờ chấm H1, H5): có bản đang chờ chấm ⇒ nộp lại thay nó, cùng
 * `attempt_no`, không tính thêm lượt và không bị chặn bởi `max_attempts`; đã có lượt `passed` ⇒
 * `ALREADY_SUBMITTED`; còn lại ⇒ lượt mới, hết lượt thì `MAX_ATTEMPTS_REACHED`.
 */
function planAttempt(summary: SubmissionAttemptsSummary, maxAttempts: number): AttemptPlan {
  if (summary.pending !== null) {
    return { attemptNo: summary.pending.attemptNo, supersedeId: summary.pending.id };
  }
  if (summary.hasPassed) {
    throw new HncaException({
      code: "ALREADY_SUBMITTED",
      message: "This assignment has already been passed — no further submissions.",
    });
  }
  if (summary.attemptsCount >= maxAttempts) {
    throw new HncaException({
      code: "MAX_ATTEMPTS_REACHED",
      message: `Maximum attempts (${maxAttempts}) reached for this assignment.`,
    });
  }
  return { attemptNo: summary.attemptsCount + 1, supersedeId: null };
}

@Injectable()
export class SubmissionsService {
  private readonly logger = new Logger(SubmissionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly submissionsRepo: SubmissionsRepository,
    private readonly storageService: StorageService,
    private readonly outbox: OutboxWriterService,
    private readonly audit: AuditWriterService,
    @Optional() private readonly idempotency?: IdempotencyRepository,
  ) {}

  async listStaffCohortSubmissions(
    _actorUserId: bigint,
    cohortId: bigint,
    status: "submitted" | "needs_revision" | "passed",
    limit: number,
    cursor: { submittedAt: Date; id: bigint } | null,
  ): Promise<{
    rows: StaffCohortSubmissionDto[];
    nextCursor: { submittedAt: Date; id: bigint } | null;
  }> {
    const rows = await this.submissionsRepo.findLatestStaffCohortSubmissions(
      cohortId,
      status,
      limit + 1,
      cursor,
    );
    const pageRows = rows.slice(0, limit);
    const lastRow = pageRows.at(-1);
    return {
      rows: pageRows.map((row) => ({
        id: row.id.toString(),
        status: row.status,
        attempt_no: row.attemptNo,
        is_late: row.isLate,
        submitted_at: row.submittedAt.toISOString(),
        assignment: { id: row.assignmentId.toString(), title: row.assignmentTitle },
        session:
          row.sessionId === null || row.sessionDate === null
            ? null
            : { id: row.sessionId.toString(), session_date: row.sessionDate.toISOString() },
        student: { user_id: row.studentUserId.toString(), ho_ten: row.studentHoTen },
      })),
      nextCursor:
        rows.length > limit && lastRow !== undefined
          ? { submittedAt: lastRow.submittedAt, id: lastRow.id }
          : null,
    };
  }

  async getStaffSubmission(
    submissionId: bigint,
    actorUserId: bigint,
    roles: readonly string[],
  ): Promise<StaffSubmissionDetailDto> {
    const isAdminBypass = roles.includes("academic_admin") || roles.includes("super_admin");
    const submission = await this.submissionsRepo.findStaffSubmissionDetail(
      submissionId,
      actorUserId,
      isAdminBypass,
    );
    if (!submission) {
      throw new HncaException({ code: "NOT_ASSIGNED", message: "Submission is not assigned to this staff member." });
    }
    const actorCanReview = roles.includes("mentor") || roles.includes("trainer");
    const [history, session, isAssigned] = await Promise.all([
      this.submissionsRepo.findMySubmissionsForAssignment(submission.enrollmentId, submission.assignmentId),
      this.submissionsRepo.findCohortSessionForSubmission(submission.cohortId, submission.lessonId),
      actorCanReview
        ? this.submissionsRepo.isTrainerAssignedToCohort(actorUserId, submission.cohortId)
        : Promise.resolve(false),
    ]);
    const toHistoryDto = async (row: (typeof history)[number]): Promise<StaffSubmissionHistoryDto> => ({
      id: row.id.toString(),
      attempt_no: row.attemptNo,
      status: row.status,
      submission_text: row.submissionText,
      external_url: row.externalUrl,
      link_access_unverified: row.linkAccessUnverified,
      files: await this.signSubmissionFiles(row.filesMeta),
      is_late: row.isLate,
      submitted_at: row.submittedAt.toISOString(),
      review: row.review
        ? {
            status: row.review.status,
            score: row.review.score?.toString() ?? null,
            feedback_text: row.review.feedbackText,
            reviewed_at: row.review.reviewedAt.toISOString(),
            reviewer_ho_ten: row.review.reviewerHoTen,
          }
        : null,
    });
    const mappedHistory = await Promise.all(history.map(toHistoryDto));
    const current = mappedHistory.find((row) => row.id === submission.id.toString());
    if (!current) {
      throw new HncaException({ code: "INTERNAL_SERVER_ERROR", message: "Submission history is inconsistent." });
    }
    const canReview = actorCanReview && isAssigned && submission.status === "submitted";
    return {
      id: current.id,
      status: current.status,
      attempt_no: current.attempt_no,
      is_late: current.is_late,
      submitted_at: current.submitted_at,
      submission_text: current.submission_text,
      external_url: current.external_url,
      link_access_unverified: current.link_access_unverified,
      files: current.files,
      review: current.review,
      assignment: {
        id: submission.assignmentId.toString(),
        title: submission.assignment.title,
        prompt_markdown: submission.assignment.promptMarkdown,
        max_score: submission.assignment.maxScore.toString(),
        passing_score: submission.assignment.passingScore.toString(),
        max_attempts: submission.assignment.maxAttempts,
      },
      cohort: { id: submission.cohortId.toString(), code: submission.cohort.code, title: submission.cohort.title },
      session: session === null ? null : { id: session.id.toString(), session_date: session.sessionDate.toISOString() },
      student: { user_id: submission.student.userId.toString(), ho_ten: submission.student.hoTen },
      history: mappedHistory.filter((row) => row.id !== current.id),
      can_review: canReview,
    };
  }

  /**
   * D21 (`.ai/DR-web-hoc-vien-v1.md` §8, `.ai/PLAN-web-hoc-vien-G.md` task 3) — `resolveSubmission
   * Context` (dưới) gọi R2 (HEAD object, mạng thật) khi có `uploadIds`. "Không giữ khoá dòng
   * trong lúc chờ mạng" ⇒ bước resolve chạy TRƯỚC khi `$transaction` mở, transaction MỚI mở sau
   * chỉ bọc phần ghi (`writeSubmission`).
   *
   * D23 (Plan G task 4, sửa 12/09/2026) — route Bot (`BotGatewayIngressService.submitAssignment
   * ViaBot`) giờ làm ĐÚNG Y HỆT: gọi `resolveSubmissionContext` TRƯỚC KHI mở `this.prisma.
   * $transaction` của chính nó (không còn giữ khoá dòng idempotency nào trong lúc chờ mạng —
   * bản trước D23 gọi cả đọc lẫn ghi bên trong tx đã mở, xem `.dely-dispatch/review-G-integration
   * .md` Blocking 1). Hai hàm `resolveSubmissionContext`/`writeSubmission` vì vậy PUBLIC — dùng
   * CHUNG cho cả hai route, không có bản sao riêng cho bot.
   *
   * Tách `doSubmitAssignment` (bản trước D21) làm hai nửa không đổi NỘI DUNG kiểm tra
   * (`resolveSubmissionContext` + `writeSubmission`) — chỉ đổi RANH GIỚI transaction bao quanh
   * chúng, không đổi logic nghiệp vụ nào khác của route Web.
   */
  async submitAssignment(
    assignmentId: bigint,
    actorUserId: bigint,
    input: SubmitAssignmentInput,
    correlationId?: string,
  ): Promise<SubmitAssignmentResponseDto> {
    const resolved = await this.resolveSubmissionContext(
      assignmentId,
      actorUserId,
      input,
    );
    return this.prisma.$transaction((tx) =>
      this.writeSubmission(tx, assignmentId, actorUserId, input, correlationId, resolved),
    );
  }

  /**
   * Nộp bài bằng ảnh học viên gửi cho trợ lý qua Zalo riêng (`.ai/DC-nop-bai-qua-zalo.md` §2 A2).
   * Caller (tool `nop_bai_bang_anh`) đã kiểm ảnh thuộc chính học viên và còn trong 30 phút.
   *
   *  1. Giữ chỗ idempotency (`assistant` / `nop_bai_bang_anh` / hash(học viên, lượt xác nhận)). Khoá đã hoàn tất
   *     ⇒ trả lại đúng kết quả cũ, không tạo bài nộp thứ hai.
   *  2. HEAD từng ảnh nguồn lấy dung lượng thật (ngoài transaction).
   *  3. Một transaction: cùng gate mở bài + gate lượt nộp như xin upload trên web, rồi tạo một vé
   *     upload cho mỗi ảnh (`StorageService.createCopiedImageUploadIntent`).
   *  4. Sao chép object R2 sang key của vé — bài nộp không trỏ chung key với tệp trợ lý (tệp trợ lý
   *     bị dọn sau 90 ngày).
   *  5. `resolveSubmissionContext` + `writeSubmission` (qua `writeAssistantSubmission`) như mọi đường nộp khác, hoàn tất idempotency
   *     trong cùng transaction ghi.
   */
  async submitFromAssistantAttachments(
    input: SubmitFromAssistantAttachmentsInput,
  ): Promise<SubmitFromAssistantAttachmentsResult> {
    if (!this.idempotency) {
      throw new HncaException({ code: "INTERNAL_SERVER_ERROR", message: "Idempotency store is unavailable." });
    }
    const idempotency = this.idempotency;
    const lockInput = {
      serviceName: ASSISTANT_SUBMIT_IDEMPOTENCY_SERVICE,
      route: ASSISTANT_SUBMIT_IDEMPOTENCY_ROUTE,
      idempotencyKey: createHash("sha256").update(`${input.actorUserId}:${input.confirmationTurn}`).digest("hex"),
      requestHash: assistantSubmitRequestHash(input),
    };
    const reservation = await idempotency.reserve(lockInput);
    if (reservation.kind === "replay") {
      return {
        ...(reservation.responseBody as SubmitAssignmentResponseDto),
        replayed: true,
        replacedPending: false,
        identicalToPending: false,
      };
    }
    if (reservation.kind === "hash_mismatch") {
      throw new HncaException({
        code: "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD",
        message: "Idempotency key reused with a different payload.",
      });
    }
    if (reservation.kind === "concurrent") {
      throw new HncaException({ code: "CONCURRENT_REQUEST_IN_PROGRESS", message: "The same submission is in progress." });
    }

    const sizes: number[] = [];
    for (const image of input.images) {
      let head: HeadObjectResult | null;
      try {
        head = await this.storageService.headObject(image.sourceKey);
      } catch {
        throw new HncaException({ code: "UPSTREAM_UNAVAILABLE", message: "Could not reach storage to read the attachment." });
      }
      if (head === null || head.sizeBytes <= 0) {
        throw new HncaException({ code: "FILE_NOT_VERIFIED_ON_STORAGE", message: "Assistant attachment is missing on storage." });
      }
      sizes.push(head.sizeBytes);
    }

    const tickets = await this.prisma.$transaction(async (tx) => {
      const { enrollment, maxAttempts } = await this.resolveOpenAssignmentAccess(
        input.actorUserId,
        input.assignmentId,
        input.cohortId,
        { tx },
      );
      await this.assertAttemptStateAllowsNewAttempt(enrollment.enrollmentId, input.assignmentId, maxAttempts, { tx });
      const created: Array<{ uploadId: string; storageKey: string; sourceKey: string }> = [];
      for (const [index, image] of input.images.entries()) {
        const ticket = await this.storageService.createCopiedImageUploadIntent(tx, {
          userId: input.actorUserId,
          assignmentId: input.assignmentId,
          cohortId: enrollment.cohortId,
          fileName: image.fileName,
          fileSizeBytes: sizes[index]!,
          mimeType: image.mimeType,
        });
        created.push({ ...ticket, sourceKey: image.sourceKey });
      }
      return created;
    });

    for (const ticket of tickets) {
      try {
        await this.storageService.copyObject(ticket.sourceKey, ticket.storageKey);
      } catch {
        throw new HncaException({ code: "UPSTREAM_UNAVAILABLE", message: "Could not copy the attachment on storage." });
      }
    }

    const submitInput: SubmitAssignmentInput = {
      uploadIds: tickets.map((ticket) => ticket.uploadId),
      submissionText: null,
      externalUrl: null,
      cohortId: input.cohortId,
    };
    const resolved = await this.resolveSubmissionContext(input.assignmentId, input.actorUserId, submitInput);
    const lock = {
      ...lockInput,
      lockToken: reservation.lockToken,
      lockGeneration: reservation.lockGeneration,
    };
    return this.prisma.$transaction(async (tx) => {
      await idempotency.verifyLock(tx, lock);
      const result = await this.writeAssistantSubmission(tx, input.assignmentId, input.actorUserId, submitInput, resolved);
      await idempotency.verifyAndComplete(tx, { ...lock, responseStatus: 200, responseBody: result.written });
      return {
        ...result.written,
        replayed: false,
        replacedPending: result.replacedPending,
        identicalToPending: result.identicalToPending,
      };
    });
  }

  /**
   * `writeSubmission` cho các tool nộp bài của trợ lý, kèm cho biết lượt ghi đã làm gì với bản đang
   * chờ chấm để tool báo đúng cho học viên. Giữ khoá D29 của cặp (enrollment, assignment) trước khi
   * đọc bản chờ chấm — cùng khoá `writeSubmission` giữ (khoá advisory giữ lại được trong cùng `tx`),
   * nên bản đọc ở đây là bản `writeSubmission` quyết định thay hoặc trả lại.
   */
  private async writeAssistantSubmission(
    tx: PrismaTransactionClient,
    assignmentId: bigint,
    actorUserId: bigint,
    submitInput: SubmitAssignmentInput,
    resolved: ResolvedSubmissionContext,
  ): Promise<{ written: SubmitAssignmentResponseDto; replacedPending: boolean; identicalToPending: boolean }> {
    const enrollmentId = resolved.enrollment.enrollmentId;
    await this.submissionsRepo.lockAssignmentSubmissionDraft(enrollmentId, assignmentId, { tx });
    const { pending } = await this.submissionsRepo.findAttemptsSummary(enrollmentId, assignmentId, { tx });
    const written = await this.writeSubmission(tx, assignmentId, actorUserId, submitInput, undefined, resolved);
    const identicalToPending = pending !== null && written.submissionId === pending.id.toString();
    // Gửi lại đúng link đang chờ chấm: cờ kiểm link của bản đó lấy theo lần kiểm mới nhất. Vẫn
    // trong khoá D29 và transaction của lượt nộp này.
    if (identicalToPending && submitInput.linkAccessUnverified !== undefined) {
      await this.submissionsRepo.setPendingLinkAccessUnverified(pending.id, submitInput.linkAccessUnverified, { tx });
    }
    return { written, replacedPending: pending !== null && !identicalToPending, identicalToPending };
  }

  /** Cờ `link_access_unverified` đang lưu của một bài nộp. */
  private async storedLinkAccessUnverified(
    submissionId: string,
    client: PrismaTransactionClient | PrismaService = this.prisma,
  ): Promise<boolean> {
    const row = await client.assignmentSubmission.findUniqueOrThrow({
      where: { id: BigInt(submissionId) },
      select: { linkAccessUnverified: true },
    });
    return row.linkAccessUnverified;
  }

  /**
   * Chỉ đọc: kết quả đã hoàn tất của cùng lượt xác nhận + cùng (bài, lớp, link), hoặc `null`.
   * Tool `nop_bai_bang_link` gọi TRƯỚC khi kiểm bài đang mở và gọi mạng, để gọi lại cùng lượt luôn
   * phát lại bài nộp cũ dù lượt nộp đã hết hay link đã đổi quyền.
   */
  async findAssistantLinkSubmitReplay(key: AssistantLinkSubmitKey): Promise<SubmitFromAssistantLinkResult | null> {
    if (!this.idempotency) return null;
    const found = await this.idempotency.findCompleted(this.assistantLinkLockInput(key));
    if (!found) return null;
    const body = found.responseBody as SubmitAssignmentResponseDto;
    return {
      ...body,
      replayed: true,
      replacedPending: false,
      identicalToPending: false,
      linkAccessUnverified: await this.storedLinkAccessUnverified(body.submissionId),
    };
  }

  private assistantLinkLockInput(key: AssistantLinkSubmitKey) {
    return {
      serviceName: ASSISTANT_SUBMIT_IDEMPOTENCY_SERVICE,
      route: ASSISTANT_LINK_SUBMIT_IDEMPOTENCY_ROUTE,
      idempotencyKey: createHash("sha256").update(`${key.actorUserId}:${key.confirmationTurn}`).digest("hex"),
      requestHash: assistantLinkSubmitRequestHash(key),
    };
  }

  /**
   * Nộp link học viên gửi cho trợ lý qua Zalo riêng (`.ai/DC-nop-bai-qua-zalo.md` §2 C). Caller
   * (tool `nop_bai_bang_link`) đã kiểm link bằng `kiemTraLinkNopBai` và chỉ gọi khi kết quả là
   * `ok`/`blocked`/`timeout`.
   *
   *  1. Giữ chỗ idempotency (`assistant` / `nop_bai_bang_link` / hash(học viên, lượt xác nhận)). Khoá
   *     đã hoàn tất ⇒ trả lại đúng kết quả cũ.
   *  2. `resolveSubmissionContext` + `writeSubmission` (qua `writeAssistantSubmission`) với `externalUrl` và cờ
   *     `linkAccessUnverified`, hoàn tất idempotency trong cùng transaction ghi. Gửi lại đúng link đang
   *     chờ chấm ⇒ không tạo bản mới, cờ của bản đó cập nhật theo lần kiểm này.
   *  3. Kết quả mang `linkAccessUnverified` đọc lại từ bài nộp đã lưu.
   */
  async submitFromAssistantLink(
    input: SubmitFromAssistantLinkInput,
  ): Promise<SubmitFromAssistantLinkResult> {
    if (!this.idempotency) {
      throw new HncaException({ code: "INTERNAL_SERVER_ERROR", message: "Idempotency store is unavailable." });
    }
    const idempotency = this.idempotency;
    const lockInput = this.assistantLinkLockInput(input);
    const reservation = await idempotency.reserve(lockInput);
    if (reservation.kind === "replay") {
      const body = reservation.responseBody as SubmitAssignmentResponseDto;
      return {
        ...body,
        replayed: true,
        replacedPending: false,
        identicalToPending: false,
        linkAccessUnverified: await this.storedLinkAccessUnverified(body.submissionId),
      };
    }
    if (reservation.kind === "hash_mismatch") {
      throw new HncaException({
        code: "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD",
        message: "Idempotency key reused with a different payload.",
      });
    }
    if (reservation.kind === "concurrent") {
      throw new HncaException({ code: "CONCURRENT_REQUEST_IN_PROGRESS", message: "The same submission is in progress." });
    }

    const submitInput: SubmitAssignmentInput = {
      uploadIds: [],
      submissionText: null,
      externalUrl: input.externalUrl,
      cohortId: input.cohortId,
      linkAccessUnverified: input.linkAccessUnverified,
    };
    const resolved = await this.resolveSubmissionContext(input.assignmentId, input.actorUserId, submitInput);
    const lock = {
      ...lockInput,
      lockToken: reservation.lockToken,
      lockGeneration: reservation.lockGeneration,
    };
    return this.prisma.$transaction(async (tx) => {
      await idempotency.verifyLock(tx, lock);
      const result = await this.writeAssistantSubmission(tx, input.assignmentId, input.actorUserId, submitInput, resolved);
      await idempotency.verifyAndComplete(tx, { ...lock, responseStatus: 200, responseBody: result.written });
      return {
        ...result.written,
        replayed: false,
        replacedPending: result.replacedPending,
        identicalToPending: result.identicalToPending,
        linkAccessUnverified: await this.storedLinkAccessUnverified(result.written.submissionId, tx),
      };
    });
  }

  /**
   * Nửa ĐỌC của `doSubmitAssignment` (bản trước D21) — assignment/enrollment/attempt-state/
   * upload đều là SELECT thuần (không lock hàng nào, đúng tính chất "advisory" đã ghi ở
   * `assertAttemptStateAllowsNewAttempt`), KHÔNG BAO GIỜ nhận `tx` — luôn đọc bằng `this.prisma`
   * thẳng (repo gọi với `ctx = {}`). `verifyUploads` (dưới) là nơi DUY NHẤT gọi mạng thật (R2
   * HEAD, D21) — nằm ở nửa này, không phải `writeSubmission`, đúng yêu cầu "gọi R2 trước khi ghi".
   *
   * Assignment phải thuộc buổi đã release cho lớp của enrollment vừa resolve
   * (`isAssignmentReleasedToEnrollment`, cùng gate xin upload/nháp) — chưa release ⇒ `NOT_ENROLLED`,
   * kiểm TRƯỚC gate lượt nộp nên không lộ trạng thái bài nộp của assignment chưa mở.
   *
   * D23 (Plan G task 4) — hàm PUBLIC, gọi từ CẢ HAI route: `submitAssignment` (Web, gọi TRƯỚC khi
   * tự mở `$transaction` của nó) và `BotGatewayIngressService.submitAssignmentViaBot` (Bot, gọi
   * TRƯỚC khi mở `this.prisma.$transaction` của NÓ — bot-gateway KHÔNG có transaction riêng nào
   * mở sẵn tại điểm này nữa, khác bản trước D23). Kết quả (`ResolvedSubmissionContext`, xem
   * `submission.types.ts`) truyền tiếp vào `writeSubmission` bên trong transaction của caller.
   */
  async resolveSubmissionContext(
    assignmentId: bigint,
    actorUserId: bigint,
    input: SubmitAssignmentInput,
  ): Promise<ResolvedSubmissionContext> {
    const assignment = await this.submissionsRepo.findAssignmentContext(
      assignmentId,
      {},
    );
    if (!assignment) {
      throw new HncaException({
        code: "ASSIGNMENT_NOT_FOUND",
        message: "Assignment not found.",
      });
    }

    const enrollment =
      await this.submissionsRepo.findActiveEnrollmentForAssignment(
        actorUserId,
        assignment.curriculumVersionId,
        assignment.lessonId,
        input.cohortId ?? null,
        ACTIVE_ONLY_ENROLLMENT_STATUSES,
        {},
      );
    if (!enrollment) {
      throw new HncaException({
        code: "NOT_ENROLLED",
        message:
          "No active enrollment found for this assignment's curriculum.",
      });
    }
    if (!(await this.isAssignmentReleasedToEnrollment(actorUserId, enrollment, assignmentId, {}))) {
      throw new HncaException({
        code: "NOT_ENROLLED",
        message: ASSIGNMENT_NOT_OPEN_MESSAGE,
      });
    }

    const plan = await this.assertAttemptStateAllowsNewAttempt(
      enrollment.enrollmentId,
      assignmentId,
      assignment.maxAttempts,
      {},
    );

    const { filesMeta, verifiedUploadIds } = await this.verifyUploads(
      input.uploadIds,
      actorUserId,
      assignmentId,
      enrollment.cohortId,
      {},
    );

    return {
      enrollment,
      lessonId: assignment.lessonId,
      attemptNo: plan.attemptNo,
      maxAttempts: assignment.maxAttempts,
      filesMeta,
      verifiedUploadIds,
    };
  }

  /**
   * CONTRA-10 (`external_url`-only persistence): Panda quyết định
   * (2026-08-20, phiên B10) — SPEC-api §1 (Cross-SPEC Contradiction Register
   * & Authoritative Status) ghi CONTRA-10 ✅ ĐÓNG (migration 005 thêm cột +
   * constraint), SPEC-web v4.8 cũng xác nhận đóng. §18 (Row-Lock Matrix) và
   * §19.4 (`SUB-URL-01`) trong CÙNG bản v2.5 vẫn còn câu "URL-only
   * persistence bị chặn bởi CONTRA-10" — đây là text CÒN SÓT chưa cập nhật
   * theo lần đóng CONTRA-10, không phải một trạng thái thứ hai còn hiệu lực.
   * Panda chọn coi §1 là nguồn thẩm quyền (đúng tên section: "Authoritative
   * Status") → ENABLE persist thật cho submission chỉ có `external_url`
   * (không kèm text/file). Đề xuất: Panda tự sửa lại câu chữ §18/§19.4 cho
   * khớp §1 ở lần cập nhật SPEC-api tiếp theo — KHÔNG tự sửa spec ở đây
   * (RULES: agent không tự sửa spec).
   *
   * Nửa GHI của `doSubmitAssignment` (bản trước D21) — nhận `resolved` (đã qua toàn bộ gate ĐỌC +
   * R2 HEAD ở `resolveSubmissionContext`) và CHỈ ghi: `createSubmission` (CAS backstop P2002
   * không đổi) → CAS attach upload (`StorageService.attachUploadsToSubmission`, §16.2, vẫn là nơi
   * DUY NHẤT ghi `status='attached'`, chống nộp một file hai lần) → outbox emit. KHÔNG gọi mạng gì
   * ở nửa này — đúng lý do tách ra khỏi `resolveSubmissionContext`.
   *
   * D23 (Plan G task 4) — hàm PUBLIC, nhận `tx` TỪ NGOÀI: `submitAssignment` (Web) truyền `tx` của
   * `$transaction` do chính nó mở; `BotGatewayIngressService.submitAssignmentViaBot` (Bot) truyền
   * `tx` của `$transaction` do NÓ mở, SAU khi đã gọi `resolveSubmissionContext` và SAU
   * `IdempotencyRepository.verifyLock` — không có bản sao logic nào khác cho bot.
   */
  async writeSubmission(
    tx: PrismaTransactionClient,
    assignmentId: bigint,
    actorUserId: bigint,
    input: SubmitAssignmentInput,
    correlationId: string | undefined,
    resolved: ResolvedSubmissionContext,
  ): Promise<SubmitAssignmentResponseDto> {
    const { enrollment, filesMeta, verifiedUploadIds } = resolved;
    const now = new Date();
    const isLate = enrollment.assignmentDeadline
      ? now > enrollment.assignmentDeadline
      : false;

    // Khoá D29 của cặp (enrollment, assignment) giữ từ đầu transaction: các lượt nộp của cùng cặp
    // (web, bot) tuần tự hoá, nên trạng thái lượt đọc dưới đây là trạng thái lúc ghi.
    await this.submissionsRepo.lockAssignmentSubmissionDraft(
      enrollment.enrollmentId,
      assignmentId,
      { tx },
    );
    // Lượt nộp lặp lại đúng nội dung bản đang chờ chấm (không tệp) ⇒ trả về chính bản đó: không
    // tạo bản thay giống hệt, không phát lại `submission.created`.
    if (verifiedUploadIds.length === 0) {
      const identical = await this.submissionsRepo.findIdenticalPendingSubmission(
        enrollment.enrollmentId,
        assignmentId,
        input.submissionText,
        input.externalUrl,
        { tx },
      );
      if (identical) {
        await this.submissionsRepo.deleteDraft(enrollment.enrollmentId, assignmentId, { tx });
        return {
          submissionId: identical.id.toString(),
          attemptNo: identical.attemptNo,
          status: identical.status,
          isLate: identical.isLate,
          submittedAt: identical.submittedAt.toISOString(),
        };
      }
    }
    const attemptNo = await this.claimAttemptNo(
      tx,
      enrollment.enrollmentId,
      assignmentId,
      resolved.maxAttempts,
    );

    let submission: Awaited<
      ReturnType<SubmissionsRepository["createSubmission"]>
    >;
    try {
      submission = await this.submissionsRepo.createSubmission(
        {
          enrollmentId: enrollment.enrollmentId,
          assignmentId,
          attemptNo,
          submissionText: input.submissionText,
          externalUrl: input.externalUrl,
          filesMeta,
          isLate,
          linkAccessUnverified: input.linkAccessUnverified ?? false,
        },
        { tx },
      );
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      ) {
        // Race: request khác đã INSERT cùng (enrollment_id, assignment_id,
        // attempt_no) cho bản chưa bị thay — backstop partial UNIQUE
        // `uq_submissions_live_attempt` (migration 033, INV-012). Tái dùng `SUBMISSION_PENDING_REVIEW`
        // (không có code riêng cho race này trong §14 Expected Errors) —
        // cùng quy ước B7-B9 "không tự sáng tác error code mới".
        this.logger.warn(
          `submitAssignment: unique violation on assignment_submissions for enrollmentId=${enrollment.enrollmentId}, assignmentId=${assignmentId}, attemptNo=${attemptNo} — concurrent submission.`,
        );
        throw new HncaException({
          code: "SUBMISSION_PENDING_REVIEW",
          message:
            "A concurrent submission for this attempt was just created (race).",
        });
      }
      throw err;
    }

    if (verifiedUploadIds.length > 0) {
      await this.storageService.attachUploadsToSubmission(tx, {
        uploadIds: verifiedUploadIds,
        userId: actorUserId,
        submissionId: submission.id,
      });
    }

    await recomputeLessonProgress(tx, enrollment.enrollmentId, resolved.lessonId);

    await this.outbox.emit(tx, {
      eventType: "submission.created",
      aggregateId: submission.id,
      payload: {
        submission_id: submission.id.toString(),
        enrollment_id: enrollment.enrollmentId.toString(),
        assignment_id: assignmentId.toString(),
        attempt_no: submission.attemptNo,
        is_late: submission.isLate,
      },
      correlationId,
    });

    // D27 (`.ai/DR-web-hoc-vien-v1.md` §9, `.ai/PLAN-web-hoc-vien-H.md` Task H1) — nộp bài THÀNH
    // CÔNG xoá nháp của ĐÚNG `(enrollment, assignment)` TRONG CÙNG `tx` này (không phải một câu
    // riêng ngoài transaction, và không đứng TRƯỚC `createSubmission`/CAS attach/outbox ở trên —
    // đúng thứ tự "ghi bài nộp trước, xoá nháp sau" để bất kỳ throw nào phía trên (race CAS,
    // FILE_NOT_VERIFIED_ON_STORAGE ở nửa ĐỌC, MAX_ATTEMPTS_REACHED...) rollback nguyên transaction
    // và giữ nguyên nháp — "nộp thất bại giữ nháp" (Acceptance H1). `writeSubmission` dùng CHUNG
    // cho Web (`submitAssignment`) lẫn Bot (`BotGatewayIngressService.submitAssignmentViaBot`,
    // D23) nên xoá nháp áp dụng cho CẢ HAI đường nộp bài, không cần sửa gì ở bot-gateway.
    //
    // D29 (`.ai/DR-web-hoc-vien-v1.md` §10, `.ai/PLAN-web-hoc-vien-H.md` Task H4, 12/09/2026 tối)
    // — khoá advisory đã giữ từ đầu hàm (trước `claimAttemptNo`), trước khi xoá, khoá NÀY dùng CHUNG
    // hàm dẫn xuất với `putMyAssignmentDraft` (đóng race "nháp ma": một PUT nháp đang bay trên mạng,
    // tx nộp bài này commit trước, PUT về server SAU thì phải CHỜ tx nộp bài giải phóng khoá rồi mới
    // đếm lại số dòng lịch sử thật — không còn cửa nào để PUT cũ ghi đè lên state đã đổi). Khoá tự
    // giải phóng khi `tx` này commit/rollback — không có `unlock` tay nào ở đây.
    await this.submissionsRepo.deleteDraft(enrollment.enrollmentId, assignmentId, { tx });

    return {
      submissionId: submission.id.toString(),
      attemptNo: submission.attemptNo,
      status: submission.status,
      isLate: submission.isLate,
      submittedAt: submission.submittedAt.toISOString(),
    };
  }

  /**
   * Gate "trạng thái attempt cho phép ghi" — MỘT hàm, gọi từ `resolveSubmissionContext` (submit,
   * trước khi mở transaction ghi) và `createUploadIntentForMyAssignment` (xin upload-intent), để
   * vé upload xin được thì dùng được để nộp. Luật nằm ở `planAttempt`: bản đang chờ chấm ⇒ được
   * nộp lại (thay bản đó, kể cả khi đã dùng lượt cuối); không có ⇒ lượt mới trong giới hạn
   * `max_attempts`; đã `passed` ⇒ từ chối.
   *
   * KHÔNG áp dụng cho presign của Bot (`BotGatewayIngressService.requestPresignedUpload` ->
   * `StorageService.createUploadIntent` trực tiếp, không qua hàm này) — route đó presign được dù
   * hết lượt; ghi nhận CONTRA-PENDING trong handoff remediation.
   *
   * Advisory, KHÔNG phải nguồn sự thật cuối — đọc ngoài khoá. `writeSubmission` quyết lại lượt
   * trong transaction sau khi giữ khoá D29 (`claimAttemptNo`), cộng backstop partial UNIQUE
   * `uq_submissions_live_attempt` (migration 033) — một `upload_id` "xin được lúc còn hợp lệ" mà
   * submit sau đó bị từ chối do trạng thái đổi giữa chừng là ĐÚNG hành vi, không phải lỗi.
   */
  private async assertAttemptStateAllowsNewAttempt(
    enrollmentId: bigint,
    assignmentId: bigint,
    maxAttempts: number,
    ctx: RepositoryContext,
  ): Promise<AttemptPlan> {
    const summary = await this.submissionsRepo.findAttemptsSummary(
      enrollmentId,
      assignmentId,
      ctx,
    );
    return planAttempt(summary, maxAttempts);
  }

  /**
   * Quyết lượt ghi TRONG transaction, sau khi caller đã giữ khoá D29 của cặp (enrollment,
   * assignment). Bản đang chờ chấm ⇒ CAS nó sang `superseded` và bản mới mang cùng `attempt_no`
   * (DC nộp lại khi chờ chấm H1). CAS nhận 0 dòng nghĩa là giảng viên vừa chấm xong bản đó (CAS chấm
   * bài giữ cùng dòng): đọc lại và đi theo luật lượt mới (H4) — điểm không bao giờ gắn vào bản đã
   * bị thay.
   */
  private async claimAttemptNo(
    tx: PrismaTransactionClient,
    enrollmentId: bigint,
    assignmentId: bigint,
    maxAttempts: number,
  ): Promise<number> {
    const summary = await this.submissionsRepo.findAttemptsSummary(enrollmentId, assignmentId, { tx });
    const plan = planAttempt(summary, maxAttempts);
    if (plan.supersedeId === null) return plan.attemptNo;

    const affected = await this.submissionsRepo.supersedeSubmissionCas(plan.supersedeId, { tx });
    if (affected === 1) return plan.attemptNo;

    const after = await this.submissionsRepo.findAttemptsSummary(enrollmentId, assignmentId, { tx });
    const retry = planAttempt(after, maxAttempts);
    if (retry.supersedeId !== null) {
      throw new HncaException({
        code: "SUBMISSION_PENDING_REVIEW",
        message: "The attempt awaiting review changed concurrently — try again.",
      });
    }
    return retry.attemptNo;
  }

  /**
   * Verify `upload_ids` trước khi tạo submission (§14 error
   * `400 UPLOAD_INTENT_UNVERIFIED`, §16.1 magic-bytes sniffing đã xảy ra ở
   * bước verify-upload trước đó — ngoài scope B10, presigned-upload chưa
   * code). Foreign/sai-chủ/sai-assignment/đã-gắn/bị-từ-chối đều gộp về
   * `UPLOAD_INTENT_UNVERIFIED` — KHÔNG phân biệt (SUB-IDOR-01, §19.4: canonical
   * code cho "foreign upload_id" chưa được reconcile; gộp về code chung sẵn
   * có tránh vừa tự sáng tác code mới vừa tránh lộ thông tin tồn tại của
   * upload thuộc người khác).
   *
   * D21 (`.ai/DR-web-hoc-vien-v1.md` §8, `.ai/PLAN-web-hoc-vien-G.md` task 3) SỬA gate trạng thái:
   * bản TRƯỚC D21 đòi đúng `status === 'verified'` — giả định sai của D5 (không có code nào từng
   * chuyển `pending -> verified`, nên MỌI lượt nộp kèm file đều bị từ chối, xem DR §8 D21). Bản
   * này mở rộng tập CHẤP NHẬN thành `HEAD_VERIFIABLE_UPLOAD_STATUSES` (`pending`/`uploaded`/
   * `verified`) — xác nhận file THẬT chuyển sang gọi R2 HEAD (`verifyUploadedFileOnStorage`,
   * dưới) thay vì tin cột `status`. Mọi status KHÁC (`attached` — đã dùng vé này rồi; `rejected`)
   * vẫn gộp `UPLOAD_INTENT_UNVERIFIED` như cũ (giữ NGUYÊN cấu trúc hai `if` gốc, chỉ đổi tập giá
   * trị so khớp — KHÔNG đổi thứ tự: nhánh trạng thái chạy TRƯỚC nhánh hạn dùng, y hệt bản gốc, kể
   * cả quirk "status đã bị worker cleanup flip sang 'expired' thì rơi vào nhánh UNVERIFIED này chứ
   * không phải EXPIRED" — hành vi CÓ SẴN từ trước D21, không phải điều D21 yêu cầu sửa).
   * `UPLOAD_INTENT_EXPIRED` dùng cho case KHÔNG mơ hồ: upload đúng chủ, đúng assignment, còn ở một
   * trong ba trạng thái trên nhưng đã qua `expires_at` (worker cleanup chưa kịp flip cột) — thông
   * tin actor hợp lệ vốn đã biết.
   *
   * `expectedCohortId` (D20, `.ai/DR-web-hoc-vien-v1.md` §8, Plan G task 2) — lớp của enrollment
   * ĐÃ resolve cho lượt nộp này (`resolveSubmissionContext` truyền `enrollment.cohortId`, sau khi
   * đã qua `findActiveEnrollmentForAssignment`). Vé upload ghi `cohort_id` lúc xin
   * (`upload_intents.cohort_id`, cột có sẵn — `createUploadIntentForMyAssignment`/bot
   * `requestPresignedUpload` đều đã ghi field này) — khác lớp với lượt nộp đang xử lý (vé xin ở
   * lớp A đem nộp vào lớp B) ⇒ từ chối CÙNG mã `UPLOAD_INTENT_UNVERIFIED` như mọi ca "vé không
   * hợp lệ cho lượt nộp này" khác, không phân biệt (§8b.2 nguyên tắc 2 — cùng lý do gộp
   * foreign/sai-chủ/sai-assignment ở trên).
   */
  private async verifyUploads(
    uploadIds: string[],
    actorUserId: bigint,
    assignmentId: bigint,
    expectedCohortId: bigint,
    ctx: RepositoryContext,
  ): Promise<{
    filesMeta: Prisma.InputJsonValue | null;
    verifiedUploadIds: string[];
  }> {
    if (uploadIds.length === 0) {
      return { filesMeta: null, verifiedUploadIds: [] };
    }

    const rows = await this.submissionsRepo.findUploadsForVerification(
      uploadIds,
      ctx,
    );
    const byUploadId = new Map(rows.map((r) => [r.uploadId, r]));

    const now = new Date();
    const eligibleRows: UploadIntentForAttachRecord[] = [];
    for (const uploadId of uploadIds) {
      const row = byUploadId.get(uploadId);
      if (
        !row ||
        row.userId !== actorUserId ||
        row.assignmentId !== assignmentId ||
        row.cohortId !== expectedCohortId
      ) {
        throw new HncaException({
          code: "UPLOAD_INTENT_UNVERIFIED",
          message: `Upload "${uploadId}" cannot be used for this submission.`,
        });
      }
      if (!HEAD_VERIFIABLE_UPLOAD_STATUSES.includes(row.status)) {
        throw new HncaException({
          code: "UPLOAD_INTENT_UNVERIFIED",
          message: `Upload "${uploadId}" is not usable for this submission (status="${row.status}").`,
        });
      }
      if (row.expiresAt <= now) {
        throw new HncaException({
          code: "UPLOAD_INTENT_EXPIRED",
          message: `Upload "${uploadId}" has expired.`,
        });
      }
      eligibleRows.push(row);
    }

    // D21/D23 — gọi R2 (HEAD object) cho MỖI vé đủ điều kiện DB, TRƯỚC khi caller (Web lẫn Bot) mở
    // transaction ghi — `resolveSubmissionContext` (nơi gọi hàm này) KHÔNG BAO GIỜ nhận `tx`, xem
    // docstring ở đó. Tuần tự (không `Promise.all`): số lượng
    // `uploadIds` nhỏ (Zod `submitAssignmentBodySchema.uploadIds.max(10)`), fail-fast đúng vé đầu
    // tiên hỏng thay vì chờ hết N request mạng song song rồi mới báo.
    for (const row of eligibleRows) {
      await this.verifyUploadedFileOnStorage(row);
    }

    const files = eligibleRows.map((row) => ({
      upload_id: row.uploadId,
      file_name: row.fileName,
      mime_type: row.expectedMime,
      size_bytes: row.expectedSizeBytes.toString(),
      storage_key: row.storageKey,
    }));

    return {
      filesMeta: { files } as Prisma.InputJsonValue,
      verifiedUploadIds: uploadIds,
    };
  }

  /**
   * D21 (`.ai/DR-web-hoc-vien-v1.md` §8, `.ai/PLAN-web-hoc-vien-G.md` task 3) — xác nhận file
   * THẬT có trên R2 tại `storage_key` của vé, thay cho chờ cột `status` chuyển `verified` (giả
   * định sai của D5, xem docstring `verifyUploads`). Gọi qua `StorageService.headObject` (Exported
   * Application Facade, §3.2 — KHÔNG tự `new S3Client`/gọi `R2Client` thẳng).
   *
   * Ba nhánh, ĐÚNG nguyên văn D21:
   *  - HEAD báo KHÔNG có object, HOẶC có nhưng dung lượng thật khác `expectedSizeBytes`, HOẶC vượt
   *    trần `MAX_UPLOAD_SIZE_BYTES` (defense-in-depth — `expectedSizeBytes` đã bị chặn ≤ trần này
   *    từ lúc xin vé, `StorageService.createUploadIntent`, nên nhánh "vượt trần" ở đây chỉ nổ nếu
   *    dữ liệu bị sửa tay), HOẶC R2 trả `Content-Type` KHÁC `expectedMime` (bỏ qua so sánh khi R2
   *    không trả content-type — D21: "content-type khớp expected_mime (nếu R2 trả)") ⇒
   *    `FILE_NOT_VERIFIED_ON_STORAGE`, từ chối CẢ lượt nộp (throw TRƯỚC bất kỳ write nào — không
   *    tạo submission nửa vời), KHÔNG đổi trạng thái vé (vé vẫn y nguyên, học viên tải đúng file
   *    lên rồi nộp lại vẫn qua được).
   *  - `StorageService.headObject` ném lỗi KHÁC "object không tồn tại" (mạng đứt, timeout, R2
   *    5xx) ⇒ lỗi TẠM THỜI `UPSTREAM_UNAVAILABLE` — KHÔNG coi là vé hỏng, KHÔNG đổi trạng thái vé,
   *    khác hẳn nhánh trên (đây là hệ thống, không phải file sai).
   *  - Khớp mọi điều kiện ⇒ coi là xác nhận — KHÔNG ghi gì ở đây (không đổi `status` vé): CAS
   *    `StorageRepository.attachOneCas` (§16.2, chạy TRONG transaction ở `writeSubmission`) mới là
   *    nơi DUY NHẤT chuyển vé sang `attached`, chống nộp một file hai lần.
   */
  async verifyUploadedFileOnStorage(
    row: UploadIntentForAttachRecord,
  ): Promise<void> {
    let head: HeadObjectResult | null;
    try {
      head = await this.storageService.headObject(row.storageKey);
    } catch (err) {
      this.logger.error(
        `verifyUploadedFileOnStorage: R2 headObject failed for uploadId=${row.uploadId} — ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new HncaException({
        code: "UPSTREAM_UNAVAILABLE",
        message:
          "Could not reach storage to confirm the uploaded file; the upload ticket is unaffected — try again.",
      });
    }

    const sizeMatches =
      head !== null && BigInt(head.sizeBytes) === row.expectedSizeBytes;
    const withinCap = head !== null && head.sizeBytes <= MAX_UPLOAD_SIZE_BYTES;
    const typeMatches =
      head === null || head.contentType === null || head.contentType === row.expectedMime;

    if (!sizeMatches || !withinCap || !typeMatches) {
      throw new HncaException({
        code: "FILE_NOT_VERIFIED_ON_STORAGE",
        message: `Uploaded file for "${row.uploadId}" could not be verified on storage.`,
      });
    }
  }

  /**
   * Ghi `he_thong.audit_logs` bắt buộc — §7.3 (điều kiện 1). Đã có sẵn
   * `actorUserId` từ trước (§0.4 PLAN) — chỉ thêm `auditContext` (ip/user-agent).
   */
  async reviewSubmission(
    submissionId: bigint,
    actorUserId: bigint,
    input: ReviewSubmissionInput,
    auditContext: AuditContext,
    correlationId?: string,
  ): Promise<ReviewSubmissionResponseDto> {
    return this.prisma.$transaction(async (tx) => {
      // Khoá dòng trước khi đọc trạng thái: lượt nộp lại đang giữ dòng này (CAS `superseded`) thì
      // chờ nó xong, rồi đọc được `superseded` và từ chối — không chấm bản đã bị thay.
      await this.submissionsRepo.lockSubmissionRow(submissionId, { tx });
      const submission = await this.submissionsRepo.findSubmissionForReview(
        submissionId,
        actorUserId,
        { tx },
      );
      if (!submission) {
        // §12.3: 0 row (không tồn tại HOẶC không được gán cohort) -> từ chối
        // đồng nhất, không phân biệt để tránh lộ tồn tại resource (IDOR).
        throw new HncaException({
          code: "NOT_ASSIGNED",
          message: "Submission not found or not assigned to this trainer.",
        });
      }
      if (submission.status !== "submitted") {
        throw new HncaException({
          code: "SUBMISSION_ALREADY_REVIEWED",
          message: `Submission is "${submission.status}", not "submitted".`,
        });
      }

      let review: { id: bigint };
      try {
        review = await this.submissionsRepo.createReview(
          {
            submissionId,
            reviewerId: actorUserId,
            status: input.status,
            score: input.score,
            feedbackText: input.feedbackText,
          },
          { tx },
        );
      } catch (err) {
        if (
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === "P2002"
        ) {
          // Race: review khác đã commit `uq_review_one_per_submission` giữa
          // lúc đọc submission ở trên và INSERT này — backstop cuối cùng.
          this.logger.warn(
            `reviewSubmission: unique violation on submission_reviews for submissionId=${submissionId} — concurrent review.`,
          );
          throw new HncaException({
            code: "SUBMISSION_ALREADY_REVIEWED",
            message: "A review already exists for this submission (race).",
          });
        }
        throw err;
      }

      const affected = await this.submissionsRepo.updateSubmissionStatusCas(
        submissionId,
        input.status,
        { tx },
      );
      if (affected !== 1) {
        this.logger.warn(
          `reviewSubmission: CAS UPDATE affected 0 rows for submissionId=${submissionId} — concurrent state change.`,
        );
        throw new HncaException({
          code: "SUBMISSION_ALREADY_REVIEWED",
          message: "Submission state changed concurrently.",
        });
      }

      await recomputeLessonProgress(tx, submission.enrollmentId, submission.lessonId);

      // §7.3 audit write — cùng transaction với UPDATE CAS + INSERT review.
      // `before_state.status` luôn `"submitted"` (đã check ở trên, precondition
      // duy nhất của route này) — không cần đọc lại.
      await this.audit.write(tx, {
        actorId: auditContext.actorId,
        kenh: auditContext.kenh,
        action: "web.assignment_submission.review",
        resourceType: "assignment_submission",
        resourceId: submissionId,
        beforeState: { status: submission.status },
        afterState: { status: input.status },
        reason: input.feedbackText,
        ipAddress: auditContext.ipAddress,
        userAgent: auditContext.userAgent,
      });

      await this.outbox.emit(tx, {
        eventType: "submission.reviewed",
        aggregateId: submissionId,
        payload: {
          submission_id: submissionId.toString(),
          review_id: review.id.toString(),
          status: input.status,
          score: input.score ? input.score.toFixed(2) : null,
          reviewer_id: actorUserId.toString(),
        },
        correlationId,
      });

      return { id: submissionId.toString(), status: input.status };
    });
  }

  /**
   * B14 (API-BOT-11) — read-only, KHÔNG mở transaction (§14b.2 Class D Read
   * Query, cùng nguyên tắc dù route này là Bot chứ không phải Web read-model
   * — không có write nào, không cần Idempotency/transaction). `cohortId
   * !== null` mà repo trả `null` -> `403 NOT_ENROLLED`; `cohortId === null`
   * -> mảng rỗng hợp lệ (user có thể chưa có enrollment active nào).
   */
  async getOpenAssignments(
    userId: bigint,
    cohortId: bigint | null,
  ): Promise<OpenAssignmentResponseDto[]> {
    const rows = await this.submissionsRepo.findOpenAssignmentsForUser(
      userId,
      cohortId,
      ACTIVE_ONLY_ENROLLMENT_STATUSES,
    );
    if (rows === null) {
      throw new HncaException({
        code: "NOT_ENROLLED",
        message: "No active enrollment found for this cohort.",
      });
    }

    const now = new Date();
    return rows.map((r) => ({
      assignment_id: Number(r.assignmentId),
      cohort_id: Number(r.cohortId),
      title: r.title,
      deadline: r.deadline ? r.deadline.toISOString() : null,
      // §13.2 Response Field Provenance Matrix (API-BOT-11 `is_overdue`): cùng luật với R-05 —
      // chỉ bài chưa nộp lần nào và đã qua hạn mới `overdue`.
      is_overdue:
        computeAssignmentStatus({
          latestStatus: r.status === "not_submitted" ? null : r.status,
          deadline: r.deadline,
          now,
        }) === "overdue",
      max_attempts: r.maxAttempts,
      current_attempts: r.currentAttempts,
      status: r.status,
    }));
  }

  /** Class-group read facade.  Its declared return type is deliberately narrower than the
   * private/bot assignment DTO so group tools cannot receive attempt or status data. */
  async listOpenAssignmentsForCohort(cohortId: bigint): Promise<GroupOpenAssignmentDto[]> {
    const rows = await this.submissionsRepo.findOpenAssignmentsForCohort(cohortId);
    return rows.map((row) => ({ title: row.title, deadline: row.deadline?.toISOString() ?? null }));
  }

  /**
   * R-05 `GET /v1/me/assignments` (`SPEC-web §8b.4`, DR-web-hoc-vien-v1 D6,
   * PLAN-web-hoc-vien-A-api Việc 2) — DÙNG LẠI NGUYÊN
   * `findOpenAssignmentsForUser` phía trên (Release Policy + curriculum-version
   * gate nằm TRONG SQL của chính câu query đó — remediation A-T2 finding
   * "Blocking", không viết query song song), chỉ khác TẦNG MAP:
   * `session_id`/`latest_submission` đầy đủ thay vì `current_attempts`/
   * `status` phẳng của Bot, cộng lọc theo `status` DẪN XUẤT
   * (`computeAssignmentStatus`) khi client truyền `?status=`.
   *
   * Truyền `P_STUDENT_ENROLLMENT_STATUSES` (không phải
   * `ACTIVE_ONLY_ENROLLMENT_STATUSES` của Bot) — R-05 là route ĐỌC, theo
   * đúng P-STUDENT (`SPEC-web.md` §8b dòng ~1381), KHÔNG theo luật "phải
   * đang active" của việc NỘP bài (remediation A-T2 finding "Important").
   *
   * `cohortId !== null` mà repo trả `null` -> `403 NOT_ENROLLED` — CÙNG mã
   * lỗi `getOpenAssignments` ngay trên dùng cho case tương tự (không đổi để
   * hai route không lệch nhau ở cùng một điều kiện lỗi); tập trạng thái xét
   * "có enrollment" vẫn khác nhau có chủ đích như mô tả trên.
   */
  async getMyAssignments(
    userId: bigint,
    cohortId: bigint | null,
    statusFilter: AssignmentStatusFilter | null,
  ): Promise<MyAssignmentResponseDto[]> {
    const rows = await this.submissionsRepo.findOpenAssignmentsForUser(
      userId,
      cohortId,
      P_STUDENT_ENROLLMENT_STATUSES,
    );
    if (rows === null) {
      throw new HncaException({
        code: "NOT_ENROLLED",
        message: "No active enrollment found for this cohort.",
      });
    }

    const now = new Date();
    const withStatus = rows.map((r) => ({
      row: r,
      computedStatus: computeAssignmentStatus({
        latestStatus: r.latestSubmission?.status ?? null,
        deadline: r.deadline,
        now,
      }),
    }));

    const filtered =
      statusFilter === null
        ? withStatus
        : withStatus.filter((w) => w.computedStatus === statusFilter);

    return filtered.map(({ row: r, computedStatus }) => ({
      assignment_id: Number(r.assignmentId),
      title: r.title,
      max_attempts: r.maxAttempts,
      cohort_id: Number(r.cohortId),
      session_id: Number(r.sessionId),
      deadline: r.deadline ? r.deadline.toISOString() : null,
      is_overdue: computedStatus === "overdue",
      latest_submission: r.latestSubmission
        ? {
            // Remediation A-T2 finding "Important" — R-05 sample `SPEC-web.md`
            // ("`"id": 501`") là SỐ, không phải chuỗi — `SubmitAssignmentResponseDto.submissionId`
            // (route GHI) là string vì đó là quy ước RIÊNG của response ghi, không áp dụng ở đây.
            id: Number(r.latestSubmission.id),
            attempt_no: r.latestSubmission.attemptNo,
            status: r.latestSubmission.status,
            submitted_at: r.latestSubmission.submittedAt.toISOString(),
            is_late: r.latestSubmission.isLate,
          }
        : null,
      attempts_used: r.currentAttempts,
      attempts_remaining: Math.max(0, r.maxAttempts - r.currentAttempts),
    }));
  }

  /**
   * `POST /v1/me/assignments/:id/upload-intents` (`SPEC-web.md §8`, DR-web-hoc-vien-v1 D5,
   * PLAN-web-hoc-vien-A-api Việc 3) — xin presigned PUT URL để nộp bài từ web. Gọi
   * `StorageService.createUploadIntent` TRONG transaction, cùng cách
   * `BotGatewayIngressService.requestPresignedUpload` làm (API-BOT-09) — nhưng KHÔNG mang
   * idempotency lock của bot (route Web không dùng Generic Idempotency Store, cùng quy ước
   * `submitAssignment` ở trên, CONTRA-14).
   *
   * D20 (`.ai/DR-web-hoc-vien-v1.md` §8, Plan G task 2) — thêm `cohortId: bigint | null`, rewrite
   * TOÀN BỘ thân hàm. Bản TRƯỚC D20 tự mâu thuẫn: `target.cohortId` (dùng để ghi
   * `upload_intents.cohort_id`) đến từ `findOpenAssignmentsForUser(userId, null, ...)` — MỘT
   * trong nhiều dòng cùng `assignmentId` (một dòng mỗi cohort actor đang có enrollment cùng
   * curriculum), `.find()` lấy dòng ĐẦU trong mảng đã sắp theo hạn nộp (D19) — trong khi
   * `enrollment.cohortId` (dùng để gọi `assertAttemptStateAllowsNewAttempt`) đến từ MỘT truy vấn
   * KHÁC (`findActiveEnrollmentForAssignment`, trước D20 là `LIMIT 1` KHÔNG `ORDER BY`) — hai giá
   * trị CÓ THỂ LỆCH NHAU khi actor có hai enrollment active cùng giáo trình, khiến gate
   * attempt-state kiểm nhầm lớp so với lớp thật sự ghi vé. Bản này resolve `enrollment` MỘT LẦN
   * DUY NHẤT (đúng `cohortId` client khai, hoặc luật tất định nếu không khai — D20), rồi MỌI bước
   * sau dùng `enrollment.cohortId`, không còn hai nguồn rời nhau.
   *
   * Thứ tự MỚI:
   *  1. `findAssignmentContext` — assignment không tồn tại ⇒ `NOT_ENROLLED` (gộp cùng case "không
   *     mở được", §8b.2 nguyên tắc 2, không đổi so với bản cũ).
   *  2. `findActiveEnrollmentForAssignment(..., cohortId, ACTIVE_ONLY_ENROLLMENT_STATUSES)` — có
   *     `cohortId` ⇒ CHỈ enrollment của đúng lớp đó, không có ⇒ luật tất định (SQL); không tìm
   *     được ⇒ `NOT_ENROLLED`, KHÔNG rơi sang lớp khác (đúng luật D20).
   *  3. Luật "đã release" (DR D5) — dùng lại NGUYÊN `findOpenAssignmentsForUser`, nhưng giờ truyền
   *     ĐÚNG `enrollment.cohortId` đã resolve (KHÔNG còn `cohortId=null` quét mọi lớp rồi
   *     `.find()` không thứ tự) — gate release + curriculum-version vẫn nằm nguyên trong chính câu
   *     `$queryRaw` của nó (remediation A-T2), không viết JOIN thứ hai song song. Không thấy
   *     assignment trong kết quả (buổi tương ứng của ĐÚNG lớp này chưa release) ⇒ `NOT_ENROLLED`.
   *  4. `assertAttemptStateAllowsNewAttempt` (remediation A-T3-rem, DÙNG CHUNG với
   *     `doSubmitAssignment`) — attempt `submitted` chờ chấm, hoặc hết `max_attempts`, không xin
   *     được upload nữa (Acceptance row T3 "upload gate = submit gate").
   *  5. `StorageService.createUploadIntent` — ghi `upload_intents.cohort_id = enrollment.cohortId`
   *     (một nguồn duy nhất, xem trên). Tự re-verify `isAssignmentInCohortCurriculum` bằng SQL của
   *     chính nó (hành vi bot KHÔNG đổi, PLAN cấm sửa bot-gateway).
   *
   * `ACTIVE_ONLY_ENROLLMENT_STATUSES` (KHÔNG phải P-STUDENT của R-05/R-06) — xin upload là một
   * hành vi CHUẨN BỊ GHI (nộp bài), cùng luật `doSubmitAssignment` đòi enrollment đang hoạt động
   * thật, không phải luật ĐỌC P-STUDENT.
   */
  async createUploadIntentForMyAssignment(
    userId: bigint,
    assignmentId: bigint,
    cohortId: bigint | null,
    input: CreateUploadIntentForMyAssignmentInput,
  ): Promise<CreateUploadIntentResult> {
    return this.prisma.$transaction(async (tx) => {
      const { enrollment, maxAttempts } = await this.resolveOpenAssignmentAccess(
        userId,
        assignmentId,
        cohortId,
        { tx },
      );

      await this.assertAttemptStateAllowsNewAttempt(
        enrollment.enrollmentId,
        assignmentId,
        maxAttempts,
        { tx },
      );

      return this.storageService.createUploadIntent(tx, {
        userId,
        assignmentId,
        cohortId: enrollment.cohortId,
        fileName: input.fileName,
        fileSizeBytes: input.fileSizeBytes,
        mimeType: input.mimeType,
      });
    });
  }

  /**
   * D27 (`.ai/DR-web-hoc-vien-v1.md` §9, `.ai/PLAN-web-hoc-vien-H.md` Task H1) — gate truy cập
   * DÙNG CHUNG cho xin upload-intent (D5, đã có TRƯỚC H1) VÀ đọc/ghi nháp bài nộp (H1, mới):
   * assignment tồn tại, enrollment active khớp curriculum + `cohortId` (D20 —
   * `findActiveEnrollmentForAssignment`, KHÔNG viết truy vấn chọn lớp thứ hai), VÀ assignment
   * thuộc buổi ĐÃ RELEASE (kiểm bằng `findOpenAssignmentsForUser` — CÙNG câu SQL R-05/API-BOT-11
   * dùng, không viết JOIN thứ hai song song).
   *
   * Trước H1, ba bước này nằm THẲNG trong thân `createUploadIntentForMyAssignment` — tách ra đây
   * để nháp (H1) dùng LẠI đúng gate, không có bản sao thứ hai lệch dần theo thời gian (đúng review
   * bar đã lập ở D20/D21: "một hàm duy nhất, không viết bản sao").
   *
   * Không đạt BẤT KỲ điều nào ⇒ MỘT mã lỗi duy nhất `NOT_ENROLLED` — không phân biệt "assignment
   * không tồn tại" khỏi "không có enrollment" khỏi "chưa release", tránh lộ tồn tại resource cho
   * actor không có quyền (§8b.2 nguyên tắc 2, cùng luật `NOT_OPEN_ERROR` bản gốc).
   */
  async resolveOpenAssignmentAccess(
    userId: bigint,
    assignmentId: bigint,
    cohortId: bigint | null,
    ctx: RepositoryContext,
  ): Promise<{ enrollment: ActiveEnrollmentForAssignmentRecord; maxAttempts: number }> {
    const NOT_OPEN_ERROR = new HncaException({
      code: "NOT_ENROLLED",
      message: ASSIGNMENT_NOT_OPEN_MESSAGE,
    });

    const assignment = await this.submissionsRepo.findAssignmentContext(assignmentId, ctx);
    if (!assignment) {
      throw NOT_OPEN_ERROR;
    }

    const enrollment = await this.submissionsRepo.findActiveEnrollmentForAssignment(
      userId,
      assignment.curriculumVersionId,
      assignment.lessonId,
      cohortId,
      ACTIVE_ONLY_ENROLLMENT_STATUSES,
      ctx,
    );
    if (!enrollment) {
      throw NOT_OPEN_ERROR;
    }

    if (!(await this.isAssignmentReleasedToEnrollment(userId, enrollment, assignmentId, ctx))) {
      throw NOT_OPEN_ERROR;
    }

    return { enrollment, maxAttempts: assignment.maxAttempts };
  }

  /**
   * Assignment thuộc buổi đã release cho ĐÚNG lớp của `enrollment`. Định nghĩa release là của đường
   * đọc R-05: assignment có trong `findOpenAssignmentsForUser` của chính lớp đó (lọc bằng
   * `ASSIGNMENT_VISIBLE_TO_STUDENT_SQL` + `ASSIGNMENT_CURRICULUM_VERSION_SQL`). Lớp chưa có buổi cho
   * lesson của assignment cũng là chưa release.
   */
  private async isAssignmentReleasedToEnrollment(
    userId: bigint,
    enrollment: ActiveEnrollmentForAssignmentRecord,
    assignmentId: bigint,
    ctx: RepositoryContext,
  ): Promise<boolean> {
    const openAssignments = await this.submissionsRepo.findOpenAssignmentsForUser(
      userId,
      enrollment.cohortId,
      ACTIVE_ONLY_ENROLLMENT_STATUSES,
      ctx,
    );
    return (openAssignments ?? []).some((a) => a.assignmentId === assignmentId);
  }

  /**
   * R-06 `GET /v1/me/assignments/:id/submissions` (`SPEC-web §8b.4`,
   * DR-web-hoc-vien-v1 D6, PLAN-web-hoc-vien-A-api Việc 2) — toàn bộ attempt
   * của actor cho MỘT assignment.
   *
   * Gate ownership 2 bước, CÙNG PATTERN `doSubmitAssignment` (trên):
   * `findAssignmentContext` rồi `findActiveEnrollmentForAssignment` —
   * assignment không tồn tại HOẶC actor không có enrollment active khớp
   * curriculum của nó đều gộp về CÙNG MỘT lỗi `404 ASSIGNMENT_NOT_FOUND`,
   * không phân biệt (§8b.2 nguyên tắc 2 — đúng nguyên văn Behaviour của
   * dispatch T2: "Assignment không thuộc lớp của actor ⇒ 404". `SPEC-web`
   * §READ-AUTH-01 trước bản cập nhật đi kèm commit này ghi `403 NOT_ENROLLED`
   * cho case này — cập nhật cùng lúc để khớp hành vi thật, xem `docs/spec/SPEC-web.md`).
   *
   * `findMySubmissionsForAssignment` gate bằng `enrollmentId` (đã xác nhận
   * LÀ của actor ở bước trên) — không `user_id` nào từ client chạm được
   * resource của người khác.
   *
   * D20 (`.ai/DR-web-hoc-vien-v1.md` §8, Plan G task 2) — thêm `cohortId: bigint | null`
   * (`?cohort_id=` query, R-06). Có `cohortId` ⇒ CHỈ enrollment của đúng lớp đó (không đủ điều
   * kiện ⇒ lỗi như dưới, KHÔNG rơi sang lớp khác); không có ⇒ luật tất định (live trước
   * self_paced, kích hoạt gần nhất, id lớn nhất — `findActiveEnrollmentForAssignment`) thay cho
   * `LIMIT 1` không thứ tự cũ.
   */
  async getMySubmissionHistory(
    userId: bigint,
    assignmentId: bigint,
    cohortId: bigint | null,
  ): Promise<SubmissionHistoryResponseDto[]> {
    const assignment = await this.submissionsRepo.findAssignmentContext(assignmentId);
    if (!assignment) {
      throw new HncaException({
        code: "ASSIGNMENT_NOT_FOUND",
        message: "Assignment not found.",
      });
    }

    // Remediation A-T2 finding "Important" — P-STUDENT (`SPEC-web.md` §8b dòng ~1381), KHÔNG
    // `ACTIVE_ONLY_ENROLLMENT_STATUSES` của luồng nộp bài: R-06 là ĐỌC lịch sử nộp CŨ, học viên
    // đã `completed`/`suspended` vẫn xem được bài của chính mình.
    const enrollment = await this.submissionsRepo.findActiveEnrollmentForAssignment(
      userId,
      assignment.curriculumVersionId,
      assignment.lessonId,
      cohortId,
      P_STUDENT_ENROLLMENT_STATUSES,
    );
    if (!enrollment) {
      // Đồng nhất với nhánh "assignment không tồn tại" ở trên — không lộ tồn
      // tại assignment của lớp khác cho actor không có quyền (§8b.2 nguyên
      // tắc 2, IDOR).
      throw new HncaException({
        code: "ASSIGNMENT_NOT_FOUND",
        message: "Assignment not found.",
      });
    }

    const rows = await this.submissionsRepo.findMySubmissionsForAssignment(
      enrollment.enrollmentId,
      assignmentId,
    );

    return Promise.all(
      rows.map(async (r) => ({
        // Remediation A-T2 finding "Important" — R-06 sample `SPEC-web.md` ("`"id": 501`") là SỐ.
        id: Number(r.id),
        attempt_no: r.attemptNo,
        status: r.status,
        submission_text: r.submissionText,
        external_url: r.externalUrl,
        files: await this.signSubmissionFiles(r.filesMeta),
        is_late: r.isLate,
        submitted_at: r.submittedAt.toISOString(),
        review: r.review
          ? {
              status: r.review.status,
              score: r.review.score ? r.review.score.toFixed(2) : null,
              feedback_text: r.review.feedbackText,
              reviewed_at: r.review.reviewedAt.toISOString(),
              reviewer: { ho_ten: r.review.reviewerHoTen },
            }
          : null,
      })),
    );
  }

  /**
   * R-06 — ký presigned GET cho từng file của MỘT attempt. TTL 900s (15
   * phút), cùng hằng số `curriculumService.signSessionResources` đã dùng
   * (`INV-010`). `filesMeta` là `Prisma.JsonValue` thô đọc từ DB — parse
   * phòng thủ bằng Zod (xem `storedFilesMetaSchema` ở đầu file) trước khi
   * đọc `storage_key`, dù dữ liệu do chính server ghi.
   */
  private async signSubmissionFiles(
    filesMeta: Prisma.JsonValue | null,
  ): Promise<SubmissionFileDto[]> {
    if (filesMeta === null) return [];
    const parsed = storedFilesMetaSchema.safeParse(filesMeta);
    if (!parsed.success) {
      this.logger.error(
        `signSubmissionFiles: files_meta không khớp shape đã biết — ${parsed.error.message}`,
      );
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Stored files_meta is malformed.",
      });
    }
    return Promise.all(
      parsed.data.files.map(async (f) => ({
        file_name: f.file_name,
        size_bytes: Number(f.size_bytes),
        download_url: await this.storageService.signDownloadUrl(f.storage_key, 900),
        expires_at: new Date(Date.now() + 900 * 1000).toISOString(),
      })),
    );
  }

  /**
   * `GET /v1/me/assignments/:id/draft` (D27, `.ai/PLAN-web-hoc-vien-H.md` Task H1) — đọc nháp
   * CỦA CHÍNH actor. Gate truy cập DÙNG CHUNG với nộp bài/upload-intent
   * (`resolveOpenAssignmentAccess` — KHÔNG viết truy vấn chọn lớp thứ hai): enrollment active
   * khớp curriculum + `cohortId` (D20), VÀ assignment thuộc buổi ĐÃ RELEASE. Không đạt ⇒ CÙNG mã
   * lỗi `NOT_ENROLLED` như upload-intent — không lộ "bài này có tồn tại/đã release" cho actor
   * không có quyền (D27: "cùng mã lỗi như R-06/nộp bài, không lộ").
   *
   * Chưa từng lưu nháp nào ⇒ `null` — học viên mở trang lần đầu là ca bình thường, không phải lỗi.
   */
  async getMyAssignmentDraft(
    userId: bigint,
    assignmentId: bigint,
    cohortId: bigint | null,
  ): Promise<AssignmentSubmissionDraftResponseDto | null> {
    const { enrollment } = await this.resolveOpenAssignmentAccess(
      userId,
      assignmentId,
      cohortId,
      {},
    );

    const draft = await this.submissionsRepo.findDraft(
      enrollment.enrollmentId,
      assignmentId,
      {},
    );
    if (!draft) return null;

    return {
      submission_text: draft.submissionText,
      external_url: draft.externalUrl,
      updated_at: draft.updatedAt.toISOString(),
    };
  }

  /**
   * `PUT /v1/me/assignments/:id/draft` (D27, sửa D29) — GHI ĐÈ (PUT toàn phần, không phải PATCH
   * từng trường — hai thiết bị cùng sửa KHÔNG gộp). Cùng gate `resolveOpenAssignmentAccess` như
   * GET (đúng D27: "cùng gate truy cập với nộp bài") — gate này chạy TRƯỚC, NGOÀI transaction
   * (chỉ đọc, không cần khoá).
   *
   * D29 (`.ai/DR-web-hoc-vien-v1.md` §10, `.ai/PLAN-web-hoc-vien-H.md` Task H4, 12/09/2026 tối) —
   * đóng race "nháp ma" đo được 12/09: nhiều PUT nháp bay song song, một PUT CŨ về server SAU khi
   * `writeSubmission` đã xoá nháp vì vừa nộp bài xong ⇒ PUT cũ đó ghi đè, TẠO LẠI một nháp cho một
   * attempt đã qua. Chốt bằng BA điều, cả ba nằm trong CÙNG MỘT `$transaction`:
   *  1. Giữ khoá advisory `lockAssignmentSubmissionDraft` (hàm DÙNG CHUNG với `writeSubmission`)
   *     NGAY khi mở transaction — nếu một tx nộp bài của ĐÚNG `(enrollment, assignment)` này đang
   *     giữ khoá, PUT phải CHỜ (blocking, không phải bỏ qua) tới khi tx đó commit/rollback.
   *  2. SAU khi đã giữ khoá, đếm số dòng lịch sử THẬT (`findAttemptsSummary(..., { tx })
   *     .rowsCount`, kể cả bản `superseded` — nộp lại khi chờ chấm không đổi số lượt nhưng vẫn thêm
   *     một dòng) và so với `input.attemptsSeen` — client gửi số dòng lịch sử client ĐANG THẤY lúc
   *     bấm lưu. Đếm TRONG transaction, SAU khi có khoá (không phải một câu SELECT rời ngoài
   *     transaction TRƯỚC khi giữ khoá — làm vậy vẫn còn khoảng hở TOCTOU y hệt bug gốc).
   *  3. Lệch ⇒ `409 DRAFT_STALE`, KHÔNG ghi, KHÔNG xoá gì — throw bên trong `$transaction` tự
   *     rollback (không có write nào chạy trước throw ở nhánh này nên rollback không đổi state
   *     nào, chỉ đơn giản là không commit).
   *
   * `input` đã được CONTROLLER chuẩn hoá chuỗi rỗng thành `null` (DTO PUT toàn phần: thiếu trường
   * nào cũng là rỗng, KHÔNG giữ giá trị cũ của trường đó) — cả hai trường `null` ⇒ XOÁ nháp, trả
   * về `null` (D27: "cả hai trường rỗng ⇒ xoá"). Ngược lại ⇒ upsert rồi ĐỌC LẠI từ DB (không dội
   * tiếng vọng của body — cùng quy ước `updateMe`/`PATCH /v1/me`) để `updated_at` là mốc DB THẬT
   * vừa ghi, không phải đồng hồ application. Đọc lại NGAY TRONG `tx` (READ COMMITTED thấy được ghi
   * của chính transaction mình, không cần đợi commit) — không mở thêm transaction thứ hai.
   */
  async putMyAssignmentDraft(
    userId: bigint,
    assignmentId: bigint,
    cohortId: bigint | null,
    input: { submissionText: string | null; externalUrl: string | null; attemptsSeen: number },
  ): Promise<AssignmentSubmissionDraftResponseDto | null> {
    const { enrollment } = await this.resolveOpenAssignmentAccess(
      userId,
      assignmentId,
      cohortId,
      {},
    );

    return this.prisma.$transaction(async (tx) => {
      await this.submissionsRepo.lockAssignmentSubmissionDraft(
        enrollment.enrollmentId,
        assignmentId,
        { tx },
      );

      const summary = await this.submissionsRepo.findAttemptsSummary(
        enrollment.enrollmentId,
        assignmentId,
        { tx },
      );
      if (summary.rowsCount !== input.attemptsSeen) {
        throw new HncaException({
          code: "DRAFT_STALE",
          message:
            `attempts_seen (${input.attemptsSeen}) does not match the actual attempt count ` +
            `(${summary.rowsCount}) for this (enrollment, assignment) — draft not saved.`,
        });
      }

      if (input.submissionText === null && input.externalUrl === null) {
        await this.submissionsRepo.deleteDraft(enrollment.enrollmentId, assignmentId, { tx });
        return null;
      }

      await this.submissionsRepo.upsertDraft(
        {
          enrollmentId: enrollment.enrollmentId,
          assignmentId,
          submissionText: input.submissionText,
          externalUrl: input.externalUrl,
        },
        { tx },
      );

      const draft = await this.submissionsRepo.findDraft(
        enrollment.enrollmentId,
        assignmentId,
        { tx },
      );
      if (!draft) {
        // Không xảy ra ở luồng bình thường (vừa upsert xong, cùng transaction, còn giữ khoá —
        // không request nào khác chen được vào giữa hai câu lệnh) — phòng thủ, tránh trả
        // `undefined` ngầm ra controller.
        throw new HncaException({
          code: "INTERNAL_SERVER_ERROR",
          message: "Draft upsert did not persist as expected.",
        });
      }

      return {
        submission_text: draft.submissionText,
        external_url: draft.externalUrl,
        updated_at: draft.updatedAt.toISOString(),
      };
    });
  }
}
