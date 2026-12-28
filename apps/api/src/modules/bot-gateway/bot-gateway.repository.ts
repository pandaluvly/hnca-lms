import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../common/database/prisma.service";
import type { RepositoryContext } from "../../common/database/base.repository";
import type {
  TelegramContextForJoinRecord,
  TelegramJoinRequestRecord,
  TelegramUpdateReceiptRecord,
} from "./bot-gateway.types";

/**
 * Physical writer của 5 bảng `BotGatewayModule` sở hữu (§12 Ownership
 * Matrix): `telegram_contexts` (Internal Multi-Writer từ v2.6 — class này
 * CHỈ ghi `context_type='dm'`, xem `upsertDmContext`; `cohort_group`/
 * `staff_operations` do `CohortsRepository` ghi, KHÔNG phải class này),
 * `telegram_chat_memberships`, `telegram_update_receipts`,
 * `bot_interactions`, `telegram_join_requests`. Field allowlist tường minh
 * mọi query — không `SELECT *`.
 *
 * `telegram_accounts` (UsersModule) và `enrollments` (EnrollmentModule) —
 * `BotGatewayModule` KHÔNG có quyền đọc trực tiếp (§12 "Read-only
 * Dependencies: All Domain Facades") — xem `bot-gateway-ingress.service.ts`
 * cho lời gọi `UsersService`/`EnrollmentService`.
 */
@Injectable()
export class BotGatewayRepo {
  constructor(private readonly prisma: PrismaService) {}

  // ---------------------------------------------------------------------
  // telegram_update_receipts — Protocol CAS Lease Fencing (API-BOT-02..05)
  // ---------------------------------------------------------------------

