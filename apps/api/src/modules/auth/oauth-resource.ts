/**
 * Hằng số và URL của máy chủ uỷ quyền OAuth (`.ai/DR-programs-va-mcp.md` D2).
 *
 * File này KHÔNG import `better-auth` — giống `auth.pool.ts`, để module MCP và test jest đọc được
 * các giá trị dưới đây mà không kéo gói ESM vào đồ thị import.
 *
 * Mọi URL suy ra từ `BETTER_AUTH_URL` (origin công khai, one-origin): issuer, tài nguyên MCP và
 * metadata cùng đứng trên một origin với cookie `__Host-`.
 */

/** Nhánh Better Auth mount trong `main.ts`; issuer OAuth = `<origin>` + nhánh này. */
export const BETTER_AUTH_BASE_PATH = "/api/auth";

/** Đường dẫn endpoint MCP; URL tuyệt đối của nó là `audience` của mọi access token. */
export const MCP_RESOURCE_PATH = "/mcp";

/**
 * Trang của `apps/web` mà plugin chuyển người dùng tới. Đường dẫn TƯƠNG ĐỐI vì web và api chung
 * origin (`DR-auth-one-origin.md`).
 */
export const OAUTH_LOGIN_PAGE = "/oauth/dang-nhap";
export const OAUTH_CONSENT_PAGE = "/oauth/dong-y";

/** Scope máy chủ cấp — trùng mặc định của plugin, khai tường minh để metadata hai phía khớp nhau. */
export const OAUTH_SCOPES = ["openid", "profile", "email", "offline_access"] as const;

/** Access token sống 1 giờ; client làm mới bằng refresh token (thu hồi được). */
export const OAUTH_ACCESS_TOKEN_TTL_SECONDS = 3600;

export function mcpResourceUrl(baseUrl: string): string {
  return new URL(MCP_RESOURCE_PATH, baseUrl).href;
}

export function oauthIssuerUrl(baseUrl: string): string {
  return new URL(BETTER_AUTH_BASE_PATH, baseUrl).href;
}

/**
 * Metadata tài nguyên được bảo vệ (RFC 9728) của `/mcp`. Client MCP đọc nó từ con trỏ
 * `resource_metadata` trong `WWW-Authenticate` để tìm máy chủ uỷ quyền.
 */
export function mcpProtectedResourceMetadata(baseUrl: string) {
  return {
    resource: mcpResourceUrl(baseUrl),
    authorization_servers: [oauthIssuerUrl(baseUrl)],
    scopes_supported: [...OAUTH_SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "Hưng nghiệp cùng AI — MCP",
  };
}

/** URL metadata tài nguyên của `/mcp` theo RFC 9728 §3.1 (chèn `.well-known` trước path). */
export function mcpProtectedResourceMetadataUrl(baseUrl: string): string {
  return new URL(`/.well-known/oauth-protected-resource${MCP_RESOURCE_PATH}`, baseUrl).href;
}
