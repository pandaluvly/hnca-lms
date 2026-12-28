// Unit test cho `GatewayTelegramActionExecutor` — file DUY NHẤT thật sự gọi
// Telegram trong nhánh `telegram_action` (REVIEW-phase3a-task2 I-2).
//
// Không cần Postgres: đây là lớp ánh xạ thuần `action_type` -> API §7.3. Gateway
// được thay bằng `RecordingGateway` GHI LẠI TÊN PHƯƠNG THỨC + tham số, nên test
// phân biệt được "gọi đúng API" với "gọi được một API nào đó" — đổi
// `banChatMember` thành `restrictChatMember` vẫn chạy trót lọt nếu chỉ chấm giá
// trị trả về.
//
// Test cuối (`allowlist phá huỷ`) là lưới chặn cho I-5: `DESTRUCTIVE_ACTION_TYPES`
// sống ở `poller.ts` còn `switch` sống ở file này, không có gì ở tầng kiểu ràng
// hai nơi đồng bộ. Nó rút danh sách `case` THẲNG TỪ MÃ NGUỒN của executor rồi
// chạy từng cái qua gateway giả, nên một `case` phá huỷ mới thêm mà quên
// allowlist sẽ làm test đỏ — không cần ai nhớ cập nhật danh sách trong test.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { TelegramGateway } from "@hnca/telegram-gateway";
import { GatewayTelegramActionExecutor, TelegramActionContractError } from "./telegram-action.executor.js";
import { DESTRUCTIVE_ACTION_TYPES } from "./telegram-action.poller.js";

const CHAT_ID = "-1001234567890";
const TELEGRAM_USER_ID = "77700001";

interface RecordedCall {
  method: string;
  params: Record<string, unknown>;
}

/** Gateway giả — ghi lại TÊN phương thức theo đúng thứ tự được gọi. */
class RecordingGateway {
  calls: RecordedCall[] = [];
  memberStatus = "member";

  private record(method: string, params: Record<string, unknown>): void {
    this.calls.push({ method, params });
  }

  get methods(): string[] {
    return this.calls.map((call) => call.method);
  }

  async sendMessage(params: Record<string, unknown>): Promise<{ message_id: number }> {
    this.record("sendMessage", params);
    return { message_id: 4242 };
  }

  async createChatInviteLink(params: Record<string, unknown>): Promise<{ invite_link: string }> {
    this.record("createChatInviteLink", params);
    return { invite_link: "https://t.me/+fake" };
  }

  async banChatMember(params: Record<string, unknown>): Promise<boolean> {
    this.record("banChatMember", params);
    return true;
  }

  async unbanChatMember(params: Record<string, unknown>): Promise<boolean> {
    this.record("unbanChatMember", params);
    return true;
  }

  async restrictChatMember(params: Record<string, unknown>): Promise<boolean> {
    this.record("restrictChatMember", params);
    return true;
  }

  async approveChatJoinRequest(params: Record<string, unknown>): Promise<boolean> {
    this.record("approveChatJoinRequest", params);
    return true;
  }

  async declineChatJoinRequest(params: Record<string, unknown>): Promise<boolean> {
    this.record("declineChatJoinRequest", params);
    return true;
  }

  async getChatMember(params: Record<string, unknown>): Promise<{ status: string }> {
    this.record("getChatMember", params);
    return { status: this.memberStatus };
  }
}

function build(): { gateway: RecordingGateway; executor: GatewayTelegramActionExecutor } {
  const gateway = new RecordingGateway();
  return {
    gateway,
    executor: new GatewayTelegramActionExecutor(gateway as unknown as TelegramGateway),
  };
}

function command(actionType: string, payload: unknown = { text: "xin chào" }) {
  return {
    action_type: actionType,
    chat_id: CHAT_ID,
    telegram_user_id: TELEGRAM_USER_ID,
    payload_json: payload,
  };
}

// --- Ánh xạ §7.3: mỗi action_type -> ĐÚNG API, đúng thứ tự ------------------

test("send_dm / send_group / send_staff_topic -> sendMessage, trả message_id", async () => {
  for (const actionType of ["send_dm", "send_group", "send_staff_topic"]) {
    const { gateway, executor } = build();
    const result = await executor.perform(command(actionType));

    assert.deepEqual(gateway.methods, ["sendMessage"], `${actionType} phải gọi ĐÚNG sendMessage, đúng 1 lần`);
    assert.equal(gateway.calls[0]!.params.chat_id, CHAT_ID);
    assert.equal(gateway.calls[0]!.params.text, "xin chào");
    assert.deepEqual(result, { message_id: 4242 });
  }
});

