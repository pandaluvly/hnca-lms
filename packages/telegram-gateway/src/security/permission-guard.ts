// Kiểm tra quyền hạn an ninh bắt buộc của bot (SPEC-cross-core-bot §8.4, PLAN-worker-phase3a §73-84)
// Cấm tuyệt đối can_delete_messages và can_promote_members — không tin cấu hình tĩnh, phải hỏi Telegram API thật.

import { TelegramSecurityError } from "../errors/telegram-error.js";
import type { TelegramChatMember } from "../types.js";

export interface BotPermissionClient {
  getChatMember(params: { chat_id: number | string; user_id: number }): Promise<TelegramChatMember>;
}

/**
 * Cài đặt SAI / COUNTEREXAMPLE: Đọc cấu hình tĩnh (Config-based Assert).
 * Bỏ qua API thật, chỉ tin vào file cấu hình -> để lọt khi Telegram group thật cấp quyền thừa.
 */
export function assertBotPermissionsFromConfig(config: { can_delete_messages?: boolean; can_promote_members?: boolean }): boolean {
  if (config.can_delete_messages) {
    throw new TelegramSecurityError("can_delete_messages", "Cấu hình chứa quyền bị cấm: can_delete_messages");
  }
  if (config.can_promote_members) {
    throw new TelegramSecurityError("can_promote_members", "Cấu hình chứa quyền bị cấm: can_promote_members");
  }
  return true;
}

/**
 * Cài đặt ĐÚNG: Hỏi API Telegram thật (Live getChatMember Assert).
 * Không tin cấu hình nhóm, gọi getChatMember chính bot và chặn nếu có quyền bị cấm.
 */
export async function assertBotGroupPermissions(params: {
  client: BotPermissionClient;
  chatId: number | string;
  botUserId: number;
}): Promise<TelegramChatMember> {
  const member = await params.client.getChatMember({
    chat_id: params.chatId,
    user_id: params.botUserId,
  });

  // Chỉ cần bot là admin, kiểm tra các cờ bị cấm
  if (member.status === "administrator" || member.status === "creator") {
    if (member.can_delete_messages === true) {
      throw new TelegramSecurityError(
        "can_delete_messages",
        `Vi phạm an ninh (SPEC-cross-core-bot §8.4): Bot trong nhóm ${params.chatId} có quyền bị cấm can_delete_messages = true`
      );
    }
    if (member.can_promote_members === true) {
      throw new TelegramSecurityError(
        "can_promote_members",
        `Vi phạm an ninh (SPEC-cross-core-bot §8.4): Bot trong nhóm ${params.chatId} có quyền bị cấm can_promote_members = true`
      );
    }
  }

  return member;
}
