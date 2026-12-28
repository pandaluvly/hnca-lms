import type { ExecutionContext } from "@nestjs/common";
import type { Reflector } from "@nestjs/core";
import type { Request } from "express";
import type { UsersService } from "../../modules/users/users.service";
import { HncaException } from "../exceptions/hnca.exception";
import type { BotActorResolution, RawBotActorHeaders } from "../types/request-context.types";
import { BotIngressClassGuard } from "./bot-ingress-class.guard";

function makeContext(botActorHeaders?: RawBotActorHeaders): {
  ctx: ExecutionContext;
  req: Partial<Request>;
} {
  const req: Partial<Request> = { botActorHeaders };
  const ctx = {
    switchToHttp: () => ({ getRequest: () => req }),
    getHandler: () => ({}),
    getClass: () => ({}),
  } as unknown as ExecutionContext;
  return { ctx, req };
}

/**
 * Gate: SPEC-api §19.3 BOT-ACTOR-01..04.
 */
/** Bộ header Class C hợp lệ tối thiểu — dùng chung cho các test cần đi tới bước resolve actor. */
const HEADERS: RawBotActorHeaders = {
  telegramUserId: "111",
  telegramChatId: "222",
  telegramUpdateId: "333",
  messageThreadId: "0",
};

describe("BotIngressClassGuard", () => {
  function makeGuard(
    ingressClass: "A" | "B" | "C" | undefined,
    // Nhận NGUYÊN `BotActorResolution` (đổi 07/09/2026): resolver nay phân biệt ba ca, và cái
    // đáng canh nhất — "đã liên kết nhưng tài khoản bị vô hiệu hoá" — không tồn tại trong hình
    // dạng `actor | null` cũ.
    resolution: BotActorResolution = { status: "not_linked" },
  ) {
    const reflector = {
      getAllAndOverride: () => ingressClass,
    } as unknown as Reflector;
    const resolveBotActorByTelegramUserId = jest.fn().mockResolvedValue(resolution);
    const usersService = {
      resolveBotActorByTelegramUserId,
    } as unknown as UsersService;
    return {
      guard: new BotIngressClassGuard(reflector, usersService),
      resolveBotActorByTelegramUserId,
    };
  }

  it("BOT-ACTOR-01: Class A (bootstrap) không yêu cầu linked account — không gọi resolver", async () => {
    const { guard, resolveBotActorByTelegramUserId } = makeGuard("A");
    const { ctx } = makeContext(); // KHÔNG có botActorHeaders — bootstrap route hợp lệ vẫn qua

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(resolveBotActorByTelegramUserId).not.toHaveBeenCalled();
  });

  it("BOT-ACTOR-02/03: Class B (protocol/system ingress) không bị chặn bởi linked-account guard", async () => {
    const { guard, resolveBotActorByTelegramUserId } = makeGuard("B");
    const { ctx } = makeContext({
      telegramUserId: "1",
      telegramChatId: "2",
      messageThreadId: "0",
      telegramUpdateId: "3",
    });

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(resolveBotActorByTelegramUserId).not.toHaveBeenCalled();
  });

  it("route không đánh dấu ingress class (chưa dùng decorator) mặc định cho qua", async () => {
    const { guard, resolveBotActorByTelegramUserId } = makeGuard(undefined);
    const { ctx } = makeContext();

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(resolveBotActorByTelegramUserId).not.toHaveBeenCalled();
  });

  it("Class C: actor tìm thấy -> gán req.actor", async () => {
    const resolved = { userId: "42", telegramUserId: "987654321", roles: ["student"] };
    const { guard } = makeGuard("C", { status: "ok", actor: resolved });
    const { ctx, req } = makeContext({
      telegramUserId: "987654321",
      telegramChatId: "-100123",
      messageThreadId: "0",
      telegramUpdateId: "999",
    });

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(req.actor).toEqual(resolved);
  });

  it("Class C: actor không tìm thấy -> throw (401 UNAUTHORIZED, xem CONTRA-PENDING trong bot-ingress-class.guard.ts)", async () => {
    const { guard } = makeGuard("C", { status: "not_linked" });
    const { ctx } = makeContext({
      telegramUserId: "999",
      telegramChatId: "-100123",
      messageThreadId: "0",
      telegramUpdateId: "999",
    });

    await expect(guard.canActivate(ctx)).rejects.toThrow(HncaException);
  });

  it("Class C: thiếu botActorHeaders (route quên gắn TelegramActorHeadersGuard) -> lỗi cấu hình", async () => {
    const { guard } = makeGuard("C", { status: "not_linked" });
    const { ctx } = makeContext(undefined);

    await expect(guard.canActivate(ctx)).rejects.toThrow(HncaException);
  });

  /**
   * LỖ HỔNG AUTH đóng 07/09/2026 (ghi ở `.ai/KNOWN_ISSUES.md` từ 2026-09-03).
   *
   * `is_active` được ĐỌC vào `UserWithRoles` từ Phase 1 nhưng không ai kiểm trên đường bot, nên
   * vô hiệu hoá một học viên KHÔNG cắt được quyền dùng bot Telegram. Nhánh WEB đã chặn từ
   * 2026-09-03, hai kênh lệch nhau về quyền suốt từ đó.
   */
  it("BOT-ACTOR-05: đã liên kết nhưng `is_active=false` -> CHẶN, và bằng mã RIÊNG", async () => {
    const { guard } = makeGuard("C", { status: "deactivated", userId: "42" });
    const { ctx, req } = makeContext(HEADERS);

    const err = await guard.canActivate(ctx).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(HncaException);
    expect((err as HncaException & { code: string }).code).toBe("ACCOUNT_DEACTIVATED");
    // Chốt THẲNG mã HTTP, không chỉ mã nghiệp vụ: một mã mới quên đăng ký trong
    // `HTTP_STATUS_BY_ERROR_CODE` sẽ lặng lẽ rơi vào fallback `?? 500`, tức lỗi phân quyền biến
    // thành lỗi hệ thống. `error-codes.spec.ts` canh chuyện đó theo cơ chế chung; đây là chốt
    // riêng cho đúng route này (review độc lập vòng 2 bắt là còn thiếu).
    expect((err as HncaException).getStatus()).toBe(403);
    // Và KHÔNG được gán actor: nếu lọt xuống, mọi route Class C phía sau coi như đã xác thực.
    expect(req.actor).toBeUndefined();
  });

  it("BOT-ACTOR-06: mã của 'bị vô hiệu hoá' KHÁC mã của 'chưa liên kết'", async () => {
    // Vì sao đáng một test riêng: bot map câu trả lời cho học viên THEO MÃ. Gộp hai ca này là
    // nói với người vừa bị dừng tài khoản rằng "bạn chưa liên kết, gõ /start…" — đẩy họ vào một
    // vòng lặp không bao giờ xong, và giấu luôn lý do thật.
    const deactivated = makeGuard("C", { status: "deactivated", userId: "42" });
    const notLinked = makeGuard("C", { status: "not_linked" });
    /** Chạy guard và trả về MÃ lỗi; guard đi lọt (không ném) là một thất bại có tên riêng. */
    async function codeOf(guard: BotIngressClassGuard): Promise<string> {
      try {
        await guard.canActivate(makeContext(HEADERS).ctx);
        return "KHÔNG NÉM — guard cho đi lọt";
      } catch (err) {
        return (err as { code: string }).code;
      }
    }

    expect(await codeOf(deactivated.guard)).toBe("ACCOUNT_DEACTIVATED");
    expect(await codeOf(notLinked.guard)).toBe("UNAUTHORIZED");
  });
});
