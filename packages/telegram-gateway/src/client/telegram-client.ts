// HTTP Client gọi Telegram Bot API trực tiếp (SPEC-worker-v2.0 §7.3, SPEC-cross-core-bot §7.4)
import type {
  ApproveChatJoinRequestParams,
  BanChatMemberParams,
  CreateChatInviteLinkParams,
  DeclineChatJoinRequestParams,
  GetChatMemberParams,
  RestrictChatMemberParams,
  SendMessageParams,
  TelegramApiResponse,
  TelegramChatMember,
  TelegramInviteLink,
  TelegramMessage,
  UnbanChatMemberParams,
} from "../types.js";
import {
  TelegramApiError,
  TelegramGatewayError,
  TelegramRateLimitError,
} from "../errors/telegram-error.js";
import { classifyTelegramError } from "../errors/error-classifier.js";

export interface ITelegramClient {
  sendMessage(params: SendMessageParams): Promise<TelegramMessage>;
  createChatInviteLink(params: CreateChatInviteLinkParams): Promise<TelegramInviteLink>;
  banChatMember(params: BanChatMemberParams): Promise<boolean>;
  unbanChatMember(params: UnbanChatMemberParams): Promise<boolean>;
  restrictChatMember(params: RestrictChatMemberParams): Promise<boolean>;
  approveChatJoinRequest(params: ApproveChatJoinRequestParams): Promise<boolean>;
  declineChatJoinRequest(params: DeclineChatJoinRequestParams): Promise<boolean>;
  getChatMember(params: GetChatMemberParams): Promise<TelegramChatMember>;
}

export interface TelegramHttpClientOptions {
  botToken: string;
  apiBaseUrl?: string; // mặc định https://api.telegram.org
  fetchFn?: typeof fetch;
}

export class TelegramHttpClient implements ITelegramClient {
  private botToken: string;
  private apiBaseUrl: string;
  private fetch: typeof fetch;

  constructor(options: TelegramHttpClientOptions) {
    this.botToken = options.botToken;
    this.apiBaseUrl = options.apiBaseUrl || "https://api.telegram.org";
    this.fetch = options.fetchFn || globalThis.fetch;
  }

  private async callApi<T>(method: string, body: Record<string, unknown>): Promise<T> {
    const url = `${this.apiBaseUrl}/bot${this.botToken}/${method}`;
    let response: Response;

    try {
      response = await this.fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch (networkErr) {
      const classification = classifyTelegramError(networkErr);
      // N-1(b): truyền `extra` để poller (Task 2) đọc được err.statusCode / telegramErrorCode / description
      throw new TelegramApiError(classification.reason, classification, {
        statusCode: classification.statusCode,
        telegramErrorCode: classification.telegramErrorCode,
        description: classification.telegramDescription ?? classification.reason,
      });
    }

    let json: TelegramApiResponse<T>;
    try {
      json = (await response.json()) as TelegramApiResponse<T>;
    } catch (parseErr) {
      throw new TelegramApiError(
        `Failed to parse Telegram API JSON response: ${(parseErr as Error).message}`,
        {
          type: "retryable",
          reason: "JSON parse failure",
          statusCode: response.status,
        }
      );
    }

    if (response.status === 429) {
      const retryAfter = json.parameters?.retry_after || 1;
      throw new TelegramRateLimitError(
        json.description || `Telegram rate limit (429): retry after ${retryAfter}s`,
        retryAfter
      );
    }

    if (!json.ok) {
      const classification = classifyTelegramError({
        statusCode: response.status,
        error_code: json.error_code,
        description: json.description,
        parameters: json.parameters,
      });
      // N-1(b): giữ nguyên statusCode HTTP thật + error_code/description từ Telegram
      throw new TelegramApiError(
        json.description || `Telegram API call ${method} failed with code ${json.error_code}`,
        classification,
        {
          statusCode: response.status,
          telegramErrorCode: json.error_code,
          description: json.description,
        }
      );
    }

    // N-1(a): ok:true mà thiếu `result` là phản hồi dị thường. Trả `undefined` ép kiểu thành T
    // khiến caller (vd assertBotGroupPermissions đọc member.status) ném TypeError ⇒ classifier
    // xếp `fatal` ⇒ dead-letter. Chặn ngay tại đây bằng lỗi có ngữ nghĩa.
    if (json.result === undefined) {
      throw new TelegramGatewayError(
        `Telegram API call ${method} trả ok:true nhưng thiếu trường 'result'`
      );
    }

    return json.result as T;
  }

  async sendMessage(params: SendMessageParams): Promise<TelegramMessage> {
    const { lane: _lane, ...body } = params;
    return this.callApi<TelegramMessage>("sendMessage", body);
  }

  async createChatInviteLink(params: CreateChatInviteLinkParams): Promise<TelegramInviteLink> {
    const { lane: _lane, ...body } = params;
    return this.callApi<TelegramInviteLink>("createChatInviteLink", body);
  }

  async banChatMember(params: BanChatMemberParams): Promise<boolean> {
    const { lane: _lane, ...body } = params;
    return this.callApi<boolean>("banChatMember", body);
  }

  async unbanChatMember(params: UnbanChatMemberParams): Promise<boolean> {
    const { lane: _lane, ...body } = params;
    return this.callApi<boolean>("unbanChatMember", body);
  }

  async restrictChatMember(params: RestrictChatMemberParams): Promise<boolean> {
    const { lane: _lane, ...body } = params;
    return this.callApi<boolean>("restrictChatMember", body);
  }

  async approveChatJoinRequest(params: ApproveChatJoinRequestParams): Promise<boolean> {
    const { lane: _lane, ...body } = params;
    return this.callApi<boolean>("approveChatJoinRequest", body);
  }

  async declineChatJoinRequest(params: DeclineChatJoinRequestParams): Promise<boolean> {
    const { lane: _lane, ...body } = params;
    return this.callApi<boolean>("declineChatJoinRequest", body);
  }

  async getChatMember(params: GetChatMemberParams): Promise<TelegramChatMember> {
    const { lane: _lane, ...body } = params;
    return this.callApi<TelegramChatMember>("getChatMember", body);
  }
}
