import {
  escalationAnsweredEmitSchema,
  escalationAssignedEmitSchema,
  escalationClosedEmitSchema,
  escalationCreatedEmitSchema,
  escalationReopenedEmitSchema,
} from "../events/dto/outbox-event-emit.schemas";
import type { AuditWriterService } from "../audit/audit-writer.service";
import type { OutboxWriterService } from "../events/outbox-writer.service";
import type { EscalationsRepository } from "./escalations.repository";
import { EscalationsService } from "./escalations.service";
import type { EscalationTicketRecord } from "./escalation.types";

const FAKE_TX = { marker: "fake-tx" } as never;

function makeRepo(
  overrides: Partial<Record<keyof EscalationsRepository, jest.Mock>> = {},
): EscalationsRepository {
  return {
    createTicket: jest.fn(),
    findStaffOperationsContextByCohortId: jest.fn(),
    createPendingThread: jest.fn().mockResolvedValue(undefined),
    findTicketOwnedByStudent: jest.fn(),
    findTicketById: jest.fn(),
    findTicketByIdForAssignedStaff: jest.fn(),
    findTrainerAssignment: jest.fn(),
    updateTicketAssignedCas: jest.fn(),
    updateTicketAnsweredCas: jest.fn(),
    updateTicketReopenedCas: jest.fn(),
    updateTicketResolvedCas: jest.fn(),
    findOpenTicketsForActor: jest.fn().mockResolvedValue([]),
    countOpenTicketsForCohort: jest.fn().mockResolvedValue(0),
    createMessage: jest.fn(),
    findTicketIdByMessageReply: jest.fn(),
    findTicketIdByRootThread: jest.fn(),
    ...overrides,
  } as unknown as EscalationsRepository;
}

function makeOutbox(): OutboxWriterService {
  return { emit: jest.fn().mockResolvedValue({ eventId: "evt-1" }) } as unknown as OutboxWriterService;
}

function makeAudit(): AuditWriterService {
  return {
    write: jest.fn().mockResolvedValue(undefined),
  } as unknown as AuditWriterService;
}

const TICKET: EscalationTicketRecord = {
  id: 501n,
  userId: 42n,
  cohortId: 7n,
  status: "answered",
  reopenCount: 0,
  assignedTo: null,
};

