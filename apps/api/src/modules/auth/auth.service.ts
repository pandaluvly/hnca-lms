import { Inject, Injectable } from "@nestjs/common";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { UsersService } from "../users/users.service";
import {
  SESSION_VERIFIER_PORT,
  type SessionVerifierPort,
  type VerifiedSession,
} from "./session-verifier.port";

@Injectable()
export class AuthService {
  constructor(
    @Inject(SESSION_VERIFIER_PORT)
    private readonly sessionVerifier: SessionVerifierPort,
    private readonly usersService: UsersService,
  ) {}

  /**
   * AuthGuard entrypoint (§8.1). Verify session qua Better Auth (port), rồi
   * resolve `he_thong.nguoi_dung`. Nếu đây là lần đầu (chưa từng claim), tự
   * thực thi Account Claim Facade — SPEC-web nói "đăng nhập lần đầu → verify
   * email → claim nguyên tử"; không có route callback riêng nào được đặc tả
   * ở Phase 1 nên claim được thực hiện lazy ngay tại lần request có session
   * hợp lệ đầu tiên (idempotent, an toàn để gọi lại nhiều lần).
   *
   * @returns `null` nếu không có session hợp lệ (KHÔNG throw — AuthGuard
   *          quyết định map thành 401 UNAUTHORIZED).
   */
  async resolveSessionActor(
    rawSessionToken: string,
  ): Promise<ResolvedWebUser | null> {
    const session = await this.sessionVerifier.verifySession(rawSessionToken);
    if (!session) return null;

    return this.resolveVerifiedIdentity(session);
  }

  /**
   * Danh tính Better Auth đã verify ⇒ `he_thong.nguoi_dung` (claim ở lần đầu). Đường cookie
   * (`resolveSessionActor`) và đường bearer của `/mcp` (`McpBearerGuard`) cùng đi qua hàm này,
   * nên một người dùng ra đúng một actor — cùng `userId`, cùng roles, cùng luật vô hiệu hoá —
   * bất kể đăng nhập bằng kênh nào.
   */
  async resolveVerifiedIdentity(
    identity: VerifiedSession,
  ): Promise<ResolvedWebUser> {
    const existing = await this.usersService.resolveWebUserByAuthUserId(
      identity.authUserId,
    );
    if (existing) return existing;

    return this.usersService.claimUserAccount(
      identity.authUserId,
      identity.verifiedEmail,
    );
  }
}
