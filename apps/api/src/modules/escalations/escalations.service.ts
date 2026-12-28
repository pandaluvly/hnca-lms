import { Injectable, Logger } from "@nestjs/common";
import type { PrismaTransactionClient } from "../../common/database/base.repository";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuditWriterService } from "../audit/audit-writer.service";
import { OutboxWriterService } from "../events/outbox-writer.service";
import { EscalationsRepository } from "./escalations.repository";
import type {
  AppendEscalationMessageResult,
  AssignEscalationTicketInput,
  AssignEscalationTicketResult,
  CreateEscalationTicketInput,
  CreateEscalationTicketResult,
  GetOpenEscalationsResult,
  ReopenEscalationResult,
  ResolveEscalationResult,
  ResolveStaffReplyInput,
  ResolveStaffReplyResult,
} from "./escalation.types";

/**
 * Exported Application Facade của `EscalationsModule` (§3.2, §12) — SPEC-api
 * §13.2 API-BOT-12 → API-BOT-17. Mọi command nhận `tx: PrismaTransactionClient`
 * BẮT BUỘC (KHÔNG optional, cùng convention `StorageService`/`CommercialService`
 * B9/B10/B14): route Bot Gateway gọi vào đây CẦN Idempotency Phase 1/2 (§9.2/
 * §9.3) CÙNG transaction với business write — `BotGatewayIngressService` là
 * nơi DUY NHẤT mở transaction, KHÔNG phải Service này (đúng phân vai "Pure
 * Adapter" của `BotGatewayModule`, §12).
 *
 * `NOT_ENROLLED` check (API-BOT-12) là trách nhiệm của CALLER qua
 * `EnrollmentService.hasActiveEnrollment` — `EscalationsModule` không có
 * quyền đọc `enrollments` trực tiếp (§12 Ownership Matrix: Read-only
 * Dependencies chỉ `telegram_contexts`, `telegram_escalation_threads`), cùng
 * cách chia việc `requestPresignedUpload` (B14) giữa `StorageService` và
 * `BotGatewayIngressService`.
 */
@Injectable()
export class EscalationsService {
  private readonly logger = new Logger(EscalationsService.name);

  constructor(
    private readonly escalationsRepo: EscalationsRepository,
    private readonly outbox: OutboxWriterService,
    private readonly audit: AuditWriterService,
  ) {}

  // -------------------------------------------------------------------
  // API-BOT-12: Create Escalation Ticket
  // -------------------------------------------------------------------

