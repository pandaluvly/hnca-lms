import type { ExecutionContext } from "@nestjs/common";
import type { Reflector } from "@nestjs/core";
import type { Request } from "express";
import type { BotGatewayIngressService } from "../../modules/bot-gateway/bot-gateway-ingress.service";
import { HncaException } from "../exceptions/hnca.exception";
import type {
  RawBotActorHeaders,
  ResolvedTelegramContext,
} from "../types/request-context.types";
import { TelegramContextGuard } from "./telegram-context.guard";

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
 * Gate: SPEC-api §8.2 Class C bước cuối + §8.4 Context-Policy Safety Rule
 * (CONTRA-15 fail-closed default).
 */
describe("TelegramContextGuard", () => {
  function makeGuard(
    ingressClass: "A" | "B" | "C" | undefined,
    allowedContexts: string[] | undefined,
    resolvedContext: ResolvedTelegramContext | null = null,
  ) {
    // Reflector.getAllAndOverride được gọi 2 lần trong Class C path (ingress
    // class trước, allowed contexts sau) — trả theo đúng thứ tự gọi.
    const getAllAndOverride = jest
      .fn()
      .mockReturnValueOnce(ingressClass)
      .mockReturnValueOnce(allowedContexts);
    const reflector = { getAllAndOverride } as unknown as Reflector;
    const resolveTelegramContext = jest.fn().mockResolvedValue(resolvedContext);
    const botGatewayIngress = {
      resolveTelegramContext,
    } as unknown as BotGatewayIngressService;
    return {
      guard: new TelegramContextGuard(reflector, botGatewayIngress),
      resolveTelegramContext,
    };
  }

  const HEADERS: RawBotActorHeaders = {
    telegramUserId: "1",
    telegramChatId: "-100123",
    messageThreadId: "0",
    telegramUpdateId: "999",
  };

  it("route không phải Class C (A/B) -> qua ngay, không gọi resolveTelegramContext", async () => {
    const { guard, resolveTelegramContext } = makeGuard("A", undefined);
    const { ctx } = makeContext();

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(resolveTelegramContext).not.toHaveBeenCalled();
  });

  it("route chưa gắn ingress class decorator -> qua ngay (cùng pattern BotIngressClassGuard)", async () => {
    const { guard, resolveTelegramContext } = makeGuard(undefined, undefined);
    const { ctx } = makeContext();

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(resolveTelegramContext).not.toHaveBeenCalled();
  });

  it("Class C nhưng thiếu botActorHeaders -> lỗi cấu hình route (INTERNAL_SERVER_ERROR)", async () => {
    const { guard } = makeGuard("C", ["dm"]);
    const { ctx } = makeContext(undefined);

    await expect(guard.canActivate(ctx)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
  });

  it("Class C, route KHÔNG khai @AllowedContexts -> fail-closed CONTEXT_FORBIDDEN (CONTRA-15)", async () => {
    const { guard, resolveTelegramContext } = makeGuard("C", undefined);
    const { ctx } = makeContext(HEADERS);

    await expect(guard.canActivate(ctx)).rejects.toMatchObject({
      code: "CONTEXT_FORBIDDEN",
    });
    expect(resolveTelegramContext).not.toHaveBeenCalled();
  });

  it("Class C, @AllowedContexts([]) rỗng -> fail-closed CONTEXT_FORBIDDEN", async () => {
    const { guard, resolveTelegramContext } = makeGuard("C", []);
    const { ctx } = makeContext(HEADERS);

    await expect(guard.canActivate(ctx)).rejects.toMatchObject({
      code: "CONTEXT_FORBIDDEN",
    });
    expect(resolveTelegramContext).not.toHaveBeenCalled();
  });

  it("Class C, context không tìm thấy (chat/thread lạ) -> CONTEXT_FORBIDDEN", async () => {
    const { guard } = makeGuard("C", ["dm"], null);
    const { ctx } = makeContext(HEADERS);

    await expect(guard.canActivate(ctx)).rejects.toMatchObject({
      code: "CONTEXT_FORBIDDEN",
    });
  });

  it("Class C, context tìm thấy nhưng contextType không nằm trong allowed -> CONTEXT_FORBIDDEN", async () => {
    const resolved: ResolvedTelegramContext = {
      id: "9",
      contextType: "cohort_group",
      cohortId: "7",
      cohortSessionId: null,
    };
    const { guard } = makeGuard("C", ["dm"], resolved);
    const { ctx } = makeContext(HEADERS);

    await expect(guard.canActivate(ctx)).rejects.toThrow(HncaException);
  });

  it("Class C, context hợp lệ + đúng allowed -> gán req.telegramContext, trả true", async () => {
    const resolved: ResolvedTelegramContext = {
      id: "9",
      contextType: "dm",
      cohortId: null,
      cohortSessionId: null,
    };
    const { guard, resolveTelegramContext } = makeGuard("C", ["dm"], resolved);
    const { ctx, req } = makeContext(HEADERS);

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(req.telegramContext).toEqual(resolved);
    expect(resolveTelegramContext).toHaveBeenCalledWith(
      BigInt(HEADERS.telegramChatId),
      BigInt(HEADERS.messageThreadId),
    );
  });
});
