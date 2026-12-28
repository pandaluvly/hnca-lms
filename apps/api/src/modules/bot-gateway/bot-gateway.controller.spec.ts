import type { Request } from "express";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { IdempotencyLockContext } from "../../common/types/request-context.types";
import type { BotGatewayIngressService } from "./bot-gateway-ingress.service";
import { BotGatewayController } from "./bot-gateway.controller";

function makeIngress(
  overrides: Partial<Record<keyof BotGatewayIngressService, jest.Mock>> = {},
): BotGatewayIngressService {
  return {
    linkTelegramAccount: jest.fn().mockResolvedValue({
      success: true,
      user_id: 105,
      ho_ten: "Nguyễn Hưng",
      email: "hung@example.com",
      allowed_contexts: [],
    }),
    requestPresignedUpload: jest.fn().mockResolvedValue({
      upload_id: "u-1",
      upload_url: "https://r2.example.com/presigned-put",
      expires_at: "2026-08-21T10:15:00.000Z",
      max_size_bytes: 26214400,
    }),
    submitAssignmentViaBot: jest.fn().mockResolvedValue({
      submission_id: 501,
      attempt_no: 1,
      status: "submitted",
      is_late: false,
      submitted_at: "2026-08-21T09:00:00.000Z",
    }),
    getOpenAssignments: jest.fn().mockResolvedValue({ assignments: [] }),
    createEscalation: jest.fn().mockResolvedValue({
      ticket_id: 501,
      status: "open",
      created_at: "2026-08-21T09:00:00.000Z",
      staff_context: null,
    }),
    resolveStaffReplyEscalation: jest.fn().mockResolvedValue({
      ticket_id: 501,
      student_user_id: 42,
      student_telegram_user_id: 123456789,
      ticket_status: "answered",
      answer_text: "trả lời",
    }),
    reopenEscalation: jest.fn().mockResolvedValue({ ticket_id: 501, status: "open" }),
    resolveEscalation: jest.fn().mockResolvedValue({ ticket_id: 501, status: "closed" }),
    appendEscalationMessage: jest.fn().mockResolvedValue({
      message_id: 900,
      created_at: "2026-08-21T09:00:00.000Z",
    }),
    getOpenEscalations: jest.fn().mockResolvedValue({ escalations: [] }),
    getUpcomingSessions: jest.fn().mockResolvedValue({ sessions: [] }),
    getStudentProgress: jest.fn().mockResolvedValue({ progress: {} }),
    updatePreferences: jest.fn().mockResolvedValue({ success: true, preferences: {} }),
    getLessonResources: jest.fn().mockResolvedValue({ session_order: 1, lesson_title: "x", resources: [] }),
    getContextCacheDigest: jest.fn().mockResolvedValue({}),
    getStaffCohortSummary: jest.fn().mockResolvedValue({}),
    queryRagKnowledge: jest.fn().mockResolvedValue({ results: [] }),
    ...overrides,
  } as unknown as BotGatewayIngressService;
}

const FAKE_LOCK: IdempotencyLockContext = {
  serviceName: "bot",
  route: "/v1/bot/telegram/link",
  idempotencyKey: "idem-key-1",
  requestHash: "hash-1",
  lockToken: "lock-tok-1",
  lockGeneration: 1n,
};

function makeReq(overrides: Partial<Request> = {}): Request {
  return {
    botActorHeaders: {
      telegramUserId: "987654321",
      telegramChatId: "-1001234567890",
      messageThreadId: "0",
      telegramUpdateId: "10543298",
    },
    idempotencyLock: FAKE_LOCK,
    // §6.5 Correlation ID & Distributed Tracing Contract (SPEC-cross-core-bot,
    // highest SSoT) — mọi test mặc định có correlationId thật (không phải
    // `undefined`) để assertion `toHaveBeenCalledWith(..., req.correlationId)`
    // thực sự chứng minh propagation, không phải trùng hợp "undefined khớp
    // undefined" (review độc lập 2026-08-21, lần 5).
    correlationId: "cid-test",
    ...overrides,
  } as unknown as Request;
}