  async createTicket(
    tx: PrismaTransactionClient,
    input: CreateEscalationTicketInput,
    correlationId?: string,
  ): Promise<CreateEscalationTicketResult> {
    // `staff_context` — §13.1 Response Field Provenance Matrix: sourced từ
    // `telegram_contexts WHERE context_type='staff_operations'`. Không có
    // context nào được provision cho cohort này là LỖI CẤU HÌNH VẬN HÀNH
    // (mọi cohort đang hoạt động phải có Staff Topic trước khi mở lớp) —
    // không có error code nào được §13.2 đóng băng cho case này (route chỉ
    // liệt `403 NOT_ENROLLED`), fail loud bằng `INTERNAL_SERVER_ERROR` thay
    // vì trả response giả (0/0) — cùng triết lý "không đoán mù" đã dùng ở
    // `EnrollmentService.assertHasSession3`.
    const staffContext = await this.escalationsRepo.findStaffOperationsContextByCohortId(
      input.cohortId,
      { tx },
    );
    if (!staffContext) {
      // `correlationId` đính kèm log — §6.5 Correlation ID & Distributed
      // Tracing Contract (SPEC-cross-core-bot.md, highest SSoT): "Mọi dòng
      // log ứng dụng... đều phải đính kèm correlation_id" (review độc lập
      // 2026-08-21, lần 6). Scope CHỈ áp dụng cho log line B15 tự thêm —
      // KHÔNG retrofit các log line pre-existing khác trong codebase (vd
      // `bot-gateway-ingress.service.ts` claimUpdateLease/renewUpdateLease
      // từ B12/B13) vì đó là refactor ngoài scope một task (RULES "một task
      // = một scope"), không phải regression do B15 gây ra.
      this.logger.error(
        `createTicket: no staff_operations telegram_contexts row for cohortId=${input.cohortId} — operational config gap. correlationId=${correlationId ?? "none"}`,
      );
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "No staff_operations Telegram context configured for this cohort.",
      });
    }

    const ticket = await this.escalationsRepo.createTicket(
      {
        userId: input.actorUserId,
        cohortId: input.cohortId,
        question: input.question,
        reason: input.reason,
        contextSummary: input.contextSummary,
      },
      { tx },
    );

    // §9.2 SPEC-bot / migration 007 §A7 comment — API tạo row `pending`
    // NGAY LẬP TỨC (KHÔNG biết `staff_message_id` — API bị cấm gọi Telegram
    // trực tiếp), Worker điền `staff_message_id`/`relay_status` sau khi gọi
    // Telegram thành công (CONTRA-05 đã đóng, Multi-Writer).
    await this.escalationsRepo.createPendingThread(
      ticket.id,
      staffContext.telegramChatId,
      staffContext.messageThreadId,
      { tx },
    );

    await this.outbox.emit(tx, {
      eventType: "escalation.created",
      aggregateId: ticket.id,
      payload: {
        ticket_id: ticket.id.toString(),
        user_id: input.actorUserId.toString(),
        cohort_id: input.cohortId.toString(),
        reason: input.reason,
      },
      correlationId,
    });

    return {
      ticket_id: Number(ticket.id),
      status: "open",
      created_at: ticket.createdAt.toISOString(),
      staff_context: {
        telegram_chat_id: Number(staffContext.telegramChatId),
        message_thread_id: Number(staffContext.messageThreadId),
      },
    };
  }

  // -------------------------------------------------------------------
  // API-BOT-13: Resolve Staff Topic Reply
  // -------------------------------------------------------------------

  /**
   * §9.2 SPEC-bot Deep Reply Resolution — 2 bước tra cứu tuần tự (message
   * con trước, root thread sau). `actorUserId` (input, resolved từ
   * `req.actor.userId` bởi caller — xem docstring `ResolveStaffReplyInput`)
   * là mentor/trainer TRẢ LỜI, KHÔNG phải học viên sở hữu ticket — ghi
   * `senderUserId` bằng actor này, `senderType='mentor'` (CHECK constraint
   * `escalation_messages.sender_type` không có literal `'trainer'`, migration
   * 007 dòng 218 — cả hai role đều map vào `'mentor'`).
   *
   * `telegramMessageId` của CHÍNH message reply này KHÔNG có trong Request
   * DTO §13.2 (chỉ có `reply_to_telegram_message_id`, ID của message được
   * reply — KHÔNG phải ID message mới) — CONTRA-PENDING: ghi `null`, dedupe
   * partial UNIQUE `(telegram_chat_id, telegram_message_id) WHERE ... IS NOT
   * NULL` không áp dụng cho row này; Generic 2-Phase CAS Idempotency Store ở
   * tầng route đã chống double-processing theo `Idempotency-Key`.
   *
   * `input.isAdminBypass=false` (trainer/mentor thường) -> BẮT BUỘC qua
   * predicate `trainer_assignments` (§12.3) trước khi được ghi message/CAS —
   * review độc lập (2026-08-21) chỉ ra thiếu ownership predicate này là IDOR
   * thật (mọi mentor ghi được vào BẤT KỲ ticket nào), đã sửa.
   *
   * Ghi `he_thong.audit_logs` bắt buộc — §7.3 (điều kiện 1), action
   * `bot.escalation_ticket.staff_reply` (tiền tố `bot.` — §5 #F/#B PLAN:
   * route thật là Bot Gateway `POST /v1/bot/escalations/staff-reply`, KHÔNG
   * có route Web tương ứng dù §7.3 gốc ghi vậy). KHÔNG cần thêm tham số
   * `AuditContext`/đổi chữ ký: `input.actorUserId` đã đủ để dựng
   * `AuditEntry.actorId`; ip/user-agent CỐ Ý ghi `null` — giá trị thu được ở
   * tầng HTTP là của TIẾN TRÌNH BOT, không phải của staff trả lời, ghi vào
   * sẽ là bằng chứng sai lệch khi điều tra sự cố (§2.2(ii) PLAN).
   */
  async resolveStaffReply(
    tx: PrismaTransactionClient,
    input: ResolveStaffReplyInput,
    correlationId?: string,
  ): Promise<ResolveStaffReplyResult> {
    let ticketId = await this.escalationsRepo.findTicketIdByMessageReply(
      input.staffTelegramChatId,
      input.replyToTelegramMessageId,
      { tx },
    );
    if (ticketId === null) {
      ticketId = await this.escalationsRepo.findTicketIdByRootThread(
        input.staffTelegramChatId,
        input.replyToTelegramMessageId,
        { tx },
      );
    }
    if (ticketId === null) {
      throw new HncaException({
        code: "THREAD_NOT_FOUND",
        message: "No escalation ticket found for this Staff Topic reply.",
      });
    }

    // §12.3 "Staff (trainer/mentor) chạm resource của cohort" — predicate
    // `trainer_assignments` BẮT BUỘC cho actor thường; `academic_admin`/
    // `finance_admin`/`super_admin` bỏ qua check này (literal §12.3: "scope
    // toàn hệ thống"). 0 row = từ chối, tái dùng ĐÚNG error code route này đã
    // đóng băng (`THREAD_NOT_FOUND`, §13.2) — không phân biệt "ticket không
    // tồn tại" với "staff không được gán đúng cohort" (tránh IDOR/leak).
    const ticket = input.isAdminBypass
      ? await this.escalationsRepo.findTicketById(ticketId, { tx })
      : await this.escalationsRepo.findTicketByIdForAssignedStaff(
          ticketId,
          input.actorUserId,
          { tx },
        );
    if (!ticket) {
      throw new HncaException({
        code: "THREAD_NOT_FOUND",
        message: "No escalation ticket found for this Staff Topic reply.",
      });
    }

    await this.escalationsRepo.createMessage(
      {
        ticketId,
        senderType: "mentor",
        senderUserId: input.actorUserId,
        messageText: input.replyText,
        attachmentKeys: [],
        telegramChatId: input.staffTelegramChatId,
        telegramThreadId: null,
        telegramMessageId: null,
      },
      { tx },
    );

    const affected = await this.escalationsRepo.updateTicketAnsweredCas(ticketId, { tx });
    if (affected !== 1) {
      this.logger.warn(
        `resolveStaffReply: CAS affected 0 rows for ticketId=${ticketId} — ticket already closed. correlationId=${correlationId ?? "none"}`,
      );
      throw new HncaException({
        code: "TICKET_ALREADY_CLOSED",
        message: "This escalation ticket is already closed.",
      });
    }

    // §7.3 audit write — cùng transaction. `before_state.status` = giá trị
    // THẬT đọc trước CAS (`ticket.status`, có thể "open"/"assigned"/"reopened"
    // — `updateTicketAnsweredCas` chấp nhận mọi status khác "closed", không
    // hardcode literal). ip/user-agent `null` — xem docstring hàm.
    await this.audit.write(tx, {
      actorId: input.actorUserId,
      kenh: "bot",
      action: "bot.escalation_ticket.staff_reply",
      resourceType: "escalation_ticket",
      resourceId: ticketId,
      beforeState: { status: ticket.status },
      afterState: { status: "answered" },
      ipAddress: null,
      userAgent: null,
    });

    await this.outbox.emit(tx, {
      eventType: "escalation.answered",
      aggregateId: ticketId,
      payload: {
        ticket_id: ticketId.toString(),
        answered_by_user_id: input.actorUserId.toString(),
      },
      correlationId,
    });

    return {
      ticketId,
      studentUserId: ticket.userId,
      ticketStatus: "answered",
      answerText: input.replyText,
    };
  }

  // -------------------------------------------------------------------
  // API-BOT-14: Student Reopen Escalation
  // -------------------------------------------------------------------

  /** ESC-06 — ghi message mới (`sender_type='student'`) CÙNG lúc chuyển `status='open'` (xem docstring `EscalationsRepository.updateTicketReopenedCas` cho state-transition contract). */
  async reopenTicket(
    tx: PrismaTransactionClient,
    ticketId: bigint,
    actorUserId: bigint,
    followUpText: string,
    correlationId?: string,
  ): Promise<ReopenEscalationResult> {
    const affected = await this.escalationsRepo.updateTicketReopenedCas(
      ticketId,
      actorUserId,
      { tx },
    );
    if (affected !== 1) {
      this.logger.warn(
        `reopenTicket: CAS affected 0 rows for ticketId=${ticketId}, actorUserId=${actorUserId} — not found, not owned by actor, status!='answered', or past the 48h reopen deadline. correlationId=${correlationId ?? "none"}`,
      );
      throw new HncaException({
        code: "TICKET_EXPIRED_OR_CLOSED",
        message: "This escalation ticket cannot be reopened right now.",
      });
    }

    await this.escalationsRepo.createMessage(
      {
        ticketId,
        senderType: "student",
        senderUserId: actorUserId,
        messageText: followUpText,
        attachmentKeys: [],
        telegramChatId: null,
        telegramThreadId: null,
        telegramMessageId: null,
      },
      { tx },
    );

    await this.outbox.emit(tx, {
      eventType: "escalation.reopened",
      aggregateId: ticketId,
      payload: { ticket_id: ticketId.toString(), user_id: actorUserId.toString() },
      correlationId,
    });

    return { ticket_id: Number(ticketId), status: "open" };
  }

  // -------------------------------------------------------------------
  // API-BOT-15: Student Resolve Escalation
  // -------------------------------------------------------------------

  /** ESC-04 — `close_reason='student_confirmed'` (xem docstring `EscalationsRepository.updateTicketResolvedCas`). */
  async resolveTicket(
    tx: PrismaTransactionClient,
    ticketId: bigint,
    actorUserId: bigint,
    correlationId?: string,
  ): Promise<ResolveEscalationResult> {
    const affected = await this.escalationsRepo.updateTicketResolvedCas(
      ticketId,
      actorUserId,
      { tx },
    );
    if (affected !== 1) {
      this.logger.warn(
        `resolveTicket: CAS affected 0 rows for ticketId=${ticketId}, actorUserId=${actorUserId} — not found, not owned by actor, status!='answered', or already closed. correlationId=${correlationId ?? "none"}`,
      );
      throw new HncaException({
        code: "TICKET_ALREADY_CLOSED",
        message: "This escalation ticket is already closed.",
      });
    }

    await this.outbox.emit(tx, {
      eventType: "escalation.closed",
      aggregateId: ticketId,
      payload: {
        ticket_id: ticketId.toString(),
        close_reason: "student_confirmed",
      },
      correlationId,
    });

    return { ticket_id: Number(ticketId), status: "closed" };
  }

  // -------------------------------------------------------------------
  // API-BOT-16: Append Escalation Message
  // -------------------------------------------------------------------

  /**
   * Actor có thể là `student` (chủ ticket) HOẶC `trainer`/`mentor` (§8.3
   * Route Authorization Class Matrix — API-BOT-16 KHÔNG liệt `academic_admin`
   * ở cột Actor, khác API-BOT-13; `@Roles` guard đã chặn actor đó trước khi
   * tới đây). §13.2 chỉ đóng băng ĐÚNG một error code (`404 NOT_FOUND`,
   * KHÔNG có `403 NOT_ASSIGNED`) — ownership check khác nhau theo actor,
   * cùng CHUNG tái dùng `NOT_FOUND` cho MỌI nhánh 0-row (§12.3 nguyên tắc 2,
   * tránh IDOR):
   *   - Học viên: PHẢI là chủ ticket — `findTicketOwnedByStudent`.
   *   - Staff (`isStaffActor=true`, luôn trainer/mentor thường ở route này):
   *     PHẢI được gán đúng cohort của ticket — `findTicketByIdForAssignedStaff`
   *     (§12.3 "trainer_assignments"; review độc lập 2026-08-21 chỉ ra thiếu
   *     predicate này là IDOR thật — mọi mentor ghi được vào BẤT KỲ ticket
   *     nào, đã sửa).
   * `senderType`: học viên chủ ticket -> `'student'`; staff -> `'mentor'`
   * (CHECK constraint không có literal `'trainer'`, cùng lý do
   * `resolveStaffReply`).
   */
  async appendMessage(
    tx: PrismaTransactionClient,
    ticketId: bigint,
    actorUserId: bigint,
    isStaffActor: boolean,
    messageText: string,
    attachmentKeys: string[],
    correlationId?: string,
  ): Promise<AppendEscalationMessageResult> {
    const ticket = isStaffActor
      ? await this.escalationsRepo.findTicketByIdForAssignedStaff(
          ticketId,
          actorUserId,
          { tx },
        )
      : await this.escalationsRepo.findTicketOwnedByStudent(ticketId, actorUserId, { tx });
    if (!ticket) {
      throw new HncaException({
        code: "NOT_FOUND",
        message: "Escalation ticket not found.",
      });
    }

    const message = await this.escalationsRepo.createMessage(
      {
        ticketId,
        senderType: isStaffActor ? "mentor" : "student",
        senderUserId: actorUserId,
        messageText,
        attachmentKeys,
        telegramChatId: null,
        telegramThreadId: null,
        telegramMessageId: null,
      },
      { tx },
    );

    // §13.2 API-BOT-16 KHÔNG liệt `Event:` nào ở "Written" column (khác
    // API-BOT-12/13/14/15) — KHÔNG emit outbox event cho route này, đọc đúng
    // literal, không tự suy diễn thêm (SPEC-api §1 gate: "coding agent KHÔNG
    // được tự thêm DDL/event/error" khi row còn BLOCKING).
    //
    // `correlationId` KHÔNG dùng ở đây — review độc lập (2026-08-21, lần 6)
    // hỏi có nên ghi vào "outbox/audit" không: đã tra `he_thong.bot_interactions`
    // (bảng audit riêng, SPEC-cross-core-bot.md dòng 127 "Audit log tương
    // tác bot: Token usage, latency, tool calls") — CHỈ 1 call site DUY NHẤT
    // trong toàn bộ `BotGatewayIngressService`, gắn với route LLM tool-call
    // report (execution_summary), KHÔNG PHẢI pattern chung cho mọi route Bot
    // Gateway. Không có route Escalations nào (API-BOT-12..17) được §13.2
    // hay Ownership Matrix yêu cầu ghi `bot_interactions`. Giữ nguyên
    // `void correlationId` — tham số vẫn nhận vào (khớp chữ ký, sẵn sàng nếu
    // sau này SPEC đóng băng event/audit cho route này) nhưng không tự bịa
    // nơi dùng.
    void correlationId;

    return {
      message_id: Number(message.id),
      created_at: message.createdAt.toISOString(),
    };
  }

  // -------------------------------------------------------------------
  // API-BOT-17: Get Open Escalations for Current Actor
  // -------------------------------------------------------------------

  /**
   * Read-only (§14b.2 Class D). Predicate literal NGUYÊN VĂN §12.3
   * (`user_id = $actor_user_id`, `status IN (...)`) — KHÔNG có `cohort_id`
   * hay enrollment check nào trong predicate đó, dù §13.2 Errors liệt
   * `403 NOT_ENROLLED` cho route này — CONTRA-PENDING: implement đúng
   * predicate đã freeze ở §12.3 (0 kết quả là mảng rỗng hợp lệ, KHÔNG phải
   * lỗi), không tự thêm enrollment gate mà §12.3 không đòi hỏi.
   */
  async getOpenTicketsForActor(actorUserId: bigint): Promise<GetOpenEscalationsResult> {
    const rows = await this.escalationsRepo.findOpenTicketsForActor(actorUserId);
    return {
      tickets: rows.map((row) => ({
        ticket_id: Number(row.id),
        cohort_id: Number(row.cohortId),
        question: row.question,
        status: row.status,
        created_at: row.createdAt.toISOString(),
      })),
    };
  }

  async countOpenTicketsForCohort(cohortId: bigint): Promise<number> {
    return this.escalationsRepo.countOpenTicketsForCohort(cohortId);
  }

  async countOpenTicketsAssignedToStaffInCohort(
    cohortId: bigint,
    assigneeId: bigint,
    tx: PrismaTransactionClient,
  ): Promise<number> {
    return this.escalationsRepo.countOpenTicketsAssignedToStaffInCohort(cohortId, assigneeId, { tx });
  }

  /**
   * §2.3 PLAN-escalation-assigned — Phân công phiếu hỗ trợ cho staff.
   *
   * Quy tắc nghiệp vụ (Q1-Q4):
   * 1. Quyền:
   *    - Admin (`isAdminBypass=true`): gán cho bất kỳ staff nào có `trainer_assignments` trong đúng cohort của ticket.
   *    - Staff thường (`isAdminBypass=false`): chỉ tự nhận (`assigneeUserId === actorUserId`), vẫn phải có `trainer_assignments` ở cohort đó.
   * 2. Ràng buộc trạng thái + danh tính người đang giữ ticket nằm trong WHERE của câu CAS duy nhất (`updateTicketAssignedCas`).
   * 3. Phân nhánh `affected === 0` theo đúng thứ tự bắt buộc (§2.3 bước 5):
   *    (i) Không thấy row -> THREAD_NOT_FOUND (chống leak)
   *    (ii) status IN ('answered', 'resolved', 'closed') -> INVALID_STATE_TRANSITION (409) [TRƯỚC no-op]
   *    (iii) status === 'assigned' VÀ assignedTo === assigneeUserId -> 200 no-op, 0 emit
   *    (iv) còn lại -> THREAD_NOT_FOUND (không cho cướp ticket người khác)
   * 4. Emit `escalation.assigned` trong cùng transaction CHỈ ở nhánh `affected === 1`.
   */
  async assignTicket(
    tx: PrismaTransactionClient,
    input: AssignEscalationTicketInput,
    correlationId?: string,
  ): Promise<AssignEscalationTicketResult> {
    // Bước 1: Nạp ticket qua predicate quyền cohort
    const ticket = input.isAdminBypass
      ? await this.escalationsRepo.findTicketById(input.ticketId, { tx })
      : await this.escalationsRepo.findTicketByIdForAssignedStaff(
          input.ticketId,
          input.actorUserId,
          { tx },
        );
    if (!ticket) {
      throw new HncaException({
        code: "THREAD_NOT_FOUND",
        message: "No escalation ticket found.",
      });
    }

    // Bước 2: Staff thường chỉ được tự nhận (assignee === actor)
    if (!input.isAdminBypass && input.assigneeUserId !== input.actorUserId) {
      throw new HncaException({
        code: "THREAD_NOT_FOUND",
        message: "No escalation ticket found.",
      });
    }

    // Bước 3: Verify assignee có trainer_assignments ở cohort của ticket
    const assignment = await this.escalationsRepo.findTrainerAssignment(
      input.assigneeUserId,
      ticket.cohortId,
      { tx },
    );
    if (!assignment) {
      throw new HncaException({
        code: "THREAD_NOT_FOUND",
        message: "No escalation ticket found.",
      });
    }

    // Bước 4: CAS duy nhất theo allowReassign
    const affected = await this.escalationsRepo.updateTicketAssignedCas(
      input.ticketId,
      input.assigneeUserId,
      { tx, allowReassign: input.isAdminBypass },
    );

    // Bước 5: Phân nhánh khi affected === 0
    if (affected === 0) {
      const currentTicket = await this.escalationsRepo.findTicketById(input.ticketId, { tx });
      if (!currentTicket) {
        throw new HncaException({
          code: "THREAD_NOT_FOUND",
          message: "No escalation ticket found.",
        });
      }

      // Check trạng thái đứng TRƯỚC no-op (đảm bảo closed/answered/resolved luôn bị từ chối)
      if (
        currentTicket.status === "answered" ||
        currentTicket.status === "resolved" ||
        currentTicket.status === "closed"
      ) {
        this.logger.warn(
          `assignTicket: cannot assign ticket in status=${currentTicket.status}. correlationId=${correlationId ?? "none"}`,
        );
        throw new HncaException({
          code: "INVALID_STATE_TRANSITION",
          message: `Cannot assign an escalation ticket in ${currentTicket.status} status.`,
        });
      }

      // No-op: ticket ĐÃ ở 'assigned' và assignedTo trùng assignee
      if (
        currentTicket.status === "assigned" &&
        currentTicket.assignedTo === input.assigneeUserId
      ) {
        return {
          ticket_id: Number(input.ticketId),
          status: "assigned",
          assigned_to: Number(input.assigneeUserId),
        };
      }

      // Còn lại: staff thường cố cướp ticket của người khác, hoặc trạng thái không cho phép
      this.logger.warn(
        `assignTicket: rejected assignment for ticketId=${input.ticketId}, actorUserId=${input.actorUserId}, assigneeUserId=${input.assigneeUserId}. correlationId=${correlationId ?? "none"}`,
      );
      throw new HncaException({
        code: "THREAD_NOT_FOUND",
        message: "No escalation ticket found.",
      });
    }

    // Bước 6: Emit outbox event chỉ ở nhánh affected === 1
    await this.outbox.emit(tx, {
      eventType: "escalation.assigned",
      aggregateId: input.ticketId,
      payload: {
        ticket_id: input.ticketId.toString(),
        assigned_to_user_id: input.assigneeUserId.toString(),
        assigned_by_user_id: input.actorUserId.toString(),
        cohort_id: ticket.cohortId.toString(),
      },
      correlationId,
    });

    return {
      ticket_id: Number(input.ticketId),
      status: "assigned",
      assigned_to: Number(input.assigneeUserId),
    };
  }
}
