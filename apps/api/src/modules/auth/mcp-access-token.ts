import { getOAuthProviderApi } from "@better-auth/oauth-provider";
import type { HncaAuth } from "./auth.config";

/** Danh tính rút ra từ một access token hợp lệ cho `/mcp`. */
export interface McpTokenSubject {
  /** `auth."user".id` — cùng khoá `AuthService` dùng để resolve `nguoi_dung` từ cookie. */
  authUserId: string;
  clientId: string;
  scopes: string[];
}

/**
 * Kiểm một bearer token cho tài nguyên MCP, ngay trong tiến trình (không gọi HTTP introspect).
 *
 * Nhận token khi và chỉ khi: plugin xác nhận token còn hiệu lực (chưa hết hạn, chưa thu hồi,
 * client chưa bị tắt, session gắn với nó còn sống), `aud` có ĐÚNG `mcpResource`, và token mang
 * người dùng (`sub`). Token cấp cho tài nguyên khác, không có tài nguyên, hoặc có dạng JWT ⇒ `null`.
 *
 * Trả `null` cho mọi token không hợp lệ; lỗi hạ tầng (DB) vẫn ném ra.
 */
export async function verifyMcpAccessToken(
  auth: HncaAuth,
  token: string,
  mcpResource: string,
): Promise<McpTokenSubject | null> {
  // Máy chủ chỉ cấp token opaque (chữ cái, không có dấu chấm). Chuỗi có dấu chấm là dạng JWT —
  // không phải token của ta; trả `null` trước khi plugin thử kiểm JWT bằng khoá `jwks` mà cấu hình
  // này không có (nó ném "No jwks found" thay vì từ chối).
  if (token.includes(".")) return null;

  const context = await auth.$context;
  const plugin = context.getPlugin("oauth-provider");
  if (!plugin) throw new Error("Better Auth chưa nạp plugin oauth-provider.");

  const api = getOAuthProviderApi(
    { context } as unknown as Parameters<typeof getOAuthProviderApi>[0],
    plugin.options as Parameters<typeof getOAuthProviderApi>[1],
  );

  let payload: Awaited<ReturnType<typeof api.validateAccessToken>>;
  try {
    payload = await api.validateAccessToken(token);
  } catch (err) {
    if (isOAuthTokenRejection(err)) return null;
    throw err;
  }
  if (payload.active !== true) return null;

  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audiences.includes(mcpResource)) return null;
  if (typeof payload.sub !== "string" || payload.sub.length === 0) return null;
  if (typeof payload.client_id !== "string") return null;

  return {
    authUserId: payload.sub,
    clientId: payload.client_id,
    scopes: typeof payload.scope === "string" ? payload.scope.split(" ").filter(Boolean) : [],
  };
}

/** Plugin báo token sai/không tìm thấy bằng `APIError` mang mã lỗi OAuth trong body. */
function isOAuthTokenRejection(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const body = (err as { body?: { error?: unknown } }).body;
  return body?.error === "invalid_token" || body?.error === "invalid_request";
}
