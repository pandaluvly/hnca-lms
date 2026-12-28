// Định nghĩa kiểu dữ liệu cho Telegram Gateway (SPEC-cross-core-bot §7.4, §8.3-8.4, SPEC-worker-v2.0 §7.3-7.5)

export type RateLimitLane = "urgent" | "batch";

export interface TokenAcquireResult {
  allowed: boolean;
  waitMs: number;
  remainingTokens: number;
}

export interface TokenBucket {
  acquire(lane: RateLimitLane, tokens?: number, nowMs?: number): Promise<TokenAcquireResult>;
  acquireOrWait(lane: RateLimitLane, tokens?: number, nowProvider?: number | (() => number)): Promise<void>;
  pauseLane?(lane: RateLimitLane, pauseSeconds: number, nowMs?: number): Promise<void>;
  isLanePaused?(lane: RateLimitLane, nowMs?: number): Promise<{ paused: boolean; remainingPauseMs: number }>;
  reset?(lane?: RateLimitLane): Promise<void>;
  close?(): Promise<void>;
}

export type ErrorClassificationType = "rate_limited" | "fatal" | "retryable";

export interface ErrorClassification {
  type: ErrorClassificationType;
  reason: string;
  retryAfterSeconds?: number;
  statusCode?: number;
  telegramErrorCode?: number;
  telegramDescription?: string;
}

// Tham số các method Telegram API

export interface SendMessageParams {
  chat_id: number | string;
  text: string;
  parse_mode?: "HTML" | "MarkdownV2" | "Markdown";
  message_thread_id?: number;
  disable_web_page_preview?: boolean;
  reply_markup?: unknown;
  lane?: RateLimitLane;
}

export interface TelegramMessage {
  message_id: number;
  chat: {
    id: number;
    title?: string;
    type: string;
  };
  date: number;
  text?: string;
  [key: string]: unknown;
}

export interface CreateChatInviteLinkParams {
  chat_id: number | string;
  name?: string;
  expire_date?: number;
  member_limit?: number;
  creates_join_request?: boolean;
  lane?: RateLimitLane;
}

export interface TelegramInviteLink {
  invite_link: string;
  creator?: unknown;
  creates_join_request?: boolean;
  is_primary?: boolean;
  is_revoked?: boolean;
  name?: string;
  expire_date?: number;
  member_limit?: number;
  [key: string]: unknown;
}

export interface BanChatMemberParams {
  chat_id: number | string;
  user_id: number;
  until_date?: number;
  revoke_messages?: boolean;
  lane?: RateLimitLane;
}

export interface UnbanChatMemberParams {
  chat_id: number | string;
  user_id: number;
  only_if_banned?: boolean;
  lane?: RateLimitLane;
}

export interface TelegramChatPermissions {
  can_send_messages?: boolean;
  can_send_audios?: boolean;
  can_send_documents?: boolean;
  can_send_photos?: boolean;
  can_send_videos?: boolean;
  can_send_video_notes?: boolean;
  can_send_voice_notes?: boolean;
  can_send_polls?: boolean;
  can_send_other_messages?: boolean;
  can_add_web_page_previews?: boolean;
  can_change_info?: boolean;
  can_invite_users?: boolean;
  can_pin_messages?: boolean;
  can_manage_topics?: boolean;
}

export interface RestrictChatMemberParams {
  chat_id: number | string;
  user_id: number;
  permissions: TelegramChatPermissions;
  until_date?: number;
  lane?: RateLimitLane;
}

export interface ApproveChatJoinRequestParams {
  chat_id: number | string;
  user_id: number;
  lane?: RateLimitLane;
}

export interface DeclineChatJoinRequestParams {
  chat_id: number | string;
  user_id: number;
  lane?: RateLimitLane;
}

export interface GetChatMemberParams {
  chat_id: number | string;
  user_id: number;
  lane?: RateLimitLane;
}

export interface TelegramChatMember {
  status: "creator" | "administrator" | "member" | "restricted" | "left" | "kicked";
  user: {
    id: number;
    is_bot: boolean;
    first_name: string;
    username?: string;
  };
  can_delete_messages?: boolean;
  can_promote_members?: boolean;
  can_invite_users?: boolean;
  can_restrict_members?: boolean;
  can_manage_topics?: boolean;
  [key: string]: unknown;
}

export interface TelegramApiResponse<T = unknown> {
  ok: boolean;
  result?: T;
  error_code?: number;
  description?: string;
  parameters?: {
    retry_after?: number;
    migrate_to_chat_id?: number;
  };
}

export interface GatewayLogger {
  info(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
  debug?(message: string, ...args: unknown[]): void;
}

export interface TelegramGatewayOptions {
  botToken: string;
  redisUrl?: string;
  redisClient?: unknown;
  apiBaseUrl?: string;
  dryRun?: boolean; // TELEGRAM_ENTITLEMENT_DRY_RUN (R3)
  logger?: GatewayLogger;
  rateLimits?: {
    urgentRps?: number; // mặc định 15
    batchRps?: number;  // mặc định 10
  };
  tokenBucket?: TokenBucket;
  client?: unknown;
}
