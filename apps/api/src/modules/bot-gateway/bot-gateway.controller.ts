import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import type { Request } from "express";
import { AllowedContexts } from "../../common/decorators/allowed-contexts.decorator";
import { BotIngressClassMeta } from "../../common/decorators/bot-ingress-class.decorator";
import { IdempotentCommand } from "../../common/decorators/idempotent-command.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { BotIngressClassGuard } from "../../common/guards/bot-ingress-class.guard";
import { BotServiceKeyGuard } from "../../common/guards/bot-service-key.guard";
import { RbacGuard } from "../../common/guards/rbac.guard";
import { TelegramActorHeadersGuard } from "../../common/guards/telegram-actor-headers.guard";
import { TelegramContextGuard } from "../../common/guards/telegram-context.guard";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { BotGatewayIngressService } from "./bot-gateway-ingress.service";
import { BotHeaderFormatGuard } from "./guards/bot-header-format.guard";
import { botCohortIdParamSchema, type BotCohortIdParam } from "./dto/bot-cohort-id.param";
import {
  appendEscalationMessageBodySchema,
  type AppendEscalationMessageBody,
} from "./dto/append-escalation-message.dto";
import {
  assignEscalationBodySchema,
  type AssignEscalationBody,
} from "./dto/assign-escalation.dto";
import type { AssignEscalationTicketResult } from "../escalations/escalation.types";
import {
  authorizeJoinRequestBodySchema,
  type AuthorizeJoinRequestBody,
} from "./dto/authorize-join-request.dto";
import {
  claimUpdateLeaseBodySchema,
  type ClaimUpdateLeaseBody,
} from "./dto/claim-update-lease.dto";
import {
  completeJoinRequestBodySchema,
  type CompleteJoinRequestBody,
} from "./dto/complete-join-request.dto";
import { completeUpdateBodySchema, type CompleteUpdateBody } from "./dto/complete-update.dto";
import {
  createEscalationBodySchema,
  type CreateEscalationBody,
} from "./dto/create-escalation.dto";
import { escalationIdParamSchema, type EscalationIdParam } from "./dto/escalation-id.param";
import { failUpdateBodySchema, type FailUpdateBody } from "./dto/fail-update.dto";
import {
  getLessonResourcesQuerySchema,
  type GetLessonResourcesQuery,
} from "./dto/get-lesson-resources.dto";
import {
  getOpenAssignmentsQuerySchema,
  type GetOpenAssignmentsQuery,
} from "./dto/get-open-assignments.dto";
import {
  getStudentProgressQuerySchema,
  type GetStudentProgressQuery,
} from "./dto/get-student-progress.dto";
import {
  getUpcomingSessionsQuerySchema,
  type GetUpcomingSessionsQuery,
} from "./dto/get-upcoming-sessions.dto";
import {
  linkTelegramAccountBodySchema,
  type LinkTelegramAccountBody,
} from "./dto/link-telegram-account.dto";
import {
  queryRagKnowledgeBodySchema,
  type QueryRagKnowledgeBody,
} from "./dto/query-rag-knowledge.dto";
import { renewUpdateLeaseBodySchema, type RenewUpdateLeaseBody } from "./dto/renew-update-lease.dto";
import {
  reopenEscalationBodySchema,
  type ReopenEscalationBody,
} from "./dto/reopen-escalation.dto";
import {
  requestPresignedUploadBodySchema,
  type RequestPresignedUploadBody,
} from "./dto/request-presigned-upload.dto";
import {
  staffReplyEscalationBodySchema,
  type StaffReplyEscalationBody,
} from "./dto/staff-reply-escalation.dto";
import {
  submitAssignmentViaBotBodySchema,
  type SubmitAssignmentViaBotBody,
} from "./dto/submit-assignment-via-bot.dto";
import { syncMembershipBodySchema, type SyncMembershipBody } from "./dto/sync-membership.dto";
import {
  updateNotificationPreferencesBodySchema,
  type UpdateNotificationPreferencesBody,
} from "./dto/update-notification-preferences.dto";
import type {
  AppendEscalationMessageResult,
  AuthorizeJoinRequestResult,
  ClaimUpdateLeaseResult,
  CompleteJoinRequestResult,
  CompleteUpdateResult,
  CreateEscalationResult,
  FailUpdateResult,
  GetOpenAssignmentsResult,
  GetOpenEscalationsResult,
  GetContextCacheDigestResult,
  GetLessonResourcesResult,
  GetStaffCohortSummaryResult,
  GetStudentProgressResult,
  GetUpcomingSessionsResult,
  LinkTelegramAccountIngressResult,
  QueryRagKnowledgeResult,
  RenewUpdateLeaseResult,
  ReopenEscalationResult,
  RequestPresignedUploadResult,
  ResolveEscalationResult,
  StaffReplyEscalationResult,
  SubmitAssignmentViaBotResult,
  SyncMembershipResult,
  UpdatePreferencesResult,
} from "./bot-gateway.types";

