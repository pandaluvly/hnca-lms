/**
 * Types cho `BotGatewayModule` — SPEC-api §13.2 API-BOT-02..08 (Ingress
 * Class B: "PROTOCOL / SYSTEM INGRESS", §8.2). Ownership Matrix §12:
 * Module `BotGatewayModule`, Repo `BotGatewayRepo`, Service
 * `BotGatewayIngressService` ("Pure Adapter: Zero Business Logic" — nghĩa
 * là mọi read cross-module PHẢI đi qua Exported Application Facade của
 * module khác, KHÔNG tự query bảng của module đó — xem
 * `bot-gateway-ingress.service.ts` cho ví dụ gọi `UsersService`/
 * `EnrollmentService`).
 */

// ---------------------------------------------------------------------------
// API-BOT-01 — Bootstrap Account Link (Ingress Class A, Bootstrap Exception,
// §8.2). `@IdempotentCommand("bot")` (Generic Idempotency Store) LỚP DƯỚI
// cơ chế nghiệp vụ "Idempotent Reopen by Same Actor" (SPEC-bot §2.2, dựa
// vào `telegram_link_tokens.used_at`/`used_by_telegram_id`, xem
// `UsersService.linkTelegramAccount`) — §18 Row-Lock Matrix "Telegram
// Account Link" đóng băng "Idempotency Completion: In-Tx Phase 2 Update",
// CÙNG cơ chế API-BOT-06..08, dù §13.2 ghi "Mechanism: Reopen Idempotent by
// same telegram_user_id" (mô tả tầng nghiệp vụ, không thay thế hạ tầng
// idempotency chung).
// ---------------------------------------------------------------------------

export interface LinkTelegramAccountIngressInput {
  linkToken: string;
  telegramUserId: bigint;
  telegramUsername: string | null;
}

/**
 * `allowed_contexts[].context_type` — SPEC-api §13.2/SPEC-cross-core-bot.md
 * response example CHỈ show `cohort_group` (active enrollments của user vừa
 * link). KHÔNG có Response Field Provenance Matrix (§13.1) nào cho
 * API-BOT-01, và §18 Row-Lock Matrix "Telegram Account Link" KHÔNG liệt
 * `enrollments`/`telegram_contexts` trong cột Row Locks (đọc thường, không
 * phải invariant) — literal derivation duy nhất có evidence rõ ràng từ CẢ
 * HAI higher-SSoT response example (cross-core + SPEC-api field types) là:
 * active enrollment cohorts JOIN `telegram_contexts WHERE context_type=
 * 'cohort_group' AND cohort_id = enrollment.cohort_id`. SPEC-bot §2.3 (lower
 * spec, narrative-only) còn show thêm một context `forum_general` không
 * gắn cohort nào — KHÔNG đưa vào đây: không có cách xác định "forum chung"
 * nào (không cohort_id, không quan hệ với user) mà không tự sáng tác
 * predicate mới — CONTRA-PENDING, ghi nhận cho Panda/SPEC đóng băng rõ hơn
 * nếu cần trả thêm context không gắn cohort.
 */
export interface AllowedContextEntry {
  cohort_id: number;
  cohort_code: string;
  telegram_chat_id: number;
  context_type: "cohort_group";
  title: string;
}

export interface LinkTelegramAccountIngressResult {
  success: true;
  user_id: number;
  ho_ten: string;
  email: string;
  allowed_contexts: AllowedContextEntry[];
}

// ---------------------------------------------------------------------------
// API-BOT-02..05 — Protocol CAS Lease Fencing trên `telegram_update_receipts`
// (§7 branch B: "Skip generic idempotency_records Phase 1/2" — 4 route này
// KHÔNG dùng `@IdempotentCommand(...)`, tự viết CAS riêng ở Repository).
// ---------------------------------------------------------------------------

export interface ClaimUpdateLeaseInput {
  updateId: bigint;
  updateType: string;
  leaseTtlMs: number;
}

/**
 * Field name snake_case + `lease_generation: number` (KHÔNG phải BigInt/
 * string) — khớp NGUYÊN VĂN literal Response Schema SPEC-api §13.2 (bug
 * thật phát hiện qua review_diff B12 lượt 2: response ban đầu trả
 * camelCase, vi phạm hợp đồng của consumer `hnca-bot`).
 */
export type ClaimUpdateLeaseResult =
  | {
      status: "granted";
      lease_token: string;
      lease_generation: number;
      expires_at: string;
    }
  | { status: "ignore" };

