import type { ZaloBotApi, ZaloParsedEvent } from "./types.js";

/**
 * Escape HTML cho nội dung từ người dùng trước khi ghép vào tin nhắn parse_mode=html.
 * RÀNG BUỘC CỨNG (đo thật 2026-09-02):
 * Escape đúng thứ tự: & trước, sau đó mới tới < và >.
 * Làm sai thứ tự sẽ bị escape chồng chéo (vd &lt; thành &amp;lt;).
 */
export function escapeHtml(str: string): string {
  if (!str) return "";
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Định dạng nội dung tin nhắn echo xác nhận.
 * Mọi trường từ payload người dùng (messageId, fromDisplayName, text) PHẢI qua escapeHtml.
 */
export function formatEchoMessage(event: ZaloParsedEvent, botDisplayName?: string): string {
  const safeMsgId = escapeHtml(event.messageId);
  const safeSender = escapeHtml(event.fromDisplayName || "học viên");
  const safeText = event.text ? escapeHtml(event.text) : "";
  const botPrefix = botDisplayName ? `[${escapeHtml(botDisplayName)}] ` : "";

  if (safeText) {
    return `${botPrefix}Đã nhận tin [<code>${safeMsgId}</code>] từ <b>${safeSender}</b>: ${safeText}`;
  }
  return `${botPrefix}Đã nhận tin [<code>${safeMsgId}</code>] từ <b>${safeSender}</b>`;
}

/**
 * Đọc tên bot ĐỘNG từ getMe lúc khởi động, CẤM hardcode.
 * - Trả về display_name nếu getMe thành công (ok: true).
 * - Trả về undefined nếu getMe trả ok: false hoặc không có display_name.
 * - Trả về undefined và log cảnh báo console.warn nếu getMe ném lỗi (không crash app).
 */
export async function resolveBotDisplayName(
  zaloClient?: Pick<ZaloBotApi, "getMe"> | null
): Promise<string | undefined> {
  if (!zaloClient) {
    return undefined;
  }
  try {
    const me = await zaloClient.getMe();
    const botName = me.ok ? me.result?.display_name : undefined;
    if (botName) {
      console.log(`Zalo Bot name dynamically fetched: "${botName}"`);
      return botName;
    }
  } catch (err) {
    console.warn("Could not fetch bot name from getMe at startup:", err);
  }
  return undefined;
}

/** Trần thời gian cho một lời gọi `sendChatAction`. */
export const CHAT_ACTION_TIMEOUT_MS = 5_000;
/**
 * Trần thời gian cho một lời gọi `sendMessage`. Hết giờ thì lời gọi ném lỗi (mọi chỗ gọi đều bắt), nên
 * một lần Zalo treo không giữ mãi khoá đếm tin tháng hay khoá dòng đơn website của vòng báo.
 */
export const SEND_MESSAGE_TIMEOUT_MS = 10_000;

export interface ZaloClientOptions {
  botToken: string;
  baseUrl?: string;
  fetchFn?: typeof fetch;
  /** Mặc định `SEND_MESSAGE_TIMEOUT_MS`. */
  sendMessageTimeoutMs?: number;
}

export class ZaloClient implements ZaloBotApi {
  private readonly botToken: string;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly sendMessageTimeoutMs: number;

  constructor(options: ZaloClientOptions) {
    this.botToken = options.botToken;
    this.baseUrl = (options.baseUrl || "https://bot-api.zapps.me").replace(/\/$/, "");
    this.fetchFn = options.fetchFn || fetch;
    this.sendMessageTimeoutMs = options.sendMessageTimeoutMs ?? SEND_MESSAGE_TIMEOUT_MS;
  }

  async getMe(): Promise<{ ok: boolean; result?: { id?: string; display_name?: string } }> {
    const url = `${this.baseUrl}/bot${this.botToken}/getMe`;
    const res = await this.fetchFn(url, {
      method: "GET",
      headers: { "Content-Type": "application/json" },
    });
    if (!res.ok) {
      return { ok: false };
    }
    return (await res.json()) as { ok: boolean; result?: { id?: string; display_name?: string } };
  }

  async sendMessage(params: {
    chat_id: string;
    text: string;
    parse_mode?: "html" | "markdown";
  }): Promise<{ ok: boolean; result?: { message_id?: string } }> {
    const url = `${this.baseUrl}/bot${this.botToken}/sendMessage`;
    const res = await this.fetchFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: params.chat_id,
        text: params.text,
        parse_mode: params.parse_mode || "html",
      }),
      signal: AbortSignal.timeout(this.sendMessageTimeoutMs),
    });
    if (!res.ok) {
      return { ok: false };
    }
    return (await res.json()) as { ok: boolean; result?: { message_id?: string } };
  }

  /**
   * `sendChatAction` — Zalo giữ trạng thái "đang soạn tin" khoảng 10 giây. Có timeout ngắn để
   * một lời gọi treo không giữ khoá đếm tin tháng.
   */
  async sendChatAction(params: { chat_id: string; action: "typing" }): Promise<{ ok: boolean }> {
    const url = `${this.baseUrl}/bot${this.botToken}/sendChatAction`;
    const res = await this.fetchFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: params.chat_id, action: params.action }),
      signal: AbortSignal.timeout(CHAT_ACTION_TIMEOUT_MS),
    });
    if (!res.ok) return { ok: false };
    const body = (await res.json().catch(() => null)) as { ok?: unknown } | null;
    return { ok: body?.ok === true };
  }
}
