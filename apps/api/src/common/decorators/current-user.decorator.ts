import { createParamDecorator, ExecutionContext } from "@nestjs/common";
import type { Request } from "express";
import type { ResolvedWebUser } from "../types/request-context.types";

/** Web actor đã resolve bởi AuthGuard (§8.1). `undefined` nếu route @Public(). */
export const CurrentUser = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): ResolvedWebUser | undefined => {
    const req = ctx.switchToHttp().getRequest<Request>();
    return req.user;
  },
);
