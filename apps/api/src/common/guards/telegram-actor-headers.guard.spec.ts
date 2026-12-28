import type { ExecutionContext } from "@nestjs/common";
import type { Request } from "express";
import { HncaException } from "../exceptions/hnca.exception";
import { TelegramActorHeadersGuard } from "./telegram-actor-headers.guard";

function makeContext(headers: Record<string, string>): {
  ctx: ExecutionContext;
  req: Partial<Request>;
} {
  const req: Partial<Request> = {
    header: ((name: string) => headers[name.toLowerCase()]) as Request["header"],
  };
  const ctx = {
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
  return { ctx, req };
}

describe("TelegramActorHeadersGuard", () => {
  const guard = new TelegramActorHeadersGuard();

  it("parse đủ header và gán req.botActorHeaders, mặc định thread=0", () => {
    const { ctx, req } = makeContext({
      "x-bot-actor-telegram-user-id": "987654321",
      "x-bot-actor-telegram-chat-id": "-1001987654321",
      "x-bot-actor-telegram-update-id": "10543298",
    });

    expect(guard.canActivate(ctx)).toBe(true);
    expect(req.botActorHeaders).toEqual({
      telegramUserId: "987654321",
      telegramChatId: "-1001987654321",
      messageThreadId: "0",
      telegramUpdateId: "10543298",
    });
  });

  it("throw BAD_REQUEST khi thiếu telegram-user-id", () => {
    const { ctx } = makeContext({
      "x-bot-actor-telegram-chat-id": "-1001987654321",
      "x-bot-actor-telegram-update-id": "10543298",
    });

    expect(() => guard.canActivate(ctx)).toThrow(HncaException);
  });
});