test("send_*: message_thread_id chỉ đi tiếp khi là number", async () => {
  const withThread = build();
  await withThread.executor.perform(command("send_staff_topic", { text: "hi", message_thread_id: 99 }));
  assert.equal(withThread.gateway.calls[0]!.params.message_thread_id, 99);

  // Chuỗi "99" KHÔNG được ép sang số — sai kiểu là sai hợp đồng producer, và
  // gửi vào topic sai tệ hơn không gửi.
  const badThread = build();
  await badThread.executor.perform(command("send_staff_topic", { text: "hi", message_thread_id: "99" }));
  assert.equal(badThread.gateway.calls[0]!.params.message_thread_id, undefined);
});

test("send_*: payload thiếu/rỗng `text` -> ContractError 400, KHÔNG gọi Telegram", async () => {
  for (const payload of [null, {}, { text: "" }, { text: 123 }, "xin chào"]) {
    const { gateway, executor } = build();
    await assert.rejects(
      () => executor.perform(command("send_group", payload)),
      (err: unknown) => {
        assert.ok(err instanceof TelegramActionContractError);
        assert.equal(err.status, 400, "400 => classifyError xếp `terminal` => dead_letter, không retry 5 lần");
        return true;
      },
    );
    assert.deepEqual(gateway.methods, [], "hợp đồng sai thì KHÔNG được gửi bừa một tin nào");
  }
});

test("create_invite_link -> createChatInviteLink member_limit=1, trả invite_link", async () => {
  const { gateway, executor } = build();
  const result = await executor.perform(command("create_invite_link", null));

  assert.deepEqual(gateway.methods, ["createChatInviteLink"]);
  assert.equal(gateway.calls[0]!.params.member_limit, 1);
  assert.deepEqual(result, { invite_link: "https://t.me/+fake" });
});

test("kick_member -> ban RỒI unban(only_if_banned) — không được cấm vĩnh viễn", async () => {
  const { gateway, executor } = build();
  const result = await executor.perform(command("kick_member", null));

  // Thứ tự là nghiệp vụ, không phải chi tiết: unban trước ban = học viên vẫn
  // nằm trong nhóm; thiếu unban = bị cấm quay lại vĩnh viễn.
  assert.deepEqual(gateway.methods, ["banChatMember", "unbanChatMember"]);
  assert.equal(gateway.calls[1]!.params.only_if_banned, true);
  assert.equal(gateway.calls[0]!.params.user_id, Number(TELEGRAM_USER_ID));
  assert.deepEqual(result, { kicked: true });
});

test("ban -> CHỈ banChatMember (không unban)", async () => {
  const { gateway, executor } = build();
  const result = await executor.perform(command("ban", null));

  assert.deepEqual(gateway.methods, ["banChatMember"], "`ban` mà unban theo sau thì nó thành `kick_member`");
  assert.deepEqual(result, { banned: true });
});

test("restrict_member / restrict -> restrictChatMember, can_send_messages=false", async () => {
  for (const actionType of ["restrict_member", "restrict"]) {
    const { gateway, executor } = build();
    const result = await executor.perform(command(actionType, null));

    assert.deepEqual(gateway.methods, ["restrictChatMember"]);
    assert.deepEqual(gateway.calls[0]!.params.permissions, { can_send_messages: false });
    assert.deepEqual(result, { restricted: true });
  }
});

test("approve_join / decline_join -> đúng API tương ứng, KHÔNG lẫn nhau", async () => {
  const approve = build();
  assert.deepEqual(await approve.executor.perform(command("approve_join", null)), { approved: true });
  assert.deepEqual(approve.gateway.methods, ["approveChatJoinRequest"]);

  const decline = build();
  assert.deepEqual(await decline.executor.perform(command("decline_join", null)), { declined: true });
  assert.deepEqual(decline.gateway.methods, ["declineChatJoinRequest"]);
});

test("action_type lạ -> ContractError 400, KHÔNG gọi API nào", async () => {
  const { gateway, executor } = build();
  await assert.rejects(
    () => executor.perform(command("mute_forever", null)),
    (err: unknown) => err instanceof TelegramActionContractError && err.status === 400,
  );
  assert.deepEqual(gateway.methods, []);
});

// --- isStillMember (R1 lớp 2) ----------------------------------------------

