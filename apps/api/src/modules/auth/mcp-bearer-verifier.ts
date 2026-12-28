import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { EnvConfig } from "../../common/config/env.schema";
import type { HncaAuth } from "./auth.config";
import { HNCA_AUTH } from "./auth.tokens";
import { verifyMcpAccessToken } from "./mcp-access-token";
import { mcpResourceUrl } from "./oauth-resource";
import type { VerifiedSession } from "./session-verifier.port";

/**
 * Bearer access token của `/mcp` ⇒ danh tính Better Auth đã verify, cùng hình dạng
 * `VerifiedSession` mà đường cookie (`BetterAuthSessionVerifierAdapter`) trả ra. Từ đó
 * `AuthService.resolveVerifiedIdentity` resolve ra `nguoi_dung` cho cả hai kênh.
 *
 * Token phải hợp lệ cho đúng tài nguyên `<BETTER_AUTH_URL>/mcp` (`verifyMcpAccessToken`), và
 * email của người dùng phải đã được Google verify — cùng luật fail-closed của đường cookie:
 * `claimUserAccount` khớp `nguoi_dung` theo email.
 *
 * `null` cho mọi token không dùng được; lỗi hạ tầng (DB) ném ra để thành 5xx, không giả làm 401.
 */
@Injectable()
export class McpBearerVerifier {
  private readonly logger = new Logger(McpBearerVerifier.name);

  constructor(
    @Inject(HNCA_AUTH) private readonly auth: HncaAuth,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  async verifyAccessToken(rawAccessToken: string): Promise<VerifiedSession | null> {
    const mcpResource = mcpResourceUrl(this.config.get("BETTER_AUTH_URL", { infer: true }));
    const subject = await verifyMcpAccessToken(this.auth, rawAccessToken, mcpResource);
    if (!subject) return null;

    const context = await this.auth.$context;
    const user = await context.internalAdapter.findUserById(subject.authUserId);
    if (!user) return null;
    if (user.emailVerified !== true) {
      this.logger.warn(
        "Từ chối bearer token: email chưa được provider verify (authUserId đã ẩn khỏi log).",
      );
      return null;
    }

    return { authUserId: user.id, verifiedEmail: user.email };
  }
}
