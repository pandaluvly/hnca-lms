// Test toàn diện cho TelegramGateway (SPEC-cross-core-bot §7.4, §8.3-8.4, SPEC-worker-v2.0 §7.3-7.5)

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ITelegramClient } from "./client/telegram-client.js";
import { TelegramRateLimitError } from "./errors/telegram-error.js";
import { TelegramGateway } from "./gateway.js";
import { InProcessTokenBucket } from "./rate-limiter/in-process-token-bucket.js";
import type {
  ApproveChatJoinRequestParams,
  BanChatMemberParams,
  CreateChatInviteLinkParams,
  DeclineChatJoinRequestParams,
  GetChatMemberParams,
  RestrictChatMemberParams,
  SendMessageParams,
  TelegramChatMember,
  TelegramInviteLink,
  TelegramMessage,
  UnbanChatMemberParams,
} from "./types.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class MockTelegramClient implements ITelegramClient {
  public calls: { method: string; params: unknown }[] = [];
  public failWithRateLimit = false;

  async sendMessage(params: SendMessageParams): Promise<TelegramMessage> {
    if (this.failWithRateLimit) {
      throw new TelegramRateLimitError("Too Many Requests: retry after 2", 2);
    }
    this.calls.push({ method: "sendMessage", params });
    return {
      message_id: 101,
      chat: { id: Number(params.chat_id), type: "group" },
      date: Math.floor(Date.now() / 1000),
      text: params.text,
    };
  }

  async createChatInviteLink(params: CreateChatInviteLinkParams): Promise<TelegramInviteLink> {
    this.calls.push({ method: "createChatInviteLink", params });
    return {
      invite_link: `https://t.me/+invite_${params.chat_id}`,
      name: params.name,
      member_limit: params.member_limit,
    };
  }

  async banChatMember(params: BanChatMemberParams): Promise<boolean> {
    this.calls.push({ method: "banChatMember", params });
    return true;
  }

  async unbanChatMember(params: UnbanChatMemberParams): Promise<boolean> {
    this.calls.push({ method: "unbanChatMember", params });
    return true;
  }

  async restrictChatMember(params: RestrictChatMemberParams): Promise<boolean> {
    this.calls.push({ method: "restrictChatMember", params });
    return true;
  }

  async approveChatJoinRequest(params: ApproveChatJoinRequestParams): Promise<boolean> {
    this.calls.push({ method: "approveChatJoinRequest", params });
    return true;
  }

  async declineChatJoinRequest(params: DeclineChatJoinRequestParams): Promise<boolean> {
    this.calls.push({ method: "declineChatJoinRequest", params });
    return true;
  }

  async getChatMember(params: GetChatMemberParams): Promise<TelegramChatMember> {
    this.calls.push({ method: "getChatMember", params });
    return {
      status: "administrator",
      user: { id: params.user_id, is_bot: true, first_name: "TestBot" },
      can_invite_users: true,
      can_restrict_members: true,
      can_delete_messages: false,
      can_promote_members: false,
    };
  }
}

