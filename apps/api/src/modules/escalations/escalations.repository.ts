import { Injectable } from "@nestjs/common";
import { PrismaService } from "../../common/database/prisma.service";
import type {
  PrismaTransactionClient,
  RepositoryContext,
} from "../../common/database/base.repository";
import type {
  CreateMessageInput,
  CreateMessageResult,
  CreateTicketInput,
  CreateTicketResult,
  EscalationTicketRecord,
  EscalationTicketStatus,
  OpenEscalationTicketRecord,
  StaffOperationsContextRecord,
  TrainerAssignmentRecord,
} from "./escalation.types";

/**
 * Physical writer của `ho_tro.escalation_tickets`, `ho_tro.escalation_messages`
 * (§12 Ownership Matrix, `EscalationsModule`) — cộng `ho_tro
 * .telegram_escalation_threads` CHỈ ở nhánh INSERT `pending` (Multi-Writer,
 * cross-core v3.3 §2.2 †: Worker độc quyền UPDATE `staff_message_id` SAU khi
 * gọi Telegram API thành công — Repository này KHÔNG có method update nào
 * cho bảng đó, đúng giới hạn "API KHÔNG BAO GIỜ ghi staff_message_id",
 * migration 007 §A7 comment).
 *
 * `he_thong.telegram_contexts` — Read-only Dependency tường minh (§12, liệt
 * TÊN BẢNG chứ không phải "All Domain Facades") — đọc trực tiếp qua Prisma,
 * cùng convention `SubmissionsRepository` đọc thẳng `enrollments`/`assignments`.
 */
@Injectable()
export class EscalationsRepository {
  constructor(private readonly prisma: PrismaService) {}

  // ---------------------------------------------------------------------
  // escalation_tickets
  // ---------------------------------------------------------------------

