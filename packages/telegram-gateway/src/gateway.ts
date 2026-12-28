// Telegram Gateway facade (SPEC-cross-core-bot §7.4, §8.3-8.4, SPEC-worker-v2.0 §7.3-7.5)
import type { Redis } from "ioredis";
import { ITelegramClient, TelegramHttpClient } from "./client/telegram-client.js";
import { classifyTelegramError } from "./errors/error-classifier.js";
import { TelegramApiError, TelegramRateLimitError } from "./errors/telegram-error.js";
import { RedisTokenBucket } from "./rate-limiter/redis-token-bucket.js";
import { assertBotGroupPermissions } from "./security/permission-guard.js";
import { ChatSerializer, Serializer } from "./serializer/chat-serializer.js";
import type {
  ApproveChatJoinRequestParams,
  BanChatMemberParams,
  CreateChatInviteLinkParams,
  DeclineChatJoinRequestParams,
  GatewayLogger,
  GetChatMemberParams,
  RateLimitLane,
  RestrictChatMemberParams,
  SendMessageParams,
  TelegramChatMember,
  TelegramGatewayOptions,
  TelegramInviteLink,
  TelegramMessage,
  TokenBucket,
  UnbanChatMemberParams,
} from "./types.js";

export class TelegramGateway {
  private client: ITelegramClient;
  private tokenBucket: TokenBucket;
  private serializer: Serializer;
  private dryRun: boolean;
  private logger: GatewayLogger;

  constructor(options: TelegramGatewayOptions & { serializer?: Serializer; perChatMinIntervalMs?: number }) {
    this.dryRun = options.dryRun ?? (process.env.TELEGRAM_ENTITLEMENT_DRY_RUN === "true");
    this.logger = options.logger ?? {
      info: (msg, ...args) => console.log(`[INFO] [TelegramGateway] ${msg}`, ...args),
      warn: (msg, ...args) => console.warn(`[WARN] [TelegramGateway] ${msg}`, ...args),
      error: (msg, ...args) => console.error(`[ERROR] [TelegramGateway] ${msg}`, ...args),
    };

    if (options.client) {
      this.client = options.client as ITelegramClient;
    } else {
      this.client = new TelegramHttpClient({
        botToken: options.botToken,
        apiBaseUrl: options.apiBaseUrl,
      });
    }

    if (options.tokenBucket) {
      this.tokenBucket = options.tokenBucket;
    } else {
      this.tokenBucket = new RedisTokenBucket({
        redisUrl: options.redisUrl,
        redisClient: options.redisClient as Redis | undefined,
        urgentRps: options.rateLimits?.urgentRps ?? 15,
        batchRps: options.rateLimits?.batchRps ?? 10,
      });
    }

    if (options.serializer) {
      this.serializer = options.serializer;
    } else {
      this.serializer = new ChatSerializer({
        minIntervalMs: options.perChatMinIntervalMs,
      });
    }
  }

  /**
   * Bọc mọi lệnh qua pipeline:
   * 1. Rate limit token bucket (chờ nếu quá hạn mức, không ném lỗi)
   * 2. Serialize theo chat_id (kèm trần 1 msg/s per-chat §8.3)
   * 3. Phân loại lỗi và tự động pause lane khi gặp 429 Retry-After (§7.4)
   */
  private async executeWithGuards<T>(
    chatId: number | string,
    lane: RateLimitLane,
    task: () => Promise<T>
  ): Promise<T> {
    return this.serializer.enqueue(chatId, async () => {
      // 1. Chờ rate limit token của làn tương ứng
      await this.tokenBucket.acquireOrWait(lane);

      // 2. Thực thi lệnh
      try {
        return await task();
      } catch (err) {
        if (err instanceof TelegramRateLimitError) {
          this.logger.warn(
            `Telegram API trả về 429 rate limit trên chat ${chatId}. Tự động pause lane ${lane} trong ${err.retryAfterSeconds}s (SPEC §7.4)`
          );
          if (this.tokenBucket.pauseLane) {
            await this.tokenBucket.pauseLane(lane, err.retryAfterSeconds);
          }
          throw err;
        }
        if (err instanceof TelegramApiError) {
          if (err.classification.type === "rate_limited" && err.classification.retryAfterSeconds) {
            if (this.tokenBucket.pauseLane) {
              await this.tokenBucket.pauseLane(lane, err.classification.retryAfterSeconds);
            }
          }
          throw err;
        }
        const classification = classifyTelegramError(err);
        if (classification.type === "rate_limited" && classification.retryAfterSeconds) {
          if (this.tokenBucket.pauseLane) {
            await this.tokenBucket.pauseLane(lane, classification.retryAfterSeconds);
          }
        }
        throw new TelegramApiError(classification.reason, classification);
      }
    });
  }

  // --- 8 API Methods (SPEC-worker-v2.0 §7.3, SPEC-cross-core-bot §7.4) ---

  /**
   * 1. sendMessage (send_dm, send_group, send_staff_topic)
   */
  async sendMessage(params: SendMessageParams): Promise<TelegramMessage> {
    const lane = params.lane ?? "batch";
    return this.executeWithGuards(params.chat_id, lane, () => this.client.sendMessage(params));
  }