export interface RenewUpdateLeaseInput {
  updateId: bigint;
  leaseToken: string;
  leaseGeneration: bigint;
  extendTtlMs: number;
}

export interface RenewUpdateLeaseResult {
  status: "renewed";
  expires_at: string;
}

export interface CompleteUpdateExecutionSummary {
  action: string;
  tokensUsed: number;
  latencyMs: number;
}

export interface CompleteUpdateInput {
  updateId: bigint;
  leaseToken: string;
  leaseGeneration: bigint;
  executionSummary: CompleteUpdateExecutionSummary;
}

export interface CompleteUpdateResult {
  success: true;
  status: "completed";
}

export type FailureMode = "dead_letter" | "retry";

export interface FailUpdateInput {
  updateId: bigint;
  leaseToken: string;
  leaseGeneration: bigint;
  failureMode: FailureMode;
  errorMessage: string;
}

export interface FailUpdateResult {
  success: true;
  status: FailureMode;
}

// ---------------------------------------------------------------------------
// API-BOT-06..08 — Generic Idempotency Store (`@IdempotentCommand("bot")`),
// nhưng vẫn ghi trực tiếp bảng do `BotGatewayModule` sở hữu.
// ---------------------------------------------------------------------------

export interface AuthorizeJoinRequestInput {
  telegramChatId: bigint;
  telegramUserId: bigint;
  /** Từ `X-Bot-Actor-Telegram-Update-Id` (envelope bắt buộc mọi request, §8.2 bước 2) — PK dedupe của `telegram_join_requests`. */
  telegramUpdateId: bigint;
}

/**
 * `join_request_id`/`user_id`/`cohort_id: number` (KHÔNG `string`) — khác
 * convention Web (BigInt id -> string) một cách CÓ CHỦ ĐÍCH: SPEC-api
 * §13.2 đóng băng literal `z.number()` cho response route Bot Gateway này
 * (không phải suy đoán, đọc nguyên văn contract). ID trong domain này nhỏ
 * (`telegram_join_requests.id` BIGSERIAL, thực tế không tới ngưỡng mất độ
 * chính xác của `Number`), và consumer `hnca-bot` mong đợi đúng type đó.
 */
export interface AuthorizeJoinRequestResult {
  decision: "approve" | "decline";
  reason: string;
  join_request_id: number;
  decision_nonce: string;
  user_id?: number;
  cohort_id?: number;
}

export interface CompleteJoinRequestInput {
  joinRequestId: bigint;
  decisionNonce: string;
  actionExecuted: "approve" | "decline";
  executionStatus: "executed_success" | "executed_failed";
  telegramError?: string | null;
}

export interface CompleteJoinRequestResult {
  success: true;
  membership_status: "member" | "rejected";
}

export type TelegramMembershipStatus = "member" | "left" | "kicked" | "restricted";

export interface SyncMembershipInput {
  telegramChatId: bigint;
  telegramUserId: bigint;
  newStatus: TelegramMembershipStatus;
  rawTelegramStatus: string;
}

export interface SyncMembershipResult {
  success: true;
  updated: boolean;
  /**
   * CONTRA-11 (đóng 2026-08-22, Panda quyết định): chỉ có ở nhánh
   * unknown-user (`updated:false`) — thông điệp liên hệ hỗ trợ, đặt sẵn
   * trong response cho Bot Gateway TUỲ CHỌN relay lại nếu sau này có kênh
   * chat thật để gửi. `hnca-api` KHÔNG tự gửi tin nhắn Telegram nào ở route
   * này (route là sync nội bộ Bot→API, không phải chat interaction) — xem
   * docstring `syncMembership`.
   */
  message?: string;
}

// ---------------------------------------------------------------------------
// Repository record shapes
// ---------------------------------------------------------------------------

export interface TelegramUpdateReceiptRecord {
  updateId: bigint;
  status: "processing" | "completed" | "ignored" | "dead_letter";
  leaseToken: string;
  leaseGeneration: bigint;
  leaseExpiresAt: Date;
}

export interface TelegramContextForJoinRecord {
  id: bigint;
  contextType: string;
  cohortId: bigint | null;
  isActive: boolean;
}

export interface TelegramJoinRequestRecord {
  id: bigint;
  telegramUserId: bigint;
  telegramChatId: bigint;
  userId: bigint | null;
  cohortId: bigint | null;
  decision: "approve" | "decline";
  decisionNonceHash: string;
  executionStatus: "pending" | "executed_success" | "executed_failed";
}

