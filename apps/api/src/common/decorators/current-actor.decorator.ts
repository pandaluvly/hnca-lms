import { createParamDecorator, ExecutionContext } from "@nestjs/common";
import type { Request } from "express";
import type { ResolvedBotActor } from "../types/request-context.types";

/** Bot actor đã resolve bởi BotIngressClassGuard, chỉ có ở Class C (§8.2). */
export const CurrentActor = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): ResolvedBotActor | undefined => {
    const req = ctx.switchToHttp().getRequest<Request>();
    return req.actor;
  },
);
