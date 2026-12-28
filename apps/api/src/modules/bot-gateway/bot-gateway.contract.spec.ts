import type { Request } from "express";
import { RequestMethod } from "@nestjs/common";
import { PATH_METADATA, METHOD_METADATA } from "@nestjs/common/constants";
import type { IdempotencyLockContext } from "../../common/types/request-context.types";
import type { BotGatewayIngressService } from "./bot-gateway-ingress.service";
import { BotGatewayController } from "./bot-gateway.controller";
import { ROLES_KEY } from "../../common/decorators/roles.decorator";
import {
  apiBot01ResponseSchema,
  apiBot02ResponseSchema,
  apiBot03ResponseSchema,
  apiBot04ResponseSchema,
  apiBot05ResponseSchema,
  apiBot06ResponseSchema,
  apiBot07ResponseSchema,
  apiBot08ResponseSchema,
  apiBot09ResponseSchema,
  apiBot10ResponseSchema,
  apiBot11ResponseSchema,
  apiBot12ResponseSchema,
  apiBot13ResponseSchema,
  apiBot14ResponseSchema,
  apiBot15ResponseSchema,
  apiBot16ResponseSchema,
  apiBot17ResponseSchema,
  apiBot18ResponseSchema,
  apiBot19ResponseSchema,
  apiBot20ResponseSchema,
  apiBot21ResponseSchema,
  apiBot22ResponseSchema,
  apiBot23ResponseSchema,
  apiBot24ResponseSchema,
  apiBot25ResponseSchema,
} from "./dto/bot-gateway-response.schemas";

/**
 * Contract Test Suite — `TEST-CONTRACT-01` (`10. SPEC-testing.md §6`,
 * `CONTRACT-BOT-01..25`). Đối chiếu **shape** của literal mẫu (soạn tay theo
 * đúng §13.2) cho mỗi route Bot Gateway — gọi qua Controller, cùng cơ chế
 * unit test đã dùng ở `bot-gateway.controller.spec.ts` (mock
 * `BotGatewayIngressService`, KHÔNG spin `TestingModule`/`supertest`/
 * Postgres thật, xem §6 "phạm vi tối thiểu v1") — với Zod schema đã đóng
 * băng ở `dto/bot-gateway-response.schemas.ts` (SSoT `04. SPEC-api-v2.5.md
 * §13.2` — xem docstring file đó cho 3 chỗ lệch thật đã phát hiện + sửa
 * giữa §13.2 và `bot-gateway.types.ts`).
 *
 * KHÔNG assert business logic (actor mapping, idempotency, RBAC — đã có ở
 * `bot-gateway.controller.spec.ts`) — MỖI test ở đây chỉ trả lời một câu:
 * "literal mẫu do người viết test soạn có ĐÚNG SHAPE đã freeze không".
 *
 * GIỚI HẠN KIẾN TRÚC ĐÃ BIẾT (review độc lập vòng 4, ghi rõ để không hiểu
 * nhầm phạm vi — xem `10. SPEC-testing.md §6` "Giới hạn kiến trúc đã biết"):
 * mock ở đây trả về LITERAL do người viết test TỰ SOẠN, KHÔNG gọi
 * `BotGatewayIngressService` thật. `CONTRACT-DRIFT-01/02/03` (cuối file) chỉ
 * chứng minh: nếu literal trong CHÍNH FILE TEST NÀY bị đổi sang shape sai,
 * `.parse()` sẽ throw — tức suite KHÔNG tautological (không phải luôn xanh
 * vô điều kiện). Điều đó KHÔNG có nghĩa suite tự động phát hiện khi
 * implementation thật của `BotGatewayIngressService` đổi shape trong tương
 * lai mà người sửa quên đồng thời cập nhật literal ở đây — vì test không
 * bao giờ gọi implementation thật. Muốn bắt được loại drift đó cần
 * Integration test thật (`TestingModule`/`supertest`, §5) — chưa làm ở v1.
 */

export interface ReflectedRoute {
  methodName: string;
  path: string;
  httpMethod: RequestMethod;
}