/**
 * `BotGatewayModule` command surface, Ingress Class B (§8.2) — SPEC-api
 * §13.2 API-BOT-02..08. Guard order KHỚP ĐÚNG pipeline §8.2: 1)
 * `BotServiceKeyGuard` (X-Service-Key), 2) `TelegramActorHeadersGuard`
 * (parse envelope X-Bot-Actor-*, bắt buộc mọi request, kể cả 4 route
 * Protocol CAS không dùng body chứa các field này), 3)
 * `BotIngressClassGuard` với `@BotIngressClassMeta("B")` — Class B KHÔNG
 * resolve actor, chỉ cho qua.
 *
 * Response body của MỌI route ở đây là JSON PHẲNG khớp NGUYÊN VĂN
 * `Response Schema` trong SPEC-api §13.2 / SPEC-cross-core-bot.md — KHÔNG
 * bọc `{success, data}` như convention Web (`FormsController` et al.).
 * Quyết định có chủ đích: consumer của route Bot Gateway là `hnca-bot` (một
 * service khác), SPEC đã đóng băng đúng shape phẳng cho nó, "envelope Web"
 * chưa từng được freeze cho bất kỳ route Bot nào — xem checkpoint B12.
 *
 * API-BOT-02..05 KHÔNG có `@IdempotentCommand(...)` (Protocol CAS Lease
 * Fencing tự vận hành, §7 branch B) NHƯNG vẫn phải có `Idempotency-Key`
 * header (§7.1 "header requirement ≠ generic idempotency store usage",
 * literal §13.2 đóng băng "Required" cho cả 4 route). API-BOT-06..08 CÓ
 * `@IdempotentCommand("bot")` (Generic Idempotency Store, §13.2).
 *
 * `BotHeaderFormatGuard` (4th guard, module-local — xem docstring file đó)
 * validate CẢ SỰ CÓ MẶT lẫn ĐỊNH DẠNG UUIDv4 của `Idempotency-Key` cho MỌI
 * route (thay `requireIdempotencyKeyHeader` cũ chỉ check có mặt, chỉ gắn ở
 * 4 route Protocol CAS — bug thật phát hiện qua review_diff B12 lượt 6/7:
 * format không được validate, và validate ở Controller method body chạy
 * QUÁ TRỄ cho API-BOT-06..08 vì `IdempotencyPreReservationInterceptor` đã
 * dùng key để reserve `idempotency_records` trước đó), cộng với format
 * `X-Correlation-ID` (nếu client có gửi).
 */
@Controller("bot")
@UseGuards(
  BotServiceKeyGuard,
  TelegramActorHeadersGuard,
  BotIngressClassGuard,
  RbacGuard,
  TelegramContextGuard,
  BotHeaderFormatGuard,
)
@BotIngressClassMeta("B")
export class BotGatewayController {
  constructor(private readonly botGatewayIngress: BotGatewayIngressService) {}