test("isStillMember: `restricted` VẪN là member (quyết định nghiệp vụ, không hiển nhiên)", async () => {
  for (const status of ["creator", "administrator", "member", "restricted"]) {
    const { gateway, executor } = build();
    gateway.memberStatus = status;
    assert.equal(await executor.isStillMember(CHAT_ID, TELEGRAM_USER_ID), true, `${status} phải được coi là member`);
    assert.deepEqual(gateway.methods, ["getChatMember"]);
    assert.equal(gateway.calls[0]!.params.user_id, Number(TELEGRAM_USER_ID));
    assert.equal(gateway.calls[0]!.params.chat_id, CHAT_ID, "chat_id giữ dạng CHUỖI, không đi qua Number()");
  }
});

test("isStillMember: `left` / `kicked` -> false", async () => {
  for (const status of ["left", "kicked"]) {
    const { gateway, executor } = build();
    gateway.memberStatus = status;
    assert.equal(await executor.isStillMember(CHAT_ID, TELEGRAM_USER_ID), false, `${status} KHÔNG còn là member`);
  }
});

// --- I-5: allowlist phá huỷ phải phủ hết nhánh phá huỷ của switch ----------

/**
 * API Telegram gây thiệt hại KHÔNG hoàn tác được với người thật trong nhóm.
 * `declineChatJoinRequest` CỐ Ý không nằm đây: người đang xin vào nhóm theo định
 * nghĩa CHƯA là member ⇒ `getChatMember` trả `left` ⇒ áp lớp 2 sẽ khiến mọi
 * `decline_join` bị `skipped` vĩnh viễn (DR R1 cũng chỉ liệt kê kick/ban/restrict).
 */
const DESTRUCTIVE_GATEWAY_METHODS = new Set(["banChatMember", "restrictChatMember"]);

/** Rút danh sách `case "..."` THẲNG TỪ mã nguồn executor — không chép tay. */
function actionTypesInExecutorSwitch(): string[] {
  const source = readFileSync(new URL("./telegram-action.executor.ts", import.meta.url), "utf8");
  // N2-1 (re-review vòng 2): lớp ký tự PHẢI có chữ số. Bản đầu dùng `[a-z_]` nên
  // `case "ban_v2"` gọi thẳng `banChatMember` ngoài allowlist mà 239/239 vẫn xanh —
  // đúng lỗ mà lưới này sinh ra để bịt. Reviewer đo được, không phải giả định.
  const matches = [...source.matchAll(/^\s*case "([a-z0-9_]+)":/gm)].map((match) => match[1]!);
  // So CHÍNH XÁC, không phải `>= 10`: ngưỡng "lớn hơn hoặc bằng" không tố cáo được ca
  // regex rút thiếu vài case trong khi vẫn đủ 10. Thêm/bớt action_type ⇒ sửa số này.
  const EXPECTED_CASE_COUNT = 10;
  assert.equal(
    matches.length,
    EXPECTED_CASE_COUNT,
    `rút được ${matches.length} case từ executor, chờ ${EXPECTED_CASE_COUNT} — regex hỏng hoặc số action_type đã đổi; test này mất tác dụng cho tới khi khớp lại`
  );
  return [...new Set(matches)];
}

test("I-5: MỌI nhánh phá huỷ của executor đều nằm trong DESTRUCTIVE_ACTION_TYPES", async () => {
  for (const actionType of actionTypesInExecutorSwitch()) {
    const { gateway, executor } = build();
    await executor.perform(command(actionType));

    const isDestructive = gateway.methods.some((method) => DESTRUCTIVE_GATEWAY_METHODS.has(method));
    if (isDestructive) {
      assert.equal(
        DESTRUCTIVE_ACTION_TYPES.has(actionType),
        true,
        `action_type "${actionType}" gọi API phá huỷ (${gateway.methods.join(",")}) nhưng KHÔNG có trong ` +
          `DESTRUCTIVE_ACTION_TYPES ở poller.ts ⇒ R1 lớp 2 sẽ im lặng không chạy cho nó.`,
      );
    }
  }
});

test("I-5: allowlist không chứa action_type mà executor không biết làm", async () => {
  const known = new Set(actionTypesInExecutorSwitch());
  for (const actionType of DESTRUCTIVE_ACTION_TYPES) {
    assert.equal(
      known.has(actionType),
      true,
      `"${actionType}" nằm trong allowlist nhưng executor không có case nào ⇒ allowlist đã lệch mã nguồn`,
    );
  }
});
