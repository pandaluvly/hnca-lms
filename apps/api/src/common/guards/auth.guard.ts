import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { AuthService } from "../../modules/auth/auth.service";
import { HNCA_AUTH } from "../../modules/auth/auth.tokens";
import { IS_PUBLIC_KEY } from "../decorators/public.decorator";
import { HncaException } from "../exceptions/hnca.exception";
import { parseCookieHeader } from "../utils/cookie.util";

/**
 * Kiểu cấu trúc tối thiểu cho Better Auth context.
 * Tránh import runtime từ `better-auth` (ESM-only) vào Jest CommonJS runner.
 */
export interface BetterAuthSessionTokenContext {
  authCookies?: {
    sessionToken?: {
      name?: string;
    };
  };
}

export interface BetterAuthInstanceLike {
  $context:
    | Promise<BetterAuthSessionTokenContext>
    | BetterAuthSessionTokenContext;
}

/**
 * Web session boundary (§8.1). Route đánh dấu `@Public()` bỏ qua guard này —
 * dùng cho health probes, webhook ingress, Bot Gateway (guard riêng:
 * BotServiceKeyGuard + TelegramActorHeadersGuard).
 *
 * DR .ai/DR-auth-one-origin.md:
 * 1. Biên Web của `hnca-api` phục vụ trên đúng MỘT origin: `https://app.hungnghiepcungai.com`.
 * 2. Session cookie mang tiền tố `__Host-` theo RFC 6265bis (cấm thuộc tính Domain).
 * 3. Tên session cookie có đúng MỘT nguồn sự thật: chính Better Auth
 *    (`ctx.authCookies.sessionToken.name`). Guard thôi tự suy ra từ URL.
 * 4. Chấp nhận đúng tên cookie do Better Auth khai báo. Mọi tên khác — kể cả tên
 *    `__Secure-better-auth.session_token` cũ hay tên trần — đều bị từ chối với 401 UNAUTHORIZED.
 * 5. Fail-closed: nếu không lấy được tên session cookie từ Better Auth, guard
 *    ném lỗi trực tiếp thay vì âm thầm fallback về tên mặc định.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly authService: AuthService,
    @Inject(HNCA_AUTH) private readonly auth: BetterAuthInstanceLike,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(
      IS_PUBLIC_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<Request>();
    const token = await this.extractSessionToken(req);

    if (!token) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Missing session.",
      });
    }

    const user = await this.authService.resolveSessionActor(token);
    if (!user) {
      throw new HncaException({
        code: "UNAUTHORIZED",
        message: "Invalid or expired session.",
      });
    }

    req.user = user;
    return true;
  }

  private async getSessionCookieName(): Promise<string> {
    if (!this.auth?.$context) {
      throw new Error(
        "Không thể xác định tên session cookie: Better Auth instance hoặc $context không tồn tại.",
      );
    }
    const ctx = await this.auth.$context;
    const cookieName = ctx?.authCookies?.sessionToken?.name;
    if (!cookieName) {
      throw new Error(
        "Không thể xác định tên session cookie từ Better Auth ($context.authCookies.sessionToken.name is missing).",
      );
    }
    return cookieName;
  }

  private async extractSessionToken(req: Request): Promise<string | null> {
    const cookieName = await this.getSessionCookieName();
    const cookies = parseCookieHeader(req.header("cookie"));
    return cookies[cookieName] ?? null;
  }
}