  /**
   * API-BOT-01 (§13.2) — Ingress Class A (Bootstrap Exception, §8.2).
   * `@BotIngressClassMeta("A")` ở method-level OVERRIDE giá trị "B" khai ở
   * Controller (`Reflector.getAllAndOverride` ưu tiên handler trước class,
   * `BotIngressClassGuard` chỉ đặc cách xử lý Class "C" — "A"/"B" đều
   * `return true` như nhau, KHÔNG resolve `req.actor`) — 3 guard còn lại
   * (`BotServiceKeyGuard`, `TelegramActorHeadersGuard`, `BotHeaderFormatGuard`)
   * áp dụng NGUYÊN VẸN, khớp đúng Route Authorization Matrix §8.3 (Service
   * Key + Raw Actor Headers đều "Required" cho API-BOT-01, giống Class B).
   * `@IdempotentCommand("bot")` — xem section comment "API-BOT-01" trong
   * `bot-gateway.types.ts` cho lý do vẫn dùng Generic Idempotency Store dù
   * §13.2 ghi mechanism là "Reopen Idempotent by same telegram_user_id".
   *
   * `telegramUserId` lấy từ HEADER `req.botActorHeaders.telegramUserId`,
   * KHÔNG phải `body.telegram_user.id` — §2.1 SPEC-bot "Server Overrides
   * Client Input" áp dụng cho MỌI route Bot Gateway, kể cả Class A (bug
   * thật phát hiện qua review_diff: bind thẳng body cho phép header/body
   * lệch nhau, phá vỡ "same actor" semantics của Idempotent Reopen — §2.2 —
   * lẫn `IdempotencyPreReservationInterceptor.resolveActorScopeForRequest`
   * vốn đã hash actor scope từ HEADER). `body.telegram_user` chỉ còn dùng
   * cho `username` (display metadata, ghi vào `telegram_accounts
   * .telegram_username`) — `id`/`first_name`/`last_name` không cần đọc lại
   * ở Controller.
   */
  @Post("telegram/link")
  @HttpCode(HttpStatus.OK)
  @BotIngressClassMeta("A")
  @IdempotentCommand("bot")
  async linkTelegramAccount(
    @Body(new ZodValidationPipe(linkTelegramAccountBodySchema))
    body: LinkTelegramAccountBody,
    @Req() req: Request,
  ): Promise<LinkTelegramAccountIngressResult> {
    if (!req.botActorHeaders) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing botActorHeaders — TelegramActorHeadersGuard did not run.",
      });
    }
    if (!req.idempotencyLock) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing idempotencyLock — IdempotencyPreReservationInterceptor did not run.",
      });
    }
    return this.botGatewayIngress.linkTelegramAccount(
      {
        linkToken: body.link_token,
        telegramUserId: BigInt(req.botActorHeaders.telegramUserId),
        telegramUsername: body.telegram_user.username ?? null,
      },
      req.idempotencyLock,
    );
  }

  @Post("updates/claim")
  @HttpCode(HttpStatus.OK)
  async claimUpdateLease(
    @Body(new ZodValidationPipe(claimUpdateLeaseBodySchema)) body: ClaimUpdateLeaseBody,
  ): Promise<ClaimUpdateLeaseResult> {
    return this.botGatewayIngress.claimUpdateLease({
      updateId: BigInt(body.update_id),
      updateType: body.update_type,
      leaseTtlMs: body.lease_ttl_ms,
    });
  }

  @Post("updates/renew-lease")
  @HttpCode(HttpStatus.OK)
  async renewUpdateLease(
    @Body(new ZodValidationPipe(renewUpdateLeaseBodySchema)) body: RenewUpdateLeaseBody,
  ): Promise<RenewUpdateLeaseResult> {
    return this.botGatewayIngress.renewUpdateLease({
      updateId: BigInt(body.update_id),
      leaseToken: body.lease_token,
      leaseGeneration: BigInt(body.lease_generation),
      extendTtlMs: body.extend_ttl_ms,
    });
  }

  @Post("updates/complete")
  @HttpCode(HttpStatus.OK)
  async completeUpdate(
    @Body(new ZodValidationPipe(completeUpdateBodySchema)) body: CompleteUpdateBody,
    @Req() req: Request,
  ): Promise<CompleteUpdateResult> {
    // Guard TelegramActorHeadersGuard chạy TRƯỚC controller trên MỌI route
    // (§8.2 bước 2, đăng ký ở @UseGuards cấp Controller) — `botActorHeaders`
    // LUÔN có mặt tới đây, phòng vệ kiểu chứ không phải nhánh nghiệp vụ.
    if (!req.botActorHeaders) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing botActorHeaders — TelegramActorHeadersGuard did not run.",
      });
    }
    return this.botGatewayIngress.completeUpdate(
      {
        updateId: BigInt(body.update_id),
        leaseToken: body.lease_token,
        leaseGeneration: BigInt(body.lease_generation),
        executionSummary: {
          action: body.execution_summary.action,
          tokensUsed: body.execution_summary.tokens_used,
          latencyMs: body.execution_summary.latency_ms,
        },
      },
      req.botActorHeaders,
      req.correlationId,
    );
  }

  @Post("updates/fail")
  @HttpCode(HttpStatus.OK)
  async failUpdate(
    @Body(new ZodValidationPipe(failUpdateBodySchema)) body: FailUpdateBody,
  ): Promise<FailUpdateResult> {
    return this.botGatewayIngress.failUpdate({
      updateId: BigInt(body.update_id),
      leaseToken: body.lease_token,
      leaseGeneration: BigInt(body.lease_generation),
      failureMode: body.failure_mode,
      errorMessage: body.error_message,
    });
  }

  @Post("join-requests/authorize")
  @HttpCode(HttpStatus.OK)
  @IdempotentCommand("bot")
  async authorizeJoinRequest(
    @Body(new ZodValidationPipe(authorizeJoinRequestBodySchema)) body: AuthorizeJoinRequestBody,
    @Req() req: Request,
  ): Promise<AuthorizeJoinRequestResult> {
    if (!req.botActorHeaders) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing botActorHeaders — TelegramActorHeadersGuard did not run.",
      });
    }
    // `@IdempotentCommand("bot")` -> IdempotencyPreReservationInterceptor LUÔN
    // gắn `idempotencyLock` trước khi handler chạy (Phase 1 đã reserve xong,
    // §9.2) — phòng vệ kiểu, không phải nhánh nghiệp vụ, cùng pattern với
    // check `botActorHeaders` ở trên.
    if (!req.idempotencyLock) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing idempotencyLock — IdempotencyPreReservationInterceptor did not run.",
      });
    }
    return this.botGatewayIngress.authorizeJoinRequest(
      {
        telegramChatId: BigInt(body.telegram_chat_id),
        telegramUserId: BigInt(body.telegram_user_id),
        telegramUpdateId: BigInt(req.botActorHeaders.telegramUpdateId),
      },
      req.idempotencyLock,
    );
  }

  @Post("join-requests/complete")
  @HttpCode(HttpStatus.OK)
  @IdempotentCommand("bot")
  async completeJoinRequest(
    @Body(new ZodValidationPipe(completeJoinRequestBodySchema)) body: CompleteJoinRequestBody,
    @Req() req: Request,
  ): Promise<CompleteJoinRequestResult> {
    if (!req.idempotencyLock) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing idempotencyLock — IdempotencyPreReservationInterceptor did not run.",
      });
    }
    return this.botGatewayIngress.completeJoinRequest(
      {
        joinRequestId: BigInt(body.join_request_id),
        decisionNonce: body.decision_nonce,
        actionExecuted: body.action_executed,
        executionStatus: body.execution_status,
        telegramError: body.telegram_error ?? null,
      },
      req.idempotencyLock,
    );
  }

  @Post("memberships/sync")
  @HttpCode(HttpStatus.OK)
  @IdempotentCommand("bot")
  async syncMembership(
    @Body(new ZodValidationPipe(syncMembershipBodySchema)) body: SyncMembershipBody,
    @Req() req: Request,
  ): Promise<SyncMembershipResult> {
    if (!req.idempotencyLock) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing idempotencyLock — IdempotencyPreReservationInterceptor did not run.",
      });
    }
    return this.botGatewayIngress.syncMembership(
      {
        telegramChatId: BigInt(body.telegram_chat_id),
        telegramUserId: BigInt(body.telegram_user_id),
        newStatus: body.new_status,
        rawTelegramStatus: body.raw_telegram_status,
      },
      req.idempotencyLock,
    );
  }

  // -------------------------------------------------------------------
  // API-BOT-09..11 (Ingress Class C, resolved actor `req.actor` — xem
  // BotIngressClassGuard). `req.actor` LUÔN có mặt tới đây (guard throw
  // trước khi tới handler nếu không resolve được) — check dưới đây là
  // phòng vệ kiểu, cùng pattern `botActorHeaders`/`idempotencyLock` ở trên.
  //
  // `@Roles("student")` — §8.3 Route Authorization Class Matrix đóng băng
  // "Actor Tối Thiểu" = `student` cho CẢ 3 route (bug thật phát hiện qua
  // review_diff B14: thiếu role gate, chỉ có enrollment check ở tầng
  // nghiệp vụ). `RbacGuard` (đã thêm vào `@UseGuards` cấp Controller ở
  // trên) đọc `req.actor.roles` — cùng pattern Web (`SubmissionsController
  // .submitAssignment` cũng `@Roles("student")`).
  // -------------------------------------------------------------------

  @Post("assignments/presigned-upload")
  @HttpCode(HttpStatus.CREATED)
  @BotIngressClassMeta("C")
  @AllowedContexts("dm")
  @Roles("student")
  @IdempotentCommand("bot")
  async requestPresignedUpload(
    @Body(new ZodValidationPipe(requestPresignedUploadBodySchema))
    body: RequestPresignedUploadBody,
    @Req() req: Request,
  ): Promise<RequestPresignedUploadResult> {
    if (!req.actor) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing req.actor — BotIngressClassGuard did not resolve actor.",
      });
    }
    if (!req.idempotencyLock) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing idempotencyLock — IdempotencyPreReservationInterceptor did not run.",
      });
    }
    return this.botGatewayIngress.requestPresignedUpload(
      {
        actorUserId: BigInt(req.actor.userId),
        assignmentId: BigInt(body.assignment_id),
        cohortId: BigInt(body.cohort_id),
        fileName: body.file_name,
        fileSizeBytes: body.file_size_bytes,
        mimeType: body.mime_type,
      },
      req.idempotencyLock,
    );
  }

  @Post("assignments/submit")
  @HttpCode(HttpStatus.OK)
  @BotIngressClassMeta("C")
  @AllowedContexts("dm")
  @Roles("student")
  @IdempotentCommand("bot")
  async submitAssignmentViaBot(
    @Body(new ZodValidationPipe(submitAssignmentViaBotBodySchema))
    body: SubmitAssignmentViaBotBody,
    @Req() req: Request,
  ): Promise<SubmitAssignmentViaBotResult> {
    if (!req.actor) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing req.actor — BotIngressClassGuard did not resolve actor.",
      });
    }
    if (!req.idempotencyLock) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing idempotencyLock — IdempotencyPreReservationInterceptor did not run.",
      });
    }
    return this.botGatewayIngress.submitAssignmentViaBot(
      {
        actorUserId: BigInt(req.actor.userId),
        assignmentId: BigInt(body.assignment_id),
        cohortId: BigInt(body.cohort_id),
        uploadIds: body.upload_ids,
        submissionText: body.submission_text ?? null,
        externalUrl: body.external_url ?? null,
      },
      req.idempotencyLock,
      req.correlationId,
    );
  }

  @Get("assignments/open")
  @HttpCode(HttpStatus.OK)
  @BotIngressClassMeta("C")
  @AllowedContexts("dm")
  @Roles("student")
  async getOpenAssignments(
    @Query(new ZodValidationPipe(getOpenAssignmentsQuerySchema))
    query: GetOpenAssignmentsQuery,
    @Req() req: Request,
  ): Promise<GetOpenAssignmentsResult> {
    if (!req.actor) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing req.actor — BotIngressClassGuard did not resolve actor.",
      });
    }
    return this.botGatewayIngress.getOpenAssignments({
      actorUserId: BigInt(req.actor.userId),
      cohortId: query.cohort_id !== undefined ? BigInt(query.cohort_id) : null,
    });
  }

  // -------------------------------------------------------------------
  // B15 — API-BOT-12..17 (Ingress Class C, Escalations). Context policy
  // (Panda quyết định qua AskUserQuestion, phiên B15 — CONTRA-15 vẫn mở cho
  // 5 route dưới đây, KHÔNG có literal "Context Check" tường minh như
  // BTVN/staff-reply): API-BOT-12/14/15/17 (student-only, câu hỏi có thể
  // `nhay_cam`/`khieu_nai`) = `dm` only, cùng lý do riêng tư BTVN. API-BOT-16
  // (student HOẶC trainer/mentor) = `dm` + `staff_operations` (mentor có thể
  // chủ động nhắn thêm từ Staff Topic ngoài luồng staff-reply chính).
  // API-BOT-13 CÓ literal rõ ràng ("Staff Topic", §8.3) = `staff_operations`.
  // -------------------------------------------------------------------

  @Post("escalations")
  @HttpCode(HttpStatus.CREATED)
  @BotIngressClassMeta("C")
  @AllowedContexts("dm")
  @Roles("student")
  @IdempotentCommand("bot")
  async createEscalation(
    @Body(new ZodValidationPipe(createEscalationBodySchema))
    body: CreateEscalationBody,
    @Req() req: Request,
  ): Promise<CreateEscalationResult> {
    if (!req.actor) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing req.actor — BotIngressClassGuard did not resolve actor.",
      });
    }
    if (!req.idempotencyLock) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing idempotencyLock — IdempotencyPreReservationInterceptor did not run.",
      });
    }
    return this.botGatewayIngress.createEscalation(
      {
        actorUserId: BigInt(req.actor.userId),
        cohortId: BigInt(body.cohort_id),
        question: body.question,
        reason: body.reason,
        contextSummary: body.context_summary ?? null,
      },
      req.idempotencyLock,
      req.correlationId,
    );
  }

  /**
   * §12.3 literal: "`academic_admin`, `finance_admin`, `super_admin` bỏ qua
   * check [trainer_assignments] (scope toàn hệ thống)". `@Roles` của route
   * này (§13.2 Actor column) chỉ cho `trainer`/`mentor`/`academic_admin` đi
   * qua RBAC guard — `finance_admin`/`super_admin` không thể tới được handler
   * này trong thực tế — nhưng check `isAdminBypass` vẫn liệt ĐỦ CẢ BA role
   * theo ĐÚNG literal §12.3 (không tự thu hẹp theo `@Roles` của MỘT route cụ
   * thể), tránh false-negative nếu `@Roles` route này mở rộng sau này mà quên
   * đồng bộ predicate — review độc lập (2026-08-21, lần 2) chỉ ra thiếu
   * `finance_admin`/`super_admin` ở đây là chưa đủ so với §12.3 dù hiện tại
   * vô hại (RBAC guard đã chặn trước).
   */
  private static readonly ESCALATION_ADMIN_BYPASS_ROLES = [
    "academic_admin",
    "finance_admin",
    "super_admin",
  ];

  @Post("escalations/staff-reply")
  @HttpCode(HttpStatus.OK)
  @BotIngressClassMeta("C")
  @AllowedContexts("staff_operations")
  @Roles("trainer", "mentor", "academic_admin")
  @IdempotentCommand("bot")
  async staffReplyEscalation(
    @Body(new ZodValidationPipe(staffReplyEscalationBodySchema))
    body: StaffReplyEscalationBody,
    @Req() req: Request,
  ): Promise<StaffReplyEscalationResult> {
    if (!req.actor) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing req.actor — BotIngressClassGuard did not resolve actor.",
      });
    }
    if (!req.idempotencyLock) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing idempotencyLock — IdempotencyPreReservationInterceptor did not run.",
      });
    }
    return this.botGatewayIngress.resolveStaffReplyEscalation(
      {
        // `actorUserId` LUÔN từ `req.actor` (resolved từ HEADER Telegram
        // thật) — `body.staff_telegram_user_id` KHÔNG dùng để resolve danh
        // tính (Server Overrides Client Input, xem docstring type).
        actorUserId: BigInt(req.actor.userId),
        // §12.3 admin bypass — resolved server-side từ `req.actor.roles`
        // (RBAC guard đã xác thực), KHÔNG nhận từ body.
        isAdminBypass: req.actor.roles.some((role) =>
          BotGatewayController.ESCALATION_ADMIN_BYPASS_ROLES.includes(role),
        ),
        staffTelegramChatId: BigInt(body.staff_telegram_chat_id),
        staffMessageThreadId: BigInt(body.staff_message_thread_id),
        replyToTelegramMessageId: BigInt(body.reply_to_telegram_message_id),
        replyText: body.reply_text,
        staffTelegramUserId: BigInt(body.staff_telegram_user_id),
      },
      req.idempotencyLock,
      req.correlationId,
    );
  }

  @Post("escalations/:id/assign")
  @HttpCode(HttpStatus.OK)
  @BotIngressClassMeta("C")
  @AllowedContexts("staff_operations")
  @Roles("trainer", "mentor", "academic_admin", "super_admin")
  @IdempotentCommand("bot")
  async assignEscalation(
    @Param(new ZodValidationPipe(escalationIdParamSchema)) params: EscalationIdParam,
    @Body(new ZodValidationPipe(assignEscalationBodySchema)) body: AssignEscalationBody,
    @Req() req: Request,
  ): Promise<AssignEscalationTicketResult> {
    if (!req.actor) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing req.actor — BotIngressClassGuard did not resolve actor.",
      });
    }
    if (!req.idempotencyLock) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing idempotencyLock — IdempotencyPreReservationInterceptor did not run.",
      });
    }
    const isAdminBypass = req.actor.roles.some((role) =>
      BotGatewayController.ESCALATION_ADMIN_BYPASS_ROLES.includes(role),
    );
    return this.botGatewayIngress.assignEscalation(
      {
        ticketId: BigInt(params.id),
        actorUserId: BigInt(req.actor.userId),
        assigneeUserId: BigInt(body.assignee_user_id),
        isAdminBypass,
      },
      req.idempotencyLock,
      req.correlationId,
    );
  }

  @Post("escalations/:id/reopen")
  @HttpCode(HttpStatus.OK)
  @BotIngressClassMeta("C")
  @AllowedContexts("dm")
  @Roles("student")
  @IdempotentCommand("bot")
  async reopenEscalation(
    @Param(new ZodValidationPipe(escalationIdParamSchema)) params: EscalationIdParam,
    @Body(new ZodValidationPipe(reopenEscalationBodySchema)) body: ReopenEscalationBody,
    @Req() req: Request,
  ): Promise<ReopenEscalationResult> {
    if (!req.actor) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing req.actor — BotIngressClassGuard did not resolve actor.",
      });
    }
    if (!req.idempotencyLock) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing idempotencyLock — IdempotencyPreReservationInterceptor did not run.",
      });
    }
    return this.botGatewayIngress.reopenEscalation(
      {
        actorUserId: BigInt(req.actor.userId),
        ticketId: BigInt(params.id),
        followUpText: body.follow_up_text,
      },
      req.idempotencyLock,
      req.correlationId,
    );
  }

  @Post("escalations/:id/resolve")
  @HttpCode(HttpStatus.OK)
  @BotIngressClassMeta("C")
  @AllowedContexts("dm")
  @Roles("student")
  @IdempotentCommand("bot")
  async resolveEscalation(
    @Param(new ZodValidationPipe(escalationIdParamSchema)) params: EscalationIdParam,
    @Req() req: Request,
  ): Promise<ResolveEscalationResult> {
    if (!req.actor) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing req.actor — BotIngressClassGuard did not resolve actor.",
      });
    }
    if (!req.idempotencyLock) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing idempotencyLock — IdempotencyPreReservationInterceptor did not run.",
      });
    }
    return this.botGatewayIngress.resolveEscalation(
      { actorUserId: BigInt(req.actor.userId), ticketId: BigInt(params.id) },
      req.idempotencyLock,
      req.correlationId,
    );
  }

  /** `HNCA_STAFF_ROLES_FOR_ESCALATION` — trainer/mentor/academic_admin đều coi là "staff" cho ownership check §16 `EscalationsService.appendMessage` (cùng union role cho phép ở `@Roles`, trừ `student`). */
  private static readonly STAFF_ROLES_FOR_ESCALATION = ["trainer", "mentor", "academic_admin"];

  @Post("escalations/:id/messages")
  @HttpCode(HttpStatus.CREATED)
  @BotIngressClassMeta("C")
  @AllowedContexts("dm", "staff_operations")
  @Roles("student", "trainer", "mentor")
  @IdempotentCommand("bot")
  async appendEscalationMessage(
    @Param(new ZodValidationPipe(escalationIdParamSchema)) params: EscalationIdParam,
    @Body(new ZodValidationPipe(appendEscalationMessageBodySchema))
    body: AppendEscalationMessageBody,
    @Req() req: Request,
  ): Promise<AppendEscalationMessageResult> {
    if (!req.actor) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing req.actor — BotIngressClassGuard did not resolve actor.",
      });
    }
    if (!req.idempotencyLock) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing idempotencyLock — IdempotencyPreReservationInterceptor did not run.",
      });
    }
    const isStaffActor = req.actor.roles.some((role) =>
      BotGatewayController.STAFF_ROLES_FOR_ESCALATION.includes(role),
    );
    return this.botGatewayIngress.appendEscalationMessage(
      {
        actorUserId: BigInt(req.actor.userId),
        isStaffActor,
        ticketId: BigInt(params.id),
        messageText: body.message_text,
        attachmentKeys: body.attachment_keys,
      },
      req.idempotencyLock,
      req.correlationId,
    );
  }

  @Get("escalations/open")
  @HttpCode(HttpStatus.OK)
  @BotIngressClassMeta("C")
  @AllowedContexts("dm")
  @Roles("student")
  async getOpenEscalations(@Req() req: Request): Promise<GetOpenEscalationsResult> {
    if (!req.actor) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing req.actor — BotIngressClassGuard did not resolve actor.",
      });
    }
    return this.botGatewayIngress.getOpenEscalations({
      actorUserId: BigInt(req.actor.userId),
    });
  }

  @Get("students/upcoming-sessions")
  @HttpCode(HttpStatus.OK)
  @BotIngressClassMeta("C")
  @AllowedContexts("dm", "cohort_group")
  @Roles("student")
  async getUpcomingSessions(
    @Query(new ZodValidationPipe(getUpcomingSessionsQuerySchema))
    query: GetUpcomingSessionsQuery,
    @Req() req: Request,
  ): Promise<GetUpcomingSessionsResult> {
    if (!req.actor) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing req.actor — BotIngressClassGuard did not resolve actor.",
      });
    }
    return this.botGatewayIngress.getUpcomingSessions({
      actorUserId: BigInt(req.actor.userId),
      cohortId: query.cohort_id !== undefined ? BigInt(query.cohort_id) : null,
      limit: query.limit,
    });
  }

  @Get("students/progress")
  @HttpCode(HttpStatus.OK)
  @BotIngressClassMeta("C")
  // CONTRA-15 đóng cho API-BOT-19 (Panda quyết định qua AskUserQuestion, phiên
  // B16): dm-only — progress cá nhân (điểm danh, bài đạt/rớt) không được lộ
  // trong group lớp, cùng lý do riêng tư đã áp cho các route escalation B15.
  @AllowedContexts("dm")
  @Roles("student")
  async getStudentProgress(
    @Query(new ZodValidationPipe(getStudentProgressQuerySchema))
    query: GetStudentProgressQuery,
    @Req() req: Request,
  ): Promise<GetStudentProgressResult> {
    if (!req.actor) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing req.actor — BotIngressClassGuard did not resolve actor.",
      });
    }
    return this.botGatewayIngress.getStudentProgress({
      actorUserId: BigInt(req.actor.userId),
      cohortId: query.cohort_id !== undefined ? BigInt(query.cohort_id) : null,
    });
  }

  @Patch("students/preferences")
  @HttpCode(HttpStatus.OK)
  @BotIngressClassMeta("C")
  // CONTRA-15 đóng cho API-BOT-20 (Panda quyết định qua AskUserQuestion, phiên
  // B16): dm-only — cài đặt thông báo cá nhân, cùng lý do riêng tư API-BOT-19.
  @AllowedContexts("dm")
  @Roles("student")
  @IdempotentCommand("bot")
  async updatePreferences(
    @Body(new ZodValidationPipe(updateNotificationPreferencesBodySchema))
    body: UpdateNotificationPreferencesBody,
    @Req() req: Request,
  ): Promise<UpdatePreferencesResult> {
    if (!req.actor) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing req.actor — BotIngressClassGuard did not resolve actor.",
      });
    }
    if (!req.idempotencyLock) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing idempotencyLock — IdempotencyPreReservationInterceptor did not run.",
      });
    }
    return this.botGatewayIngress.updatePreferences(
      {
        actorUserId: BigInt(req.actor.userId),
        notifyReminders: body.notify_reminders,
        timezone: body.timezone,
        quietHoursEnabled: body.quiet_hours_enabled,
        quietHoursStart: body.quiet_hours_start,
        quietHoursEnd: body.quiet_hours_end,
      },
      req.idempotencyLock,
      req.correlationId,
    );
  }

  @Get("curriculum/resources")
  @HttpCode(HttpStatus.OK)
  @BotIngressClassMeta("C")
  // CONTRA-15 đóng cho API-BOT-21 (Panda quyết định qua AskUserQuestion, phiên
  // B16): dm + cohort_group — tài liệu học là nội dung cả lớp được quyền xem
  // (không phải data cá nhân), cùng policy đã áp cho API-BOT-18 (CTX-03).
  @AllowedContexts("dm", "cohort_group")
  @Roles("student")
  async getLessonResources(
    @Query(new ZodValidationPipe(getLessonResourcesQuerySchema))
    query: GetLessonResourcesQuery,
    @Req() req: Request,
  ): Promise<GetLessonResourcesResult> {
    if (!req.actor) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing req.actor — BotIngressClassGuard did not resolve actor.",
      });
    }
    return this.botGatewayIngress.getLessonResources({
      actorUserId: BigInt(req.actor.userId),
      cohortId: query.cohort_id !== undefined ? BigInt(query.cohort_id) : null,
      sessionOrder: query.session_order,
    });
  }

  @Get("curriculum/:cohort_id/context-cache")
  @HttpCode(HttpStatus.OK)
  @BotIngressClassMeta("C")
  // Route cố ý không có ownership gate (§13 chỉ 404 COHORT_NOT_FOUND) — xem
  // ghi chú tại getLessonResources ở trên. CONTRA-15 đóng cho API-BOT-22
  // (Panda quyết định qua AskUserQuestion, phiên B16): dm + cohort_group +
  // staff_operations — route phục vụ cả 3 role (student/trainer/mentor) nên
  // mở đủ ngữ cảnh mỗi role có thể xuất hiện; dữ liệu trả về (session_number
  // list + hash) không nhạy cảm.
  @AllowedContexts("dm", "cohort_group", "staff_operations")
  @Roles("student", "trainer", "mentor")
  async getContextCacheDigest(
    @Param(new ZodValidationPipe(botCohortIdParamSchema)) params: BotCohortIdParam,
    @Req() req: Request,
  ): Promise<GetContextCacheDigestResult> {
    if (!req.actor) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing req.actor — BotIngressClassGuard did not resolve actor.",
      });
    }
    return this.botGatewayIngress.getContextCacheDigest({
      cohortId: BigInt(params.cohort_id),
    });
  }

  @Get("staff/cohorts/:cohort_id/summary")
  @HttpCode(HttpStatus.OK)
  @BotIngressClassMeta("C")
  @AllowedContexts("staff_operations")
  @Roles("trainer", "mentor", "academic_admin")
  async getStaffCohortSummary(
    @Param(new ZodValidationPipe(botCohortIdParamSchema)) params: BotCohortIdParam,
    @Req() req: Request,
  ): Promise<GetStaffCohortSummaryResult> {
    if (!req.actor) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing req.actor — BotIngressClassGuard did not resolve actor.",
      });
    }
    return this.botGatewayIngress.getStaffCohortSummary({
      actorUserId: BigInt(req.actor.userId),
      cohortId: BigInt(params.cohort_id),
      isAdminBypass: req.actor.roles.some((role) =>
        BotGatewayController.ESCALATION_ADMIN_BYPASS_ROLES.includes(role),
      ),
    });
  }

  /**
   * B-RAG — API-BOT-24 (`docs/spec/07. SPEC-rag.md` v1.1), route Class C cuối
   * cùng, đóng 24/24 Bot Gateway. `@AllowedContexts("dm", "cohort_group")` —
   * CONTRA-15 đóng cho route này (Panda quyết định qua AskUserQuestion,
   * phiên code API-BOT-24): học viên hỏi được cả trong chat riêng lẫn group
   * lớp, bot trả lời đúng nơi đã hỏi (§8.4 "fail closed" không áp dụng ở đây
   * vì đã có quyết định tường minh) — cùng context set với API-BOT-18
   * (không mở `staff_operations`, RAG hiện chỉ phục vụ `student`). KHÔNG
   * `@IdempotentCommand` — Read-only Query Dispatch (§7.1), `Idempotency-Key`
   * header vẫn bắt buộc qua `BotHeaderFormatGuard` (controller-level, mọi
   * route) nhưng không chạm Generic Idempotency Store.
   */
  @Post("rag/query")
  @HttpCode(HttpStatus.OK)
  @BotIngressClassMeta("C")
  @AllowedContexts("dm", "cohort_group")
  @Roles("student")
  async queryRagKnowledge(
    @Body(new ZodValidationPipe(queryRagKnowledgeBodySchema))
    body: QueryRagKnowledgeBody,
    @Req() req: Request,
  ): Promise<QueryRagKnowledgeResult> {
    if (!req.actor) {
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Missing req.actor — BotIngressClassGuard did not resolve actor.",
      });
    }
    return this.botGatewayIngress.queryRagKnowledge({
      actorUserId: BigInt(req.actor.userId),
      cohortId: BigInt(body.cohort_id),
      queryText: body.query_text,
    });
  }
}