describe("TelegramGateway Full Facade Tests", () => {
  it("Thực thi thành công 8 API methods cơ bản qua Gateway", async () => {
    const mockClient = new MockTelegramClient();
    const tokenBucket = new InProcessTokenBucket({ urgentRps: 100, batchRps: 100 });

    const gateway = new TelegramGateway({
      botToken: "fake_token",
      client: mockClient,
      tokenBucket,
      dryRun: false,
      perChatMinIntervalMs: 0,
    });

    // 1. sendMessage
    const msg = await gateway.sendMessage({ chat_id: 1001, text: "Xin chào học viên" });
    assert.equal(msg.message_id, 101);
    assert.equal(msg.text, "Xin chào học viên");

    // 2. createChatInviteLink
    const link = await gateway.createChatInviteLink({ chat_id: 1001, member_limit: 1 });
    assert.equal(link.invite_link, "https://t.me/+invite_1001");

    // 3. banChatMember
    const banRes = await gateway.banChatMember({ chat_id: 1001, user_id: 555 });
    assert.equal(banRes, true);

    // 4. unbanChatMember
    const unbanRes = await gateway.unbanChatMember({ chat_id: 1001, user_id: 555 });
    assert.equal(unbanRes, true);

    // 5. restrictChatMember
    const restrictRes = await gateway.restrictChatMember({
      chat_id: 1001,
      user_id: 555,
      permissions: { can_send_messages: false },
    });
    assert.equal(restrictRes, true);

    // 6. approveChatJoinRequest
    const approveRes = await gateway.approveChatJoinRequest({ chat_id: 1001, user_id: 555 });
    assert.equal(approveRes, true);

    // 7. declineChatJoinRequest
    const declineRes = await gateway.declineChatJoinRequest({ chat_id: 1001, user_id: 555 });
    assert.equal(declineRes, true);

    // 8. getChatMember
    const member = await gateway.getChatMember({ chat_id: 1001, user_id: 555 });
    assert.equal(member.status, "administrator");

    assert.equal(mockClient.calls.length, 8, "Đã gọi đúng 8 API methods");
  });

  it("B-1 & R3: TELEGRAM_ENTITLEMENT_DRY_RUN phủ cả 4 lệnh entitlement (invite/ban/unban/restrict) — log lệnh, KHÔNG gọi API", async () => {
    const mockClient = new MockTelegramClient();
    const tokenBucket = new InProcessTokenBucket({ urgentRps: 10, batchRps: 10 });
    const logMessages: string[] = [];

    const gateway = new TelegramGateway({
      botToken: "fake_token",
      client: mockClient,
      tokenBucket,
      dryRun: true, // BẬT DRY RUN
      perChatMinIntervalMs: 0,
      logger: {
        info: (msg) => logMessages.push(msg),
        warn: () => {},
        error: () => {},
      },
    });

    // Gọi đủ 4 lệnh entitlement theo DR §R3 (invite, ban, unban, restrict)
    const inviteRes = await gateway.createChatInviteLink({ chat_id: 2002, member_limit: 1 });
    const banRes = await gateway.banChatMember({ chat_id: 2002, user_id: 777 });
    const unbanRes = await gateway.unbanChatMember({ chat_id: 2002, user_id: 777 });
    const restrictRes = await gateway.restrictChatMember({
      chat_id: 2002,
      user_id: 777,
      permissions: { can_send_messages: false },
    });

    assert.ok(inviteRes.invite_link.includes("dry_run_invite"));
    assert.equal(banRes, true);
    assert.equal(unbanRes, true);
    assert.equal(restrictRes, true);

    // mockClient KHÔNG được nhận bất kỳ lệnh nào trong 4 lệnh trên
    assert.equal(
      mockClient.calls.length,
      0,
      "Khi dryRun=true, KHÔNG được gọi API Telegram thật cho bất kỳ lệnh entitlement nào trong cả 4 lệnh (invite/ban/unban/restrict)"
    );

    // Token bucket trên làn batch PHẢI bị tiêu thụ 4 token (chứng minh dryRun diễn tập đúng đường rate limit)
    const tokenCheck = await tokenBucket.acquire("batch", 1);
    assert.equal(tokenCheck.remainingTokens, 5, "10 - 4 (invite/ban/unban/restrict) - 1 = 5 tokens còn lại");

    // Phải có log ghi nhận dry run cho cả 4 lệnh
    assert.ok(logMessages.some((msg) => msg.includes("[DRY_RUN] createChatInviteLink")), "Có log createChatInviteLink");
    assert.ok(logMessages.some((msg) => msg.includes("[DRY_RUN] banChatMember")), "Có log banChatMember");
    assert.ok(logMessages.some((msg) => msg.includes("[DRY_RUN] unbanChatMember")), "Có log unbanChatMember");
    assert.ok(logMessages.some((msg) => msg.includes("[DRY_RUN] restrictChatMember")), "Có log restrictChatMember");

    // Lệnh không phải entitlement (như sendMessage, getChatMember) vẫn gọi API thật bình thường
    await gateway.sendMessage({ chat_id: 2002, text: "Tin nhắn thường" });
    assert.equal(mockClient.calls.length, 1, "sendMessage vẫn được gửi khi dryRun=true");
  });

  it("I-4: Gateway-level serializer test — Nhiều sendMessage trên cùng chat_id đến mockClient theo đúng thứ tự (đỏ nếu gỡ serializer)", async () => {
    const receivedOrder: string[] = [];
    class MockSequentialTelegramClient extends MockTelegramClient {
      override async sendMessage(params: SendMessageParams): Promise<TelegramMessage> {
        // msg_1 chậm (50ms), msg_2 nhanh (5ms). Nếu không có serializer thì msg_2 sẽ vượt trước msg_1
        const delay = params.text === "msg_1" ? 50 : 5;
        await sleep(delay);
        receivedOrder.push(params.text);
        return {
          message_id: 101,
          chat: { id: Number(params.chat_id), type: "group" },
          date: Math.floor(Date.now() / 1000),
          text: params.text,
        };
      }
    }

    const mockClient = new MockSequentialTelegramClient();
    const tokenBucket = new InProcessTokenBucket({ urgentRps: 100, batchRps: 100 });
    const gateway = new TelegramGateway({
      botToken: "fake_token",
      client: mockClient,
      tokenBucket,
      perChatMinIntervalMs: 5,
    });

    // Gửi 2 tin nhắn đồng thời qua Gateway vào cùng 1 chat_id
    const p1 = gateway.sendMessage({ chat_id: 3003, text: "msg_1" });
    const p2 = gateway.sendMessage({ chat_id: 3003, text: "msg_2" });

    await Promise.all([p1, p2]);

    assert.deepEqual(
      receivedOrder,
      ["msg_1", "msg_2"],
      "msg_1 dù chậm hơn vẫn phải hoàn thành trước msg_2 vì đi qua Serializer theo chat_id"
    );
  });

  it("I-2: Khi gặp 429 Retry-After, Gateway tự động pause lane tương ứng (SPEC §7.4)", async () => {
    const mockClient = new MockTelegramClient();
    mockClient.failWithRateLimit = true;

    const tokenBucket = new InProcessTokenBucket({ urgentRps: 15, batchRps: 10 });
    const gateway = new TelegramGateway({
      botToken: "fake_token",
      client: mockClient,
      tokenBucket,
      perChatMinIntervalMs: 0,
    });

    let caughtError: unknown;
    try {
      await gateway.sendMessage({ chat_id: 4004, text: "Bị 429", lane: "batch" });
    } catch (err) {
      caughtError = err;
    }

    assert.ok(caughtError instanceof TelegramRateLimitError, "Ném TelegramRateLimitError");
    assert.equal((caughtError as TelegramRateLimitError).retryAfterSeconds, 2);

    // Kiểm tra làn batch đã bị pause 2 giây
    const pauseStatus = await tokenBucket.isLanePaused?.("batch");
    assert.equal(pauseStatus?.paused, true, "Làn batch đã được tự động pause trong token bucket");
    assert.ok(Number(pauseStatus?.remainingPauseMs) > 0, "Thời gian pause > 0");

    // Làn urgent không bị pause
    const urgentPauseStatus = await tokenBucket.isLanePaused?.("urgent");
    assert.equal(urgentPauseStatus?.paused, false, "Làn urgent không bị pause");
  });

  it("assertBotGroupPermissions tích hợp qua Gateway", async () => {
    const mockClient = new MockTelegramClient();
    const tokenBucket = new InProcessTokenBucket({ urgentRps: 100, batchRps: 100 });

    const gateway = new TelegramGateway({
      botToken: "fake_token",
      client: mockClient,
      tokenBucket,
      perChatMinIntervalMs: 0,
    });

    const member = await gateway.assertBotGroupPermissions(1001, 12345);
    assert.equal(member.status, "administrator");
  });
});
