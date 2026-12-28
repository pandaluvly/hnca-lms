export interface VerifiedSession {
  authUserId: string;
  /** Email đã được Better Auth verify (magic link click / OAuth provider). */
  verifiedEmail: string;
}

export const SESSION_VERIFIER_PORT = Symbol("SESSION_VERIFIER_PORT");

/**
 * Seam giữa AuthGuard và Better Auth thật. SPEC-api §8.1 chỉ đóng băng
 * BOUNDARY ("Better Auth sở hữu credentials/sessions, AuthModule verify
 * session rồi resolve nguoi_dung") — KHÔNG đặc tả provider cụ thể (email
 * service cho magic link, Google OAuth client), và các thứ đó không nằm
 * trong 66 bảng canonical (Better Auth tự quản lý schema của nó).
 *
 * Interface này tách phần "verify session token → identity đã verify" ra
 * khỏi phần "resolve identity đó thành he_thong.nguoi_dung" (UsersService),
 * để khi Panda chốt provider thật (Resend/SMTP cho magic link, Google OAuth
 * client id/secret), chỉ cần thay MỘT adapter — không sửa AuthGuard/AuthService.
 */
export interface SessionVerifierPort {
  /**
   * @param rawSessionToken Giá trị cookie/token session thô lấy từ request.
   * @returns `null` nếu session không hợp lệ/hết hạn (KHÔNG throw cho case này).
   */
  verifySession(rawSessionToken: string): Promise<VerifiedSession | null>;
}