  /**
   * 2. createChatInviteLink (create_invite_link)
   * Entitlement action (B-1): VẪN ĐI QUA rate limiter + serializer.
   * Nếu TELEGRAM_ENTITLEMENT_DRY_RUN bật (R3) -> log lệnh, KHÔNG gọi Telegram API thật.
   */
  async createChatInviteLink(params: CreateChatInviteLinkParams): Promise<TelegramInviteLink> {
    const lane = params.lane ?? "batch";
    return this.executeWithGuards(params.chat_id, lane, async () => {
      if (this.dryRun) {
        this.logger.info(`[DRY_RUN] createChatInviteLink trên chat ${params.chat_id} (bỏ qua API thật)`);
        return {
          invite_link: `https://t.me/+dry_run_invite_${params.chat_id}`,
          is_primary: false,
          is_revoked: false,
          creates_join_request: params.creates_join_request ?? false,
          name: params.name,
          expire_date: params.expire_date,
          member_limit: params.member_limit,
        };
      }
      return this.client.createChatInviteLink(params);
    });
  }

  /**
   * 3. banChatMember (kick_member bước 1 / ban)
   * Entitlement action: VẪN ĐI QUA rate limiter + serializer.
   * Nếu TELEGRAM_ENTITLEMENT_DRY_RUN bật (R3) -> log lệnh, KHÔNG gọi Telegram API thật.
   */
  async banChatMember(params: BanChatMemberParams): Promise<boolean> {
    const lane = params.lane ?? "batch";
    return this.executeWithGuards(params.chat_id, lane, async () => {
      if (this.dryRun) {
        this.logger.info(`[DRY_RUN] banChatMember trên chat ${params.chat_id} cho user ${params.user_id} (bỏ qua API thật)`);
        return true;
      }
      return this.client.banChatMember(params);
    });
  }

  /**
   * 4. unbanChatMember (kick_member bước 2: unban để học viên chỉ bị đẩy ra ngoài)
   * Entitlement action: VẪN ĐI QUA rate limiter + serializer.
   * Nếu TELEGRAM_ENTITLEMENT_DRY_RUN bật (R3) -> log lệnh, KHÔNG gọi Telegram API thật.
   */
  async unbanChatMember(params: UnbanChatMemberParams): Promise<boolean> {
    const lane = params.lane ?? "batch";
    return this.executeWithGuards(params.chat_id, lane, async () => {
      if (this.dryRun) {
        this.logger.info(`[DRY_RUN] unbanChatMember trên chat ${params.chat_id} cho user ${params.user_id} (bỏ qua API thật)`);
        return true;
      }
      return this.client.unbanChatMember(params);
    });
  }

  /**
   * 5. restrictChatMember (restrict_member)
   * Entitlement action: VẪN ĐI QUA rate limiter + serializer.
   * Nếu TELEGRAM_ENTITLEMENT_DRY_RUN bật (R3) -> log lệnh, KHÔNG gọi Telegram API thật.
   */
  async restrictChatMember(params: RestrictChatMemberParams): Promise<boolean> {
    const lane = params.lane ?? "batch";
    return this.executeWithGuards(params.chat_id, lane, async () => {
      if (this.dryRun) {
        this.logger.info(`[DRY_RUN] restrictChatMember trên chat ${params.chat_id} cho user ${params.user_id} (bỏ qua API thật)`);
        return true;
      }
      return this.client.restrictChatMember(params);
    });
  }

  /**
   * 6. approveChatJoinRequest (approve_join) - Mặc định làn urgent
   */
  async approveChatJoinRequest(params: ApproveChatJoinRequestParams): Promise<boolean> {
    const lane = params.lane ?? "urgent";
    return this.executeWithGuards(params.chat_id, lane, () => this.client.approveChatJoinRequest(params));
  }

  /**
   * 7. declineChatJoinRequest (decline_join) - Mặc định làn urgent
   */
  async declineChatJoinRequest(params: DeclineChatJoinRequestParams): Promise<boolean> {
    const lane = params.lane ?? "urgent";
    return this.executeWithGuards(params.chat_id, lane, () => this.client.declineChatJoinRequest(params));
  }

  /**
   * 8. getChatMember (kiểm tra membership R1 lớp 2, assert permissions lúc bootstrap)
   */
  async getChatMember(params: GetChatMemberParams): Promise<TelegramChatMember> {
    const lane = params.lane ?? "batch";
    return this.executeWithGuards(params.chat_id, lane, () => this.client.getChatMember(params));
  }

  /**
   * Assert quyền an ninh của bot trong group (SPEC-cross-core-bot §8.4)
   * Ném TelegramSecurityError nếu phát hiện can_delete_messages hoặc can_promote_members
   */
  async assertBotGroupPermissions(chatId: number | string, botUserId: number): Promise<TelegramChatMember> {
    return assertBotGroupPermissions({
      client: this,
      chatId,
      botUserId,
    });
  }

  async close(): Promise<void> {
    if (this.tokenBucket.close) {
      await this.tokenBucket.close();
    }
  }
}
