import { Inject, Injectable, Logger } from "@nestjs/common";
import { HNCA_AUTH } from "./auth.tokens";
import type { HncaAuth } from "./auth.config";
import type {
  SessionVerifierPort,
  VerifiedSession,
} from "./session-verifier.port";

/**
 * Adapter thật thay `UnconfiguredSessionVerifierAdapter`. Đúng lời hứa của
 * `session-verifier.port.ts`: "khi Panda chốt provider thật… chỉ cần thay MỘT
 * adapter — không sửa AuthGuard/AuthService". File này là cái MỘT đó.
 */
@Injectable()
export class BetterAuthSessionVerifierAdapter implements SessionVerifierPort {
  private readonly logger = new Logger(BetterAuthSessionVerifierAdapter.name);

  constructor(@Inject(HNCA_AUTH) private readonly auth: HncaAuth) {}

  async verifySession(
    rawSessionToken: string,
  ): Promise<VerifiedSession | null> {
    // Tên cookie phải HỎI CHÍNH Better Auth, KHÔNG hardcode: nó đổi theo giao
    // thức của `baseURL` (`http` -> `better-auth.session_token`, `https` ->
    // `__Secure-better-auth.session_token`). Gửi sai tên thì `getSession` không
    // thấy gì và trả null ⇒ 401 toàn bộ trên production. Đây là nửa còn lại của
    // bug review độc lập bắt 2026-09-03 (nửa kia ở `auth.guard.ts`).
    //
    // KHÔNG fallback về một tên mặc định khi hỏi không ra: fallback ngầm là
    // nguồn sự thật THỨ HAI trá hình — đúng thứ DR-auth-one-origin §2.4 cấm.
    // Hỏi không ra thì đó là lỗi cấu hình, phải fail-closed và nổ ra, giống
    // `AuthGuard.getSessionCookieName`.
    const ctx = await this.auth.$context;
    const cookieName = ctx.authCookies?.sessionToken?.name;
    if (!cookieName) {
      throw new Error(
        "Không thể xác định tên session cookie từ Better Auth ($context.authCookies.sessionToken.name vắng mặt).",
      );
    }

    // `AuthGuard.extractSessionToken` lấy giá trị đã đi qua
    // `parseCookieHeader`, tức ĐÃ `decodeURIComponent`. Better Auth mong đợi
    // một header `cookie` NGUYÊN BẢN, nên phải encode lại — chữ ký cookie của
    // Better Auth là base64 (chứa `+`, `/`, `=`), không encode lại thì chữ ký
    // sai và MỌI request trả 401. Round-trip an toàn vì
    // `encodeURIComponent(decodeURIComponent(x)) === x` với chuỗi hợp lệ.
    const cookie = `${cookieName}=${encodeURIComponent(rawSessionToken)}`;

    // CỐ Ý KHÔNG bọc try/catch quanh lời gọi này.
    //
    // Lỗi HẠ TẦNG (DB của Better Auth không nối được, timeout...) KHÔNG phải
    // "session không hợp lệ". Nuốt nó rồi trả `null` sẽ nói dối thành 401 và
    // khiến sự cố DB trông như "người dùng chưa đăng nhập" — đúng loại lỗi im
    // lặng RULES §V9 đã trả giá thật. Để nó nổi lên thành 500 và lộ diện.
    //
    // Cũng KHÔNG log ở đây: `HncaExceptionFilter` bắt lỗi này rồi log `logId`
    // + `captureException` theo đúng §11.4. Log thêm ở đây vừa TRÙNG vừa đẩy
    // nội dung exception vào log ứng dụng — đúng thứ §11.4 cấm (review độc
    // lập vòng 6 bắt: bản trước gọi `logger.error(..., err)` ngay cạnh chỗ
    // vừa dựng khuôn logId cho pool).
    const result = await this.auth.api.getSession({
      headers: new Headers({ cookie }),
    });

    if (!result?.user) return null;

    // Fail-closed: chỉ chấp nhận email ĐÃ VERIFY. `UsersService.claimUserAccount`
    // khớp `nguoi_dung` THEO EMAIL, nên một email chưa verify mà được claim
    // đồng nghĩa chiếm được tài khoản người khác chỉ bằng cách khai email đó.
    // Với Google, `email_verified` thường là true cho tài khoản Gmail thường,
    // nên điều kiện này gần như không chặn luồng thật. CỐ Ý KHÔNG khẳng định
    // "Google LUÔN trả đã verify" — tài khoản Workspace theo miền có thể khác,
    // và ta không đo được điều đó từ đây. Đây chính là lý do phải kiểm thay vì
    // giả định.
    if (result.user.emailVerified !== true) {
      this.logger.warn(
        "Từ chối session: email chưa được provider verify (authUserId đã ẩn khỏi log).",
      );
      return null;
    }

    return {
      authUserId: result.user.id,
      verifiedEmail: result.user.email,
    };
  }
}