// ---------------------------------------------------------------------------
// B14 — API-BOT-09..11 (Ingress Class C, resolved actor `req.actor`, context
// DM-only). App Service THẬT sống ở `StorageModule`/`SubmissionsModule`
// (§12 "All Domain Facades") — `BotGatewayIngressService` chỉ orchestrate
// Idempotency Phase 1/2 (BOT-09/10) hoặc gọi thẳng (BOT-11, read-only).
// ---------------------------------------------------------------------------

export interface RequestPresignedUploadInput {
  actorUserId: bigint;
  assignmentId: bigint;
  cohortId: bigint;
  fileName: string;
  fileSizeBytes: number;
  mimeType: string;
}

export interface RequestPresignedUploadResult {
  upload_id: string;
  upload_url: string;
  expires_at: string;
  max_size_bytes: number;
}

/**
 * D23 (`.ai/DR-web-hoc-vien-v1.md` §8 D23 item 1, D20) — `cohortId` (bắt buộc ở Request DTO,
 * §13.2) được `BotGatewayIngressService.submitAssignmentViaBot` FORWARD xuống
 * `SubmissionsService.resolveSubmissionContext`/`writeSubmission`, dùng để resolve ĐÚNG enrollment
 * của lớp đó (không ghi danh ⇒ `NOT_ENROLLED`, không rơi sang lớp khác) — CÙNG cách Web dùng
 * `cohort_id`. Câu cũ ở đây ("KHÔNG dùng `cohortId` cho business write") mô tả một bug thật
 * (integration review G, Blocking) — đã đóng, không phải hành vi hiện tại.
 */
export interface SubmitAssignmentViaBotInput {
  actorUserId: bigint;
  assignmentId: bigint;
  cohortId: bigint;
  uploadIds: string[];
  submissionText: string | null;
  externalUrl: string | null;
}

export interface SubmitAssignmentViaBotResult {
  submission_id: number;
  attempt_no: number;
  status: string;
  is_late: boolean;
  submitted_at: string;
}

export interface GetOpenAssignmentsInput {
  actorUserId: bigint;
  cohortId: bigint | null;
}

export interface OpenAssignmentEntry {
  assignment_id: number;
  cohort_id: number;
  title: string;
  deadline: string | null;
  is_overdue: boolean;
  max_attempts: number;
  current_attempts: number;
  status: string;
}

/** Response 200 §13.2: bọc trong `{ assignments: [...] }`, KHÔNG phải mảng trần. */
export interface GetOpenAssignmentsResult {
  assignments: OpenAssignmentEntry[];
}

// ---------------------------------------------------------------------------
// B15 — API-BOT-12..17 (Escalations, Ingress Class C). App Service THẬT sống
// ở `EscalationsModule` (§12 "All Domain Facades") — `BotGatewayIngressService`
// chỉ orchestrate Idempotency Phase 1/2 + resolve field cross-module
// (`student_telegram_user_id` qua `UsersService`, §12 "Read-only
// Dependencies: All Domain Facades"), cùng nguyên tắc B14.
// ---------------------------------------------------------------------------

export interface CreateEscalationInput {
  actorUserId: bigint;
  cohortId: bigint;
  question: string;
  reason: "cau_kho" | "nhay_cam" | "khieu_nai" | "ngoai_pham_vi";
  contextSummary: string | null;
}

export interface CreateEscalationResult {
  ticket_id: number;
  status: "open";
  created_at: string;
  staff_context: {
    telegram_chat_id: number;
    message_thread_id: number;
  };
}

/**
 * `staffTelegramUserId`/`staffMessageThreadId` giữ lại trong input CHỈ để
 * khớp đủ shape request DTO (§13.2) — KHÔNG dùng để resolve danh tính actor
 * (xem docstring `EscalationsService.resolveStaffReply`, "Server Overrides
 * Client Input").
 */
export interface StaffReplyEscalationInput {
  actorUserId: bigint;
  /** §12.3 admin bypass (`academic_admin`/`finance_admin`/`super_admin`) — xem docstring `ResolveStaffReplyInput.isAdminBypass`. Resolved từ `req.actor.roles`, KHÔNG nhận từ body. */
  isAdminBypass: boolean;
  staffTelegramChatId: bigint;
  staffMessageThreadId: bigint;
  replyToTelegramMessageId: bigint;
  replyText: string;
  staffTelegramUserId: bigint;
}