describe("EscalationsService.createTicket", () => {
  it("staff_operations context tồn tại -> tạo ticket + pending thread + emit escalation.created", async () => {
    const repo = makeRepo({
      findStaffOperationsContextByCohortId: jest
        .fn()
        .mockResolvedValue({ telegramChatId: 999n, messageThreadId: 0n }),
      createTicket: jest
        .fn()
        .mockResolvedValue({ id: 501n, status: "open", createdAt: new Date("2026-08-21T00:00:00Z") }),
    });
    const outbox = makeOutbox();
    const service = new EscalationsService(repo, outbox, makeAudit());

    const result = await service.createTicket(FAKE_TX, {
      actorUserId: 42n,
      cohortId: 7n,
      question: "Em không hiểu bài prompt engineering",
      reason: "cau_kho",
      contextSummary: null,
    });

    expect(repo.createPendingThread).toHaveBeenCalledWith(501n, 999n, 0n, { tx: FAKE_TX });
    expect(outbox.emit).toHaveBeenCalledWith(
      FAKE_TX,
      expect.objectContaining({ eventType: "escalation.created", aggregateId: 501n }),
    );
    // CONTRACT-EVENT-08 (`docs/spec/10. SPEC-testing.md §6`): validate args THẬT
    // `EscalationsService.createTicket` truyền vào `outbox.emit()`.
    expect(() =>
      escalationCreatedEmitSchema.parse((outbox.emit as jest.Mock).mock.calls[0][1]),
    ).not.toThrow();
    expect(result).toEqual({
      ticket_id: 501,
      status: "open",
      created_at: "2026-08-21T00:00:00.000Z",
      staff_context: { telegram_chat_id: 999, message_thread_id: 0 },
    });
  });

  it("staff_operations context là forum topic riêng (messageThreadId != 0) -> createPendingThread nhận ĐÚNG giá trị đó, KHÔNG hardcode 0 (relay-target fix, review độc lập 2026-08-21)", async () => {
    const repo = makeRepo({
      findStaffOperationsContextByCohortId: jest
        .fn()
        .mockResolvedValue({ telegramChatId: 999n, messageThreadId: 555n }),
      createTicket: jest
        .fn()
        .mockResolvedValue({ id: 502n, status: "open", createdAt: new Date("2026-08-21T00:00:00Z") }),
    });
    const service = new EscalationsService(repo, makeOutbox(), makeAudit());

    await service.createTicket(FAKE_TX, {
      actorUserId: 42n,
      cohortId: 7n,
      question: "câu hỏi khác",
      reason: "cau_kho",
      contextSummary: null,
    });

    expect(repo.createPendingThread).toHaveBeenCalledWith(502n, 999n, 555n, { tx: FAKE_TX });
  });

  it("không có staff_operations context cho cohort -> INTERNAL_SERVER_ERROR, KHÔNG tạo ticket", async () => {
    const repo = makeRepo({
      findStaffOperationsContextByCohortId: jest.fn().mockResolvedValue(null),
    });
    const service = new EscalationsService(repo, makeOutbox(), makeAudit());

    await expect(
      service.createTicket(FAKE_TX, {
        actorUserId: 42n,
        cohortId: 7n,
        question: "câu hỏi bất kỳ",
        reason: "cau_kho",
        contextSummary: null,
      }),
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(repo.createTicket).not.toHaveBeenCalled();
  });
});

describe("EscalationsService.countOpenTicketsForCohort", () => {
  it("delegates cohort aggregate through module facade", async () => {
    const repo = makeRepo({ countOpenTicketsForCohort: jest.fn().mockResolvedValue(4) });
    const service = new EscalationsService(repo, makeOutbox(), makeAudit());
    await expect(service.countOpenTicketsForCohort(7n)).resolves.toBe(4);
    expect(repo.countOpenTicketsForCohort).toHaveBeenCalledWith(7n);
  });
});

describe("EscalationsService.resolveStaffReply", () => {
  it("isAdminBypass=true -> dùng findTicketById trần (§12.3 admin bỏ qua trainer_assignments), tìm thấy ticket_id qua deep reply -> ghi message + chuyển answered", async () => {
    const repo = makeRepo({
      findTicketIdByMessageReply: jest.fn().mockResolvedValue(501n),
      findTicketById: jest.fn().mockResolvedValue(TICKET),
      updateTicketAnsweredCas: jest.fn().mockResolvedValue(1),
    });
    const outbox = makeOutbox();
    const service = new EscalationsService(repo, outbox, makeAudit());

    const result = await service.resolveStaffReply(FAKE_TX, {
      actorUserId: 77n,
      isAdminBypass: true,
      staffTelegramChatId: 999n,
      replyToTelegramMessageId: 12345n,
      replyText: "Em xem lại phần retrieval nhé",
    });

    expect(repo.findTicketIdByRootThread).not.toHaveBeenCalled();
    expect(repo.findTicketByIdForAssignedStaff).not.toHaveBeenCalled();
    expect(repo.createMessage).toHaveBeenCalledWith(
      expect.objectContaining({ ticketId: 501n, senderType: "mentor", senderUserId: 77n }),
      { tx: FAKE_TX },
    );
    expect(outbox.emit).toHaveBeenCalledWith(
      FAKE_TX,
      expect.objectContaining({ eventType: "escalation.answered" }),
    );
    // CONTRACT-EVENT-09: validate args THẬT `resolveStaffReply` truyền vào `outbox.emit()`.
    expect(() =>
      escalationAnsweredEmitSchema.parse((outbox.emit as jest.Mock).mock.calls[0][1]),
    ).not.toThrow();
    expect(result).toEqual({
      ticketId: 501n,
      studentUserId: 42n,
      ticketStatus: "answered",
      answerText: "Em xem lại phần retrieval nhé",
    });
  });

  it("không tìm thấy qua message reply -> fallback root thread", async () => {
    const repo = makeRepo({
      findTicketIdByMessageReply: jest.fn().mockResolvedValue(null),
      findTicketIdByRootThread: jest.fn().mockResolvedValue(501n),
      findTicketById: jest.fn().mockResolvedValue(TICKET),
      updateTicketAnsweredCas: jest.fn().mockResolvedValue(1),
    });
    const service = new EscalationsService(repo, makeOutbox(), makeAudit());

    const result = await service.resolveStaffReply(FAKE_TX, {
      actorUserId: 77n,
      isAdminBypass: true,
      staffTelegramChatId: 999n,
      replyToTelegramMessageId: 12345n,
      replyText: "trả lời root",
    });

    expect(repo.findTicketIdByRootThread).toHaveBeenCalledWith(999n, 12345n, { tx: FAKE_TX });
    expect(result.ticketId).toBe(501n);
  });

  it("cả 2 lookup đều 0 row -> THREAD_NOT_FOUND", async () => {
    const repo = makeRepo({
      findTicketIdByMessageReply: jest.fn().mockResolvedValue(null),
      findTicketIdByRootThread: jest.fn().mockResolvedValue(null),
    });
    const service = new EscalationsService(repo, makeOutbox(), makeAudit());

    await expect(
      service.resolveStaffReply(FAKE_TX, {
        actorUserId: 77n,
        isAdminBypass: true,
        staffTelegramChatId: 999n,
        replyToTelegramMessageId: 12345n,
        replyText: "trả lời",
      }),
    ).rejects.toMatchObject({ code: "THREAD_NOT_FOUND" });
  });

  it("CAS updateTicketAnsweredCas affected 0 -> TICKET_ALREADY_CLOSED", async () => {
    const repo = makeRepo({
      findTicketIdByMessageReply: jest.fn().mockResolvedValue(501n),
      findTicketById: jest.fn().mockResolvedValue({ ...TICKET, status: "closed" }),
      updateTicketAnsweredCas: jest.fn().mockResolvedValue(0),
    });
    const service = new EscalationsService(repo, makeOutbox(), makeAudit());

    await expect(
      service.resolveStaffReply(FAKE_TX, {
        actorUserId: 77n,
        isAdminBypass: true,
        staffTelegramChatId: 999n,
        replyToTelegramMessageId: 12345n,
        replyText: "trả lời",
      }),
    ).rejects.toMatchObject({ code: "TICKET_ALREADY_CLOSED" });
  });

  it("isAdminBypass=false, mentor được gán đúng cohort (trainer_assignments) -> dùng findTicketByIdForAssignedStaff, thành công", async () => {
    const repo = makeRepo({
      findTicketIdByMessageReply: jest.fn().mockResolvedValue(501n),
      findTicketByIdForAssignedStaff: jest.fn().mockResolvedValue(TICKET),
      updateTicketAnsweredCas: jest.fn().mockResolvedValue(1),
    });
    const service = new EscalationsService(repo, makeOutbox(), makeAudit());

    const result = await service.resolveStaffReply(FAKE_TX, {
      actorUserId: 77n,
      isAdminBypass: false,
      staffTelegramChatId: 999n,
      replyToTelegramMessageId: 12345n,
      replyText: "Em xem lại phần retrieval nhé",
    });

    expect(repo.findTicketById).not.toHaveBeenCalled();
    expect(repo.findTicketByIdForAssignedStaff).toHaveBeenCalledWith(501n, 77n, { tx: FAKE_TX });
    expect(result.ticketId).toBe(501n);
  });

  it("isAdminBypass=false, mentor KHÔNG được gán cohort của ticket (trainer_assignments 0 row) -> THREAD_NOT_FOUND (IDOR fix, review độc lập 2026-08-21)", async () => {
    const repo = makeRepo({
      findTicketIdByMessageReply: jest.fn().mockResolvedValue(501n),
      findTicketByIdForAssignedStaff: jest.fn().mockResolvedValue(null),
    });
    const service = new EscalationsService(repo, makeOutbox(), makeAudit());

    await expect(
      service.resolveStaffReply(FAKE_TX, {
        actorUserId: 999n,
        isAdminBypass: false,
        staffTelegramChatId: 999n,
        replyToTelegramMessageId: 12345n,
        replyText: "trả lời",
      }),
    ).rejects.toMatchObject({ code: "THREAD_NOT_FOUND" });
    expect(repo.createMessage).not.toHaveBeenCalled();
    expect(repo.updateTicketAnsweredCas).not.toHaveBeenCalled();
  });
});

/**
 * Phase 3 lô 3b — audit trail (`docs/spec/08. SPEC-security.md` §7.3/§7.4,
 * `.ai/PLAN-audit-trail-phase3.md` §2.2(ii)/§5 #B/#F). Đường Bot Gateway:
 * action tiền tố `bot.`, ip/user-agent LUÔN `null` (không nhận `AuditContext`
 * qua tham số — `resolveStaffReply` tự dựng entry từ `input.actorUserId`).
 */
describe("EscalationsService.resolveStaffReply audit trail (SEC-AUDIT-01)", () => {
  it("-> đúng 1 row audit, action tiền tố 'bot.', ip/user-agent null, cùng tx truyền vào (FAKE_TX)", async () => {
    const audit = makeAudit();
    const repo = makeRepo({
      findTicketIdByMessageReply: jest.fn().mockResolvedValue(501n),
      findTicketById: jest.fn().mockResolvedValue(TICKET),
      updateTicketAnsweredCas: jest.fn().mockResolvedValue(1),
    });
    const service = new EscalationsService(repo, makeOutbox(), audit);

    await service.resolveStaffReply(FAKE_TX, {
      actorUserId: 77n,
      isAdminBypass: true,
      staffTelegramChatId: 999n,
      replyToTelegramMessageId: 12345n,
      replyText: "Em xem lại phần retrieval nhé",
    });

    expect(audit.write).toHaveBeenCalledTimes(1);
    expect(audit.write).toHaveBeenCalledWith(FAKE_TX, {
      actorId: 77n,
      kenh: "bot",
      action: "bot.escalation_ticket.staff_reply",
      resourceType: "escalation_ticket",
      resourceId: 501n,
      beforeState: { status: TICKET.status },
      afterState: { status: "answered" },
      ipAddress: null,
      userAgent: null,
    });
  });

  it("command fail (TICKET_ALREADY_CLOSED) -> 0 row audit", async () => {
    const audit = makeAudit();
    const repo = makeRepo({
      findTicketIdByMessageReply: jest.fn().mockResolvedValue(501n),
      findTicketById: jest.fn().mockResolvedValue({ ...TICKET, status: "closed" }),
      updateTicketAnsweredCas: jest.fn().mockResolvedValue(0),
    });
    const service = new EscalationsService(repo, makeOutbox(), audit);

    await expect(
      service.resolveStaffReply(FAKE_TX, {
        actorUserId: 77n,
        isAdminBypass: true,
        staffTelegramChatId: 999n,
        replyToTelegramMessageId: 12345n,
        replyText: "trả lời",
      }),
    ).rejects.toMatchObject({ code: "TICKET_ALREADY_CLOSED" });
    expect(audit.write).not.toHaveBeenCalled();
  });

  it("audit write throw -> ném ngược lỗi (không nuốt, ZT-8) — outbox emit KHÔNG chạy", async () => {
    const outbox = makeOutbox();
    const audit = {
      write: jest.fn().mockRejectedValue(new Error("audit_logs write failed")),
    } as unknown as AuditWriterService;
    const repo = makeRepo({
      findTicketIdByMessageReply: jest.fn().mockResolvedValue(501n),
      findTicketById: jest.fn().mockResolvedValue(TICKET),
      updateTicketAnsweredCas: jest.fn().mockResolvedValue(1),
    });
    const service = new EscalationsService(repo, outbox, audit);

    await expect(
      service.resolveStaffReply(FAKE_TX, {
        actorUserId: 77n,
        isAdminBypass: true,
        staffTelegramChatId: 999n,
        replyToTelegramMessageId: 12345n,
        replyText: "trả lời",
      }),
    ).rejects.toThrow("audit_logs write failed");
    expect(outbox.emit).not.toHaveBeenCalled();
  });
});

describe("EscalationsService.reopenTicket", () => {
  it("CAS thành công -> ghi message student + emit escalation.reopened", async () => {
    const repo = makeRepo({ updateTicketReopenedCas: jest.fn().mockResolvedValue(1) });
    const outbox = makeOutbox();
    const service = new EscalationsService(repo, outbox, makeAudit());

    const result = await service.reopenTicket(FAKE_TX, 501n, 42n, "em cần hỏi thêm ạ");

    expect(repo.updateTicketReopenedCas).toHaveBeenCalledWith(501n, 42n, { tx: FAKE_TX });
    expect(repo.createMessage).toHaveBeenCalledWith(
      expect.objectContaining({ ticketId: 501n, senderType: "student", senderUserId: 42n }),
      { tx: FAKE_TX },
    );
    expect(outbox.emit).toHaveBeenCalledWith(
      FAKE_TX,
      expect.objectContaining({ eventType: "escalation.reopened" }),
    );
    // CONTRACT-EVENT-10: validate args THẬT `reopenTicket` truyền vào `outbox.emit()`.
    expect(() =>
      escalationReopenedEmitSchema.parse((outbox.emit as jest.Mock).mock.calls[0][1]),
    ).not.toThrow();
    expect(result).toEqual({ ticket_id: 501, status: "open" });
  });

  it("CAS affected 0 (không tồn tại/không phải chủ/sai state) -> TICKET_EXPIRED_OR_CLOSED, KHÔNG ghi message", async () => {
    const repo = makeRepo({ updateTicketReopenedCas: jest.fn().mockResolvedValue(0) });
    const service = new EscalationsService(repo, makeOutbox(), makeAudit());

    await expect(
      service.reopenTicket(FAKE_TX, 501n, 999n, "text"),
    ).rejects.toMatchObject({ code: "TICKET_EXPIRED_OR_CLOSED" });
    expect(repo.createMessage).not.toHaveBeenCalled();
  });
});

describe("EscalationsService.resolveTicket", () => {
  it("CAS thành công -> emit escalation.closed", async () => {
    const repo = makeRepo({ updateTicketResolvedCas: jest.fn().mockResolvedValue(1) });
    const outbox = makeOutbox();
    const service = new EscalationsService(repo, outbox, makeAudit());

    const result = await service.resolveTicket(FAKE_TX, 501n, 42n);

    expect(repo.updateTicketResolvedCas).toHaveBeenCalledWith(501n, 42n, { tx: FAKE_TX });
    expect(outbox.emit).toHaveBeenCalledWith(
      FAKE_TX,
      expect.objectContaining({
        eventType: "escalation.closed",
        payload: expect.objectContaining({ close_reason: "student_confirmed" }),
      }),
    );
    // CONTRACT-EVENT-11: validate args THẬT `resolveTicket` truyền vào `outbox.emit()`.
    expect(() =>
      escalationClosedEmitSchema.parse((outbox.emit as jest.Mock).mock.calls[0][1]),
    ).not.toThrow();
    expect(result).toEqual({ ticket_id: 501, status: "closed" });
  });

  it("CAS affected 0 -> TICKET_ALREADY_CLOSED", async () => {
    const repo = makeRepo({ updateTicketResolvedCas: jest.fn().mockResolvedValue(0) });
    const service = new EscalationsService(repo, makeOutbox(), makeAudit());

    await expect(service.resolveTicket(FAKE_TX, 501n, 42n)).rejects.toMatchObject({
      code: "TICKET_ALREADY_CLOSED",
    });
  });
});

describe("EscalationsService.appendMessage", () => {
  it("actor là chủ ticket (student) -> dùng findTicketOwnedByStudent, senderType='student'", async () => {
    const repo = makeRepo({
      findTicketOwnedByStudent: jest.fn().mockResolvedValue(TICKET),
      createMessage: jest
        .fn()
        .mockResolvedValue({ id: 9001n, createdAt: new Date("2026-08-21T01:00:00Z") }),
    });
    const service = new EscalationsService(repo, makeOutbox(), makeAudit());

    const result = await service.appendMessage(FAKE_TX, 501n, 42n, false, "thêm câu hỏi", []);

    expect(repo.findTicketOwnedByStudent).toHaveBeenCalledWith(501n, 42n, { tx: FAKE_TX });
    expect(repo.findTicketByIdForAssignedStaff).not.toHaveBeenCalled();
    expect(repo.createMessage).toHaveBeenCalledWith(
      expect.objectContaining({ senderType: "student", senderUserId: 42n }),
      { tx: FAKE_TX },
    );
    expect(result).toEqual({ message_id: 9001, created_at: "2026-08-21T01:00:00.000Z" });
  });

  it("actor là staff được gán đúng cohort của ticket (trainer_assignments) -> dùng findTicketByIdForAssignedStaff, senderType='mentor', KHÔNG bị từ chối", async () => {
    const repo = makeRepo({
      findTicketByIdForAssignedStaff: jest.fn().mockResolvedValue(TICKET),
      createMessage: jest
        .fn()
        .mockResolvedValue({ id: 9002n, createdAt: new Date("2026-08-21T01:05:00Z") }),
    });
    const service = new EscalationsService(repo, makeOutbox(), makeAudit());

    await service.appendMessage(FAKE_TX, 501n, 999n, true, "mentor nhắn thêm", []);

    expect(repo.findTicketByIdForAssignedStaff).toHaveBeenCalledWith(501n, 999n, { tx: FAKE_TX });
    expect(repo.findTicketOwnedByStudent).not.toHaveBeenCalled();
    expect(repo.createMessage).toHaveBeenCalledWith(
      expect.objectContaining({ senderType: "mentor", senderUserId: 999n }),
      { tx: FAKE_TX },
    );
  });

  it("actor là staff KHÔNG được gán đúng cohort của ticket (trainer_assignments 0 row) -> NOT_FOUND (IDOR fix, review độc lập 2026-08-21)", async () => {
    const repo = makeRepo({ findTicketByIdForAssignedStaff: jest.fn().mockResolvedValue(null) });
    const service = new EscalationsService(repo, makeOutbox(), makeAudit());

    await expect(
      service.appendMessage(FAKE_TX, 501n, 999n, true, "mentor lạ", []),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(repo.createMessage).not.toHaveBeenCalled();
  });

  it("actor KHÔNG phải chủ ticket (student khác) -> findTicketOwnedByStudent 0 row -> NOT_FOUND", async () => {
    const repo = makeRepo({ findTicketOwnedByStudent: jest.fn().mockResolvedValue(null) });
    const service = new EscalationsService(repo, makeOutbox(), makeAudit());

    await expect(
      service.appendMessage(FAKE_TX, 501n, 999n, false, "text lạ", []),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(repo.createMessage).not.toHaveBeenCalled();
  });

  it("ticket không tồn tại (student path) -> NOT_FOUND", async () => {
    const repo = makeRepo({ findTicketOwnedByStudent: jest.fn().mockResolvedValue(null) });
    const service = new EscalationsService(repo, makeOutbox(), makeAudit());

    await expect(
      service.appendMessage(FAKE_TX, 999999n, 42n, false, "text", []),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("EscalationsService.getOpenTicketsForActor", () => {
  it("trả về mảng rỗng hợp lệ, KHÔNG throw khi không có ticket nào", async () => {
    const repo = makeRepo({ findOpenTicketsForActor: jest.fn().mockResolvedValue([]) });
    const service = new EscalationsService(repo, makeOutbox(), makeAudit());

    const result = await service.getOpenTicketsForActor(42n);

    expect(result).toEqual({ tickets: [] });
  });

  it("map đúng field snake_case", async () => {
    const repo = makeRepo({
      findOpenTicketsForActor: jest.fn().mockResolvedValue([
        {
          id: 501n,
          cohortId: 7n,
          question: "câu hỏi",
          status: "open",
          createdAt: new Date("2026-08-21T02:00:00Z"),
        },
      ]),
    });
    const service = new EscalationsService(repo, makeOutbox(), makeAudit());

    const result = await service.getOpenTicketsForActor(42n);

    expect(result).toEqual({
      tickets: [
        {
          ticket_id: 501,
          cohort_id: 7,
          question: "câu hỏi",
          status: "open",
          created_at: "2026-08-21T02:00:00.000Z",
        },
      ],
    });
  });
});

describe("EscalationsService.assignTicket", () => {
  const OPEN_TICKET: EscalationTicketRecord = {
    id: 501n,
    userId: 42n,
    cohortId: 7n,
    status: "open",
    reopenCount: 0,
    assignedTo: null,
  };

  const ASSIGNED_TICKET: EscalationTicketRecord = {
    id: 501n,
    userId: 42n,
    cohortId: 7n,
    status: "assigned",
    reopenCount: 0,
    assignedTo: 77n,
  };

  const TRAINER_ASSIGNMENT = {
    id: 11n,
    trainerId: 77n,
    cohortId: 7n,
    role: "mentor",
  };

  it("1. admin gán ticket open (assignedTo: null) cho mentor hợp lệ -> affected=1, 200, assigned_to đúng, emit đúng 1 event", async () => {
    const repo = makeRepo({
      findTicketById: jest.fn().mockResolvedValue(OPEN_TICKET),
      findTrainerAssignment: jest.fn().mockResolvedValue(TRAINER_ASSIGNMENT),
      updateTicketAssignedCas: jest.fn().mockResolvedValue(1),
    });
    const outbox = makeOutbox();
    const service = new EscalationsService(repo, outbox, makeAudit());

    const result = await service.assignTicket(
      FAKE_TX,
      {
        ticketId: 501n,
        actorUserId: 1n,
        assigneeUserId: 77n,
        isAdminBypass: true,
      },
      "cid-assign-1",
    );

    expect(repo.findTicketById).toHaveBeenCalledWith(501n, { tx: FAKE_TX });
    expect(repo.findTrainerAssignment).toHaveBeenCalledWith(77n, 7n, { tx: FAKE_TX });
    expect(repo.updateTicketAssignedCas).toHaveBeenCalledWith(501n, 77n, {
      tx: FAKE_TX,
      allowReassign: true,
    });
    expect(outbox.emit).toHaveBeenCalledWith(FAKE_TX, {
      eventType: "escalation.assigned",
      aggregateId: 501n,
      payload: {
        ticket_id: "501",
        assigned_to_user_id: "77",
        assigned_by_user_id: "1",
        cohort_id: "7",
      },
      correlationId: "cid-assign-1",
    });
    // CONTRACT-EVENT-17 (lớp 2 real-capture): validate args THẬT truyền vào outbox.emit
    expect(() =>
      escalationAssignedEmitSchema.parse((outbox.emit as jest.Mock).mock.calls[0][1]),
    ).not.toThrow();
    expect(result).toEqual({
      ticket_id: 501,
      status: "assigned",
      assigned_to: 77,
    });
  });

  it("2. admin re-assign ticket đang 'assigned' (mentor A -> mentor B) -> allowReassign=true, 200, emit 1 event mới", async () => {
    const repo = makeRepo({
      findTicketById: jest.fn().mockResolvedValue(ASSIGNED_TICKET),
      findTrainerAssignment: jest.fn().mockResolvedValue({
        id: 12n,
        trainerId: 88n,
        cohortId: 7n,
        role: "mentor",
      }),
      updateTicketAssignedCas: jest.fn().mockResolvedValue(1),
    });
    const outbox = makeOutbox();
    const service = new EscalationsService(repo, outbox, makeAudit());

    const result = await service.assignTicket(FAKE_TX, {
      ticketId: 501n,
      actorUserId: 1n,
      assigneeUserId: 88n,
      isAdminBypass: true,
    });

    expect(repo.updateTicketAssignedCas).toHaveBeenCalledWith(501n, 88n, {
      tx: FAKE_TX,
      allowReassign: true,
    });
    expect(outbox.emit).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      ticket_id: 501,
      status: "assigned",
      assigned_to: 88,
    });
  });

  it("3. mentor tự nhận ticket 'open' chưa ai giữ -> allowReassign=false, affected=1, 200, emit 1 event", async () => {
    const repo = makeRepo({
      findTicketByIdForAssignedStaff: jest.fn().mockResolvedValue(OPEN_TICKET),
      findTrainerAssignment: jest.fn().mockResolvedValue(TRAINER_ASSIGNMENT),
      updateTicketAssignedCas: jest.fn().mockResolvedValue(1),
    });
    const outbox = makeOutbox();
    const service = new EscalationsService(repo, outbox, makeAudit());

    const result = await service.assignTicket(FAKE_TX, {
      ticketId: 501n,
      actorUserId: 77n,
      assigneeUserId: 77n,
      isAdminBypass: false,
    });

    expect(repo.findTicketByIdForAssignedStaff).toHaveBeenCalledWith(501n, 77n, { tx: FAKE_TX });
    expect(repo.updateTicketAssignedCas).toHaveBeenCalledWith(501n, 77n, {
      tx: FAKE_TX,
      allowReassign: false,
    });
    expect(outbox.emit).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      ticket_id: 501,
      status: "assigned",
      assigned_to: 77,
    });
  });

  it("4. mentor gán cho người khác (assignee !== actor) -> THREAD_NOT_FOUND (chống IDOR/leak), 0 emit, không gọi CAS", async () => {
    const repo = makeRepo({
      findTicketByIdForAssignedStaff: jest.fn().mockResolvedValue(OPEN_TICKET),
    });
    const outbox = makeOutbox();
    const service = new EscalationsService(repo, outbox, makeAudit());

    await expect(
      service.assignTicket(FAKE_TX, {
        ticketId: 501n,
        actorUserId: 77n,
        assigneeUserId: 88n,
        isAdminBypass: false,
      }),
    ).rejects.toMatchObject({ code: "THREAD_NOT_FOUND" });

    expect(repo.findTrainerAssignment).not.toHaveBeenCalled();
    expect(repo.updateTicketAssignedCas).not.toHaveBeenCalled();
    expect(outbox.emit).not.toHaveBeenCalled();
  });

  it("5. actor không thuộc cohort (findTicketByIdForAssignedStaff null) -> THREAD_NOT_FOUND (chống leak), 0 emit", async () => {
    const repo = makeRepo({
      findTicketByIdForAssignedStaff: jest.fn().mockResolvedValue(null),
    });
    const outbox = makeOutbox();
    const service = new EscalationsService(repo, outbox, makeAudit());

    await expect(
      service.assignTicket(FAKE_TX, {
        ticketId: 501n,
        actorUserId: 99n,
        assigneeUserId: 99n,
        isAdminBypass: false,
      }),
    ).rejects.toMatchObject({ code: "THREAD_NOT_FOUND" });

    expect(repo.updateTicketAssignedCas).not.toHaveBeenCalled();
    expect(outbox.emit).not.toHaveBeenCalled();
  });

  it("6. assignee không có trainer_assignments ở cohort đó -> THREAD_NOT_FOUND (chống leak), 0 emit", async () => {
    const repo = makeRepo({
      findTicketById: jest.fn().mockResolvedValue(OPEN_TICKET),
      findTrainerAssignment: jest.fn().mockResolvedValue(null),
    });
    const outbox = makeOutbox();
    const service = new EscalationsService(repo, outbox, makeAudit());

    await expect(
      service.assignTicket(FAKE_TX, {
        ticketId: 501n,
        actorUserId: 1n,
        assigneeUserId: 99n,
        isAdminBypass: true,
      }),
    ).rejects.toMatchObject({ code: "THREAD_NOT_FOUND" });

    expect(repo.updateTicketAssignedCas).not.toHaveBeenCalled();
    expect(outbox.emit).not.toHaveBeenCalled();
  });

  it("7. staff thường cố cướp ticket đang 'assigned' của mentor khác -> CAS affected=0, đọc lại thấy assignedTo khác -> THREAD_NOT_FOUND, 0 emit", async () => {
    // Mentor B (88n) gọi assign lên ticket đang assigned cho Mentor A (77n)
    const repo = makeRepo({
      findTicketByIdForAssignedStaff: jest.fn().mockResolvedValue(ASSIGNED_TICKET),
      findTrainerAssignment: jest.fn().mockResolvedValue({
        id: 12n,
        trainerId: 88n,
        cohortId: 7n,
        role: "mentor",
      }),
      // CAS của staff thường có where: { status: "open", OR: [{ assignedTo: null }, { assignedTo: 88n }] } -> 0 row
      updateTicketAssignedCas: jest.fn().mockResolvedValue(0),
      findTicketById: jest.fn().mockResolvedValue(ASSIGNED_TICKET),
    });
    const outbox = makeOutbox();
    const service = new EscalationsService(repo, outbox, makeAudit());

    await expect(
      service.assignTicket(FAKE_TX, {
        ticketId: 501n,
        actorUserId: 88n,
        assigneeUserId: 88n,
        isAdminBypass: false,
      }),
    ).rejects.toMatchObject({ code: "THREAD_NOT_FOUND" });

    expect(outbox.emit).not.toHaveBeenCalled();
  });

  it("8. ticket 'closed' mà assigned_to trùng assignee vẫn bị từ chối 409 INVALID_STATE_TRANSITION (check trạng thái đứng TRƯỚC no-op)", async () => {
    const CLOSED_TICKET: EscalationTicketRecord = {
      id: 501n,
      userId: 42n,
      cohortId: 7n,
      status: "closed",
      reopenCount: 0,
      assignedTo: 77n,
    };
    const repo = makeRepo({
      findTicketByIdForAssignedStaff: jest.fn().mockResolvedValue(CLOSED_TICKET),
      findTrainerAssignment: jest.fn().mockResolvedValue(TRAINER_ASSIGNMENT),
      updateTicketAssignedCas: jest.fn().mockResolvedValue(0),
      findTicketById: jest.fn().mockResolvedValue(CLOSED_TICKET),
    });
    const outbox = makeOutbox();
    const service = new EscalationsService(repo, outbox, makeAudit());

    await expect(
      service.assignTicket(FAKE_TX, {
        ticketId: 501n,
        actorUserId: 77n,
        assigneeUserId: 77n,
        isAdminBypass: false,
      }),
    ).rejects.toMatchObject({ code: "INVALID_STATE_TRANSITION" });

    expect(outbox.emit).not.toHaveBeenCalled();
  });

  it("9. ticket 'answered' hoặc 'resolved' bị từ chối 409 INVALID_STATE_TRANSITION, KHÔNG emit", async () => {
    const ANSWERED_TICKET: EscalationTicketRecord = {
      id: 501n,
      userId: 42n,
      cohortId: 7n,
      status: "answered",
      reopenCount: 0,
      assignedTo: 77n,
    };
    const repo = makeRepo({
      findTicketById: jest.fn().mockResolvedValue(ANSWERED_TICKET),
      findTrainerAssignment: jest.fn().mockResolvedValue(TRAINER_ASSIGNMENT),
      updateTicketAssignedCas: jest.fn().mockResolvedValue(0),
    });
    const outbox = makeOutbox();
    const service = new EscalationsService(repo, outbox, makeAudit());

    await expect(
      service.assignTicket(FAKE_TX, {
        ticketId: 501n,
        actorUserId: 1n,
        assigneeUserId: 77n,
        isAdminBypass: true,
      }),
    ).rejects.toMatchObject({ code: "INVALID_STATE_TRANSITION" });

    expect(outbox.emit).not.toHaveBeenCalled();
  });

  it("10. assign lại đúng người đang giữ KHI ticket ĐANG ở status='assigned' -> 200 no-op, KHÔNG emit lần 2", async () => {
    const repo = makeRepo({
      findTicketByIdForAssignedStaff: jest.fn().mockResolvedValue(ASSIGNED_TICKET),
      findTrainerAssignment: jest.fn().mockResolvedValue(TRAINER_ASSIGNMENT),
      // CAS affected = 0 vì ticket đã là assigned với assignedTo=77n (allowReassign=false đòi status='open')
      updateTicketAssignedCas: jest.fn().mockResolvedValue(0),
      findTicketById: jest.fn().mockResolvedValue(ASSIGNED_TICKET),
    });
    const outbox = makeOutbox();
    const service = new EscalationsService(repo, outbox, makeAudit());

    const result = await service.assignTicket(FAKE_TX, {
      ticketId: 501n,
      actorUserId: 77n,
      assigneeUserId: 77n,
      isAdminBypass: false,
    });

    expect(result).toEqual({
      ticket_id: 501,
      status: "assigned",
      assigned_to: 77,
    });
    expect(outbox.emit).not.toHaveBeenCalled();
  });

  it("11. ticket sau reopen (status='open', assigned_to=A): chính người đang giữ nhận lại -> affected=1, 200, CÓ emit (chuyển trạng thái thật)", async () => {
    const REOPENED_TICKET: EscalationTicketRecord = {
      id: 501n,
      userId: 42n,
      cohortId: 7n,
      status: "open",
      reopenCount: 1,
      assignedTo: 77n,
    };
    const repo = makeRepo({
      findTicketByIdForAssignedStaff: jest.fn().mockResolvedValue(REOPENED_TICKET),
      findTrainerAssignment: jest.fn().mockResolvedValue(TRAINER_ASSIGNMENT),
      // CAS khớp: status='open' AND assignedTo=77n -> affected=1
      updateTicketAssignedCas: jest.fn().mockResolvedValue(1),
    });
    const outbox = makeOutbox();
    const service = new EscalationsService(repo, outbox, makeAudit());

    const result = await service.assignTicket(FAKE_TX, {
      ticketId: 501n,
      actorUserId: 77n,
      assigneeUserId: 77n,
      isAdminBypass: false,
    });

    expect(repo.updateTicketAssignedCas).toHaveBeenCalledWith(501n, 77n, {
      tx: FAKE_TX,
      allowReassign: false,
    });
    expect(outbox.emit).toHaveBeenCalledTimes(1);
    expect(outbox.emit).toHaveBeenCalledWith(
      FAKE_TX,
      expect.objectContaining({
        eventType: "escalation.assigned",
        aggregateId: 501n,
      }),
    );
    expect(result).toEqual({
      ticket_id: 501,
      status: "assigned",
      assigned_to: 77,
    });
  });

  it("12. ticket sau reopen (status='open', assigned_to=A): mentor B cố nhận -> CAS affected=0, đọc lại thấy assignedTo=A -> THREAD_NOT_FOUND, 0 emit", async () => {
    const REOPENED_TICKET: EscalationTicketRecord = {
      id: 501n,
      userId: 42n,
      cohortId: 7n,
      status: "open",
      reopenCount: 1,
      assignedTo: 77n,
    };
    const repo = makeRepo({
      findTicketByIdForAssignedStaff: jest.fn().mockResolvedValue(REOPENED_TICKET),
      findTrainerAssignment: jest.fn().mockResolvedValue({
        id: 12n,
        trainerId: 88n,
        cohortId: 7n,
        role: "mentor",
      }),
      updateTicketAssignedCas: jest.fn().mockResolvedValue(0),
      findTicketById: jest.fn().mockResolvedValue(REOPENED_TICKET),
    });
    const outbox = makeOutbox();
    const service = new EscalationsService(repo, outbox, makeAudit());

    await expect(
      service.assignTicket(FAKE_TX, {
        ticketId: 501n,
        actorUserId: 88n,
        assigneeUserId: 88n,
        isAdminBypass: false,
      }),
    ).rejects.toMatchObject({ code: "THREAD_NOT_FOUND" });

    expect(outbox.emit).not.toHaveBeenCalled();
  });

  it("13. CAS affected=0 và đọc lại row không thấy -> THREAD_NOT_FOUND", async () => {
    const repo = makeRepo({
      findTicketById: jest
        .fn()
        .mockResolvedValueOnce(OPEN_TICKET)
        .mockResolvedValueOnce(null),
      findTrainerAssignment: jest.fn().mockResolvedValue(TRAINER_ASSIGNMENT),
      updateTicketAssignedCas: jest.fn().mockResolvedValue(0),
    });
    const outbox = makeOutbox();
    const service = new EscalationsService(repo, outbox, makeAudit());

    await expect(
      service.assignTicket(FAKE_TX, {
        ticketId: 501n,
        actorUserId: 1n,
        assigneeUserId: 77n,
        isAdminBypass: true,
      }),
    ).rejects.toMatchObject({ code: "THREAD_NOT_FOUND" });
  });

  it("14. Lớp 2 real-capture: correlationId optional trong emit payload", async () => {
    const repo = makeRepo({
      findTicketById: jest.fn().mockResolvedValue(OPEN_TICKET),
      findTrainerAssignment: jest.fn().mockResolvedValue(TRAINER_ASSIGNMENT),
      updateTicketAssignedCas: jest.fn().mockResolvedValue(1),
    });
    const outbox = makeOutbox();
    const service = new EscalationsService(repo, outbox, makeAudit());

    // Không truyền correlationId (undefined)
    await service.assignTicket(FAKE_TX, {
      ticketId: 501n,
      actorUserId: 1n,
      assigneeUserId: 77n,
      isAdminBypass: true,
    });

    const emittedPayload = (outbox.emit as jest.Mock).mock.calls[0][1];
    expect(emittedPayload.correlationId).toBeUndefined();
    expect(() => escalationAssignedEmitSchema.parse(emittedPayload)).not.toThrow();
  });
});
