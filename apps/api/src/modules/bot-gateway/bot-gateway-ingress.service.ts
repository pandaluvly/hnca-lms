import { randomUUID } from "node:crypto";
import { Injectable, Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { RepositoryContext } from "../../common/database/base.repository";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { IdempotencyRepository } from "../../common/idempotency/idempotency.repository";
import { sha256Hex } from "../../common/utils/crypto.util";
import type {
  IdempotencyLockContext,
  RawBotActorHeaders,
  ResolvedTelegramContext,
} from "../../common/types/request-context.types";
import { EnrollmentService } from "../enrollment/enrollment.service";
import { CohortsService } from "../cohorts/cohorts.service";
import { CurriculumService } from "../curriculum/curriculum.service";
import { EscalationsService } from "../escalations/escalations.service";
import type {
  AssignEscalationTicketInput,
  AssignEscalationTicketResult,
} from "../escalations/escalation.types";
import { NotificationsService } from "../notifications/notifications.service";
import { RagQueryService } from "../rag/rag-query.service";
import { StorageService } from "../storage/storage.service";
import { SubmissionsService } from "../submissions/submissions.service";
import { UsersService } from "../users/users.service";
import { BotGatewayRepo } from "./bot-gateway.repository";
import type {
  AllowedContextEntry,
  AppendEscalationMessageInput,
  AppendEscalationMessageResult,
  AuthorizeJoinRequestInput,
  AuthorizeJoinRequestResult,
  ClaimUpdateLeaseInput,
  ClaimUpdateLeaseResult,
  CompleteJoinRequestInput,
  CompleteJoinRequestResult,
  CompleteUpdateInput,
  CompleteUpdateResult,
  CreateEscalationInput,
  CreateEscalationResult,
  FailUpdateInput,
  FailUpdateResult,
  GetOpenAssignmentsInput,
  GetOpenAssignmentsResult,
  GetOpenEscalationsInput,
  GetOpenEscalationsResult,
  GetContextCacheDigestInput,
  GetContextCacheDigestResult,
  GetLessonResourcesInput,
  GetLessonResourcesResult,
  GetStaffCohortSummaryInput,
  GetStaffCohortSummaryResult,
  GetStudentProgressInput,
  GetStudentProgressResult,
  GetUpcomingSessionsInput,
  GetUpcomingSessionsResult,
  LinkTelegramAccountIngressInput,
  LinkTelegramAccountIngressResult,
  QueryRagKnowledgeInput,
  QueryRagKnowledgeResult,
  RenewUpdateLeaseInput,
  RenewUpdateLeaseResult,
  ReopenEscalationInput,
  ReopenEscalationResult,
  RequestPresignedUploadInput,
  RequestPresignedUploadResult,
  ResolveEscalationInput,
  ResolveEscalationResult,
  StaffReplyEscalationInput,
  StaffReplyEscalationResult,
  SubmitAssignmentViaBotInput,
  SubmitAssignmentViaBotResult,
  SyncMembershipInput,
  SyncMembershipResult,
  UpdatePreferencesInput,
  UpdatePreferencesResult,
} from "./bot-gateway.types";

/**
 * Application Service duy nhất của `BotGatewayModule` — SPEC-api §12
 * ("Pure Adapter: Zero Business Logic", Exported Application Facades:
 * `BotGatewayIngressService`), phủ 7 command Ingress Class B (§8.2):
 * API-BOT-02..08.
 *
 * API-BOT-02..05 KHÔNG có `@IdempotentCommand(...)` ở Controller (Protocol
 * CAS Lease Fencing tự vận hành trên `telegram_update_receipts`, §7 branch
 * B: "Skip generic idempotency_records Phase 1/2") — mỗi method wrap 1
 * `prisma.$transaction` cho phần domain write (§7 branch B: "Run
 * TelegramUpdateReceipt lease/fencing transaction only").
 *
 * API-BOT-06..08 CÓ `@IdempotentCommand("bot")` (Mechanism "Generic
 * Idempotency Store", §13.2) — interceptor lo Phase 1 (pre-reservation).
 * Phase 2 tách 2 bước đúng thứ tự 6-bước literal của §7 Request Lifecycle
 * (branch A): `IdempotencyRepository.verifyLock(tx, ...)` gọi SỚM (bước 1,
 * TRƯỚC domain checks/business writes, fail-fast nếu lock mất hiệu lực) và
 * `IdempotencyRepository.verifyAndComplete(tx, ...)` gọi Ở CUỐI (bước 5,
 * SAU business writes, ngay trước COMMIT — tự verify lại lần nữa trước khi
 * UPDATE `completed`). Bug thật phát hiện qua review_diff: lượt 1 thiếu cả
 * 2 bước (record `idempotency_records` không bao giờ `completed`); lượt 4
 * chỉ có bước cuối, thiếu bước verify sớm (trái thứ tự §7 dù an toàn nhờ
 * transaction rollback).
 *
 * "Pure Adapter" áp dụng cho cross-module read: `telegram_accounts`
 * (UsersModule) và `enrollments` (EnrollmentModule) KHÔNG được query trực
 * tiếp — luôn qua `UsersService`/`EnrollmentService` (§12 "Read-only
 * Dependencies: All Domain Facades"). 5 bảng còn lại (`telegram_contexts`,
 * `telegram_chat_memberships`, `telegram_update_receipts`,
 * `bot_interactions`, `telegram_join_requests`) do chính module này sở hữu
 * — đọc/ghi thẳng qua `BotGatewayRepo`.
 */
@Injectable()
export class BotGatewayIngressService {
  private readonly logger = new Logger(BotGatewayIngressService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly botGatewayRepo: BotGatewayRepo,
    private readonly usersService: UsersService,
    private readonly enrollmentService: EnrollmentService,
    private readonly storageService: StorageService,
    private readonly submissionsService: SubmissionsService,
    private readonly escalationsService: EscalationsService,
    private readonly idempotencyRepo: IdempotencyRepository,
    private readonly cohortsService?: CohortsService,
    private readonly curriculumService?: CurriculumService,
    private readonly notificationsService?: NotificationsService,
    private readonly ragQueryService?: RagQueryService,
  ) {}

  // -------------------------------------------------------------------
  // API-BOT-01: Bootstrap Account Link
  // -------------------------------------------------------------------

  /**
   * Route KHÔNG resolve `req.actor` (Ingress Class A — Bootstrap Exception,
   * §8.2: "KHÔNG yêu cầu telegram_accounts tồn tại trước"). App Service của
   * PHẦN GHI cốt lõi là `UsersService.linkTelegramAccount` (đúng tên §13.2)
   * — hàm NÀY (`BotGatewayIngressService`, "Pure Adapter" với quyền đọc
   * "All Domain Facades", §12) mở transaction, chạy Idempotency Phase 1/2
   * (§9.2/§9.3, cùng cơ chế API-BOT-06..08), và lắp thêm `allowed_contexts`
   * bằng `EnrollmentService`/`BotGatewayRepo` — 2 phụ thuộc mà `UsersModule`
   * không được import (§12 "Read-only Dependencies: None"). Cùng shape với
   * `EnrollmentService.refundEnrollment` gọi `CommercialService
   * .createFullRefund(tx, ...)`, chỉ đảo vai trò module ngoài/trong.
   */
  async linkTelegramAccount(
    input: LinkTelegramAccountIngressInput,
    idempotencyLock: IdempotencyLockContext,
  ): Promise<LinkTelegramAccountIngressResult> {
    return this.prisma.$transaction(async (tx) => {
      // §7 bước 1 — verify SỚM, xem docstring ở `authorizeJoinRequest`.
      await this.idempotencyRepo.verifyLock(tx, {
        serviceName: "bot",
        route: idempotencyLock.route,
        idempotencyKey: idempotencyLock.idempotencyKey,
        lockToken: idempotencyLock.lockToken,
        lockGeneration: idempotencyLock.lockGeneration,
        requestHash: idempotencyLock.requestHash,
      });

      const linked = await this.usersService.linkTelegramAccount(tx, {
        linkToken: input.linkToken,
        telegramUserId: input.telegramUserId,
        telegramUsername: input.telegramUsername,
      });

      // B-TG-CTX (Việc 4, `.ai/PLAN-telegram-contexts-write-path.md §1`) —
      // ghi `he_thong.telegram_contexts (context_type='dm')` NGAY SAU khi
      // link account thành công, CÙNG transaction `tx`. Đặt ở đây (không
      // phải trong `UsersService`) vì `telegram_contexts` thuộc Ownership
      // Matrix của `BotGatewayModule` (§12) — `UsersModule` không có quyền
      // ghi bảng module khác. Telegram Bot API: chat riêng tư có
      // `chat.id === user.id`, nên `telegramChatId` truyền vào chính là
      // `input.telegramUserId`, `messageThreadId` luôn `0` (root, không
      // phải forum topic). Gọi cả ở nhánh Idempotent Reopen (upsert, không
      // ném lỗi nếu row đã tồn tại — xem docstring `upsertDmContext`).
      await this.botGatewayRepo.upsertDmContext(
        { telegramChatId: input.telegramUserId, messageThreadId: 0n },
        { tx },
      );

      // `allowed_contexts` — xem docstring `AllowedContextEntry` cho phạm
      // vi derivation (CHỈ `cohort_group` của active enrollments; forum
      // context CONTRA-PENDING, không tự sáng tác predicate).
      const activeCohorts = await this.enrollmentService.listActiveEnrollmentCohorts(
        tx,
        linked.userId,
      );
      const cohortIds = activeCohorts.map((c) => c.cohortId);
      const contexts = await this.botGatewayRepo.findCohortGroupContextsByCohortIds(
        cohortIds,
        { tx },
      );
      const cohortCodeById = new Map(
        activeCohorts.map((c) => [c.cohortId.toString(), c.cohortCode]),
      );
      const allowedContexts: AllowedContextEntry[] = contexts.map((context) => {
        // `title` nullable ở DDL (migration 007 §A3) — fallback về
        // `cohort_code` thay vì chuỗi rỗng, tránh trả field trống vô nghĩa
        // cho client trong khi vẫn giữ đúng type `title: string` §13.2.
        const cohortCode = cohortCodeById.get(context.cohortId.toString()) ?? "";
        return {
          cohort_id: Number(context.cohortId),
          cohort_code: cohortCode,
          telegram_chat_id: Number(context.telegramChatId),
          context_type: "cohort_group" as const,
          title: context.title ?? cohortCode,
        };
      });

      const result: LinkTelegramAccountIngressResult = {
        success: true,
        user_id: Number(linked.userId),
        ho_ten: linked.hoTen,
        email: linked.email,
        allowed_contexts: allowedContexts,
      };

      // Phase 2 (§9.3) — xem docstring ở `authorizeJoinRequest`.
      await this.idempotencyRepo.verifyAndComplete(tx, {
        serviceName: "bot",
        route: idempotencyLock.route,
        idempotencyKey: idempotencyLock.idempotencyKey,
        lockToken: idempotencyLock.lockToken,
        lockGeneration: idempotencyLock.lockGeneration,
        requestHash: idempotencyLock.requestHash,
        responseStatus: 200,
        responseBody: result,
      });

      return result;
    });
  }

  // -------------------------------------------------------------------
  // API-BOT-02: Claim Ingress Update Lease
  // -------------------------------------------------------------------

  /**
   * QUAN TRỌNG (bug thật phát hiện qua review_diff B12 lượt 1): KHÔNG được
   * bắt `P2002` rồi tiếp tục query trên CÙNG `tx` — một khi một statement
   * trong Postgres transaction lỗi (kể cả unique violation Prisma dịch
   * thành P2002), cả transaction đó chuyển trạng thái "aborted", MỌI câu
   * lệnh tiếp theo trên đúng connection/transaction đó sẽ lỗi
   * "current transaction is aborted". Sửa: tách THÀNH 2 `$transaction`
   * riêng — lần INSERT đầu (có thể lỗi P2002) và nhánh xử lý conflict
   * (đọc + có thể reclaim) chạy trên 2 transaction Postgres khác nhau.
   * Prisma tự rollback transaction đầu khi callback throw, nên transaction
   * thứ hai luôn bắt đầu sạch.
   */
  async claimUpdateLease(
    input: ClaimUpdateLeaseInput,
  ): Promise<ClaimUpdateLeaseResult> {
    const newExpiresAt = new Date(Date.now() + input.leaseTtlMs);

    try {
      const created = await this.prisma.$transaction((tx) =>
        this.botGatewayRepo.createReceipt(
          {
            updateId: input.updateId,
            handlerName: input.updateType,
            leaseExpiresAt: newExpiresAt,
          },
          { tx },
        ),
      );
      return {
        status: "granted" as const,
        lease_token: created.leaseToken,
        lease_generation: Number(created.leaseGeneration),
        expires_at: created.leaseExpiresAt.toISOString(),
      };
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      ) {
        // `update_id` đã tồn tại — đã claim trước đó (còn sống, đã xong,
        // hoặc lease hết hạn chưa ai reclaim). Không phải nhánh nghiệp vụ
        // hiếm: mọi lần Bot retry claim() cho cùng update_id đi qua đây.
        // Transaction MỚI, KHÔNG tái dùng transaction vừa lỗi ở trên.
        return this.prisma.$transaction((tx) =>
          this.handleClaimConflict(input.updateId, newExpiresAt, { tx }),
        );
      }
      throw err;
    }
  }

  private async handleClaimConflict(
    updateId: bigint,
    newExpiresAt: Date,
    ctx: Required<RepositoryContext>,
  ): Promise<ClaimUpdateLeaseResult> {
    const existing = await this.botGatewayRepo.findReceipt(updateId, ctx);
    if (!existing) {
      // Không thể xảy ra: P2002 vừa xảy ra trên đúng PK này ở transaction
      // trước đó — phòng vệ type narrowing, không phải nhánh thật.
      throw new HncaException({
        code: "INTERNAL_SERVER_ERROR",
        message: "Receipt row disappeared between INSERT conflict and SELECT.",
      });
    }

    if (existing.status !== "processing") {
      // completed / ignored / dead_letter — update này ĐÃ được xử lý xong ở
      // một lần claim trước, báo Bot dừng lại (Fast ACK Ignore, §13.2).
      return { status: "ignore" as const };
    }

    if (existing.leaseExpiresAt.getTime() > Date.now()) {
      // Lease còn sống, do một worker khác (hoặc chính request khác của
      // cùng Bot) đang giữ — API-BOT-02 chỉ freeze DUY NHẤT `409 LEASE_LOST`
      // làm error code (§13.2), tái dùng cho cả nhánh "chưa từng có lease"
      // lẫn "mất lease" vì không có code nào khác được đóng băng cho route
      // này (không tự sáng tác — cùng nguyên tắc B7-B11).
      throw new HncaException({
        code: "LEASE_LOST",
        message: "Update is currently claimed by another worker.",
      });
    }

    // Lease hết hạn -> CAS Reclaim, khớp đúng `leaseGeneration` cũ.
    const newLeaseToken = randomUUID();
    const reclaimed = await this.botGatewayRepo.reclaimExpiredLease(
      updateId,
      existing.leaseGeneration,
      { leaseToken: newLeaseToken, leaseExpiresAt: newExpiresAt },
      ctx,
    );
    if (reclaimed !== 1) {
      this.logger.warn(
        `claimUpdateLease: reclaim CAS affected 0 rows for updateId=${updateId} — lost race with another reclaimer.`,
      );
      throw new HncaException({
        code: "LEASE_LOST",
        message: "Lease reclaim lost a race with another worker.",
      });
    }

    return {
      status: "granted" as const,
      lease_token: newLeaseToken,
      lease_generation: Number(existing.leaseGeneration) + 1,
      expires_at: newExpiresAt.toISOString(),
    };
  }

  // -------------------------------------------------------------------
  // API-BOT-03: Renew Ingress Update Lease
  // -------------------------------------------------------------------

  /**
   * Fencing CHỈ bằng (`leaseToken`, `leaseGeneration`) khớp đúng — KHÔNG
   * cộng thêm điều kiện "lease chưa hết hạn". Lý do: reclaim (duy nhất nơi
   * `leaseGeneration` bị tăng) là "lazy" (§2.4 cross-core: "Theo request",
   * không có sweep nền cho `telegram_update_receipts` ngoài cron 5m dự
   * phòng) — nếu chưa ai *thật sự* tranh chấp claim lại `update_id` này,
   * generation vẫn nguyên vẹn dù đã trễ hạn vài giây, và cho phép renew tự
   * hồi phục là đúng tinh thần fencing token protocol chuẩn (token/
   * generation khớp = an toàn, hết hạn chỉ là gợi ý liveness). Quyết định
   * đọc từ §2.4 + chuẩn fencing-token, không phải suy đoán tuỳ tiện — ghi
   * nhận ở đây để Panda xác nhận lại nếu cần siết chặt hơn.
   */
  async renewUpdateLease(
    input: RenewUpdateLeaseInput,
  ): Promise<RenewUpdateLeaseResult> {
    return this.prisma.$transaction(async (tx) => {
      const newExpiresAt = new Date(Date.now() + input.extendTtlMs);
      const affected = await this.botGatewayRepo.renewLease(
        input.updateId,
        input.leaseToken,
        input.leaseGeneration,
        newExpiresAt,
        { tx },
      );
      if (affected !== 1) {
        this.logger.warn(
          `renewUpdateLease: CAS affected 0 rows for updateId=${input.updateId} — lease token/generation mismatch or already completed.`,
        );
        throw new HncaException({
          code: "LEASE_LOST",
          message: "Lease no longer valid (token/generation mismatch or already completed).",
        });
      }
      return { status: "renewed" as const, expires_at: newExpiresAt.toISOString() };
    });
  }

  // -------------------------------------------------------------------
  // API-BOT-04: Complete Ingress Update
  // -------------------------------------------------------------------

  async completeUpdate(
    input: CompleteUpdateInput,
    actorHeaders: RawBotActorHeaders,
    correlationId: string | undefined,
  ): Promise<CompleteUpdateResult> {
    return this.prisma.$transaction(async (tx) => {
      const affected = await this.botGatewayRepo.completeReceipt(
        input.updateId,
        input.leaseToken,
        input.leaseGeneration,
        { tx },
      );
      if (affected !== 1) {
        this.logger.warn(
          `completeUpdate: CAS affected 0 rows for updateId=${input.updateId} — lease token/generation mismatch or already completed.`,
        );
        throw new HncaException({
          code: "LEASE_LOST",
          message: "Lease no longer valid at completion time.",
        });
      }

      // bot_interactions — Class B KHÔNG resolve actor (§8.2), userId=null
      // là ĐÚNG theo thiết kế (cột nullable riêng cho case này, migration
      // 007 §A6). telegramUserId/ChatId/messageThreadId lấy từ envelope
      // X-Bot-Actor-* (bắt buộc mọi request Bot Gateway, §8.2 bước 2) —
      // KHÔNG có trong body DTO của route này.
      //
      // Zero Raw BTVN invariant (bug thật phát hiện qua review_diff B12 —
      // lượt 1 bắt `summary_content`, lượt 3 chỉ ra cắt độ dài rồi đặt vào
      // `intent_classified` VẪN là lộ đường: `execution_summary.action` là
      // chuỗi DO CLIENT (Bot) tự chọn, KHÔNG validate nội dung ở Zod (chỉ
      // `z.string()`, không enum/pattern nào được SPEC đóng băng) — không
      // có cách "cắt bớt cho an toàn", vì không có gì đảm bảo giới hạn
      // nào là đủ. Sửa triệt để: KHÔNG persist `action` ở BẤT KỲ cột nào
      // của `bot_interactions`. `interactionType: "system_event"` đã đủ
      // phân loại row này; `intent_classified` để `null` (cột nullable,
      // migration 007 §A6) thay vì suy đoán cách "làm sạch" input không
      // được SPEC quy định.
      await this.botGatewayRepo.createBotInteraction(
        {
          telegramUserId: BigInt(actorHeaders.telegramUserId),
          telegramChatId: BigInt(actorHeaders.telegramChatId),
          messageThreadId: BigInt(actorHeaders.messageThreadId),
          interactionType: "system_event",
          intentClassified: null,
          summaryContent: `Ingress update ${input.updateId.toString()} completed.`,
          // DTO chỉ có `tokens_used` gộp (không tách prompt/completion) —
          // CONTRA-PENDING: chưa SPEC nào đóng băng cách tách. Gán nguyên
          // vào `completion_tokens`, để `prompt_tokens=0` (default DDL) —
          // không tự bịa cách chia, xem checkpoint B12 §CONTRA-PENDING.
          promptTokens: 0,
          completionTokens: input.executionSummary.tokensUsed,
          latencyMs: input.executionSummary.latencyMs,
          correlationId: correlationId ?? randomUUID(),
        },
        { tx },
      );

      return { success: true as const, status: "completed" as const };
    });
  }

  // -------------------------------------------------------------------
  // API-BOT-05: Fail Ingress Update
  // -------------------------------------------------------------------

  async failUpdate(input: FailUpdateInput): Promise<FailUpdateResult> {
    return this.prisma.$transaction(async (tx) => {
      // `input.errorMessage` (DTO `z.string()` trần, client-controlled) CHỈ
      // được NHẬN từ Bot theo contract §13.2 — KHÔNG được persist ở BẤT KỲ
      // đâu. Bug thật phát hiện qua review_diff B12: lượt 4 "sanitize" bằng
      // cắt 500 ký tự + gộp control char rồi ghi vào
      // `telegram_update_receipts.error_details`, nhưng lượt 5 chỉ ra nội
      // dung printable do client kiểm soát (có thể nhúng token, presigned
      // URL, raw BTVN...) vẫn còn nguyên — trái §11.4 Zero-Sensitive Logging
      // và DDL "Sanitized metadata only — KHÔNG chứa nội dung tin nhắn"
      // (migration 007 dòng 139). Cùng cách xử lý triệt để đã áp dụng cho
      // `bot_interactions.intent_classified`/`action` ở lượt 3: không có
      // ngưỡng "cắt bớt cho an toàn" nào chứng minh được là đủ, nên bỏ hẳn
      // thay vì cố làm sạch thêm — xem docstring `BotGatewayRepo.failReceipt`.
      const affected = await this.botGatewayRepo.failReceipt(
        input.updateId,
        input.leaseToken,
        input.leaseGeneration,
        { failureMode: input.failureMode },
        { tx },
      );
      if (affected !== 1) {
        this.logger.warn(
          `failUpdate: CAS affected 0 rows for updateId=${input.updateId} — lease token/generation mismatch or already completed.`,
        );
        throw new HncaException({
          code: "LEASE_LOST",
          message: "Lease no longer valid at fail time.",
        });
      }
      // Response `status` phản ánh failureMode (input), KHÔNG phải giá trị
      // cột `status` DB — CHECK constraint `telegram_update_receipts.status`
      // (migration 007 dòng 129-130) KHÔNG có literal 'retry' (xem docstring
      // `BotGatewayRepo.failReceipt`).
      return { success: true as const, status: input.failureMode };
    });
  }

  // -------------------------------------------------------------------
  // API-BOT-06: Authorize Join Request
  // -------------------------------------------------------------------

  async authorizeJoinRequest(
    input: AuthorizeJoinRequestInput,
    idempotencyLock: IdempotencyLockContext,
  ): Promise<AuthorizeJoinRequestResult> {
    return this.prisma.$transaction(async (tx) => {
      // §7 Request Lifecycle bước 1 ("SELECT idempotency row FOR UPDATE +
      // fence verify") — verify SỚM, TRƯỚC domain checks/business writes
      // (bug thật phát hiện qua review_diff B12 lượt 4: verify chỉ chạy
      // MỘT LẦN ở cuối, trái thứ tự 6-bước §7). `verifyAndComplete` ở cuối
      // vẫn tự verify lại lần nữa trước khi UPDATE — xem docstring
      // `IdempotencyRepository.verifyLock`.
      await this.idempotencyRepo.verifyLock(tx, {
        serviceName: "bot",
        route: idempotencyLock.route,
        idempotencyKey: idempotencyLock.idempotencyKey,
        lockToken: idempotencyLock.lockToken,
        lockGeneration: idempotencyLock.lockGeneration,
        requestHash: idempotencyLock.requestHash,
      });

      const context = await this.botGatewayRepo.findCohortGroupContextByChatId(
        input.telegramChatId,
        { tx },
      );

      let decision: "approve" | "decline" = "decline";
      let reason: string;
      let resolvedUserId: bigint | null = null;
      let resolvedCohortId: bigint | null = null;

      // `isActive: false` PHẢI xử lý y hệt "không có context" (bug thật
      // phát hiện qua review_diff Việc 4 — xem docstring
      // `findCohortGroupContextByChatId`): group đã bị thu hồi/replace
      // (`replace_existing:true`) không được auto-approve join request cũ.
      if (
        !context ||
        !context.isActive ||
        context.contextType !== "cohort_group" ||
        context.cohortId === null
      ) {
        // "Normal authorization denial ... MUST remain HTTP 200 with
        // decision: decline; negative reason vocabulary is not invented
        // here" (§13.2) — nghĩa là `reason` là chuỗi mô tả tự do bên trong
        // body 200, KHÔNG phải `HncaErrorCode` — không cần đăng ký vào
        // Error Vocabulary §11.2.
        reason = "NO_COHORT_CONTEXT";
      } else {
        const resolution = await this.usersService.resolveBotActorByTelegramUserId(
          input.telegramUserId,
        );
        if (resolution.status === "not_linked") {
          reason = "TELEGRAM_ACCOUNT_NOT_LINKED";
        } else if (resolution.status === "deactivated") {
          // LỖ HỔNG ĐÓNG 07/09/2026, và đây là chỗ nặng nhất của nó: trước đây `is_active` không
          // được đọc ở đâu trên đường bot, nên một học viên ĐÃ BỊ VÔ HIỆU HOÁ mà còn enrollment
          // `active` vẫn đi thẳng xuống nhánh `approve` — tức vẫn được DUYỆT VÀO NHÓM Telegram
          // của lớp.
          //
          // Từ chối bằng `decline` trong body 200, KHÔNG ném lỗi HTTP: §13.2 nói rõ "Normal
          // authorization denial MUST remain HTTP 200 with decision: decline". `reason` là chuỗi
          // mô tả tự do bên trong body, KHÔNG phải `HncaErrorCode`, nên không cần đăng ký vào
          // Error Vocabulary §11.2 — cùng lập luận đã ghi cho `NO_COHORT_CONTEXT` ngay trên.
          reason = "ACCOUNT_DEACTIVATED";
        } else {
          const actor = resolution.actor;
          const hasActive = await this.enrollmentService.hasActiveEnrollment(
            tx,
            BigInt(actor.userId),
            context.cohortId,
          );
          if (!hasActive) {
            reason = "NO_ACTIVE_ENROLLMENT";
          } else {
            decision = "approve";
            // Khớp NGUYÊN VĂN ví dụ response ở SPEC-cross-core-bot.md
            // (dòng ~364: "reason": "ACTIVE_ENROLLMENT_VERIFIED").
            reason = "ACTIVE_ENROLLMENT_VERIFIED";
            resolvedUserId = BigInt(actor.userId);
            resolvedCohortId = context.cohortId;
          }
        }
      }

      const decisionNonce = randomUUID();
      const decisionNonceHash = sha256Hex(decisionNonce);

      let created: { id: bigint };
      try {
        created = await this.botGatewayRepo.createJoinRequest(
          {
            telegramUpdateId: input.telegramUpdateId,
            telegramUserId: input.telegramUserId,
            telegramChatId: input.telegramChatId,
            userId: resolvedUserId,
            cohortId: resolvedCohortId,
            decision,
            decisionNonceHash,
            decisionReason: reason,
          },
          { tx },
        );
      } catch (err) {
        if (
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === "P2002"
        ) {
          // `telegram_update_id` (UNIQUE) trùng — backstop hiếm khi Bot gửi
          // 2 Idempotency-Key khác nhau cho CÙNG update Telegram thật (bug
          // phía Bot, generic idempotency store ở trên không bắt được vì
          // khác key). §13.2 không freeze error code riêng cho case này —
          // tái dùng `CONCURRENT_REQUEST_IN_PROGRESS` (đã có §11.2, gần
          // nghĩa nhất: "một request khác cho cùng việc này đang/đã xảy
          // ra"). CONTRA-PENDING — ghi nhận, không tự sáng tác code mới.
          // KHÔNG tiếp tục query trên `tx` này sau đây — throw ngay, cùng
          // fix áp dụng ở `claimUpdateLease` (transaction đã abort).
          this.logger.warn(
            `authorizeJoinRequest: unique violation on telegram_update_id=${input.telegramUpdateId} — different Idempotency-Key for same Telegram update (race or Bot bug).`,
          );
          throw new HncaException({
            code: "CONCURRENT_REQUEST_IN_PROGRESS",
            message: "A join-request authorization for this Telegram update already exists.",
          });
        }
        throw err;
      }

      // snake_case + `number` (KHÔNG `string`) — khớp literal Response
      // Schema SPEC-api §13.2 (xem docstring `AuthorizeJoinRequestResult`).
      const result: AuthorizeJoinRequestResult = {
        decision,
        reason,
        join_request_id: Number(created.id),
        decision_nonce: decisionNonce,
        ...(resolvedUserId !== null ? { user_id: Number(resolvedUserId) } : {}),
        ...(resolvedCohortId !== null ? { cohort_id: Number(resolvedCohortId) } : {}),
      };

      // Phase 2 (§9.3) — BẮT BUỘC gọi trong CÙNG transaction, ngay trước
      // COMMIT (bug thật phát hiện qua review_diff B12 lượt 1: thiếu bước
      // này). `responseBody` lưu NGUYÊN VĂN response trả về client, để
      // replay sau này (`interceptor` Phase 1) trả đúng response gốc.
      await this.idempotencyRepo.verifyAndComplete(tx, {
        serviceName: "bot",
        route: idempotencyLock.route,
        idempotencyKey: idempotencyLock.idempotencyKey,
        lockToken: idempotencyLock.lockToken,
        lockGeneration: idempotencyLock.lockGeneration,
        requestHash: idempotencyLock.requestHash,
        responseStatus: 200,
        responseBody: result,
      });

      return result;
    });
  }

  // -------------------------------------------------------------------
  // API-BOT-07: Complete Join Request Execution
  // -------------------------------------------------------------------

  async completeJoinRequest(
    input: CompleteJoinRequestInput,
    idempotencyLock: IdempotencyLockContext,
  ): Promise<CompleteJoinRequestResult> {
    return this.prisma.$transaction(async (tx) => {
      // §7 bước 1 — verify SỚM, xem docstring ở `authorizeJoinRequest`.
      await this.idempotencyRepo.verifyLock(tx, {
        serviceName: "bot",
        route: idempotencyLock.route,
        idempotencyKey: idempotencyLock.idempotencyKey,
        lockToken: idempotencyLock.lockToken,
        lockGeneration: idempotencyLock.lockGeneration,
        requestHash: idempotencyLock.requestHash,
      });

      // `SELECT ... FOR UPDATE` (KHÔNG `findJoinRequestById` thường) — §18
      // Row-Lock Matrix đóng băng "Telegram Join Complete" phải lock
      // `lop_hoc.telegram_join_requests` (bug thật phát hiện qua
      // review_diff B12 lượt 4).
      const joinRequest = await this.botGatewayRepo.lockJoinRequestForUpdate(
        input.joinRequestId,
        { tx },
      );

      // "Không tìm thấy" gộp chung với "hash không khớp" vào
      // `INVALID_DECISION_NONCE` — §13.2 chỉ freeze đúng 2 code cho route
      // này (`400 ACTION_MISMATCH_WITH_DECISION`, `403
      // INVALID_DECISION_NONCE`), không có 404 riêng — cùng nguyên tắc B10
      // SUB-IDOR-01 / B11 FORM_CLOSED (0 kết quả -> mã từ chối chung).
      if (!joinRequest || sha256Hex(input.decisionNonce) !== joinRequest.decisionNonceHash) {
        throw new HncaException({
          code: "INVALID_DECISION_NONCE",
          message: "Join request not found or decision_nonce does not match.",
        });
      }

      if (joinRequest.decision !== input.actionExecuted) {
        throw new HncaException({
          code: "ACTION_MISMATCH_WITH_DECISION",
          message: `action_executed ("${input.actionExecuted}") does not match the frozen decision ("${joinRequest.decision}").`,
        });
      }

      const affected = await this.botGatewayRepo.markJoinRequestExecuted(
        input.joinRequestId,
        input.executionStatus,
        { tx },
      );
      if (affected !== 1) {
        // CAS chống complete 2 lần — không có code riêng, tái dùng
        // `CONCURRENT_REQUEST_IN_PROGRESS` cùng lý do nhánh P2002 ở
        // `authorizeJoinRequest`.
        this.logger.warn(
          `completeJoinRequest: CAS affected 0 rows for joinRequestId=${input.joinRequestId} — already executed.`,
        );
        throw new HncaException({
          code: "CONCURRENT_REQUEST_IN_PROGRESS",
          message: "This join request has already been executed.",
        });
      }

      let membershipStatus: "member" | "rejected" = "rejected";
      if (input.actionExecuted === "approve" && input.executionStatus === "executed_success") {
        if (joinRequest.userId === null) {
          // Không thể xảy ra: decision='approve' CHỈ được set ở
          // authorizeJoinRequest() khi actor đã resolve (userId non-null) —
          // phòng vệ type narrowing, không phải nhánh nghiệp vụ thật.
          throw new HncaException({
            code: "INTERNAL_SERVER_ERROR",
            message: "Approved join request is missing userId.",
          });
        }
        await this.botGatewayRepo.upsertMembership(
          {
            userId: joinRequest.userId,
            telegramChatId: joinRequest.telegramChatId,
            membershipStatus: "member",
          },
          { tx },
        );
        membershipStatus = "member";
      }
      // `action_executed='decline'` HOẶC `execution_status='executed_failed'`
      // -> KHÔNG ghi `telegram_chat_memberships` (Bot không thật sự thêm
      // được user vào group hoặc quyết định là decline) — response
      // `membership_status` chỉ có 2 giá trị theo §13.2, "rejected" là giá
      // trị an toàn nhất cho nhánh "không phải member" (kể cả
      // executed_failed, dù ngữ nghĩa gốc là "thất bại" chứ không hẳn "bị
      // từ chối"). CONTRA-PENDING — §13.2 không có field thứ 3 kiểu
      // "failed", ghi nhận cho Panda/SPEC đóng băng rõ hơn nếu cần phân
      // biệt UI.

      const result: CompleteJoinRequestResult = {
        success: true,
        membership_status: membershipStatus,
      };

      // Phase 2 (§9.3) — xem docstring ở `authorizeJoinRequest`.
      await this.idempotencyRepo.verifyAndComplete(tx, {
        serviceName: "bot",
        route: idempotencyLock.route,
        idempotencyKey: idempotencyLock.idempotencyKey,
        lockToken: idempotencyLock.lockToken,
        lockGeneration: idempotencyLock.lockGeneration,
        requestHash: idempotencyLock.requestHash,
        responseStatus: 200,
        responseBody: result,
      });

      return result;
    });
  }

  // -------------------------------------------------------------------
  // API-BOT-08: Membership Status Sync
  // -------------------------------------------------------------------

  async syncMembership(
    input: SyncMembershipInput,
    idempotencyLock: IdempotencyLockContext,
  ): Promise<SyncMembershipResult> {
    return this.prisma.$transaction(async (tx) => {
      // §7 bước 1 — verify SỚM, xem docstring ở `authorizeJoinRequest`.
      await this.idempotencyRepo.verifyLock(tx, {
        serviceName: "bot",
        route: idempotencyLock.route,
        idempotencyKey: idempotencyLock.idempotencyKey,
        lockToken: idempotencyLock.lockToken,
        lockGeneration: idempotencyLock.lockGeneration,
        requestHash: idempotencyLock.requestHash,
      });

      const resolution = await this.usersService.resolveBotActorByTelegramUserId(
        input.telegramUserId,
      );
      // Tài khoản bị vô hiệu hoá đi CHUNG nhánh với người lạ (đóng lỗ `is_active` 07/09/2026):
      // cả hai đều là "không có ai hợp lệ để gắn membership vào". Giữ nguyên hợp đồng CONTRA-11
      // (`200 {success:true, updated:false}`, không bịa 404) thay vì đẻ một mã lỗi mới cho một
      // route SYNC NỘI BỘ mà không ai đọc câu trả lời — người gọi là Bot Gateway backend, không
      // phải học viên.
      const actor = resolution.status === "ok" ? resolution.actor : null;

      let result: SyncMembershipResult;
      if (!actor) {
        // CONTRA-11 (đóng 2026-08-21, cập nhật copy 2026-08-22 — Panda
        // quyết định): unknown-user vẫn là no-op ở tầng ghi dữ liệu, KHÔNG
        // phải lỗi — trả `200 {success:true, updated:false}`, cùng tinh
        // thần "không tự bịa 404" đã ghi ở SPEC-api §11.3 Error Register
        // ("CONTRA-11: no lower-spec invented 404") và cùng cách
        // API-BOT-06 xử lý người lạ (200 decline, không 401/403). KHÔNG
        // lock/upsert `telegram_chat_memberships` — không có user nào để
        // gắn membership vào.
        //
        // `message` (thêm 2026-08-22): route này là API sync NỘI BỘ (Bot
        // Gateway backend gọi hnca-api khi Telegram báo membership đổi) —
        // KHÔNG phải bot trả lời trực tiếp trong chat cho user lạ, nên
        // hnca-api KHÔNG tự gửi tin nhắn Telegram nào ở đây. Field này chỉ
        // là thông điệp liên hệ hỗ trợ đặt sẵn trong response, để Bot
        // Gateway (nơi thật sự có kênh chat) TUỲ CHỌN relay lại nếu sau
        // này cần — chưa có cơ chế relay thật, đây là placeholder theo
        // yêu cầu Panda, có thể đổi khi có luồng chat thật.
        result = {
          success: true,
          updated: false,
          message: "Vui lòng liên hệ đội ngũ hỗ trợ.",
        };
      } else {
        // §18 Row-Lock Matrix đóng băng "Telegram Membership Sync" phải lock
        // `he_thong.telegram_chat_memberships` (bug thật phát hiện qua
        // review_diff B12 lượt 4) — xem docstring
        // `BotGatewayRepo.lockMembershipRowIfExists`.
        await this.botGatewayRepo.lockMembershipRowIfExists(
          BigInt(actor.userId),
          input.telegramChatId,
          { tx },
        );

        // `raw_telegram_status` (input) chỉ để log/observability phía Bot —
        // KHÔNG có cột tương ứng ở `telegram_chat_memberships` (migration
        // 007 §A4 chỉ có `membership_status`), không persist.
        await this.botGatewayRepo.upsertMembership(
          {
            userId: BigInt(actor.userId),
            telegramChatId: input.telegramChatId,
            membershipStatus: input.newStatus,
          },
          { tx },
        );

        result = { success: true, updated: true };
      }

      // Phase 2 (§9.3) — xem docstring ở `authorizeJoinRequest`.
      await this.idempotencyRepo.verifyAndComplete(tx, {
        serviceName: "bot",
        route: idempotencyLock.route,
        idempotencyKey: idempotencyLock.idempotencyKey,
        lockToken: idempotencyLock.lockToken,
        lockGeneration: idempotencyLock.lockGeneration,
        requestHash: idempotencyLock.requestHash,
        responseStatus: 200,
        responseBody: result,
      });

      return result;
    });
  }

  // -------------------------------------------------------------------
  // API-BOT-09: Request Presigned Upload for BTVN
  // -------------------------------------------------------------------

  /**
   * Enrollment check (`403 NOT_ENROLLED`) chạy Ở ĐÂY (orchestrator), KHÔNG
   * trong `StorageService` — `StorageModule` không có quyền đọc `enrollments`
   * (§12 Ownership Matrix), cùng cách B13 tách `UsersService`/
   * `EnrollmentService`. Idempotency Phase 1/2 CÙNG transaction với write
   * `upload_intents` (cùng pattern mọi route Generic Idempotent Command
   * khác) — `StorageService.createUploadIntent` nhận `tx` bắt buộc.
   */
  async requestPresignedUpload(
    input: RequestPresignedUploadInput,
    idempotencyLock: IdempotencyLockContext,
  ): Promise<RequestPresignedUploadResult> {
    return this.prisma.$transaction(async (tx) => {
      await this.idempotencyRepo.verifyLock(tx, {
        serviceName: "bot",
        route: idempotencyLock.route,
        idempotencyKey: idempotencyLock.idempotencyKey,
        lockToken: idempotencyLock.lockToken,
        lockGeneration: idempotencyLock.lockGeneration,
        requestHash: idempotencyLock.requestHash,
      });

      const hasActive = await this.enrollmentService.hasActiveEnrollment(
        tx,
        input.actorUserId,
        input.cohortId,
      );
      if (!hasActive) {
        throw new HncaException({
          code: "NOT_ENROLLED",
          message: "No active enrollment found for this cohort.",
        });
      }

      const created = await this.storageService.createUploadIntent(tx, {
        userId: input.actorUserId,
        assignmentId: input.assignmentId,
        cohortId: input.cohortId,
        fileName: input.fileName,
        fileSizeBytes: input.fileSizeBytes,
        mimeType: input.mimeType,
      });

      const result: RequestPresignedUploadResult = {
        upload_id: created.uploadId,
        upload_url: created.uploadUrl,
        expires_at: created.expiresAt.toISOString(),
        max_size_bytes: created.maxSizeBytes,
      };

      // Response 201 (Created) — §13.2, KHÁC 200 của mọi route B12/B13 khác.
      await this.idempotencyRepo.verifyAndComplete(tx, {
        serviceName: "bot",
        route: idempotencyLock.route,
        idempotencyKey: idempotencyLock.idempotencyKey,
        lockToken: idempotencyLock.lockToken,
        lockGeneration: idempotencyLock.lockGeneration,
        requestHash: idempotencyLock.requestHash,
        responseStatus: 201,
        responseBody: result,
      });

      return result;
    });
  }

  // -------------------------------------------------------------------
  // API-BOT-10: Submit Assignment (qua Bot)
  // -------------------------------------------------------------------

  /**
   * D23 (`.ai/DR-web-hoc-vien-v1.md` §8, `.ai/PLAN-web-hoc-vien-G.md` task 4, sửa 12/09/2026) —
   * remediation 2 điểm Blocking của integration review G (`.dely-dispatch/review-G-integration.md`):
   *
   *  1. `input.cohortId` (bắt buộc, đã có sẵn ở DTO/type từ trước — xem `SubmitAssignmentViaBot
   *     Input`) giờ FORWARD xuống `SubmissionsService` — bản trước D23 âm thầm bỏ field này, khiến
   *     bot LUÔN nộp theo luật tất định bất kể client khai lớp nào (bug thật, đóng ở đây).
   *  2. `resolveSubmissionContext` (đọc + HEAD R2 mạng thật, KHÔNG transaction) gọi TRƯỚC khi
   *     `this.prisma.$transaction` mở — bản trước D23 mở `tx`, khoá dòng idempotency
   *     (`verifyLock`), RỒI mới gọi `submitAssignmentInTx` (đọc + HEAD + ghi CÙNG một hàm, cả đọc
   *     lẫn HEAD chạy TRONG `tx` đó) — giữ khoá dòng trong lúc chờ mạng, đúng thứ nguy cơ D21 cấm.
   *     Bản này: `resolveSubmissionContext` chạy TRƯỚC KHI mở `$transaction` (y hệt Web,
   *     `SubmissionsService.submitAssignment`) — KHÔNG có khoá nào (kể cả idempotency) bị giữ
   *     trong lúc chờ R2. `verifyLock` (Phase 1) → `writeSubmission` (ghi) → `verifyAndComplete`
   *     (Phase 2) chạy TRONG transaction, ĐÚNG thứ tự 6-bước §7 các route Idempotent Command khác.
   *     Lease idempotency (30s) hết hạn TRONG LÚC chờ R2 ⇒ transaction sau đó mở, `verifyLock` tự
   *     từ chối (fence hết hiệu lực) — không ghi gì, không phải một nhánh lỗi mới.
   *
   * `submitAssignmentInTx` (hàm cũ, gộp đọc+HEAD+ghi trong một `tx`) đã bị XOÁ khỏi
   * `SubmissionsService` — không còn đường nào gọi HEAD bên trong transaction.
   *
   * Response field `submission_id: number` (KHÔNG `string`) — convention Bot
   * Gateway (§13.2), khác `SubmitAssignmentResponseDto.submissionId: string`
   * của Web (§14) — convert ở đây, KHÔNG đổi type Web.
   */
  async submitAssignmentViaBot(
    input: SubmitAssignmentViaBotInput,
    idempotencyLock: IdempotencyLockContext,
    correlationId?: string,
  ): Promise<SubmitAssignmentViaBotResult> {
    const resolved = await this.submissionsService.resolveSubmissionContext(
      input.assignmentId,
      input.actorUserId,
      {
        uploadIds: input.uploadIds,
        submissionText: input.submissionText,
        externalUrl: input.externalUrl,
        cohortId: input.cohortId,
      },
    );

    return this.prisma.$transaction(async (tx) => {
      await this.idempotencyRepo.verifyLock(tx, {
        serviceName: "bot",
        route: idempotencyLock.route,
        idempotencyKey: idempotencyLock.idempotencyKey,
        lockToken: idempotencyLock.lockToken,
        lockGeneration: idempotencyLock.lockGeneration,
        requestHash: idempotencyLock.requestHash,
      });

      const webResult = await this.submissionsService.writeSubmission(
        tx,
        input.assignmentId,
        input.actorUserId,
        {
          uploadIds: input.uploadIds,
          submissionText: input.submissionText,
          externalUrl: input.externalUrl,
          cohortId: input.cohortId,
        },
        correlationId,
        resolved,
      );

      const result: SubmitAssignmentViaBotResult = {
        submission_id: Number(webResult.submissionId),
        attempt_no: webResult.attemptNo,
        status: webResult.status,
        is_late: webResult.isLate,
        submitted_at: webResult.submittedAt,
      };

      await this.idempotencyRepo.verifyAndComplete(tx, {
        serviceName: "bot",
        route: idempotencyLock.route,
        idempotencyKey: idempotencyLock.idempotencyKey,
        lockToken: idempotencyLock.lockToken,
        lockGeneration: idempotencyLock.lockGeneration,
        requestHash: idempotencyLock.requestHash,
        responseStatus: 200,
        responseBody: result,
      });

      return result;
    });
  }

  // -------------------------------------------------------------------
  // API-BOT-11: Get Open Assignments
  // -------------------------------------------------------------------

  /** Read-only (§14b.2 Class D pattern) — KHÔNG idempotency, KHÔNG transaction. */
  async getOpenAssignments(
    input: GetOpenAssignmentsInput,
  ): Promise<GetOpenAssignmentsResult> {
    const rows = await this.submissionsService.getOpenAssignments(
      input.actorUserId,
      input.cohortId,
    );
    return { assignments: rows };
  }

  // -------------------------------------------------------------------
  // B14 — Class C shared infra: Context Resolver cho `TelegramContextGuard`
  // -------------------------------------------------------------------

  /**
   * Đọc thuần (KHÔNG mở transaction) — gọi TỪ GUARD (`TelegramContextGuard`),
   * chạy TRƯỚC khi handler mở bất kỳ transaction nghiệp vụ nào (cùng vị trí
   * pipeline với `BotIngressClassGuard` gọi
   * `UsersService.resolveBotActorByTelegramUserId` không kèm `tx`). Contract
   * `contextType: string` ở Prisma model (cột TEXT + CHECK constraint,
   * migration 007 §A3) — cast sang `TelegramContextType` union tin vào CHECK
   * constraint DB, cùng pattern `status as SubmissionStatus` ở
   * `SubmissionsRepository`.
   */
  async resolveTelegramContext(
    telegramChatId: bigint,
    messageThreadId: bigint,
  ): Promise<ResolvedTelegramContext | null> {
    const row = await this.botGatewayRepo.findContextByChatAndThread(
      telegramChatId,
      messageThreadId,
    );
    if (!row) return null;
    return {
      id: row.id.toString(),
      contextType: row.contextType as ResolvedTelegramContext["contextType"],
      cohortId: row.cohortId?.toString() ?? null,
      cohortSessionId: row.cohortSessionId?.toString() ?? null,
    };
  }

  // -------------------------------------------------------------------
  // API-BOT-12: Create Escalation Ticket
  // -------------------------------------------------------------------

  /**
   * Enrollment check (`403 NOT_ENROLLED`) chạy Ở ĐÂY (orchestrator), KHÔNG
   * trong `EscalationsService` — `EscalationsModule` không có quyền đọc
   * `enrollments` (§12 Ownership Matrix), cùng cách B14 tách
   * `EnrollmentService` ra khỏi `requestPresignedUpload`.
   */
  async createEscalation(
    input: CreateEscalationInput,
    idempotencyLock: IdempotencyLockContext,
    correlationId?: string,
  ): Promise<CreateEscalationResult> {
    return this.prisma.$transaction(async (tx) => {
      await this.idempotencyRepo.verifyLock(tx, {
        serviceName: "bot",
        route: idempotencyLock.route,
        idempotencyKey: idempotencyLock.idempotencyKey,
        lockToken: idempotencyLock.lockToken,
        lockGeneration: idempotencyLock.lockGeneration,
        requestHash: idempotencyLock.requestHash,
      });

      const hasActive = await this.enrollmentService.hasActiveEnrollment(
        tx,
        input.actorUserId,
        input.cohortId,
      );
      if (!hasActive) {
        throw new HncaException({
          code: "NOT_ENROLLED",
          message: "No active enrollment found for this cohort.",
        });
      }

      const result = await this.escalationsService.createTicket(tx, input, correlationId);

      await this.idempotencyRepo.verifyAndComplete(tx, {
        serviceName: "bot",
        route: idempotencyLock.route,
        idempotencyKey: idempotencyLock.idempotencyKey,
        lockToken: idempotencyLock.lockToken,
        lockGeneration: idempotencyLock.lockGeneration,
        requestHash: idempotencyLock.requestHash,
        // Response 201 (Created) — §13.2, cùng convention API-BOT-09.
        responseStatus: 201,
        responseBody: result,
      });

      return result;
    });
  }

  // -------------------------------------------------------------------
  // API-BOT-13: Resolve Staff Topic Reply
  // -------------------------------------------------------------------

  /**
   * `student_telegram_user_id` — cross-module read qua `UsersService`
   * (§12 "Read-only Dependencies: All Domain Facades") — `EscalationsModule`
   * không có quyền đọc `telegram_accounts` (xem docstring
   * `UsersService.resolveTelegramUserId`). Response Schema §13.2 API-BOT-13
   * yêu cầu field này BẮT BUỘC (`number`, KHÔNG `| null`) — `null` chỉ có
   * thể xảy ra nếu ticket's `userId` không còn `TelegramAccount` (không thể
   * xảy ra trong luồng bình thường: ticket luôn tạo qua API-BOT-12, Class C,
   * actor PHẢI có Telegram đã link) — fail loud (`INTERNAL_SERVER_ERROR`)
   * thay vì trả `null` sai contract, cùng triết lý "không đoán mù"
   * `EscalationsService.createTicket` (no staff_operations context gap).
   */
  async resolveStaffReplyEscalation(
    input: StaffReplyEscalationInput,
    idempotencyLock: IdempotencyLockContext,
    correlationId?: string,
  ): Promise<StaffReplyEscalationResult> {
    return this.prisma.$transaction(async (tx) => {
      await this.idempotencyRepo.verifyLock(tx, {
        serviceName: "bot",
        route: idempotencyLock.route,
        idempotencyKey: idempotencyLock.idempotencyKey,
        lockToken: idempotencyLock.lockToken,
        lockGeneration: idempotencyLock.lockGeneration,
        requestHash: idempotencyLock.requestHash,
      });

      const resolved = await this.escalationsService.resolveStaffReply(
        tx,
        {
          actorUserId: input.actorUserId,
          isAdminBypass: input.isAdminBypass,
          staffTelegramChatId: input.staffTelegramChatId,
          replyToTelegramMessageId: input.replyToTelegramMessageId,
          replyText: input.replyText,
        },
        correlationId,
      );

      const studentTelegramUserId = await this.usersService.resolveTelegramUserId(
        tx,
        resolved.studentUserId,
      );
      if (studentTelegramUserId === null) {
        this.logger.error(
          `resolveStaffReplyEscalation: studentUserId=${resolved.studentUserId} has no linked TelegramAccount — data integrity gap. correlationId=${correlationId ?? "none"}`,
        );
        throw new HncaException({
          code: "INTERNAL_SERVER_ERROR",
          message: "Student for this escalation ticket has no linked Telegram account.",
        });
      }

      const result: StaffReplyEscalationResult = {
        ticket_id: Number(resolved.ticketId),
        student_user_id: Number(resolved.studentUserId),
        student_telegram_user_id: Number(studentTelegramUserId),
        ticket_status: resolved.ticketStatus,
        answer_text: resolved.answerText,
      };

      await this.idempotencyRepo.verifyAndComplete(tx, {
        serviceName: "bot",
        route: idempotencyLock.route,
        idempotencyKey: idempotencyLock.idempotencyKey,
        lockToken: idempotencyLock.lockToken,
        lockGeneration: idempotencyLock.lockGeneration,
        requestHash: idempotencyLock.requestHash,
        responseStatus: 200,
        responseBody: result,
      });

      return result;
    });
  }

  // -------------------------------------------------------------------
  // API-BOT-25: Assign Escalation Ticket
  // -------------------------------------------------------------------

  async assignEscalation(
    input: AssignEscalationTicketInput,
    idempotencyLock: IdempotencyLockContext,
    correlationId?: string,
  ): Promise<AssignEscalationTicketResult> {
    return this.prisma.$transaction(async (tx) => {
      await this.idempotencyRepo.verifyLock(tx, {
        serviceName: "bot",
        route: idempotencyLock.route,
        idempotencyKey: idempotencyLock.idempotencyKey,
        lockToken: idempotencyLock.lockToken,
        lockGeneration: idempotencyLock.lockGeneration,
        requestHash: idempotencyLock.requestHash,
      });

      const result = await this.escalationsService.assignTicket(
        tx,
        input,
        correlationId,
      );

      await this.idempotencyRepo.verifyAndComplete(tx, {
        serviceName: "bot",
        route: idempotencyLock.route,
        idempotencyKey: idempotencyLock.idempotencyKey,
        lockToken: idempotencyLock.lockToken,
        lockGeneration: idempotencyLock.lockGeneration,
        requestHash: idempotencyLock.requestHash,
        responseStatus: 200,
        responseBody: result,
      });

      return result;
    });
  }

  // -------------------------------------------------------------------
  // API-BOT-14: Student Reopen Escalation
  // -------------------------------------------------------------------

  async reopenEscalation(
    input: ReopenEscalationInput,
    idempotencyLock: IdempotencyLockContext,
    correlationId?: string,
  ): Promise<ReopenEscalationResult> {
    return this.prisma.$transaction(async (tx) => {
      await this.idempotencyRepo.verifyLock(tx, {
        serviceName: "bot",
        route: idempotencyLock.route,
        idempotencyKey: idempotencyLock.idempotencyKey,
        lockToken: idempotencyLock.lockToken,
        lockGeneration: idempotencyLock.lockGeneration,
        requestHash: idempotencyLock.requestHash,
      });

      const result = await this.escalationsService.reopenTicket(
        tx,
        input.ticketId,
        input.actorUserId,
        input.followUpText,
        correlationId,
      );

      await this.idempotencyRepo.verifyAndComplete(tx, {
        serviceName: "bot",
        route: idempotencyLock.route,
        idempotencyKey: idempotencyLock.idempotencyKey,
        lockToken: idempotencyLock.lockToken,
        lockGeneration: idempotencyLock.lockGeneration,
        requestHash: idempotencyLock.requestHash,
        responseStatus: 200,
        responseBody: result,
      });

      return result;
    });
  }

  // -------------------------------------------------------------------
  // API-BOT-15: Student Resolve Escalation
  // -------------------------------------------------------------------

  async resolveEscalation(
    input: ResolveEscalationInput,
    idempotencyLock: IdempotencyLockContext,
    correlationId?: string,
  ): Promise<ResolveEscalationResult> {
    return this.prisma.$transaction(async (tx) => {
      await this.idempotencyRepo.verifyLock(tx, {
        serviceName: "bot",
        route: idempotencyLock.route,
        idempotencyKey: idempotencyLock.idempotencyKey,
        lockToken: idempotencyLock.lockToken,
        lockGeneration: idempotencyLock.lockGeneration,
        requestHash: idempotencyLock.requestHash,
      });

      const result = await this.escalationsService.resolveTicket(
        tx,
        input.ticketId,
        input.actorUserId,
        correlationId,
      );

      await this.idempotencyRepo.verifyAndComplete(tx, {
        serviceName: "bot",
        route: idempotencyLock.route,
        idempotencyKey: idempotencyLock.idempotencyKey,
        lockToken: idempotencyLock.lockToken,
        lockGeneration: idempotencyLock.lockGeneration,
        requestHash: idempotencyLock.requestHash,
        responseStatus: 200,
        responseBody: result,
      });

      return result;
    });
  }

  // -------------------------------------------------------------------
  // API-BOT-16: Append Escalation Message
  // -------------------------------------------------------------------

  async appendEscalationMessage(
    input: AppendEscalationMessageInput,
    idempotencyLock: IdempotencyLockContext,
    correlationId?: string,
  ): Promise<AppendEscalationMessageResult> {
    return this.prisma.$transaction(async (tx) => {
      await this.idempotencyRepo.verifyLock(tx, {
        serviceName: "bot",
        route: idempotencyLock.route,
        idempotencyKey: idempotencyLock.idempotencyKey,
        lockToken: idempotencyLock.lockToken,
        lockGeneration: idempotencyLock.lockGeneration,
        requestHash: idempotencyLock.requestHash,
      });

      const result = await this.escalationsService.appendMessage(
        tx,
        input.ticketId,
        input.actorUserId,
        input.isStaffActor,
        input.messageText,
        input.attachmentKeys,
        correlationId,
      );

      // Response 201 (Created) — §13.2 "Response 201: { message_id, created_at }".
      await this.idempotencyRepo.verifyAndComplete(tx, {
        serviceName: "bot",
        route: idempotencyLock.route,
        idempotencyKey: idempotencyLock.idempotencyKey,
        lockToken: idempotencyLock.lockToken,
        lockGeneration: idempotencyLock.lockGeneration,
        requestHash: idempotencyLock.requestHash,
        responseStatus: 201,
        responseBody: result,
      });

      return result;
    });
  }

  // -------------------------------------------------------------------
  // API-BOT-17: Get Open Escalations for Current Actor
  // -------------------------------------------------------------------

  /** Read-only (§14b.2 Class D pattern) — KHÔNG idempotency, KHÔNG transaction, cùng `getOpenAssignments` (API-BOT-11). */
  async getOpenEscalations(
    input: GetOpenEscalationsInput,
  ): Promise<GetOpenEscalationsResult> {
    return this.escalationsService.getOpenTicketsForActor(input.actorUserId);
  }

  async getUpcomingSessions(
    input: GetUpcomingSessionsInput,
  ): Promise<GetUpcomingSessionsResult> {
    if (!this.cohortsService) this.throwMissingFacade("CohortsService");
    return {
      sessions: await this.cohortsService.getUpcomingSessionsForStudent(
        input.actorUserId,
        input.cohortId,
        input.limit,
      ),
    };
  }

  async getStudentProgress(
    input: GetStudentProgressInput,
  ): Promise<GetStudentProgressResult> {
    if (!this.enrollmentService) this.throwMissingFacade("EnrollmentService");
    return this.enrollmentService.getStudentProgress(
      input.actorUserId,
      input.cohortId,
    );
  }

  async updatePreferences(
    input: UpdatePreferencesInput,
    idempotencyLock: IdempotencyLockContext,
    correlationId?: string,
  ): Promise<UpdatePreferencesResult> {
    const notificationsService = this.notificationsService;
    if (!notificationsService) this.throwMissingFacade("NotificationsService");
    return this.prisma.$transaction(async (tx) => {
      await this.idempotencyRepo.verifyLock(tx, {
        serviceName: "bot",
        route: idempotencyLock.route,
        idempotencyKey: idempotencyLock.idempotencyKey,
        lockToken: idempotencyLock.lockToken,
        lockGeneration: idempotencyLock.lockGeneration,
        requestHash: idempotencyLock.requestHash,
      });
      const result = await notificationsService.updatePreferences(
        tx,
        input.actorUserId,
        {
          notifyReminders: input.notifyReminders,
          timezone: input.timezone,
          quietHoursEnabled: input.quietHoursEnabled,
          quietHoursStart: input.quietHoursStart,
          quietHoursEnd: input.quietHoursEnd,
        },
        correlationId,
      );
      await this.idempotencyRepo.verifyAndComplete(tx, {
        serviceName: "bot",
        route: idempotencyLock.route,
        idempotencyKey: idempotencyLock.idempotencyKey,
        lockToken: idempotencyLock.lockToken,
        lockGeneration: idempotencyLock.lockGeneration,
        requestHash: idempotencyLock.requestHash,
        responseStatus: 200,
        responseBody: result,
      });
      return result;
    });
  }

  async getLessonResources(
    input: GetLessonResourcesInput,
  ): Promise<GetLessonResourcesResult> {
    if (!this.curriculumService) this.throwMissingFacade("CurriculumService");
    return this.curriculumService.getLessonResources(
      input.actorUserId,
      input.cohortId,
      input.sessionOrder,
    );
  }

  async getContextCacheDigest(
    input: GetContextCacheDigestInput,
  ): Promise<GetContextCacheDigestResult> {
    if (!this.curriculumService) this.throwMissingFacade("CurriculumService");
    return this.curriculumService.getContextCacheDigest(input.cohortId);
  }

  async getStaffCohortSummary(
    input: GetStaffCohortSummaryInput,
  ): Promise<GetStaffCohortSummaryResult> {
    if (!this.cohortsService) this.throwMissingFacade("CohortsService");
    return this.cohortsService.getStaffCohortSummary(
      input.cohortId,
      input.actorUserId,
      input.isAdminBypass,
    );
  }

  /**
   * API-BOT-24 (`docs/spec/07. SPEC-rag.md` v1.1, route Class C cuối cùng — đóng
   * 24/24 Bot Gateway). Read-only (§7.1: "header requirement ≠ generic
   * idempotency store usage") — KHÔNG idempotency, KHÔNG transaction, cùng
   * `getOpenAssignments`/`getStudentProgress`.
   */
  async queryRagKnowledge(
    input: QueryRagKnowledgeInput,
  ): Promise<QueryRagKnowledgeResult> {
    if (!this.ragQueryService) this.throwMissingFacade("RagQueryService");
    return this.ragQueryService.queryKnowledge({
      actorUserId: input.actorUserId,
      cohortId: input.cohortId,
      queryText: input.queryText,
    });
  }

  private throwMissingFacade(name: string): never {
    throw new HncaException({
      code: "INTERNAL_SERVER_ERROR",
      message: `${name} is unavailable.`,
    });
  }
}
