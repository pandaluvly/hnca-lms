import { oauthProvider } from "@better-auth/oauth-provider";
import { betterAuth } from "better-auth";
import type { Pool } from "pg";
import { BETTER_AUTH_SCHEMA } from "./auth.pool";
import {
  OAUTH_ACCESS_TOKEN_TTL_SECONDS,
  OAUTH_CONSENT_PAGE,
  OAUTH_LOGIN_PAGE,
  OAUTH_SCOPES,
  mcpResourceUrl,
} from "./oauth-resource";

export { BETTER_AUTH_SCHEMA };

/**
 * Better Auth instance — biên xác thực Web của `hnca-api`.
 *
 * Nguồn quyết định: `.ai/DR-auth-google-bootstrap.md` (D1 Google-only) +
 * `.ai/PLAN-auth-google-oauth.md` (Q1-Q3b). Đọc 2 file đó trước khi sửa file này.
 *
 * ---------------------------------------------------------------------------
 * Vì sao KHÔNG dùng gói `@thallesp/nestjs-better-auth` (PLAN §4 Q2)
 * ---------------------------------------------------------------------------
 * Gói tích hợp NestJS (cộng đồng, không phải chính chủ) BẮT BUỘC đặt
 * `bodyParser: false` ở cấp toàn ứng dụng. Mà
 * `common/interceptors/idempotency-pre-reservation.interceptor.ts` đọc
 * `req.body` để dựng Canonical Request Hash (§7.1, 8 thành phần). Tắt body
 * parser toàn cục ⇒ `req.body` là `undefined` ⇒ hash tính ra giá trị KHÁC ⇒
 * 2-Phase CAS Idempotency vô hiệu trên cả 21 route Bot Gateway — mà không
 * test nào bắt được, vì hash vẫn ra "một giá trị", chỉ là giá trị sai.
 *
 * Thay vào đó `main.ts` mount `toNodeHandler(auth)` lên ĐÚNG nhánh
 * `/api/auth` trước global prefix. Mọi route khác giữ nguyên body parser.
 *
 * Ta cũng không cần guard/decorator của gói đó: `AuthGuard` + `RbacGuard` +
 * `UsersService.claimUserAccount` đã có sẵn và đã test. Thứ duy nhất cần từ
 * Better Auth là (a) handler lo vũ điệu OAuth + cookie, (b) `getSession()`.
 *
 * ---------------------------------------------------------------------------
 * Vì sao pg adapter, KHÔNG phải Prisma adapter (PLAN §4 Q3b)
 * ---------------------------------------------------------------------------
 * Prisma adapter buộc thêm 4 model Better Auth vào `apps/api/prisma/schema.prisma`
 * — file đó mô tả ĐÚNG 66 bảng nghiệp vụ canonical, thêm vào là phá bất biến ấy.
 * `session-verifier.port.ts` viết từ Phase 1 đã hứa ngược lại: Better Auth
 * "tự quản lý schema của nó", "KHÔNG nằm trong 66 bảng canonical".
 *
 * Pool riêng với `search_path=auth` giữ đúng lời hứa đó: 4 bảng nằm gọn trong
 * schema `auth`, `schema.prisma` không đụng một dòng.
 *
 * Chuỗi `options` thật (gồm cả `statement_timeout`) và cảnh báo PgBouncer đi
 * kèm nằm ở `betterAuthPoolOptions()` trong `auth.pool.ts` — MỘT chỗ duy nhất,
 * để không có hai bản mô tả lệch nhau (bản trước ở đây ghi chuỗi cũ, thiếu
 * `statement_timeout`; review độc lập vòng 7 bắt).
 */

