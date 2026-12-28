/**
 * Types cho `EscalationsModule` — SPEC-api §12 Ownership Matrix
 * ("`escalation_tickets`, `escalation_messages`" sở hữu; "`telegram_contexts`,
 * `telegram_escalation_threads` (read)" — đọc trực tiếp qua Prisma, KHÔNG qua
 * facade module khác, cùng convention `SubmissionsRepository` đọc thẳng
 * `enrollments`/`assignments` khi Read-only Dependencies liệt TÊN BẢNG cụ thể
 * thay vì "All Domain Facades"). §13.2 API-BOT-12 → API-BOT-17.
 *
 * Ownership Matrix (dòng `telegram_escalation_threads`, §12) ghi rõ
 * `EscalationsModule` chỉ được "INSERT row `pending`" — KHÔNG BAO GIỜ ghi
 * `staff_message_id` (Worker độc quyền, sau khi gọi Telegram API thành công,
 * migration 007 §A7 comment). Repository method tương ứng phản ánh đúng giới
 * hạn này (chỉ có `createPendingThread`, không có `update*Thread*`).
 */

// ---------------------------------------------------------------------------
// escalation_tickets.status — CHECK constraint migration 005 dòng 127-128.
// ---------------------------------------------------------------------------
export const ESCALATION_TICKET_STATUSES = [
  "open",
  "assigned",
  "answered",
  "reopened",
  "resolved",
  "closed",
] as const;
export type EscalationTicketStatus = (typeof ESCALATION_TICKET_STATUSES)[number];

/** `escalation_tickets.reason` — CHECK constraint migration 007 dòng 450 (ALTER thêm cột, CONTRA-03). */
export const ESCALATION_REASONS = [
  "cau_kho",
  "nhay_cam",
  "khieu_nai",
  "ngoai_pham_vi",
] as const;
export type EscalationReason = (typeof ESCALATION_REASONS)[number];

/** `escalation_messages.sender_type` — CHECK constraint migration 007 dòng 218. KHÔNG có literal 'trainer' — trainer/mentor đều map vào 'mentor' (chỉ 2 role staff có thể gọi route liên quan, xem docstring `EscalationsService.appendMessage`). */
export const ESCALATION_MESSAGE_SENDER_TYPES = [
  "student",
  "mentor",
  "bot",
  "system",
] as const;
export type EscalationMessageSenderType =
  (typeof ESCALATION_MESSAGE_SENDER_TYPES)[number];

// ---------------------------------------------------------------------------
// Repository record shapes
// ---------------------------------------------------------------------------

export interface CreateTicketInput {
  userId: bigint;
  cohortId: bigint;
  question: string;
  reason: EscalationReason;
  contextSummary: string | null;
}

export interface CreateTicketResult {
  id: bigint;
  status: EscalationTicketStatus;
  createdAt: Date;
}

/**
 * Kết quả lookup `telegram_contexts WHERE context_type='staff_operations'`
 * (Read-only Dependency tường minh của `EscalationsModule`, §12) — dùng cho
 * `staff_context` ở response API-BOT-12 (§13.1 Response Field Provenance
 * Matrix: "Context type `staff_operations`; does not require thread mapping
 * write").
 */
export interface StaffOperationsContextRecord {
  telegramChatId: bigint;
  messageThreadId: bigint;
}

/**
 * Bản ghi đầy đủ của một ticket — dùng cho mọi thao tác cần biết `userId`
 * (ownership check học viên) / `cohortId` (staff_context lookup) / `status`
 * (state-transition guard) / `assignedTo` (assign/ownership check).
 */
export interface EscalationTicketRecord {
  id: bigint;
  userId: bigint;
  cohortId: bigint;
  status: EscalationTicketStatus;
  reopenCount: number;
  assignedTo: bigint | null;
}

export interface TrainerAssignmentRecord {
  id: bigint;
  trainerId: bigint;
  cohortId: bigint;
  role: string;
}

export interface CreateMessageInput {
  ticketId: bigint;
  senderType: EscalationMessageSenderType;
  senderUserId: bigint | null;
  messageText: string;
  attachmentKeys: string[];
  telegramChatId: bigint | null;
  telegramThreadId: bigint | null;
  telegramMessageId: bigint | null;
}

export interface CreateMessageResult {
  id: bigint;
  createdAt: Date;
}

export interface OpenEscalationTicketRecord {
  id: bigint;
  cohortId: bigint;
  question: string;
  status: EscalationTicketStatus;
  createdAt: Date;
}

// ---------------------------------------------------------------------------
// Application Service inputs/results — snake_case field convention khớp
// NGUYÊN VĂN Response Schema Bot Gateway (§13.2), KHÔNG bọc `{success,data}`
// như Web (cùng convention `bot-gateway.types.ts` — quyết định có chủ đích,
// xem docstring `BotGatewayController`).
// ---------------------------------------------------------------------------

export interface CreateEscalationTicketInput {
  actorUserId: bigint;
  cohortId: bigint;
  question: string;
  reason: EscalationReason;
  contextSummary: string | null;
}

export interface CreateEscalationTicketResult {
  ticket_id: number;
  status: "open";
  created_at: string;
  staff_context: {
    telegram_chat_id: number;
    message_thread_id: number;
  };
}

/**
 * `staffTelegramUserId`/`staffMessageThreadId` — giữ nguyên trong input type
 * cho ĐỦ shape request DTO (§13.2), nhưng KHÔNG dùng để resolve danh tính
 * actor (Server Overrides Client Input, SPEC-bot §2.1 — `actorUserId` LUÔN
 * đến từ `req.actor.userId`, do `BotIngressClassGuard` resolve từ HEADER
 * Telegram thật, cùng nguyên tắc mọi route Class C khác — xem docstring
 * `BotGatewayIngressService.resolveStaffReply`).
 */
export interface ResolveStaffReplyInput {
  actorUserId: bigint;
  /**
   * `true` CHỈ khi actor có role `academic_admin`/`finance_admin`/
   * `super_admin` (§12.3: "bỏ qua check [trainer_assignments], scope toàn
   * hệ thống") — resolved server-side ở `BotGatewayController` từ
   * `req.actor.roles`, KHÔNG nhận từ body (Server Overrides Client Input).
   * `false` (mặc định thực tế cho `trainer`/`mentor`) -> bắt buộc qua
   * predicate `trainer_assignments` (`findTicketByIdForAssignedStaff`).
   */
  isAdminBypass: boolean;
  staffTelegramChatId: bigint;
  replyToTelegramMessageId: bigint;
  replyText: string;
}

export interface ResolveStaffReplyResult {
  ticketId: bigint;
  studentUserId: bigint;
  ticketStatus: "answered";
  answerText: string;
}

export interface ReopenEscalationResult {
  ticket_id: number;
  status: "open";
}

export interface ResolveEscalationResult {
  ticket_id: number;
  status: "closed";
}

export interface AppendEscalationMessageResult {
  message_id: number;
  created_at: string;
}

export interface GetOpenEscalationsResult {
  tickets: Array<{
    ticket_id: number;
    cohort_id: number;
    question: string;
    status: EscalationTicketStatus;
    created_at: string;
  }>;
}

export interface AssignEscalationTicketInput {
  ticketId: bigint;
  actorUserId: bigint;
  assigneeUserId: bigint;
  isAdminBypass: boolean;
}

export interface AssignEscalationTicketResult {
  ticket_id: number;
  status: "assigned";
  assigned_to: number;
}