export function getReflectedBotGatewayRoutes(): ReflectedRoute[] {
  const proto = BotGatewayController.prototype;
  const propertyNames = Object.getOwnPropertyNames(proto);
  const routes: ReflectedRoute[] = [];

  for (const name of propertyNames) {
    if (name === "constructor") continue;
    const fn = (proto as unknown as Record<string, unknown>)[name];
    if (typeof fn !== "function") continue;

    const path = Reflect.getMetadata(PATH_METADATA, fn);
    const httpMethod = Reflect.getMetadata(METHOD_METADATA, fn);

    if (path !== undefined && httpMethod !== undefined) {
      routes.push({
        methodName: name,
        path: String(path),
        httpMethod: Number(httpMethod),
      });
    }
  }

  return routes;
}

/**
 * Registry chính thức 25 route Bot Gateway (`04. SPEC-api-v2.5.md §13.2`, API-BOT-01..25).
 * Dùng để đối chiếu tự động 2 chiều với metadata reflection từ BotGatewayController.
 */
export const BOT_GATEWAY_CONTRACT_REGISTRY: Record<
  string,
  { methodName: string; path: string; httpMethod: RequestMethod }
> = {
  "API-BOT-01": { methodName: "linkTelegramAccount", path: "telegram/link", httpMethod: RequestMethod.POST },
  "API-BOT-02": { methodName: "claimUpdateLease", path: "updates/claim", httpMethod: RequestMethod.POST },
  "API-BOT-03": { methodName: "renewUpdateLease", path: "updates/renew-lease", httpMethod: RequestMethod.POST },
  "API-BOT-04": { methodName: "completeUpdate", path: "updates/complete", httpMethod: RequestMethod.POST },
  "API-BOT-05": { methodName: "failUpdate", path: "updates/fail", httpMethod: RequestMethod.POST },
  "API-BOT-06": { methodName: "authorizeJoinRequest", path: "join-requests/authorize", httpMethod: RequestMethod.POST },
  "API-BOT-07": { methodName: "completeJoinRequest", path: "join-requests/complete", httpMethod: RequestMethod.POST },
  "API-BOT-08": { methodName: "syncMembership", path: "memberships/sync", httpMethod: RequestMethod.POST },
  "API-BOT-09": { methodName: "requestPresignedUpload", path: "assignments/presigned-upload", httpMethod: RequestMethod.POST },
  "API-BOT-10": { methodName: "submitAssignmentViaBot", path: "assignments/submit", httpMethod: RequestMethod.POST },
  "API-BOT-11": { methodName: "getOpenAssignments", path: "assignments/open", httpMethod: RequestMethod.GET },
  "API-BOT-12": { methodName: "createEscalation", path: "escalations", httpMethod: RequestMethod.POST },
  "API-BOT-13": { methodName: "staffReplyEscalation", path: "escalations/staff-reply", httpMethod: RequestMethod.POST },
  "API-BOT-14": { methodName: "reopenEscalation", path: "escalations/:id/reopen", httpMethod: RequestMethod.POST },
  "API-BOT-15": { methodName: "resolveEscalation", path: "escalations/:id/resolve", httpMethod: RequestMethod.POST },
  "API-BOT-16": { methodName: "appendEscalationMessage", path: "escalations/:id/messages", httpMethod: RequestMethod.POST },
  "API-BOT-17": { methodName: "getOpenEscalations", path: "escalations/open", httpMethod: RequestMethod.GET },
  "API-BOT-18": { methodName: "getUpcomingSessions", path: "students/upcoming-sessions", httpMethod: RequestMethod.GET },
  "API-BOT-19": { methodName: "getStudentProgress", path: "students/progress", httpMethod: RequestMethod.GET },
  "API-BOT-20": { methodName: "updatePreferences", path: "students/preferences", httpMethod: RequestMethod.PATCH },
  "API-BOT-21": { methodName: "getLessonResources", path: "curriculum/resources", httpMethod: RequestMethod.GET },
  "API-BOT-22": { methodName: "getContextCacheDigest", path: "curriculum/:cohort_id/context-cache", httpMethod: RequestMethod.GET },
  "API-BOT-23": { methodName: "getStaffCohortSummary", path: "staff/cohorts/:cohort_id/summary", httpMethod: RequestMethod.GET },
  "API-BOT-24": { methodName: "queryRagKnowledge", path: "rag/query", httpMethod: RequestMethod.POST },
  "API-BOT-25": { methodName: "assignEscalation", path: "escalations/:id/assign", httpMethod: RequestMethod.POST },
};

