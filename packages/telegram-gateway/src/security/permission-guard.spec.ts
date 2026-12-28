// Test acceptance row 3: Cấm can_delete_messages/can_promote_members
// Counterexample: Đọc config thay vì Telegram API: config nói không nhưng quyền thật có ⇒ đỏ.
// Fix: assertBotGroupPermissions gọi API thật của Telegram -> xanh.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TelegramSecurityError } from "../errors/telegram-error.js";
import { assertBotGroupPermissions, assertBotPermissionsFromConfig, type BotPermissionClient } from "./permission-guard.js";

describe("Acceptance Row 3: Security Permissions Guard", () => {
  it("COUNTEREXAMPLE: assertBotPermissionsFromConfig bỏ lọt quyền thừa khi config nói không (bằng chứng tin mù quáng vào config)", async () => {
    // Giả sử config tĩnh nói bot sạch (không có can_delete_messages), nhưng thực tế trên Telegram bot bị cấp thừa quyền
    const fakeConfig = {
      can_delete_messages: false, // Config nói KHÔNG
      can_promote_members: false,
    };

    // Client mock trả về quyền THẬT từ Telegram API (có can_delete_messages = true)
    const mockRealApi: BotPermissionClient = {
      async getChatMember() {
        return {
          status: "administrator",
          user: { id: 12345, is_bot: true, first_name: "TestBot" },
          can_invite_users: true,
          can_restrict_members: true,
          can_delete_messages: true, // THỰC TẾ TRÊN TELEGRAM CÓ QUYỀN NÀY!
          can_promote_members: false,
        };
      },
    };

    // Với hàm kiểm tra bằng config -> BỎ LỌT lỗ hổng (không ném lỗi)
    assert.doesNotThrow(() => {
      assertBotPermissionsFromConfig(fakeConfig);
    }, "Chứng minh đọc config sẽ bỏ sót quyền thừa nguy hiểm thực tế");

    // Trong khi nếu kiểm tra bằng API thật -> PHẢI NÉM LỖI NGAY LẬP TỨC
    await assert.rejects(
      async () => {
        await assertBotGroupPermissions({
          client: mockRealApi,
          chatId: -100123456789,
          botUserId: 12345,
        });
      },
      (err: Error) => {
        assert.ok(err instanceof TelegramSecurityError);
        assert.ok(err.message.includes("can_delete_messages"));
        return true;
      },
      "Phải ném TelegramSecurityError vì phát hiện can_delete_messages"
    );
  });

  it("ACCEPTANCE ROW 3: Chặn ngay lập tức khi API trả can_delete_messages = true", async () => {
    const mockClient: BotPermissionClient = {
      async getChatMember() {
        return {
          status: "administrator",
          user: { id: 12345, is_bot: true, first_name: "TestBot" },
          can_invite_users: true,
          can_restrict_members: true,
          can_delete_messages: true, // VI PHẠM AN NINH
          can_promote_members: false,
        };
      },
    };

    await assert.rejects(
      async () => {
        await assertBotGroupPermissions({
          client: mockClient,
          chatId: -100123456789,
          botUserId: 12345,
        });
      },
      (err: Error) => {
        assert.ok(err instanceof TelegramSecurityError);
        assert.ok(err.message.includes("can_delete_messages"));
        return true;
      }
    );
  });

  it("ACCEPTANCE ROW 3: Chặn ngay lập tức khi API trả can_promote_members = true", async () => {
    const mockClient: BotPermissionClient = {
      async getChatMember() {
        return {
          status: "administrator",
          user: { id: 12345, is_bot: true, first_name: "TestBot" },
          can_invite_users: true,
          can_restrict_members: true,
          can_delete_messages: false,
          can_promote_members: true, // VI PHẠM AN NINH
        };
      },
    };

    await assert.rejects(
      async () => {
        await assertBotGroupPermissions({
          client: mockClient,
          chatId: -100123456789,
          botUserId: 12345,
        });
      },
      (err: Error) => {
        assert.ok(err instanceof TelegramSecurityError);
        assert.ok(err.message.includes("can_promote_members"));
        return true;
      }
    );
  });

  it("ACCEPTANCE ROW 3: Cho phép khi quyền hợp lệ theo đúng SPEC §8.4 (can_invite_users, can_restrict_members)", async () => {
    const mockClient: BotPermissionClient = {
      async getChatMember() {
        return {
          status: "administrator",
          user: { id: 12345, is_bot: true, first_name: "TestBot" },
          can_invite_users: true,
          can_restrict_members: true,
          can_delete_messages: false,
          can_promote_members: false,
        };
      },
    };

    const member = await assertBotGroupPermissions({
      client: mockClient,
      chatId: -100123456789,
      botUserId: 12345,
    });

    assert.equal(member.status, "administrator");
    assert.equal(member.can_invite_users, true);
    assert.equal(member.can_restrict_members, true);
  });
});
