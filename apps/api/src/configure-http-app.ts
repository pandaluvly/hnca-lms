import type { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { EnvConfig } from "./common/config/env.schema";
import { MCP_RESOURCE_PATH } from "./modules/auth/oauth-resource";

/**
 * Cấu hình tầng HTTP mà `main.ts` áp lên app trước khi listen: global prefix và `trust proxy`.
 * Tách riêng để test integration dựng app đi qua đúng dây nối production thay vì tự lắp lại.
 */
export function configureHttpApp(app: INestApplication): void {
  // /health/* nằm ngoài prefix /v1 — orchestrator probe không cần biết version.
  // `/mcp` cũng vậy: URL tuyệt đối của nó là `audience` của access token MCP (`oauth-resource.ts`).
  app.setGlobalPrefix("v1", {
    exclude: ["health", "health/(.*)", MCP_RESOURCE_PATH],
  });

  // `trust proxy` — cần cho audit trail ghi ĐÚNG IP người thực hiện hành
  // động quản trị (`08. SPEC-security.md` §7.3). Không bật thì `req.ip` là IP
  // nội bộ của Traefik (Coolify), tức bằng chứng sai và không hồi tố được.
  // Số hop lấy từ env, KHÔNG hard-code — xem docstring `TRUST_PROXY_HOPS`
  // trong `common/config/env.schema.ts` cho lý do dùng số hop thay vì `true`.
  const config = app.get(ConfigService<EnvConfig, true>);
  const trustProxyHops = config.get("TRUST_PROXY_HOPS", { infer: true });
  app.getHttpAdapter().getInstance().set("trust proxy", trustProxyHops);
}
