import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { EnvConfig } from "../../common/config/env.schema";
import { UsersModule } from "../users/users.module";
import type { Pool } from "pg";
import { AuthPoolLifecycle } from "./auth-pool.lifecycle";
import { createAuth, type HncaAuth } from "./auth.config";
import { createBetterAuthPool } from "./auth.pool";
import { AuthService } from "./auth.service";
import { HNCA_AUTH, HNCA_AUTH_POOL } from "./auth.tokens";
import { BetterAuthSessionVerifierAdapter } from "./better-auth-session-verifier.adapter";
import { McpBearerVerifier } from "./mcp-bearer-verifier";
import { SESSION_VERIFIER_PORT } from "./session-verifier.port";

/**
 * SPEC-api §2/§8.1 — Better Auth Session verification & Identity claim
 * facade. `AuthModule` không ghi DB trực tiếp (§12 bảng module spec) — mọi
 * write vào `he_thong` đi qua `UsersService`. Better Auth ghi vào schema
 * `auth` của riêng nó (migration 013), không chạm 66 bảng nghiệp vụ.
 *
 * `UnconfiguredSessionVerifierAdapter` đã bị XOÁ 2026-09-03 — provider thật
 * (Google OAuth) nay đã chốt, giữ lại một adapter luôn-ném-lỗi chỉ tạo thêm
 * đường rẽ chết.
 */
@Module({
  imports: [UsersModule],
  providers: [
    AuthService,
    // Pool tách thành provider RIÊNG (2026-09-07): chỉ khi có người cầm handle thì mới đóng được
    // lúc tắt máy. Trước đó nó ẩn trong `createAuth()` và vô chủ.
    {
      provide: HNCA_AUTH_POOL,
      inject: [ConfigService],
      useFactory: (config: ConfigService<EnvConfig, true>): Pool =>
        createBetterAuthPool(config.get("DATABASE_URL", { infer: true })),
    },
    AuthPoolLifecycle,
    {
      provide: HNCA_AUTH,
      inject: [ConfigService, HNCA_AUTH_POOL],
      useFactory: (config: ConfigService<EnvConfig, true>, pool: Pool): HncaAuth =>
        createAuth({
          pool,
          secret: config.get("BETTER_AUTH_SECRET", { infer: true }),
          baseUrl: config.get("BETTER_AUTH_URL", { infer: true }),
          googleClientId: config.get("GOOGLE_CLIENT_ID", { infer: true }),
          googleClientSecret: config.get("GOOGLE_CLIENT_SECRET", {
            infer: true,
          }),
        }),
    },
    {
      provide: SESSION_VERIFIER_PORT,
      useClass: BetterAuthSessionVerifierAdapter,
    },
    McpBearerVerifier,
  ],
  exports: [AuthService, HNCA_AUTH, McpBearerVerifier],
})
export class AuthModule {}
