// Cổng ra Telegram của poller `telegram_action` — PLAN-worker-phase3a.md §2.
//
// Vì sao có lớp port này thay vì gọi thẳng `TelegramGateway` trong poller:
// hàng Acceptance #1 và #2 phải assert bằng **ĐẾM SỐ LẦN GỌI**, không phải
// bằng kết quả nghiệp vụ — "áp lớp 2 cho mọi action" là loại sai mà nghiệp vụ
// vẫn đúng, chỉ âm thầm ăn ngân sách rate limit. Đếm được thì test mới phá
// lại được; muốn đếm thì điểm gọi phải là một interface hẹp, thay thế được.

import { TelegramGateway } from "@hnca/telegram-gateway";

export interface TelegramActionCommand {
  action_type: string;
  /** `target_chat_id` của receipt, dạng chuỗi — gateway nhận `number | string`. */
  chat_id: string;
  /** `telegram_accounts.telegram_user_id`, KHÔNG phải `nguoi_dung.id`. */
  telegram_user_id: string;
  payload_json: unknown;
}

/**
 * Lỗi cấu hình/dữ liệu — không phải sự cố hạ tầng, retry 5 lần cũng ra đúng
 * kết quả đó. `status: 400` để `classifyError()` (`runtime/retry.ts`) xếp vào
 * `terminal` ⇒ đi thẳng dead_letter thay vì quay vòng 1 giờ (§11.1).
 */
export class TelegramActionContractError extends Error {
  readonly status = 400;

  constructor(message: string) {
    super(message);
    this.name = "TelegramActionContractError";
  }
}

export interface TelegramActionExecutor {
  /** R1 lớp 2. CHỈ được gọi cho action phá huỷ — xem `DESTRUCTIVE_ACTION_TYPES`. */
  isStillMember(chatId: string, telegramUserId: string): Promise<boolean>;
  /** Thực thi lệnh thật. Giá trị trả về ghi vào `external_result`. */
  perform(command: TelegramActionCommand): Promise<unknown>;
}

/** Còn được coi là "ở trong nhóm" — `restricted` vẫn là member đang bị hạn chế. */
const MEMBER_STATUSES = new Set(["creator", "administrator", "member", "restricted"]);

function requireText(payload: unknown): string {
  if (typeof payload === "object" && payload !== null) {
    const text = (payload as { text?: unknown }).text;
    if (typeof text === "string" && text.length > 0) return text;
  }
  throw new TelegramActionContractError("payload_json.text thiếu hoặc rỗng cho action gửi tin.");
}

function optionalThreadId(payload: unknown): number | undefined {
  if (typeof payload === "object" && payload !== null) {
    const threadId = (payload as { message_thread_id?: unknown }).message_thread_id;
    if (typeof threadId === "number") return threadId;
  }
  return undefined;
}

/**
 * Adapter trên `TelegramGateway` (Task 1, đã ACCEPTED — KHÔNG sửa package đó).
 * Ánh xạ `action_type` -> API theo §7.3 `05. SPEC-worker-v2.0.md`.
 *
 * ⚠️ HÌNH DẠNG `payload_json` cho nhóm `send_*` (`text`, `message_thread_id`)
 * là GIẢ ĐỊNH của task này: chưa có spec nào chốt nó, và producer thật
 * (`telegram_notifier`, task 3.2) chưa tồn tại. Sai hình dạng ⇒
 * `TelegramActionContractError` ⇒ dead_letter ngay, KHÔNG gửi bừa.
 */
export class GatewayTelegramActionExecutor implements TelegramActionExecutor {
  constructor(private readonly gateway: TelegramGateway) {}

  async isStillMember(chatId: string, telegramUserId: string): Promise<boolean> {
    const member = await this.gateway.getChatMember({
      chat_id: chatId,
      user_id: Number(telegramUserId),
    });
    return MEMBER_STATUSES.has(member.status);
  }

  async perform(command: TelegramActionCommand): Promise<unknown> {
    const chatId = command.chat_id;
    const userId = Number(command.telegram_user_id);

    switch (command.action_type) {
      case "send_dm":
      case "send_group":
      case "send_staff_topic": {
        const message = await this.gateway.sendMessage({
          chat_id: chatId,
          text: requireText(command.payload_json),
          message_thread_id: optionalThreadId(command.payload_json),
        });
        return { message_id: message.message_id };
      }
      case "create_invite_link": {
        // §7.3: "lưu link vào external_result, retry đọc lại".
        const link = await this.gateway.createChatInviteLink({ chat_id: chatId, member_limit: 1 });
        return { invite_link: link.invite_link };
      }
      case "kick_member": {
        // §7.3: ban rồi unban — học viên bị đẩy ra ngoài, KHÔNG bị cấm quay lại.
        await this.gateway.banChatMember({ chat_id: chatId, user_id: userId });
        await this.gateway.unbanChatMember({ chat_id: chatId, user_id: userId, only_if_banned: true });
        return { kicked: true };
      }
      case "ban": {
        await this.gateway.banChatMember({ chat_id: chatId, user_id: userId });
        return { banned: true };
      }
      case "restrict_member":
      case "restrict": {
        await this.gateway.restrictChatMember({
          chat_id: chatId,
          user_id: userId,
          permissions: { can_send_messages: false },
        });
        return { restricted: true };
      }
      case "approve_join": {
        await this.gateway.approveChatJoinRequest({ chat_id: chatId, user_id: userId });
        return { approved: true };
      }
      case "decline_join": {
        await this.gateway.declineChatJoinRequest({ chat_id: chatId, user_id: userId });
        return { declined: true };
      }
      default:
        throw new TelegramActionContractError(`action_type không nằm trong ánh xạ §7.3: ${command.action_type}`);
    }
  }
}