  async createTicket(
    input: CreateTicketInput,
    ctx: RepositoryContext = {},
  ): Promise<CreateTicketResult> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.escalationTicket.create({
      data: {
        userId: input.userId,
        cohortId: input.cohortId,
        question: input.question,
        reason: input.reason,
        contextSummary: input.contextSummary,
        // `status` mặc định 'open' ở DDL (migration 005 dòng 127) — không
        // cần set tường minh, nhưng ghi rõ ở đây khớp §13.1 "`open` on create".
        status: "open",
      },
      select: { id: true, status: true, createdAt: true },
    });
    return {
      id: row.id,
      status: row.status as EscalationTicketStatus,
      createdAt: row.createdAt,
    };
  }

  /**
   * `findFirst` (KHÔNG `findUnique`) — không có UNIQUE constraint đơn lẻ nào
   * trên `(id, user_id)`; đây là predicate ownership §12.3-style ("Học viên
   * chạm resource của chính mình"), 0 row = từ chối (không tồn tại HOẶC
   * không phải chủ ticket, cố ý không phân biệt — tránh IDOR).
   */
  async findTicketOwnedByStudent(
    ticketId: bigint,
    userId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<EscalationTicketRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.escalationTicket.findFirst({
      where: { id: ticketId, userId },
      select: {
        id: true,
        userId: true,
        cohortId: true,
        status: true,
        reopenCount: true,
        assignedTo: true,
      },
    });
    if (!row) return null;
    return {
      id: row.id,
      userId: row.userId,
      cohortId: row.cohortId,
      status: row.status as EscalationTicketStatus,
      reopenCount: row.reopenCount,
      assignedTo: row.assignedTo,
    };
  }

  /**
   * Existence check TRẦN (KHÔNG kèm predicate nào) — CHỈ dùng cho nhánh
   * `academic_admin`/`finance_admin`/`super_admin` (§12.3: "bỏ qua check này
   * [trainer_assignments], scope toàn hệ thống"). KHÔNG dùng cho actor
   * `trainer`/`mentor` thường — xem `findTicketByIdForAssignedStaff` cho
   * predicate đúng của họ.
   */
  async findTicketById(
    ticketId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<EscalationTicketRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.escalationTicket.findUnique({
      where: { id: ticketId },
      select: {
        id: true,
        userId: true,
        cohortId: true,
        status: true,
        reopenCount: true,
        assignedTo: true,
      },
    });
    if (!row) return null;
    return {
      id: row.id,
      userId: row.userId,
      cohortId: row.cohortId,
      status: row.status as EscalationTicketStatus,
      reopenCount: row.reopenCount,
      assignedTo: row.assignedTo,
    };
  }

  /**
   * Predicate ownership §12.3-style CHO STAFF THƯỜNG (`trainer`/`mentor`,
   * KHÔNG phải admin) — "Staff (trainer/mentor) chạm resource của cohort",
   * literal SQL freeze §12.3:
   * `SELECT 1 FROM lop_hoc.trainer_assignments WHERE trainer_id=$actor AND
   * cohort_id=$target_cohort_id` — JOIN qua relation `cohort.trainerAssignments`
   * NGAY TRONG WHERE (không fetch-rồi-lọc), cùng kỹ thuật
   * `SubmissionsRepository.findSubmissionForReview` (đọc quan hệ Prisma xuyên
   * schema qua field quan hệ đã khai báo trong schema.prisma — KHÔNG phải tự
   * ý query bảng ngoài phạm vi Ownership Matrix, cùng tiền lệ đã dùng cho
   * `SubmissionsModule`). 0 row = từ chối (không tồn tại HOẶC staff không
   * được gán đúng cohort của ticket này, cố ý không phân biệt — tránh
   * IDOR/leak, §12.3 nguyên tắc 2) — dùng ĐÚNG error code đã đóng băng của
   * route gọi (`THREAD_NOT_FOUND` cho API-BOT-13, `NOT_FOUND` cho
   * API-BOT-16), KHÔNG bịa `NOT_ASSIGNED` (route không đóng băng code đó).
   */
  async findTicketByIdForAssignedStaff(
    ticketId: bigint,
    actorTrainerId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<EscalationTicketRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.escalationTicket.findFirst({
      where: {
        id: ticketId,
        cohort: { trainerAssignments: { some: { trainerId: actorTrainerId } } },
      },
      select: {
        id: true,
        userId: true,
        cohortId: true,
        status: true,
        reopenCount: true,
        assignedTo: true,
      },
    });
    if (!row) return null;
    return {
      id: row.id,
      userId: row.userId,
      cohortId: row.cohortId,
      status: row.status as EscalationTicketStatus,
      reopenCount: row.reopenCount,
      assignedTo: row.assignedTo,
    };
  }

  /**
   * Lookup `lop_hoc.trainer_assignments` theo `(trainer_id, cohort_id)` (UNIQUE constraint).
   * Khi gọi trong transaction gán ticket, `FOR SHARE` cùng khóa với nhánh gỡ
   * nhân sự (`FOR UPDATE`): không thể vừa gỡ assignment vừa gán ticket dựa
   * trên assignment cũ.
   */
  async findTrainerAssignment(
    trainerId: bigint,
    cohortId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<TrainerAssignmentRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<TrainerAssignmentRecord[]>`
      SELECT id,
             trainer_id AS "trainerId",
             cohort_id AS "cohortId",
             role
      FROM lop_hoc.trainer_assignments
      WHERE trainer_id = ${trainerId}
        AND cohort_id = ${cohortId}
      FOR SHARE
    `;
    const row = rows[0] ?? null;
    if (!row) return null;
    return {
      id: row.id,
      trainerId: row.trainerId,
      cohortId: row.cohortId,
      role: row.role,
    };
  }

  /**
   * CAS — Phân công phiếu hỗ trợ (`POST /v1/bot/escalations/:id/assign`).
   *
   * 2 biến thể WHERE theo `allowReassign`:
   * - Staff thường (`allowReassign=false`): chỉ nhận ticket đang 'open' mà CHƯA có ai giữ
   *   (`assignedTo: null`) HOẶC chính mình đang giữ (ticket sau reopen: status quay về 'open'
   *   nhưng `assigned_to` giữ nguyên -> người đang giữ nhận lại, status trở lại 'assigned').
   *   KHÔNG cướp được ticket người khác đang giữ.
   * - Admin (`allowReassign=true`): 'open' thì luôn gán được; 'assigned' thì chỉ khi đổi sang
   *   người KHÁC (`NOT: { assignedTo: assigneeId }`).
   *
   * Trả về `affected` (số dòng thay đổi: 1 = thành công, 0 = không thoả mãn điều kiện WHERE).
   */
  async updateTicketAssignedCas(
    ticketId: bigint,
    assigneeId: bigint,
    options: { tx?: PrismaTransactionClient; allowReassign: boolean },
  ): Promise<number> {
    const client = options.tx ?? this.prisma;
    const where = options.allowReassign
      ? {
          id: ticketId,
          OR: [
            { status: "open" },
            { status: "assigned", NOT: { assignedTo: assigneeId } },
          ],
        }
      : {
          id: ticketId,
          status: "open",
          OR: [{ assignedTo: null }, { assignedTo: assigneeId }],
        };

    const result = await client.escalationTicket.updateMany({
      where,
      data: {
        status: "assigned",
        assignedTo: assigneeId,
      },
    });
    return result.count;
  }

  /**
   * CAS — API-BOT-13 (staff-reply). Route đóng băng ĐÚNG 2 error code
   * (`404 THREAD_NOT_FOUND`, `409 TICKET_ALREADY_CLOSED`, §13.2) — điều kiện
   * duy nhất là ticket CHƯA `closed` (không giới hạn state nguồn cụ thể nào
   * khác, staff có thể trả lời một ticket `open`/`assigned`/`answered`/
   * `reopened`). `answered_at` luôn set lại (server timestamp, KHÔNG nhận từ
   * client) — khớp field `answeredAt` DDL.
   */
  async updateTicketAnsweredCas(
    ticketId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    const result = await client.escalationTicket.updateMany({
      where: { id: ticketId, status: { not: "closed" } },
      data: { status: "answered", answeredAt: new Date() },
    });
    return result.count;
  }

  /**
   * CAS — API-BOT-14 (student reopen). `userId` gộp CHUNG một WHERE với
   * `status` (KHÔNG tách riêng bước ownership-check + bước state-CAS) —
   * tránh TOCTOU race (actor A đọc ticket thuộc actor A giữa lúc ticket bị
   * đổi chủ/đổi trạng thái — dù nghiệp vụ thực tế không có "đổi chủ ticket",
   * gộp một CAS vẫn là cách an toàn mặc định, cùng nguyên tắc §12.3 nguyên
   * tắc 1 "predicate luôn nằm trong WHERE"). SPEC-bot §9.1/ESC-06 mô tả nút
   * `[❓ Cần hỏi thêm]` xuất hiện SAU KHI ticket được trả lời — điều kiện
   * nguồn `status='answered'`.
   *
   * `answeredAt > now() - 48h` — predicate `can_reopen` đóng băng ở
   * `SPEC-web.md:1392` (`can_reopen = (status='answered' AND now() <
   * answered_at + 48h)`, `deadline = answered_at + 48h`), SPEC-web có thẩm
   * quyền CAO HƠN `04. SPEC-api-v2.5.md` (RULE 0 SSoT Hierarchy — file này
   * chỉ là "lower implementation spec"). Bù trừ ĐÚNG điều kiện đóng của
   * `05. SPEC-worker-v2.0.md` §10.7 `escalation_auto_close`
   * (`WHERE status='answered' AND answered_at < now() - interval '48 hours'`,
   * cron chạy MỖI 30 PHÚT — KHÔNG tức thời). Review độc lập (2026-08-21, lần
   * 3) chỉ ra: nếu chỉ CAS `status='answered'` mà thiếu predicate này, ticket
   * quá hạn 48h vẫn reopen được trong cửa sổ tới 30 phút TRƯỚC KHI cron kịp
   * auto-close — `status` KHÔNG PHẢI nguồn sự thật duy nhất cho "còn hạn hay
   * không" (đã sửa; trước đó ghi nhận CONTRA-PENDING nhẹ là SAI — có literal
   * SQL freeze ở SPEC-web, không phải khoảng trống spec).
   *
   * Route chỉ đóng băng ĐÚNG một error code `409 TICKET_EXPIRED_OR_CLOSED`
   * (§13.2) — tái dùng cho MỌI nhánh 0-row (không tồn tại, không phải chủ,
   * sai trạng thái nguồn, HOẶC quá hạn 48h — tên code "EXPIRED_OR_CLOSED" đã
   * bao trùm cả hai). `reopen_count` tăng nguyên tử cùng UPDATE, KHÔNG
   * đọc-rồi-cộng riêng (tránh race).
   */
  async updateTicketReopenedCas(
    ticketId: bigint,
    userId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    const result = await client.escalationTicket.updateMany({
      where: {
        id: ticketId,
        userId,
        status: "answered",
        answeredAt: { gt: new Date(Date.now() - 48 * 60 * 60 * 1000) },
      },
      data: { status: "open", reopenCount: { increment: 1 } },
    });
    return result.count;
  }

  /**
   * CAS — API-BOT-15 (student resolve). `userId` gộp chung WHERE cùng lý do
   * `updateTicketReopenedCas` ở trên. Route chỉ đóng băng đúng một error code
   * (`409 TICKET_ALREADY_CLOSED`, tái dùng cho MỌI nhánh 0-row) — ESC-04:
   * "chuyển sang `closed` với `close_reason='student_confirmed'`".
   *
   * State nguồn PHẢI `answered` (KHÔNG phải "chưa closed" nói chung) — nút
   * `[✅ Đã hiểu]` VÀ `[❓ Cần hỏi thêm]` LUÔN xuất hiện CÙNG LÚC, CÙNG một
   * tin nhắn, NGAY SAU KHI ticket chuyển `answered` (`SPEC-cross-core-bot.md`
   * dòng 1250: "Bot gửi câu trả lời của Giảng viên vào DM học viên kèm 2 nút:
   * `[✅ Đã hiểu]` và `[❓ Cần hỏi thêm]`") — đối xứng ĐÚNG với
   * `updateTicketReopenedCas` (cùng CAS `status='answered'`, cùng lý do UI).
   * Corroborating evidence: `SPEC-cross-core-bot.md` dòng 193 (Ownership
   * Matrix, SSoT cao nhất theo RULE 0) liệt `answered → closed` là transition
   * duy nhất tường minh vào `closed`. Review độc lập (2026-08-21, lần 4) chỉ
   * ra `status: { not: 'closed' }` (cũ) cho phép resolve từ `open`/
   * `assigned` — KHÔNG thể xảy ra qua UI thật (nút chưa từng hiện) nhưng vẫn
   * là lỗ hổng state-machine nếu actor gọi thẳng API — đã sửa, thu hẹp đúng
   * `answered` cho khớp `updateTicketReopenedCas`.
   */
  async updateTicketResolvedCas(
    ticketId: bigint,
    userId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    const result = await client.escalationTicket.updateMany({
      where: { id: ticketId, userId, status: "answered" },
      data: { status: "closed", closedAt: new Date(), closeReason: "student_confirmed" },
    });
    return result.count;
  }

  /**
   * `GET /v1/bot/escalations/open` — scope Current Actor (S-02), SPEC-api
   * §12.3 predicate literal NGUYÊN VĂN (`user_id = $actor_user_id`, KHÔNG
   * `cohort_id`; `status IN ('open','assigned','answered','reopened')`).
   */
  async findOpenTicketsForActor(
    userId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<OpenEscalationTicketRecord[]> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.escalationTicket.findMany({
      where: {
        userId,
        status: { in: ["open", "assigned", "answered", "reopened"] },
      },
      select: { id: true, cohortId: true, question: true, status: true, createdAt: true },
      orderBy: { createdAt: "desc" },
    });
    return rows.map((row) => ({
      id: row.id,
      cohortId: row.cohortId,
      question: row.question,
      status: row.status as EscalationTicketStatus,
      createdAt: row.createdAt,
    }));
  }

  async countOpenTicketsForCohort(
    cohortId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    return client.escalationTicket.count({
      where: {
        cohortId,
        status: { in: ["open", "assigned", "answered", "reopened"] },
      },
    });
  }

  async countOpenTicketsAssignedToStaffInCohort(
    cohortId: bigint,
    assigneeId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    return client.escalationTicket.count({
      where: {
        cohortId,
        assignedTo: assigneeId,
        status: { in: ["open", "assigned", "answered", "reopened"] },
      },
    });
  }

  // ---------------------------------------------------------------------
  // escalation_messages
  // ---------------------------------------------------------------------

  async createMessage(
    input: CreateMessageInput,
    ctx: RepositoryContext = {},
  ): Promise<CreateMessageResult> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.escalationMessage.create({
      data: {
        ticketId: input.ticketId,
        senderType: input.senderType,
        senderUserId: input.senderUserId,
        messageText: input.messageText,
        attachmentKeys: input.attachmentKeys,
        telegramChatId: input.telegramChatId,
        telegramThreadId: input.telegramThreadId ?? BigInt(0),
        telegramMessageId: input.telegramMessageId,
      },
      select: { id: true, createdAt: true },
    });
    return { id: row.id, createdAt: row.createdAt };
  }

  /**
   * §9.2 SPEC-bot bước 1 ("Core tra cứu `ho_tro.escalation_messages WHERE
   * telegram_chat_id = :chat_id AND telegram_message_id =
   * :reply_to_message_id`") — Deep Reply Resolution: mentor reply vào BẤT KỲ
   * message con nào trong Staff Topic, không chỉ message gốc.
   */
  async findTicketIdByMessageReply(
    telegramChatId: bigint,
    telegramMessageId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<bigint | null> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.escalationMessage.findFirst({
      where: { telegramChatId, telegramMessageId },
      select: { ticketId: true },
    });
    return row?.ticketId ?? null;
  }

  // ---------------------------------------------------------------------
  // telegram_escalation_threads — CHỈ INSERT (Multi-Writer, xem docstring class)
  // ---------------------------------------------------------------------

  /**
   * §9.2 SPEC-bot bước 2 ("Nếu không thấy, tra cứu root thread
   * `ho_tro.telegram_escalation_threads WHERE staff_chat_id = :chat_id AND
   * staff_message_id = :reply_to_message_id`") — fallback khi mentor reply
   * đúng message GỐC (thông báo ban đầu Worker gửi vào Staff Topic) thay vì
   * một message con.
   */
  async findTicketIdByRootThread(
    staffChatId: bigint,
    staffMessageId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<bigint | null> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.telegramEscalationThread.findFirst({
      where: { staffChatId, staffMessageId },
      select: { ticketId: true },
    });
    return row?.ticketId ?? null;
  }

  /**
   * INSERT row `pending` (CONTRA-05 đã đóng, migration 007 §A7: cột
   * `staff_message_id` NULLABLE vì API bị cấm gọi Telegram nên không biết
   * `message_id` tại thời điểm tạo — Worker điền vào SAU). `ticket_id`
   * UNIQUE — P2002 nếu gọi lần 2 cho cùng ticket (không nên xảy ra, mỗi
   * ticket chỉ tạo thread một lần lúc `createTicket`, Service không bắt lỗi
   * này tường minh, để nguyên propagate như lỗi hạ tầng thật).
   *
   * `staffThreadId` PHẢI lấy TỪ `staffContext.messageThreadId` (kết quả
   * `findStaffOperationsContextByCohortId`, caller truyền vào) — KHÔNG hardcode
   * `0`. `he_thong.telegram_contexts.message_thread_id` (SPEC-bot DDL dòng
   * 242: "`0 = root group / non-topic / DM`") là nguồn sự thật DUY NHẤT cho
   * topic Telegram thật của Staff Operations context; nếu context đó được
   * cấu hình là một forum topic riêng (`message_thread_id != 0`, không phải
   * root group), hardcode `0` sẽ khiến Worker relay nhầm vào ROOT group thay
   * vì đúng Staff Topic — review độc lập (2026-08-21, lần 4) chỉ ra đây là
   * lỗi thật (trước đó giả định "Staff Topic hiện tại luôn root group" mà
   * KHÔNG có bằng chứng spec nào xác nhận, chỉ là suy đoán — đã sửa, copy
   * thẳng giá trị caller đã tra được thay vì tự đoán).
   */
  async createPendingThread(
    ticketId: bigint,
    staffChatId: bigint,
    staffThreadId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<void> {
    const client = ctx.tx ?? this.prisma;
    await client.telegramEscalationThread.create({
      data: {
        ticketId,
        staffChatId,
        staffThreadId,
        relayStatus: "pending",
      },
    });
  }

  // ---------------------------------------------------------------------
  // telegram_contexts — Read-only Dependency (§12), đọc trực tiếp qua Prisma
  // ---------------------------------------------------------------------

  /**
   * `staff_context` ở response API-BOT-12 (§13.1: "Context type
   * `staff_operations`; does not require thread mapping write"). Lookup
   * theo `cohort_id` của ticket — mỗi cohort có tối đa một
   * `staff_operations` context theo quy ước vận hành hiện tại (không có
   * ràng buộc DB nào ép điều đó — CONTRA-PENDING, cùng ghi chú
   * `findCohortGroupContextsByCohortIds` của `BotGatewayRepo`, B13).
   */
  async findStaffOperationsContextByCohortId(
    cohortId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<StaffOperationsContextRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.telegramContext.findFirst({
      where: { contextType: "staff_operations", cohortId, isActive: true },
      select: { telegramChatId: true, messageThreadId: true },
    });
    if (!row) return null;
    return { telegramChatId: row.telegramChatId, messageThreadId: row.messageThreadId };
  }
}
