import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { ROLES_KEY, type HncaRole } from "../decorators/roles.decorator";
import { HncaException } from "../exceptions/hnca.exception";

/**
 * Chạy SAU AuthGuard (Web) hoặc BotIngressClassGuard (Bot Class C) — đọc
 * roles từ `req.user` (Web) hoặc `req.actor` (Bot), bất kể route thuộc kênh
 * nào. Route không có `@Roles(...)` -> guard cho qua (không ràng buộc role).
 */
@Injectable()
export class RbacGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<
      HncaRole[] | undefined
    >(ROLES_KEY, [context.getHandler(), context.getClass()]);

    if (!requiredRoles || requiredRoles.length === 0) return true;

    const req = context.switchToHttp().getRequest<Request>();
    const actorRoles = req.user?.roles ?? req.actor?.roles ?? [];

    const hasRole = requiredRoles.some((role) => actorRoles.includes(role));
    if (!hasRole) {
      // "FORBIDDEN" là code generic 403 không route-scoped (§11.2). Route
      // Bot staff-tool cụ thể (TOOL-05) tự throw INSUFFICIENT_ROLE tại
      // handler nếu acceptance test route đó yêu cầu — §11.3 Reconciliation
      // Register cấm dùng INSUFFICIENT_ROLE ngoài phạm vi đó.
      throw new HncaException({
        code: "FORBIDDEN",
        message: `Yêu cầu một trong các role: ${requiredRoles.join(", ")}.`,
      });
    }

    return true;
  }
}