export interface BetterAuthConfigInput {
  /**
   * Pool do CALLER tạo và SỞ HỮU (2026-09-07). Trước đó hàm này tự `createBetterAuthPool` từ
   * `databaseUrl`, nên pool vô chủ — không ai đóng được lúc tắt máy. Nhận pool từ ngoài để vòng
   * đời của nó thuộc về `AuthModule`, nơi có hook shutdown.
   */
  pool: Pool;
  secret: string;
  baseUrl: string;
  googleClientId: string;
  googleClientSecret: string;
}

export type HncaAuth = ReturnType<typeof createAuth>;

/**
 * Trang của `apps/web` hiện lỗi đăng nhập. Better Auth chuyển hướng mọi lỗi OAuth tới đây kèm
 * `?error=<mã>` (đăng nhập Google, callback, và lỗi `authorize` của máy chủ uỷ quyền MCP khi chưa
 * tin được `redirect_uri`). Dựng từ `baseUrl` cấu hình sẵn: không nhận địa chỉ từ request.
 */
export const AUTH_ERROR_PAGE = "/dang-nhap/loi";

export function authErrorPageUrl(baseUrl: string): string {
  return new URL(AUTH_ERROR_PAGE, baseUrl).href;
}

/**
 * Máy chủ uỷ quyền OAuth 2.1 cho client MCP (`.ai/DR-programs-va-mcp.md` D2). Danh tính vẫn CHỈ
 * Google: người chưa đăng nhập bị chuyển sang `OAUTH_LOGIN_PAGE`, đăng nhập Google xong plugin
 * tự chạy tiếp `authorize` rồi đưa tới `OAUTH_CONSENT_PAGE`.
 *
 * - Access token OPAQUE (`disableJwtPlugin`): lưu băm trong `auth."oauthAccessToken"`, thu hồi
 *   được tức thì, không cần bảng khoá ký `jwks`. Audience nằm ở cột `resources`, kiểm bằng
 *   `verifyMcpAccessToken`.
 * - Một tài nguyên duy nhất: URL của `/mcp`. Client đăng ký động được nối sẵn với nó
 *   (`clientRegistrationDefaultResources`), và plugin bắt client phải được nối với tài nguyên
 *   mới cấp token cho tài nguyên đó (`enforcePerClientResources` mặc định bật).
 * - PKCE: plugin luôn bắt PKCE với client công khai; client bí mật đăng ký động cũng bị bắt vì
 *   KHÔNG đặt `clientRegistrationRequirePKCE: false` (DCR bỏ qua `require_pkce` client tự khai).
 * - Chỉ grant `authorization_code` + `refresh_token`: không có token máy-với-máy thiếu người dùng.
 * - `clientPrivileges`/`resourcePrivileges` trả `false`: không phiên đăng nhập nào sửa được
 *   client hay tài nguyên qua các endpoint quản trị của plugin (mặc định của plugin là cho MỌI
 *   phiên). Đăng ký client chỉ qua DCR ẩn danh.
 */
export function oauthProviderOptions(baseUrl: string) {
  const mcpResource = mcpResourceUrl(baseUrl);
  return {
    loginPage: OAUTH_LOGIN_PAGE,
    consentPage: OAUTH_CONSENT_PAGE,
    scopes: [...OAUTH_SCOPES],
    disableJwtPlugin: true,
    grantTypes: ["authorization_code" as const, "refresh_token" as const],
    accessTokenExpiresIn: OAUTH_ACCESS_TOKEN_TTL_SECONDS,
    allowDynamicClientRegistration: true,
    allowUnauthenticatedClientRegistration: true,
    resources: [{ identifier: mcpResource, name: "Hưng nghiệp cùng AI — MCP" }],
    clientRegistrationDefaultResources: [mcpResource],
    clientPrivileges: () => false,
    resourcePrivileges: () => false,
  };
}