describe("BotGatewayController.linkTelegramAccount", () => {
  it("telegram_user_id LẤY TỪ HEADER, KHÔNG phải body — body giả mạo id khác vẫn bị bỏ qua (bug thật phát hiện qua review_diff, job 0328334b83ad)", async () => {
    const ingress = makeIngress();
    const controller = new BotGatewayController(ingress);
    const req = makeReq(); // header telegramUserId = "987654321"

    await controller.linkTelegramAccount(
      {
        link_token: "a".repeat(20),
        // body cố tình mang id KHÁC header — mô phỏng Bot bug hoặc actor giả mạo.
        telegram_user: { id: 111111111, username: "hung_ai" },
      },
      req,
    );

    expect(ingress.linkTelegramAccount).toHaveBeenCalledWith(
      {
        linkToken: "a".repeat(20),
        telegramUserId: 987654321n, // header, KHÔNG phải 111111111n từ body
        telegramUsername: "hung_ai",
      },
      FAKE_LOCK,
    );
  });

  it("thiếu req.botActorHeaders (TelegramActorHeadersGuard không chạy) -> INTERNAL_SERVER_ERROR, không gọi ingress service", async () => {
    const ingress = makeIngress();
    const controller = new BotGatewayController(ingress);
    const req = makeReq({ botActorHeaders: undefined });

    await expect(
      controller.linkTelegramAccount(
        { link_token: "a".repeat(20), telegram_user: { id: 1 } },
        req,
      ),
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" } as Partial<HncaException>);
    expect(ingress.linkTelegramAccount).not.toHaveBeenCalled();
  });

  it("thiếu req.idempotencyLock (IdempotencyPreReservationInterceptor không chạy) -> INTERNAL_SERVER_ERROR, không gọi ingress service", async () => {
    const ingress = makeIngress();
    const controller = new BotGatewayController(ingress);
    const req = makeReq({ idempotencyLock: undefined });

    await expect(
      controller.linkTelegramAccount(
        { link_token: "a".repeat(20), telegram_user: { id: 1 } },
        req,
      ),
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" } as Partial<HncaException>);
    expect(ingress.linkTelegramAccount).not.toHaveBeenCalled();
  });

  it("telegram_user.username thiếu -> telegramUsername = null (không phải undefined)", async () => {
    const ingress = makeIngress();
    const controller = new BotGatewayController(ingress);
    const req = makeReq();

    await controller.linkTelegramAccount(
      { link_token: "a".repeat(20), telegram_user: { id: 987654321 } },
      req,
    );

    expect(ingress.linkTelegramAccount).toHaveBeenCalledWith(
      expect.objectContaining({ telegramUsername: null }),
      FAKE_LOCK,
    );
  });

  it("trả nguyên vẹn kết quả từ ingress service", async () => {
    const expected = {
      success: true as const,
      user_id: 105,
      ho_ten: "Nguyễn Hưng",
      email: "hung@example.com",
      allowed_contexts: [],
    };
    const ingress = makeIngress({
      linkTelegramAccount: jest.fn().mockResolvedValue(expected),
    });
    const controller = new BotGatewayController(ingress);

    const result = await controller.linkTelegramAccount(
      { link_token: "a".repeat(20), telegram_user: { id: 987654321 } },
      makeReq(),
    );

    expect(result).toBe(expected);
  });
});

/** Class C routes (§8.2) — `req.actor` LUÔN resolve xong tới đây (BotIngressClassGuard). */
function makeReqWithActor(overrides: Partial<Request> = {}): Request {
  return makeReq({
    actor: { userId: "42", telegramUserId: "987654321", roles: ["student"] },
    ...overrides,
  });
}

describe("BotGatewayController.requestPresignedUpload", () => {
  const BODY = {
    assignment_id: 201,
    cohort_id: 7,
    file_name: "btvn_buoi2.pdf",
    file_size_bytes: 1_048_576,
    mime_type: "application/pdf",
  };

  it("actorUserId LẤY TỪ req.actor (KHÔNG phải body) -> map đúng input cho ingress service", async () => {
    const ingress = makeIngress();
    const controller = new BotGatewayController(ingress);
    const req = makeReqWithActor();

    await controller.requestPresignedUpload(BODY, req);

    expect(ingress.requestPresignedUpload).toHaveBeenCalledWith(
      {
        actorUserId: 42n,
        assignmentId: 201n,
        cohortId: 7n,
        fileName: "btvn_buoi2.pdf",
        fileSizeBytes: 1_048_576,
        mimeType: "application/pdf",
      },
      FAKE_LOCK,
    );
  });

  it("thiếu req.actor (BotIngressClassGuard không resolve) -> INTERNAL_SERVER_ERROR, không gọi ingress service", async () => {
    const ingress = makeIngress();
    const controller = new BotGatewayController(ingress);
    const req = makeReqWithActor({ actor: undefined });

    await expect(
      controller.requestPresignedUpload(BODY, req),
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" } as Partial<HncaException>);
    expect(ingress.requestPresignedUpload).not.toHaveBeenCalled();
  });

  it("thiếu req.idempotencyLock -> INTERNAL_SERVER_ERROR, không gọi ingress service", async () => {
    const ingress = makeIngress();
    const controller = new BotGatewayController(ingress);
    const req = makeReqWithActor({ idempotencyLock: undefined });

    await expect(
      controller.requestPresignedUpload(BODY, req),
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" } as Partial<HncaException>);
    expect(ingress.requestPresignedUpload).not.toHaveBeenCalled();
  });
});

describe("BotGatewayController.submitAssignmentViaBot", () => {
  const BODY = {
    assignment_id: 201,
    cohort_id: 7,
    upload_ids: ["11111111-1111-1111-1111-111111111111"],
    submission_text: undefined,
    external_url: undefined,
  };

  it("actorUserId LẤY TỪ req.actor, submission_text/external_url thiếu -> null (không phải undefined)", async () => {
    const ingress = makeIngress();
    const controller = new BotGatewayController(ingress);
    const req = makeReqWithActor();

    await controller.submitAssignmentViaBot(BODY, req);

    expect(ingress.submitAssignmentViaBot).toHaveBeenCalledWith(
      {
        actorUserId: 42n,
        assignmentId: 201n,
        cohortId: 7n,
        uploadIds: ["11111111-1111-1111-1111-111111111111"],
        submissionText: null,
        externalUrl: null,
      },
      FAKE_LOCK,
      "cid-test",
    );
  });

  it("thiếu req.actor -> INTERNAL_SERVER_ERROR, không gọi ingress service", async () => {
    const ingress = makeIngress();
    const controller = new BotGatewayController(ingress);
    const req = makeReqWithActor({ actor: undefined });

    await expect(
      controller.submitAssignmentViaBot(BODY, req),
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" } as Partial<HncaException>);
    expect(ingress.submitAssignmentViaBot).not.toHaveBeenCalled();
  });
});

describe("BotGatewayController.getOpenAssignments", () => {
  it("actorUserId LẤY TỪ req.actor, cohort_id có mặt -> convert sang BigInt", async () => {
    const ingress = makeIngress();
    const controller = new BotGatewayController(ingress);
    const req = makeReqWithActor();

    await controller.getOpenAssignments({ cohort_id: 7 }, req);

    expect(ingress.getOpenAssignments).toHaveBeenCalledWith({
      actorUserId: 42n,
      cohortId: 7n,
    });
  });

  it("cohort_id không có mặt trong query -> cohortId=null", async () => {
    const ingress = makeIngress();
    const controller = new BotGatewayController(ingress);
    const req = makeReqWithActor();

    await controller.getOpenAssignments({}, req);

    expect(ingress.getOpenAssignments).toHaveBeenCalledWith({
      actorUserId: 42n,
      cohortId: null,
    });
  });

  it("thiếu req.actor -> INTERNAL_SERVER_ERROR, không gọi ingress service", async () => {
    const ingress = makeIngress();
    const controller = new BotGatewayController(ingress);
    const req = makeReqWithActor({ actor: undefined });

    await expect(
      controller.getOpenAssignments({}, req),
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" } as Partial<HncaException>);
    expect(ingress.getOpenAssignments).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// B15 — API-BOT-12..17 (Escalations)
// ---------------------------------------------------------------------------

describe("BotGatewayController.createEscalation", () => {
  it("actorUserId LẤY TỪ req.actor, map đúng field body -> ingress input", async () => {
    const ingress = makeIngress({
      createEscalation: jest.fn().mockResolvedValue({
        ticket_id: 501,
        status: "open",
        created_at: "2026-08-21T00:00:00.000Z",
        staff_context: { telegram_chat_id: 999, message_thread_id: 0 },
      }),
    });
    const controller = new BotGatewayController(ingress);
    const req = makeReqWithActor();

    await controller.createEscalation(
      { cohort_id: 7, question: "em không hiểu bài", reason: "cau_kho", context_summary: "đã hỏi bot trước" },
      req,
    );

    expect(ingress.createEscalation).toHaveBeenCalledWith(
      {
        actorUserId: 42n,
        cohortId: 7n,
        question: "em không hiểu bài",
        reason: "cau_kho",
        contextSummary: "đã hỏi bot trước",
      },
      FAKE_LOCK,
      "cid-test",
    );
  });

  it("context_summary không có mặt -> null (KHÔNG undefined)", async () => {
    const ingress = makeIngress({ createEscalation: jest.fn().mockResolvedValue({}) });
    const controller = new BotGatewayController(ingress);
    const req = makeReqWithActor();

    await controller.createEscalation(
      { cohort_id: 7, question: "câu hỏi", reason: "cau_kho" },
      req,
    );

    expect(ingress.createEscalation).toHaveBeenCalledWith(
      expect.objectContaining({ contextSummary: null }),
      FAKE_LOCK,
      "cid-test",
    );
  });

  it("thiếu req.actor -> INTERNAL_SERVER_ERROR, không gọi ingress service", async () => {
    const ingress = makeIngress();
    const controller = new BotGatewayController(ingress);
    const req = makeReqWithActor({ actor: undefined });

    await expect(
      controller.createEscalation({ cohort_id: 7, question: "q", reason: "cau_kho" }, req),
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" } as Partial<HncaException>);
    expect(ingress.createEscalation).not.toHaveBeenCalled();
  });
});

describe("BotGatewayController.staffReplyEscalation", () => {
  it("actorUserId LẤY TỪ req.actor (mentor), KHÔNG phải body.staff_telegram_user_id", async () => {
    const ingress = makeIngress({
      resolveStaffReplyEscalation: jest.fn().mockResolvedValue({
        ticket_id: 501,
        student_user_id: 42,
        student_telegram_user_id: 123,
        ticket_status: "answered",
        answer_text: "trả lời",
      }),
    });
    const controller = new BotGatewayController(ingress);
    const req = makeReq({
      actor: { userId: "77", telegramUserId: "555555555", roles: ["mentor"] },
    });

    await controller.staffReplyEscalation(
      {
        staff_telegram_chat_id: 999,
        staff_message_thread_id: 0,
        reply_to_telegram_message_id: 12345,
        reply_text: "trả lời của mentor",
        // body cố tình mang id KHÁC actor thật — mô phỏng client giả mạo.
        staff_telegram_user_id: 111111111,
      },
      req,
    );

    expect(ingress.resolveStaffReplyEscalation).toHaveBeenCalledWith(
      expect.objectContaining({ actorUserId: 77n, isAdminBypass: false }),
      FAKE_LOCK,
      "cid-test",
    );
  });

  it("actor có role academic_admin -> isAdminBypass=true (§12.3 admin bỏ qua trainer_assignments)", async () => {
    const ingress = makeIngress({
      resolveStaffReplyEscalation: jest.fn().mockResolvedValue({
        ticket_id: 501,
        student_user_id: 42,
        student_telegram_user_id: 123,
        ticket_status: "answered",
        answer_text: "trả lời",
      }),
    });
    const controller = new BotGatewayController(ingress);
    const req = makeReq({
      actor: { userId: "88", telegramUserId: "666666666", roles: ["academic_admin"] },
    });

    await controller.staffReplyEscalation(
      {
        staff_telegram_chat_id: 999,
        staff_message_thread_id: 0,
        reply_to_telegram_message_id: 12345,
        reply_text: "trả lời của admin",
        staff_telegram_user_id: 88,
      },
      req,
    );

    expect(ingress.resolveStaffReplyEscalation).toHaveBeenCalledWith(
      expect.objectContaining({ actorUserId: 88n, isAdminBypass: true }),
      FAKE_LOCK,
      "cid-test",
    );
  });
});

describe("BotGatewayController.reopenEscalation", () => {
  it("map đúng path param :id + body follow_up_text", async () => {
    const ingress = makeIngress({
      reopenEscalation: jest.fn().mockResolvedValue({ ticket_id: 501, status: "open" }),
    });
    const controller = new BotGatewayController(ingress);
    const req = makeReqWithActor();

    await controller.reopenEscalation({ id: "501" }, { follow_up_text: "em cần hỏi thêm" }, req);

    expect(ingress.reopenEscalation).toHaveBeenCalledWith(
      { actorUserId: 42n, ticketId: 501n, followUpText: "em cần hỏi thêm" },
      FAKE_LOCK,
      "cid-test",
    );
  });
});

describe("BotGatewayController.resolveEscalation", () => {
  it("map đúng path param :id", async () => {
    const ingress = makeIngress({
      resolveEscalation: jest.fn().mockResolvedValue({ ticket_id: 501, status: "closed" }),
    });
    const controller = new BotGatewayController(ingress);
    const req = makeReqWithActor();

    await controller.resolveEscalation({ id: "501" }, req);

    expect(ingress.resolveEscalation).toHaveBeenCalledWith(
      { actorUserId: 42n, ticketId: 501n },
      FAKE_LOCK,
      "cid-test",
    );
  });
});

describe("BotGatewayController.appendEscalationMessage", () => {
  it("actor chỉ có role student -> isStaffActor=false", async () => {
    const ingress = makeIngress({
      appendEscalationMessage: jest.fn().mockResolvedValue({ message_id: 1, created_at: "x" }),
    });
    const controller = new BotGatewayController(ingress);
    const req = makeReqWithActor(); // roles: ["student"]

    await controller.appendEscalationMessage(
      { id: "501" },
      { message_text: "thêm câu hỏi", attachment_keys: [] },
      req,
    );

    expect(ingress.appendEscalationMessage).toHaveBeenCalledWith(
      {
        actorUserId: 42n,
        isStaffActor: false,
        ticketId: 501n,
        messageText: "thêm câu hỏi",
        attachmentKeys: [],
      },
      FAKE_LOCK,
      "cid-test",
    );
  });

  it("actor có role trainer/mentor -> isStaffActor=true", async () => {
    const ingress = makeIngress({
      appendEscalationMessage: jest.fn().mockResolvedValue({ message_id: 2, created_at: "x" }),
    });
    const controller = new BotGatewayController(ingress);
    const req = makeReq({
      actor: { userId: "77", telegramUserId: "555555555", roles: ["mentor"] },
    });

    await controller.appendEscalationMessage(
      { id: "501" },
      { message_text: "mentor nhắn thêm", attachment_keys: ["key1"] },
      req,
    );

    expect(ingress.appendEscalationMessage).toHaveBeenCalledWith(
      expect.objectContaining({ actorUserId: 77n, isStaffActor: true }),
      FAKE_LOCK,
      "cid-test",
    );
  });
});

describe("BotGatewayController.getOpenEscalations", () => {
  it("actorUserId LẤY TỪ req.actor", async () => {
    const ingress = makeIngress({
      getOpenEscalations: jest.fn().mockResolvedValue({ tickets: [] }),
    });
    const controller = new BotGatewayController(ingress);
    const req = makeReqWithActor();

    await controller.getOpenEscalations(req);

    expect(ingress.getOpenEscalations).toHaveBeenCalledWith({ actorUserId: 42n });
  });

  it("thiếu req.actor -> INTERNAL_SERVER_ERROR, không gọi ingress service", async () => {
    const ingress = makeIngress();
    const controller = new BotGatewayController(ingress);
    const req = makeReqWithActor({ actor: undefined });

    await expect(controller.getOpenEscalations(req)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    } as Partial<HncaException>);
    expect(ingress.getOpenEscalations).not.toHaveBeenCalled();
  });
});

describe("BotGatewayController B16 routes", () => {
  it("API-BOT-18 maps optional cohort and defaulted limit", async () => {
    const ingress = makeIngress();
    const controller = new BotGatewayController(ingress);
    await controller.getUpcomingSessions({ cohort_id: 7, limit: 2 }, makeReqWithActor());
    expect(ingress.getUpcomingSessions).toHaveBeenCalledWith({
      actorUserId: 42n,
      cohortId: 7n,
      limit: 2,
    });
  });

  it("API-BOT-19 derives actor server-side", async () => {
    const ingress = makeIngress();
    const controller = new BotGatewayController(ingress);
    await controller.getStudentProgress({}, makeReqWithActor());
    expect(ingress.getStudentProgress).toHaveBeenCalledWith({
      actorUserId: 42n,
      cohortId: null,
    });
  });

  it("API-BOT-20 threads sparse body, idempotency lock, correlationId", async () => {
    const ingress = makeIngress();
    const controller = new BotGatewayController(ingress);
    const req = makeReqWithActor();
    await controller.updatePreferences({ notify_reminders: false }, req);
    expect(ingress.updatePreferences).toHaveBeenCalledWith(
      expect.objectContaining({ actorUserId: 42n, notifyReminders: false }),
      FAKE_LOCK,
      "cid-test",
    );
  });

  it("API-BOT-21 maps session_order and optional cohort", async () => {
    const ingress = makeIngress();
    const controller = new BotGatewayController(ingress);
    await controller.getLessonResources({ session_order: 3 }, makeReqWithActor());
    expect(ingress.getLessonResources).toHaveBeenCalledWith({
      actorUserId: 42n,
      cohortId: null,
      sessionOrder: 3,
    });
  });

  it("API-BOT-22 passes path cohort only; no ownership flag is invented", async () => {
    const ingress = makeIngress();
    const controller = new BotGatewayController(ingress);
    await controller.getContextCacheDigest({ cohort_id: 7 }, makeReqWithActor());
    expect(ingress.getContextCacheDigest).toHaveBeenCalledWith({ cohortId: 7n });
  });

  it("API-BOT-23 reuses frozen three-role admin bypass list", async () => {
    const ingress = makeIngress();
    const controller = new BotGatewayController(ingress);
    const req = makeReqWithActor({
      actor: { userId: "9", telegramUserId: "99", roles: ["academic_admin"] },
    });
    await controller.getStaffCohortSummary({ cohort_id: 7 }, req);
    expect(ingress.getStaffCohortSummary).toHaveBeenCalledWith({
      actorUserId: 9n,
      cohortId: 7n,
      isAdminBypass: true,
    });
  });
});

describe("BotGatewayController.queryRagKnowledge (API-BOT-24)", () => {
  it("actorUserId LẤY TỪ req.actor, map đúng cohort_id/query_text -> ingress input", async () => {
    const ingress = makeIngress({
      queryRagKnowledge: jest.fn().mockResolvedValue({
        results: [
          {
            lesson_id: 3,
            lesson_title: "Buổi 3",
            section_title: "Phút 05:00 – 06:30",
            content_chunk: "Nội dung...",
            citation: "[Bài 3: Buổi 3 - Phút 05:00]",
            similarity_score: 0.8,
          },
        ],
      }),
    });
    const controller = new BotGatewayController(ingress);
    const req = makeReqWithActor();

    const result = await controller.queryRagKnowledge(
      { cohort_id: 7, query_text: "prompt engineering là gì" },
      req,
    );

    expect(ingress.queryRagKnowledge).toHaveBeenCalledWith({
      actorUserId: 42n,
      cohortId: 7n,
      queryText: "prompt engineering là gì",
    });
    expect(result.results).toHaveLength(1);
  });

  it("thiếu req.actor (BotIngressClassGuard không resolve) -> INTERNAL_SERVER_ERROR, không gọi ingress service", async () => {
    const ingress = makeIngress();
    const controller = new BotGatewayController(ingress);
    const req = makeReqWithActor({ actor: undefined });

    await expect(
      controller.queryRagKnowledge({ cohort_id: 7, query_text: "câu hỏi" }, req),
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" } as Partial<HncaException>);
    expect(ingress.queryRagKnowledge).not.toHaveBeenCalled();
  });
});
