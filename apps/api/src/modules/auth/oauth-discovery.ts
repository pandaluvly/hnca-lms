import {
  oauthProviderAuthServerMetadata,
  oauthProviderOpenIdConfigMetadata,
} from "@better-auth/oauth-provider";
import { toNodeHandler } from "better-auth/node";
import type { Express } from "express";
import type { HncaAuth } from "./auth.config";
import {
  BETTER_AUTH_BASE_PATH,
  MCP_RESOURCE_PATH,
  mcpProtectedResourceMetadata,
} from "./oauth-resource";

/**
 * Tài liệu discovery ở GỐC origin, nơi client MCP tìm chúng.
 *
 * Issuer là `<origin>/api/auth` (có path) nên theo RFC 8414 §3.1 metadata nằm ở
 * `/.well-known/oauth-authorization-server/api/auth`; client OIDC thử thêm
 * `/.well-known/openid-configuration/api/auth`. Biến thể nối-đuôi
 * (`/api/auth/.well-known/...`) do chính plugin phục vụ bên trong nhánh `/api/auth`.
 *
 * Metadata tài nguyên (RFC 9728) của `/mcp` có ở cả đường chèn path lẫn gốc, vì client MCP
 * không nhận được `resource_metadata` trong `WWW-Authenticate` sẽ thử đường gốc.
 */
export const OAUTH_DISCOVERY_PATHS = {
  authorizationServer: `/.well-known/oauth-authorization-server${BETTER_AUTH_BASE_PATH}`,
  openIdConfiguration: `/.well-known/openid-configuration${BETTER_AUTH_BASE_PATH}`,
  protectedResource: `/.well-known/oauth-protected-resource${MCP_RESOURCE_PATH}`,
  protectedResourceRoot: "/.well-known/oauth-protected-resource",
} as const;

export function mountOAuthDiscovery(app: Express, auth: HncaAuth, baseUrl: string): void {
  app.get(
    OAUTH_DISCOVERY_PATHS.authorizationServer,
    toNodeHandler(oauthProviderAuthServerMetadata(auth)),
  );
  app.get(
    OAUTH_DISCOVERY_PATHS.openIdConfiguration,
    toNodeHandler(oauthProviderOpenIdConfigMetadata(auth)),
  );

  const resourceMetadata = mcpProtectedResourceMetadata(baseUrl);
  for (const path of [
    OAUTH_DISCOVERY_PATHS.protectedResource,
    OAUTH_DISCOVERY_PATHS.protectedResourceRoot,
  ]) {
    app.get(path, (_req, res) => {
      res.json(resourceMetadata);
    });
  }
}