export interface StaffReplyEscalationResult {
  ticket_id: number;
  student_user_id: number;
  /** BẮT BUỘC non-null theo Response Schema §13.2 API-BOT-13 — xem docstring `BotGatewayIngressService.resolveStaffReplyEscalation`. */
  student_telegram_user_id: number;
  ticket_status: "answered";
  answer_text: string;
}

export interface ReopenEscalationInput {
  actorUserId: bigint;
  ticketId: bigint;
  followUpText: string;
}

export interface ReopenEscalationResult {
  ticket_id: number;
  status: "open";
}

export interface ResolveEscalationInput {
  actorUserId: bigint;
  ticketId: bigint;
}

export interface ResolveEscalationResult {
  ticket_id: number;
  status: "closed";
}

export interface AppendEscalationMessageInput {
  actorUserId: bigint;
  isStaffActor: boolean;
  ticketId: bigint;
  messageText: string;
  attachmentKeys: string[];
}

export interface AppendEscalationMessageResult {
  message_id: number;
  created_at: string;
}

export interface GetOpenEscalationsInput {
  actorUserId: bigint;
}

export interface OpenEscalationEntry {
  ticket_id: number;
  cohort_id: number;
  question: string;
  status: string;
  created_at: string;
}

export interface GetOpenEscalationsResult {
  tickets: OpenEscalationEntry[];
}

// ---------------------------------------------------------------------------
// B16 — API-BOT-18..23.
// ---------------------------------------------------------------------------

export interface GetUpcomingSessionsInput {
  actorUserId: bigint;
  cohortId: bigint | null;
  limit: number;
}

export interface GetUpcomingSessionsResult {
  sessions: Array<{
    cohort_session_id: number;
    cohort_id: number;
    cohort_code: string;
    session_number: number;
    title: string;
    start_time: string;
    end_time: string;
    meeting_url?: string;
    is_rescheduled: boolean;
  }>;
}

export interface GetStudentProgressInput {
  actorUserId: bigint;
  cohortId: bigint | null;
}

export interface GetStudentProgressResult {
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

export interface UpdatePreferencesInput {
  actorUserId: bigint;
  notifyReminders?: boolean;
  timezone?: string;
  quietHoursEnabled?: boolean;
  quietHoursStart?: string;
  quietHoursEnd?: string;
}

export interface UpdatePreferencesResult {
  success: true;
  preferences: {
    notify_reminders: boolean;
    timezone: string;
    quiet_hours_enabled: boolean;
    quiet_hours_start: string | null;
    quiet_hours_end: string | null;
  };
}

export interface GetLessonResourcesInput {
  actorUserId: bigint;
  cohortId: bigint | null;
  sessionOrder: number;
}

export interface GetLessonResourcesResult {
  session_order: number;
  lesson_title: string;
  resources: Array<{ title: string; resource_type: string; url: string }>;
}

export interface GetContextCacheDigestInput {
  cohortId: bigint;
}

export interface GetContextCacheDigestResult {
  cohort_id: number;
  curriculum_version_id: number;
  version_tag: string;
  released_sessions: number[];
  cache_digest: string;
}

export interface GetStaffCohortSummaryInput {
  actorUserId: bigint;
  cohortId: bigint;
  isAdminBypass: boolean;
}

export interface GetStaffCohortSummaryResult {
  cohort_id: number;
  cohort_code: string;
  active_students_count: number;
  submissions_pending_review_count: number;
  open_escalations_count: number;
  next_session_time?: string;
}

// ---------------------------------------------------------------------------
// B-RAG — API-BOT-24 (`POST /v1/bot/rag/query`). App Service THẬT sống ở
// `RagModule` (`docs/spec/07. SPEC-rag.md` §11 "All Domain Facades") —
// `BotGatewayIngressService` chỉ orchestrate resolve `req.actor`, cùng
// nguyên tắc "Pure Adapter" B14/B16 đã dùng cho `curriculumService`/
// `cohortsService`.
// ---------------------------------------------------------------------------

export interface QueryRagKnowledgeInput {
  actorUserId: bigint;
  cohortId: bigint;
  queryText: string;
}

/** Response 200 §13.2 API-BOT-24 literal — snake_case, KHÔNG đổi shape. */
export interface RagQueryResultEntry {
  lesson_id: number;
  lesson_title: string;
  section_title: string;
  content_chunk: string;
  citation: string;
  similarity_score: number;
}

export interface QueryRagKnowledgeResult {
  results: RagQueryResultEntry[];
}
