import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Request, Response } from "express";
import type { EnvConfig } from "../../common/config/env.schema";
import { HncaException } from "../../common/exceptions/hnca.exception";
import { AuthService } from "../auth/auth.service";
import { McpBearerVerifier } from "../auth/mcp-bearer-verifier";
import { mcpProtectedResourceMetadataUrl } from "../auth/oauth-resource";

/**
 * Ranh giới xác thực của `/mcp` (`.ai/DR-programs-va-mcp.md` D3): chỉ nhận
 * `Authorization: Bearer <access token>` do máy chủ OAuth của ta cấp cho tài nguyên `/mcp`.
 * Cookie session KHÔNG được nhận ở đây.
 *
 * Token hợp lệ ⇒ `req.user` là actor resolve qua `AuthService.resolveVerifiedIdentity` — cùng
 * hàm đường cookie dùng, nên cùng `nguoi_dung`, cùng roles.
 *
 * Thiếu/sai token ⇒ 401 kèm `WWW-Authenticate: Bearer resource_metadata="…"` (RFC 9728 §5.1)
 * để client MCP tìm được máy chủ uỷ quyền và bắt đầu đăng nhập.
 */
@Injectable()
export class McpBearerGuard implements CanActivate {
  constructor(
    private readonly bearerVerifier: McpBearerVerifier,
    private readonly authService: AuthService,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    const resourceMetadataUrl = mcpProtectedResourceMetadataUrl(
      this.config.get("BETTER_AUTH_URL", { infer: true }),
    );

    const token = extractBearerToken(req.header("authorization"));
    if (token === null) {
      res.setHeader("WWW-Authenticate", `Bearer resource_metadata="${resourceMetadataUrl}"`);
      throw new HncaException({ code: "UNAUTHORIZED", message: "Missing bearer access token." });
    }

    const identity = await this.bearerVerifier.verifyAccessToken(token);
    if (!identity) {
      res.setHeader(
        "WWW-Authenticate",
        `Bearer error="invalid_token", resource_metadata="${resourceMetadataUrl}"`,
      );
      throw new HncaException({ code: "UNAUTHORIZED", message: "Invalid or expired access token." });
    }

    req.user = await this.authService.resolveVerifiedIdentity(identity);
    return true;
  }
}

/** `Bearer <token>` (scheme không phân biệt hoa thường, RFC 6750 §2.1) ⇒ token; khác ⇒ `null`. */
export function extractBearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer[ ]+([A-Za-z0-9\-._~+/]+=*)\s*$/i.exec(header);
  return match?.[1] ?? null;
}