export function createAuth(input: BetterAuthConfigInput) {
  return betterAuth({
    database: input.pool,
    secret: input.secret,
    baseURL: input.baseUrl,
    // D1: CHỈ Google. Không email/password, không magic link — bỏ hẳn nhu cầu
    // hạ tầng email giao dịch (SMTP/Resend, bounce, chống spam gửi mail).
    emailAndPassword: { enabled: false },
    socialProviders: {
      google: {
        clientId: input.googleClientId,
        clientSecret: input.googleClientSecret,
        // Luôn hiện màn chọn tài khoản: máy dùng nhiều tài khoản Google (quản trị + học viên)
        // không bị Google tự đăng nhập lại đúng tài khoản vừa đăng xuất.
        prompt: "select_account",
      },
    },
    advanced: {
      // IP người dùng cho phiên đăng nhập và rate limit lấy từ `CF-Connecting-IP`: Cloudflare tự đặt
      // header này và ghi đè giá trị client/Worker gửi, còn `X-Forwarded-For` thì giả được
      // (`.ai/DC-ip-that-sau-cloudflare.md` §0, §8). An toàn vì tường lửa VPS chỉ cho dải Cloudflare
      // chạm 80/443. Thiếu header (request nội bộ) ⇒ không có IP, rate limit dùng bucket chung theo path.
      ipAddress: {
        ipAddressHeaders: ["cf-connecting-ip"],
      },
      // DR .ai/DR-auth-one-origin.md §2, §5:
      // - Kiến trúc one-origin: không dùng `crossSubDomainCookies` vì RFC 6265bis
      // cấm thuộc tính `Domain` trên cookie mang tiền tố `__Host-`.
      // Dù `input.cookieDomain` có được truyền hay không (Task 3 sẽ gỡ hoàn toàn
      // field này khỏi input), không bao giờ bật crossSubDomainCookies để đảm bảo
      // session cookie tuyệt đối không có thuộc tính domain.
      // 1. Better Auth tự động gắn tiền tố `__Secure-` vô điều kiện khi
      // `useSecureCookies` bật (dist/cookies/index.mjs:23,29-31). Muốn cookie
      // session mang tiền tố `__Host-` thì BẮT BUỘC phải tắt `useSecureCookies: false`,
      // nếu không tên thật sẽ thành `__Secure-__Host-better-auth.session_token`.
      useSecureCookies: false,
      // 2. Tắt `useSecureCookies` sẽ làm mất cờ `secure` trên toàn bộ cookie.
      // Phải bù lại bằng `defaultCookieAttributes: { secure: true }` để mọi
      // cookie (kể cả cookie sinh động như `state`) đều giữ cờ `Secure`.
      defaultCookieAttributes: {
        secure: true,
      },
      // 3. Đặt tiền tố mặc định cho mọi cookie phát hành sang `__Host-better-auth`
      // để các cookie sinh động (state, oauth_state) hoặc cookie mới trong tương lai
      // tự động có tiền tố __Host-.
      cookiePrefix: "__Host-better-auth",
      // 4. Khai báo tên tường minh cho từng cookie đã biết (session_token,
      // session_data, account_data, dont_remember, state, oauth_state).
      cookies: {
        session_token: {
          name: "__Host-better-auth.session_token",
        },
        session_data: {
          name: "__Host-better-auth.session_data",
        },
        account_data: {
          name: "__Host-better-auth.account_data",
        },
        dont_remember: {
          name: "__Host-better-auth.dont_remember",
        },
        state: {
          name: "__Host-better-auth.state",
        },
        oauth_state: {
          name: "__Host-better-auth.oauth_state",
        },
      },
    },
    // `BETTER_AUTH_URL` luôn có ở runtime (`env.schema` bắt buộc, kiểu URL). Test module dựng
    // `AuthModule` không kèm nó thì instance không có trang lỗi riêng lẫn máy chủ uỷ quyền OAuth.
    onAPIError: input.baseUrl ? { errorURL: authErrorPageUrl(input.baseUrl) } : undefined,
    plugins: input.baseUrl ? [oauthProvider(oauthProviderOptions(input.baseUrl))] : [],
  });
}