const FAKE_LOCK: IdempotencyLockContext = {
  serviceName: "bot",
  route: "/v1/bot/x",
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
    correlationId: "cid-test",
    actor: { userId: "42", telegramUserId: "987654321", roles: ["student"] },
    ...overrides,
  } as unknown as Request;
}

function controllerWith(overrides: Partial<BotGatewayIngressService>): BotGatewayController {
  return new BotGatewayController(overrides as unknown as BotGatewayIngressService);
}

describe("Bot Gateway Contract Suite (TEST-CONTRACT-01)", () => {
  it("CONTRACT-REGISTRY-01: enumerate đúng 25 route metadata qua reflection và 25 contract ID", () => {
    const reflectedRoutes = getReflectedBotGatewayRoutes();
    const contractEntries = Object.entries(BOT_GATEWAY_CONTRACT_REGISTRY);

    expect(reflectedRoutes).toHaveLength(25);
    expect(contractEntries).toHaveLength(25);
  });

  it("CONTRACT-REGISTRY-02: đối chiếu tự động 2 chiều giữa route reflection của BotGatewayController và 25 Contract ID", () => {
    const reflectedRoutes = getReflectedBotGatewayRoutes();
    const contractEntries = Object.entries(BOT_GATEWAY_CONTRACT_REGISTRY);

    // Chiều 1: Mọi route trên Controller PHẢI được đăng ký trong Contract Registry
    for (const route of reflectedRoutes) {
      const matchingContract = contractEntries.find(
        ([, contract]) =>
          contract.methodName === route.methodName &&
          contract.path === route.path &&
          contract.httpMethod === route.httpMethod,
      );
      expect(matchingContract).toBeDefined();
    }

    // Chiều 2: Mọi contract trong Registry PHẢI có route tương ứng trên Controller
    for (const [, contract] of contractEntries) {
      const matchingRoute = reflectedRoutes.find(
        (route) =>
          route.methodName === contract.methodName &&
          route.path === contract.path &&
          route.httpMethod === contract.httpMethod,
      );
      expect(matchingRoute).toBeDefined();
    }
  });
  it("CONTRACT-BOT-01: linkTelegramAccount response khớp apiBot01ResponseSchema", async () => {
    const controller = controllerWith({
      linkTelegramAccount: jest.fn().mockResolvedValue({
        success: true,
        user_id: 105,
        ho_ten: "Nguyễn Hưng",
        email: "hung@example.com",
        allowed_contexts: [
          {
            cohort_id: 7,
            cohort_code: "K01",
            telegram_chat_id: -1001234567890,
            context_type: "cohort_group",
            title: "K01 - Group lớp",
          },
        ],
      }),
    });
    const result = await controller.linkTelegramAccount(
      { link_token: "a".repeat(20), telegram_user: { id: 987654321, username: "hung_ai" } },
      makeReq(),
    );
    expect(() => apiBot01ResponseSchema.parse(result)).not.toThrow();
  });

  it("CONTRACT-BOT-02a: claimUpdateLease (granted) khớp apiBot02ResponseSchema", async () => {
    const controller = controllerWith({
      claimUpdateLease: jest.fn().mockResolvedValue({
        status: "granted",
        lease_token: "11111111-1111-4111-8111-111111111111",
        lease_generation: 1,
        expires_at: "2026-08-24T10:15:00.000Z",
      }),
    });
    const result = await controller.claimUpdateLease({
      update_id: 1,
      update_type: "message",
      telegram_user_id: 1,
      telegram_chat_id: 1,
      lease_ttl_ms: 30000,
    });
    expect(() => apiBot02ResponseSchema.parse(result)).not.toThrow();
  });

  it("CONTRACT-BOT-02b: claimUpdateLease (ignore) khớp apiBot02ResponseSchema", async () => {
    const controller = controllerWith({
      claimUpdateLease: jest.fn().mockResolvedValue({ status: "ignore" }),
    });
    const result = await controller.claimUpdateLease({
      update_id: 1,
      update_type: "message",
      telegram_user_id: 1,
      telegram_chat_id: 1,
      lease_ttl_ms: 30000,
    });
    expect(() => apiBot02ResponseSchema.parse(result)).not.toThrow();
  });

  it("CONTRACT-BOT-03: renewUpdateLease response khớp apiBot03ResponseSchema", async () => {
    const controller = controllerWith({
      renewUpdateLease: jest.fn().mockResolvedValue({
        status: "renewed",
        expires_at: "2026-08-24T10:15:00.000Z",
      }),
    });
    const result = await controller.renewUpdateLease({
      update_id: 1,
      lease_token: "11111111-1111-4111-8111-111111111111",
      lease_generation: 1,
      extend_ttl_ms: 30000,
    });
    expect(() => apiBot03ResponseSchema.parse(result)).not.toThrow();
  });

  it("CONTRACT-BOT-04: completeUpdate response khớp apiBot04ResponseSchema", async () => {
    const controller = controllerWith({
      completeUpdate: jest.fn().mockResolvedValue({ success: true, status: "completed" }),
    });
    const result = await controller.completeUpdate(
      {
        update_id: 1,
        lease_token: "11111111-1111-4111-8111-111111111111",
        lease_generation: 1,
        execution_summary: { action: "reply", tokens_used: 10, latency_ms: 200 },
      },
      makeReq(),
    );
    expect(() => apiBot04ResponseSchema.parse(result)).not.toThrow();
  });

  it("CONTRACT-BOT-05: failUpdate response khớp apiBot05ResponseSchema", async () => {
    const controller = controllerWith({
      failUpdate: jest.fn().mockResolvedValue({ success: true, status: "retry" }),
    });
    const result = await controller.failUpdate({
      update_id: 1,
      lease_token: "11111111-1111-4111-8111-111111111111",
      lease_generation: 1,
      failure_mode: "retry",
      error_message: "timeout",
    });
    expect(() => apiBot05ResponseSchema.parse(result)).not.toThrow();
  });

  it("CONTRACT-BOT-06: authorizeJoinRequest response khớp apiBot06ResponseSchema", async () => {
    const controller = controllerWith({
      authorizeJoinRequest: jest.fn().mockResolvedValue({
        decision: "decline",
        reason: "unlinked",
        join_request_id: 501,
        decision_nonce: "11111111-1111-4111-8111-111111111111",
      }),
    });
    const result = await controller.authorizeJoinRequest(
      { telegram_chat_id: 1, telegram_user_id: 1 },
      makeReq(),
    );
    expect(() => apiBot06ResponseSchema.parse(result)).not.toThrow();
  });

  it("CONTRACT-BOT-07: completeJoinRequest response khớp apiBot07ResponseSchema", async () => {
    const controller = controllerWith({
      completeJoinRequest: jest.fn().mockResolvedValue({
        success: true,
        membership_status: "member",
      }),
    });
    const result = await controller.completeJoinRequest(
      {
        join_request_id: 501,
        decision_nonce: "11111111-1111-4111-8111-111111111111",
        action_executed: "approve",
        execution_status: "executed_success",
      },
      makeReq(),
    );
    expect(() => apiBot07ResponseSchema.parse(result)).not.toThrow();
  });

  it("CONTRACT-BOT-08: syncMembership response khớp apiBot08ResponseSchema", async () => {
    const controller = controllerWith({
      syncMembership: jest.fn().mockResolvedValue({
        success: true,
        updated: false,
        message: "Vui lòng liên hệ đội ngũ hỗ trợ.",
      }),
    });
    const result = await controller.syncMembership(
      {
        telegram_chat_id: 1,
        telegram_user_id: 1,
        new_status: "member",
        raw_telegram_status: "member",
      },
      makeReq(),
    );
    expect(() => apiBot08ResponseSchema.parse(result)).not.toThrow();
  });

  it("CONTRACT-BOT-09: requestPresignedUpload response khớp apiBot09ResponseSchema", async () => {
    const controller = controllerWith({
      requestPresignedUpload: jest.fn().mockResolvedValue({
        upload_id: "11111111-1111-4111-8111-111111111111",
        upload_url: "https://r2.example.com/presigned-put",
        expires_at: "2026-08-24T10:15:00.000Z",
        max_size_bytes: 26214400,
      }),
    });
    const result = await controller.requestPresignedUpload(
      {
        assignment_id: 201,
        cohort_id: 7,
        file_name: "btvn.pdf",
        file_size_bytes: 1024,
        mime_type: "application/pdf",
      },
      makeReq(),
    );
    expect(() => apiBot09ResponseSchema.parse(result)).not.toThrow();
  });

  it("CONTRACT-BOT-10: submitAssignmentViaBot response khớp apiBot10ResponseSchema", async () => {
    const controller = controllerWith({
      submitAssignmentViaBot: jest.fn().mockResolvedValue({
        submission_id: 501,
        attempt_no: 1,
        status: "submitted",
        is_late: false,
        submitted_at: "2026-08-24T10:15:00.000Z",
      }),
    });
    const result = await controller.submitAssignmentViaBot(
      { assignment_id: 201, cohort_id: 7, upload_ids: [], submission_text: "làm xong rồi" },
      makeReq(),
    );
    expect(() => apiBot10ResponseSchema.parse(result)).not.toThrow();
  });

  it("CONTRACT-BOT-11: getOpenAssignments response khớp apiBot11ResponseSchema", async () => {
    const controller = controllerWith({
      getOpenAssignments: jest.fn().mockResolvedValue({
        assignments: [
          {
            assignment_id: 201,
            cohort_id: 7,
            title: "BTVN buổi 3",
            deadline: "2026-08-30T23:59:00.000Z",
            is_overdue: false,
            max_attempts: 3,
            current_attempts: 0,
            status: "open",
          },
        ],
      }),
    });
    const result = await controller.getOpenAssignments({ cohort_id: 7 }, makeReq());
    expect(() => apiBot11ResponseSchema.parse(result)).not.toThrow();
  });

  it("CONTRACT-BOT-12: createEscalation response khớp apiBot12ResponseSchema", async () => {
    const controller = controllerWith({
      createEscalation: jest.fn().mockResolvedValue({
        ticket_id: 501,
        status: "open",
        created_at: "2026-08-24T10:15:00.000Z",
        staff_context: { telegram_chat_id: -1009999, message_thread_id: 3 },
      }),
    });
    const result = await controller.createEscalation(
      { cohort_id: 7, question: "câu hỏi khó", reason: "cau_kho" },
      makeReq(),
    );
    expect(() => apiBot12ResponseSchema.parse(result)).not.toThrow();
  });

  it("CONTRACT-BOT-13: staffReplyEscalation response khớp apiBot13ResponseSchema", async () => {
    const controller = controllerWith({
      resolveStaffReplyEscalation: jest.fn().mockResolvedValue({
        ticket_id: 501,
        student_user_id: 42,
        student_telegram_user_id: 123456789,
        ticket_status: "answered",
        answer_text: "trả lời của mentor",
      }),
    });
    const result = await controller.staffReplyEscalation(
      {
        staff_telegram_chat_id: -1009999,
        staff_message_thread_id: 3,
        reply_to_telegram_message_id: 12345,
        reply_text: "trả lời của mentor",
        staff_telegram_user_id: 555555555,
      },
      makeReq({ actor: { userId: "77", telegramUserId: "555555555", roles: ["mentor"] } }),
    );
    expect(() => apiBot13ResponseSchema.parse(result)).not.toThrow();
  });

  it("CONTRACT-BOT-14: reopenEscalation response khớp apiBot14ResponseSchema", async () => {
    const controller = controllerWith({
      reopenEscalation: jest.fn().mockResolvedValue({ ticket_id: 501, status: "open" }),
    });
    const result = await controller.reopenEscalation(
      { id: "501" },
      { follow_up_text: "em cần hỏi thêm" },
      makeReq(),
    );
    expect(() => apiBot14ResponseSchema.parse(result)).not.toThrow();
  });

  it("CONTRACT-BOT-15: resolveEscalation response khớp apiBot15ResponseSchema", async () => {
    const controller = controllerWith({
      resolveEscalation: jest.fn().mockResolvedValue({ ticket_id: 501, status: "closed" }),
    });
    const result = await controller.resolveEscalation({ id: "501" }, makeReq());
    expect(() => apiBot15ResponseSchema.parse(result)).not.toThrow();
  });

  it("CONTRACT-BOT-16: appendEscalationMessage response khớp apiBot16ResponseSchema", async () => {
    const controller = controllerWith({
      appendEscalationMessage: jest.fn().mockResolvedValue({
        message_id: 900,
        created_at: "2026-08-24T10:15:00.000Z",
      }),
    });
    const result = await controller.appendEscalationMessage(
      { id: "501" },
      { message_text: "thêm câu hỏi", attachment_keys: [] },
      makeReq(),
    );
    expect(() => apiBot16ResponseSchema.parse(result)).not.toThrow();
  });

  it("CONTRACT-BOT-17: getOpenEscalations response khớp apiBot17ResponseSchema", async () => {
    const controller = controllerWith({
      getOpenEscalations: jest.fn().mockResolvedValue({
        tickets: [
          {
            ticket_id: 501,
            cohort_id: 7,
            question: "câu hỏi",
            status: "open",
            created_at: "2026-08-24T10:15:00.000Z",
          },
        ],
      }),
    });
    const result = await controller.getOpenEscalations(makeReq());
    expect(() => apiBot17ResponseSchema.parse(result)).not.toThrow();
  });

  it("CONTRACT-BOT-18: getUpcomingSessions response khớp apiBot18ResponseSchema", async () => {
    const controller = controllerWith({
      getUpcomingSessions: jest.fn().mockResolvedValue({
        sessions: [
          {
            cohort_session_id: 1,
            cohort_id: 7,
            cohort_code: "K01",
            session_number: 3,
            title: "Buổi 3",
            start_time: "2026-08-27T12:00:00.000Z",
            end_time: "2026-08-27T14:00:00.000Z",
            meeting_url: "https://zoom.us/j/123",
            is_rescheduled: false,
          },
        ],
      }),
    });
    const result = await controller.getUpcomingSessions({ cohort_id: 7, limit: 2 }, makeReq());
    expect(() => apiBot18ResponseSchema.parse(result)).not.toThrow();
  });

  it("CONTRACT-BOT-19: getStudentProgress response khớp apiBot19ResponseSchema", async () => {
    const controller = controllerWith({
      getStudentProgress: jest.fn().mockResolvedValue({
        progress: {
          cohort_id: 7,
          cohort_code: "K01",
          total_sessions: 9,
          attended_sessions: 3,
          total_assignments: 5,
          passed_assignments: 2,
          pending_assignments: 1,
          attendance_rate_percent: 33.3,
        },
      }),
    });
    const result = await controller.getStudentProgress({ cohort_id: 7 }, makeReq());
    expect(() => apiBot19ResponseSchema.parse(result)).not.toThrow();
  });

  it("CONTRACT-BOT-20: updatePreferences response khớp apiBot20ResponseSchema", async () => {
    const controller = controllerWith({
      updatePreferences: jest.fn().mockResolvedValue({
        success: true,
        preferences: {
          notify_reminders: false,
          timezone: "Asia/Ho_Chi_Minh",
          quiet_hours_enabled: true,
          quiet_hours_start: "22:00",
          quiet_hours_end: "07:00",
        },
      }),
    });
    const result = await controller.updatePreferences({ notify_reminders: false }, makeReq());
    expect(() => apiBot20ResponseSchema.parse(result)).not.toThrow();
  });

  it("CONTRACT-BOT-21: getLessonResources response khớp apiBot21ResponseSchema", async () => {
    const controller = controllerWith({
      getLessonResources: jest.fn().mockResolvedValue({
        session_order: 3,
        lesson_title: "Prompt Engineering",
        resources: [{ title: "Slide buổi 3", resource_type: "slide", url: "https://r2.example.com/x" }],
      }),
    });
    const result = await controller.getLessonResources({ session_order: 3 }, makeReq());
    expect(() => apiBot21ResponseSchema.parse(result)).not.toThrow();
  });

  it("CONTRACT-BOT-22: getContextCacheDigest response khớp apiBot22ResponseSchema", async () => {
    const controller = controllerWith({
      getContextCacheDigest: jest.fn().mockResolvedValue({
        cohort_id: 7,
        curriculum_version_id: 3,
        version_tag: "v1.0",
        released_sessions: [1, 2, 3],
        cache_digest: "abc123",
      }),
    });
    const result = await controller.getContextCacheDigest({ cohort_id: 7 }, makeReq());
    expect(() => apiBot22ResponseSchema.parse(result)).not.toThrow();
  });

  it("CONTRACT-BOT-23: getStaffCohortSummary response khớp apiBot23ResponseSchema", async () => {
    const controller = controllerWith({
      getStaffCohortSummary: jest.fn().mockResolvedValue({
        cohort_id: 7,
        cohort_code: "K01",
        active_students_count: 20,
        submissions_pending_review_count: 4,
        open_escalations_count: 1,
        next_session_time: "2026-08-27T12:00:00.000Z",
      }),
    });
    const result = await controller.getStaffCohortSummary(
      { cohort_id: 7 },
      makeReq({ actor: { userId: "9", telegramUserId: "99", roles: ["academic_admin"] } }),
    );
    expect(() => apiBot23ResponseSchema.parse(result)).not.toThrow();
  });

  it("CONTRACT-BOT-24: queryRagKnowledge response khớp apiBot24ResponseSchema", async () => {
    const controller = controllerWith({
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
    const result = await controller.queryRagKnowledge(
      { cohort_id: 7, query_text: "prompt engineering là gì" },
      makeReq(),
    );
    expect(() => apiBot24ResponseSchema.parse(result)).not.toThrow();
  });

  it("CONTRACT-BOT-25: assignEscalation response khớp apiBot25ResponseSchema", async () => {
    const controller = controllerWith({
      assignEscalation: jest.fn().mockResolvedValue({
        ticket_id: 501,
        status: "assigned",
        assigned_to: 88,
      }),
    });
    const result = await controller.assignEscalation(
      { id: "501" },
      { assignee_user_id: 88n },
      makeReq({ actor: { userId: "77", telegramUserId: "555555555", roles: ["mentor"] } }),
    );
    expect(() => apiBot25ResponseSchema.parse(result)).not.toThrow();
  });

  it("CONTRACT-BOT-25 (RBAC): @Roles của assignEscalation PHẢI chứa super_admin", () => {
    const roles = Reflect.getMetadata(ROLES_KEY, BotGatewayController.prototype.assignEscalation);
    expect(roles).toContain("super_admin");
    expect(roles).toEqual(
      expect.arrayContaining(["trainer", "mentor", "academic_admin", "super_admin"]),
    );
  });

  // ---------------------------------------------------------------------
  // TEST-CONTRACT-01 acceptance (`10. SPEC-testing.md §13`): "1 route cố ý
  // đổi response shape -> test đỏ ngay". Chứng minh suite trên KHÔNG
  // tautological — nếu ingress trả sai shape, `.parse()` PHẢI throw.
  // ---------------------------------------------------------------------
  it("CONTRACT-DRIFT-01: response thiếu field bắt buộc / lệch kiểu -> schema.parse() PHẢI throw (chứng minh suite phát hiện được drift thật)", async () => {
    const controller = controllerWith({
      createEscalation: jest.fn().mockResolvedValue({
        ticket_id: "501", // sai kiểu: phải là number theo §13.2, không phải string
        status: "open",
        created_at: "2026-08-24T10:15:00.000Z",
        // staff_context bị THIẾU hẳn — §13.2 bắt buộc field này
      }),
    });
    const result = await controller.createEscalation(
      { cohort_id: 7, question: "câu hỏi", reason: "cau_kho" },
      makeReq(),
    );
    expect(() => apiBot12ResponseSchema.parse(result)).toThrow();
  });

  it("CONTRACT-DRIFT-02: field lạ ngoài hợp đồng (rò rỉ dữ liệu) -> .strict() bắt được, throw", async () => {
    const controller = controllerWith({
      getOpenEscalations: jest.fn().mockResolvedValue({
        tickets: [],
        // field không có trong §13.2 — mô phỏng rò rỉ dữ liệu nội bộ ra ngoài.
        internal_debug_query_time_ms: 42,
      }),
    });
    const result = await controller.getOpenEscalations(makeReq());
    expect(() => apiBot17ResponseSchema.parse(result)).toThrow();
  });

  it("CONTRACT-DRIFT-03: apiBot25ResponseSchema từ chối status thô từ DB ('open'/'closed'/'reopened'/'resolved'/'answered') -> .parse() PHẢI throw", () => {
    // Counterexample: implementation hoặc response trả status thô từ DB thay vì literal 'assigned'
    for (const rawStatus of ["open", "closed", "reopened", "resolved", "answered"]) {
      expect(() =>
        apiBot25ResponseSchema.parse({
          ticket_id: 501,
          status: rawStatus,
          assigned_to: 88,
        }),
      ).toThrow();
    }
  });
});