  /**
   * INSERT "giữ chỗ" lần đầu cho `update_id` — Service bắt `P2002` khi
   * `update_id` đã tồn tại (đã claim trước đó, còn sống hay đã xử lý xong).
   */
  async createReceipt(
    input: { updateId: bigint; handlerName: string; leaseExpiresAt: Date },
    ctx: RepositoryContext = {},
  ): Promise<TelegramUpdateReceiptRecord> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.telegramUpdateReceipt.create({
      data: {
        updateId: input.updateId,
        handlerName: input.handlerName,
        leaseExpiresAt: input.leaseExpiresAt,
      },
      select: {
        updateId: true,
        status: true,
        leaseToken: true,
        leaseGeneration: true,
        leaseExpiresAt: true,
      },
    });
    return row as TelegramUpdateReceiptRecord;
  }

  async findReceipt(
    updateId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<TelegramUpdateReceiptRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.telegramUpdateReceipt.findUnique({
      where: { updateId },
      select: {
        updateId: true,
        status: true,
        leaseToken: true,
        leaseGeneration: true,
        leaseExpiresAt: true,
      },
    });
    return row as TelegramUpdateReceiptRecord | null;
  }

  /**
   * CAS Reclaim (claim khi lease cũ đã hết hạn) — WHERE khớp
   * `leaseGeneration` cũ CHỐNG hai request cùng reclaim một lúc (chỉ một
   * thắng). Giá trị mới (`leaseToken`/`leaseExpiresAt`) do Service sinh sẵn
   * và truyền vào — Repository không tự quyết định giá trị business.
   */
  async reclaimExpiredLease(
    updateId: bigint,
    expectedGeneration: bigint,
    newValues: { leaseToken: string; leaseExpiresAt: Date },
    ctx: RepositoryContext = {},
  ): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    const result = await client.telegramUpdateReceipt.updateMany({
      where: {
        updateId,
        status: "processing",
        leaseGeneration: expectedGeneration,
        leaseExpiresAt: { lte: new Date() },
      },
      data: {
        leaseToken: newValues.leaseToken,
        leaseExpiresAt: newValues.leaseExpiresAt,
        leaseGeneration: { increment: 1 },
        processingStartedAt: new Date(),
        lastHeartbeatAt: new Date(),
      },
    });
    return result.count;
  }

  /** CAS renew — fencing bằng (`leaseToken`, `leaseGeneration`) khớp đúng, không cộng thêm điều kiện `lease_expires_at` (xem docstring `renewUpdateLease` ở Service cho lý do). */
  async renewLease(
    updateId: bigint,
    leaseToken: string,
    leaseGeneration: bigint,
    newExpiresAt: Date,
    ctx: RepositoryContext = {},
  ): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    const result = await client.telegramUpdateReceipt.updateMany({
      where: { updateId, status: "processing", leaseToken, leaseGeneration },
      data: { leaseExpiresAt: newExpiresAt, lastHeartbeatAt: new Date() },
    });
    return result.count;
  }

  /** CAS complete — fencing giống `renewLease`, thêm `processedAt`. */
  async completeReceipt(
    updateId: bigint,
    leaseToken: string,
    leaseGeneration: bigint,
    ctx: RepositoryContext = {},
  ): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    const result = await client.telegramUpdateReceipt.updateMany({
      where: { updateId, status: "processing", leaseToken, leaseGeneration },
      data: { status: "completed", processedAt: new Date() },
    });
    return result.count;
  }

  /**
   * CAS fail. `failureMode='dead_letter'` -> đóng vĩnh viễn (`status`
   * chuyển hẳn, claim() lần sau trả "ignore"). `failureMode='retry'` -> giữ
   * nguyên `status='processing'` nhưng ép `lease_expires_at` về quá khứ để
   * claim() lần sau coi là hết hạn và reclaim được ngay — CHECK constraint
   * `telegram_update_receipts.status` (migration 007 dòng 129-130) KHÔNG có
   * giá trị literal `'retry'`, nên không thể set status='retry' (xem
   * docstring `failUpdate` ở Service).
   *
   * `errorDetails` LUÔN `null` — KHÔNG nhận `errorMessage` client-controlled
   * làm tham số (bug thật phát hiện qua review_diff B12 lượt 5: lượt 4 đã
   * "sanitize" bằng cắt độ dài + gộp control char, nhưng nội dung printable
   * do Bot tự chọn (có thể nhúng token, presigned URL, raw BTVN...) vẫn được
   * lưu nguyên vẹn — trái §11.4 Zero-Sensitive Logging và DDL "Sanitized
   * metadata only — KHÔNG chứa nội dung tin nhắn", migration 007 dòng 139).
   * Cùng cách xử lý triệt để đã dùng cho `bot_interactions.intent_classified`
   * ở lượt 3: không có ngưỡng "cắt bớt cho an toàn" nào chứng minh được, nên
   * bỏ hẳn thay vì cố làm sạch. `errorCode` (từ `failureMode`, `z.enum(...)`
   * đã validate) đủ để chẩn đoán vận hành, không cần nội dung tự do.
   */
  async failReceipt(
    updateId: bigint,
    leaseToken: string,
    leaseGeneration: bigint,
    input: { failureMode: "dead_letter" | "retry" },
    ctx: RepositoryContext = {},
  ): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    const data: Prisma.TelegramUpdateReceiptUpdateManyMutationInput =
      input.failureMode === "dead_letter"
        ? {
            status: "dead_letter",
            processedAt: new Date(),
            errorCode: input.failureMode,
            errorDetails: null,
          }
        : {
            // retry: status GIỮ NGUYÊN 'processing' — chỉ hết hạn lease sớm.
            leaseExpiresAt: new Date(0),
            errorCode: input.failureMode,
            errorDetails: null,
          };

    const result = await client.telegramUpdateReceipt.updateMany({
      where: { updateId, status: "processing", leaseToken, leaseGeneration },
      data,
    });
    return result.count;
  }

  // ---------------------------------------------------------------------
  // bot_interactions — audit row (API-BOT-04 complete)
  // ---------------------------------------------------------------------

  async createBotInteraction(
    input: {
      telegramUserId: bigint;
      telegramChatId: bigint;
      messageThreadId: bigint;
      interactionType: string;
      intentClassified: string | null;
      summaryContent: string;
      promptTokens: number;
      completionTokens: number;
      latencyMs: number | null;
      correlationId: string;
    },
    ctx: RepositoryContext = {},
  ): Promise<void> {
    const client = ctx.tx ?? this.prisma;
    await client.botInteraction.create({
      data: {
        telegramUserId: input.telegramUserId,
        telegramChatId: input.telegramChatId,
        messageThreadId: input.messageThreadId,
        interactionType: input.interactionType,
        intentClassified: input.intentClassified,
        summaryContent: input.summaryContent,
        promptTokens: input.promptTokens,
        completionTokens: input.completionTokens,
        latencyMs: input.latencyMs,
        correlationId: input.correlationId,
      },
    });
  }

  // ---------------------------------------------------------------------
  // telegram_contexts — §12 nay là Internal Multi-Writer disjoint theo
  // `context_type` (04. SPEC-api-v2.5.md v2.6, ‡): `BotGatewayRepo` CHỈ ghi
  // `dm` (method dưới đây); `cohort_group`/`staff_operations` do
  // `CohortsRepository` ghi (xem `.ai/PLAN-telegram-contexts-write-path.md`
  // — tránh vòng lặp import `BotGatewayModule` ⇄ `CohortsModule`). Phần đọc
  // còn lại của class này (2 hàm dưới) vẫn giữ nguyên, không đổi.
  // ---------------------------------------------------------------------

  /**
   * B-TG-CTX (Việc 4) — ghi `context_type='dm'` ngay sau khi học viên link
   * tài khoản thành công (API-BOT-01, gọi từ `BotGatewayIngressService
   * .linkTelegramAccount`, CÙNG transaction với `UsersService
   * .linkTelegramAccount`). Telegram Bot API: với chat riêng tư (DM),
   * `chat.id` LUÔN bằng `user.id` — `telegramChatId` truyền vào đây chính
   * là `telegramUserId` vừa link, không phải giá trị suy đoán khác.
   *
   * `upsert` (KHÔNG `create` trần): Idempotent Reopen (SPEC-bot §2.2 — cùng
   * actor bấm lại deep-link) gọi lại `UsersService.linkTelegramAccount` và
   * trả sớm KHÔNG re-write `telegram_accounts`, nhưng
   * `BotGatewayIngressService.linkTelegramAccount` vẫn gọi tiếp hàm này —
   * `ON CONFLICT (telegram_chat_id, message_thread_id)` chỉ đảm bảo
   * `is_active=true`, KHÔNG ném `P2002`.
   */
  async upsertDmContext(
    input: { telegramChatId: bigint; messageThreadId: bigint },
    ctx: RepositoryContext = {},
  ): Promise<void> {
    const client = ctx.tx ?? this.prisma;
    await client.telegramContext.upsert({
      where: {
        telegramChatId_messageThreadId: {
          telegramChatId: input.telegramChatId,
          messageThreadId: input.messageThreadId,
        },
      },
      create: {
        telegramChatId: input.telegramChatId,
        messageThreadId: input.messageThreadId,
        contextType: "dm",
        cohortId: null,
        isActive: true,
      },
      update: { isActive: true },
    });
  }

  // ---------------------------------------------------------------------
  // telegram_contexts — đọc (API-BOT-06 cần resolve cohort từ chat id)
  // ---------------------------------------------------------------------

  /**
   * `message_thread_id=0` — join-request luôn xảy ra ở root group, không
   * phải forum topic (xem `telegram_contexts` UNIQUE(chat_id, thread_id),
   * migration 007).
   *
   * Trả nguyên `isActive` cho CALLER tự quyết định (KHÔNG lọc `where:
   * {isActive:true}` ở đây) — bug thật phát hiện qua review_diff Việc 4
   * (`.ai/PLAN-telegram-contexts-write-path.md §2`): kể từ khi
   * `CohortsRepository.deactivateTelegramContext` tồn tại (nhánh
   * `replace_existing:true`), một row `is_active=false` là hoàn toàn có
   * thật trên khoá này — trước đó không route nào từng set `is_active=false`
   * nên lỗ hổng này chưa bao giờ kích hoạt được. `authorizeJoinRequest`
   * PHẢI coi context đã bị vô hiệu hoá y hệt "không có context" (decline,
   * KHÔNG auto-approve join request vào group cũ đã thu hồi) — cùng
   * nguyên tắc `isActive: true` đã áp dụng ở `findContextByChatAndThread`
   * và `findCohortGroupContextsByCohortIds` bên dưới.
   */
  async findCohortGroupContextByChatId(
    telegramChatId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<TelegramContextForJoinRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.telegramContext.findUnique({
      where: {
        telegramChatId_messageThreadId: { telegramChatId, messageThreadId: BigInt(0) },
      },
      select: { id: true, contextType: true, cohortId: true, isActive: true },
    });
    return row;
  }

  /**
   * B14 — generic context resolver dùng cho `TelegramContextGuard` (Class C
   * §8.2 bước cuối / §8.4). KHÔNG khoá theo `message_thread_id=0` như
   * `findCohortGroupContextByChatId` (route đó chỉ cần root group) — route
   * này nhận nguyên `messageThreadId` từ header `X-Bot-Actor-Message-Thread-Id`
   * (đã default "0" ở `TelegramActorHeadersGuard` nếu thiếu), đúng khoá
   * UNIQUE thật của bảng. `isActive: true` — cùng lý do fix CONTRA-11-kề-cận
   * ở `findCohortGroupContextsByCohortIds` (B13 review_diff vòng 3): context
   * đã vô hiệu hoá không được coi là bằng chứng hợp lệ cho quyền truy cập.
   */
  async findContextByChatAndThread(
    telegramChatId: bigint,
    messageThreadId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<{
    id: bigint;
    contextType: string;
    cohortId: bigint | null;
    cohortSessionId: bigint | null;
  } | null> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.telegramContext.findFirst({
      where: { telegramChatId, messageThreadId, isActive: true },
      select: { id: true, contextType: true, cohortId: true, cohortSessionId: true },
    });
    return row;
  }

  /**
   * B13 (API-BOT-01 `allowed_contexts` assembly) — đọc `cohort_group`
   * contexts cho danh sách `cohort_id` (active enrollments của user vừa
   * link, đến từ `EnrollmentService.listActiveEnrollmentCohorts`). Không
   * lọc `message_thread_id` tường minh: khoá lookup ở đây là `cohort_id`
   * (không phải `(chat_id, thread_id)` như `findCohortGroupContextByChatId`
   * ở trên), và mỗi cohort chỉ có tối đa một `cohort_group` context theo
   * quy ước vận hành hiện tại — không có ràng buộc DB nào ép điều đó, ghi
   * nhận CONTRA-PENDING nếu sau này một cohort có nhiều group.
   */
  async findCohortGroupContextsByCohortIds(
    cohortIds: bigint[],
    ctx: RepositoryContext = {},
  ): Promise<Array<{ cohortId: bigint; telegramChatId: bigint; title: string | null }>> {
    if (cohortIds.length === 0) return [];
    const client = ctx.tx ?? this.prisma;
    const rows = await client.telegramContext.findMany({
      where: { contextType: "cohort_group", cohortId: { in: cohortIds }, isActive: true },
      select: { cohortId: true, telegramChatId: true, title: true },
    });
    return rows
      .filter((row): row is typeof row & { cohortId: bigint } => row.cohortId !== null)
      .map((row) => ({
        cohortId: row.cohortId,
        telegramChatId: row.telegramChatId,
        title: row.title,
      }));
  }

  // ---------------------------------------------------------------------
  // telegram_join_requests — Two-Phase Protocol (API-BOT-06/07)
  // ---------------------------------------------------------------------

  async createJoinRequest(
    input: {
      telegramUpdateId: bigint;
      telegramUserId: bigint;
      telegramChatId: bigint;
      userId: bigint | null;
      cohortId: bigint | null;
      decision: "approve" | "decline";
      decisionNonceHash: string;
      decisionReason: string;
    },
    ctx: RepositoryContext = {},
  ): Promise<{ id: bigint }> {
    const client = ctx.tx ?? this.prisma;
    const row = await client.telegramJoinRequest.create({
      data: {
        telegramUpdateId: input.telegramUpdateId,
        telegramUserId: input.telegramUserId,
        telegramChatId: input.telegramChatId,
        userId: input.userId,
        cohortId: input.cohortId,
        decision: input.decision,
        decisionNonceHash: input.decisionNonceHash,
        decisionReason: input.decisionReason,
      },
      select: { id: true },
    });
    return row;
  }

  /**
   * `SELECT ... FOR UPDATE` (KHÔNG `findUnique` thường) — §18 Row-Lock
   * Matrix đóng băng "Telegram Join Complete" (API-BOT-07)
   * PHẢI lock `lop_hoc.telegram_join_requests` (bug thật phát hiện qua
   * review_diff B12 lượt 4: `completeJoinRequest` đọc bằng `findUnique`
   * thường, không giữ lock nào trước khi CAS `markJoinRequestExecuted`).
   * Raw SQL bắt buộc — Prisma `findUnique`/`findFirst` không hỗ trợ
   * `FOR UPDATE`, cùng pattern `CommercialRepository.lockOrderForUpdate`.
   */
  async lockJoinRequestForUpdate(
    id: bigint,
    ctx: RepositoryContext = {},
  ): Promise<TelegramJoinRequestRecord | null> {
    const client = ctx.tx ?? this.prisma;
    const rows = await client.$queryRaw<
      Array<{
        id: bigint;
        telegram_user_id: bigint;
        telegram_chat_id: bigint;
        user_id: bigint | null;
        cohort_id: bigint | null;
        decision: "approve" | "decline";
        decision_nonce_hash: string;
        execution_status: "pending" | "executed_success" | "executed_failed";
      }>
    >`
      SELECT id, telegram_user_id, telegram_chat_id, user_id, cohort_id,
             decision, decision_nonce_hash, execution_status
      FROM lop_hoc.telegram_join_requests
      WHERE id = ${id}
      FOR UPDATE
    `;
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      telegramUserId: row.telegram_user_id,
      telegramChatId: row.telegram_chat_id,
      userId: row.user_id,
      cohortId: row.cohort_id,
      decision: row.decision,
      decisionNonceHash: row.decision_nonce_hash,
      executionStatus: row.execution_status,
    };
  }

  /** CAS — chống complete 2 lần cho cùng 1 join request (`WHERE execution_status='pending'`). */
  async markJoinRequestExecuted(
    id: bigint,
    executionStatus: "executed_success" | "executed_failed",
    ctx: RepositoryContext = {},
  ): Promise<number> {
    const client = ctx.tx ?? this.prisma;
    const result = await client.telegramJoinRequest.updateMany({
      where: { id, executionStatus: "pending" },
      data: { executionStatus },
    });
    return result.count;
  }

  // ---------------------------------------------------------------------
  // telegram_chat_memberships — API-BOT-07 (upsert khi approve) / API-BOT-08
  // ---------------------------------------------------------------------

  /**
   * `SELECT ... FOR UPDATE` best-effort trên row đã tồn tại (nếu có) —
   * §18 Row-Lock Matrix đóng băng "Telegram Membership Sync" (API-BOT-08)
   * PHẢI lock `he_thong.telegram_chat_memberships` (bug thật phát hiện
   * qua review_diff B12 lượt 4: `upsertMembership` gọi thẳng
   * `client.telegramChatMembership.upsert(...)` không có bước lock tường
   * minh nào trước đó). Nếu row CHƯA tồn tại, không có gì để lock — nhánh
   * INSERT lần đầu dựa vào tính atomic của chính `upsert()` (Prisma dịch
   * `upsert` trên Postgres thành `INSERT ... ON CONFLICT DO UPDATE`, một
   * statement duy nhất, tự nó đã atomic/lock đúng row khi ghi).
   */
  async lockMembershipRowIfExists(
    userId: bigint,
    telegramChatId: bigint,
    ctx: RepositoryContext = {},
  ): Promise<void> {
    const client = ctx.tx ?? this.prisma;
    await client.$queryRaw`
      SELECT id
      FROM he_thong.telegram_chat_memberships
      WHERE user_id = ${userId} AND telegram_chat_id = ${telegramChatId}
      FOR UPDATE
    `;
  }

  async upsertMembership(
    input: { userId: bigint; telegramChatId: bigint; membershipStatus: string },
    ctx: RepositoryContext = {},
  ): Promise<void> {
    const client = ctx.tx ?? this.prisma;
    await client.telegramChatMembership.upsert({
      where: {
        userId_telegramChatId: {
          userId: input.userId,
          telegramChatId: input.telegramChatId,
        },
      },
      create: {
        userId: input.userId,
        telegramChatId: input.telegramChatId,
        membershipStatus: input.membershipStatus,
      },
      update: { membershipStatus: input.membershipStatus },
    });
  }
}
