import { createParamDecorator, ExecutionContext } from "@nestjs/common";
import type { Request } from "express";
import type { ResolvedTelegramContext } from "../types/request-context.types";

/** Ngữ cảnh chat/thread đã resolve — Class C context check (§8.2/§8.4). */
export const CurrentTelegramContext = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): ResolvedTelegramContext | undefined => {
    const req = ctx.switchToHttp().getRequest<Request>();
    return req.telegramContext;
  },
);
