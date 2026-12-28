/**
 * Lời nhắn tiếng Việt cho mã `?error=` mà Better Auth gắn vào địa chỉ trang `/dang-nhap/loi`
 * (`onAPIError.errorURL` ở `apps/api/src/modules/auth/auth.config.ts`).
 *
 * Chỉ mã có trong bảng dưới mới có lời riêng; mọi giá trị khác — mã lạ, mảng, thiếu — rơi về
 * `LOI_CHUNG`. Chuỗi từ địa chỉ KHÔNG BAO GIỜ được đưa lên màn hình: địa chỉ do người ngoài
 * gõ được, nên chữ nào hiện ra phải do bảng này quyết định.
 *
 * Mã lấy từ `better-auth@1.7.2` và `@better-auth/oauth-provider@1.7.2`:
 * - callback Google: `api/routes/callback.mjs` (`invalid_callback_request`, `state_not_found`),
 *   `oauth2/errors.mjs` (`OAUTH_CALLBACK_ERROR_CODES`), `state.mjs` (`state_mismatch`, `state_invalid`;
 *   `oauth2/state.mjs` `parseState` đổi `state_security_mismatch` thành `state_mismatch`);
 *   `access_denied` là mã Google tự trả khi người dùng huỷ, `callback.mjs` chuyển tiếp nguyên văn.
 * - `authorize` của máy chủ uỷ quyền MCP khi chưa tin được `redirect_uri`:
 *   `authorize-*.mjs` của oauth-provider, hàm `getErrorURL`.
 */

export const LOI_CHUNG = "Chưa đăng nhập được. Thử lại; nếu vẫn lỗi, nhắn đội ngũ HNCA.";

const PHIEN_GIAN_DOAN =
  "Phiên đăng nhập bị gián đoạn — thường do mở đăng nhập ở hai tab hoặc để quá lâu. Đóng các tab khác rồi đăng nhập lại.";
const GOOGLE_KHONG_TRA_KET_QUA = "Chưa nhận được thông tin đăng nhập từ Google. Thử đăng nhập lại.";
const TAI_KHOAN_THIEU_EMAIL =
  "Tài khoản Google này không cung cấp email dùng được. Chọn tài khoản Google có email đã đăng ký chương trình.";
const LIEN_KET_KET_NOI_AI = "Liên kết kết nối trợ lý AI không hợp lệ. Quay lại ứng dụng AI và bắt đầu kết nối lại.";

const LOI_THEO_MA: ReadonlyMap<string, string> = new Map([
  ["state_mismatch", PHIEN_GIAN_DOAN],
  ["state_invalid", PHIEN_GIAN_DOAN],
  ["state_not_found", PHIEN_GIAN_DOAN],

  ["access_denied", "Việc đăng nhập bằng Google chưa được xác nhận. Đăng nhập lại và chọn đúng tài khoản Google đã đăng ký chương trình."],

  ["no_code", GOOGLE_KHONG_TRA_KET_QUA],
  ["invalid_code", GOOGLE_KHONG_TRA_KET_QUA],
  ["unable_to_get_user_info", GOOGLE_KHONG_TRA_KET_QUA],
  ["issuer_mismatch", GOOGLE_KHONG_TRA_KET_QUA],
  ["nonce_binding_missing", GOOGLE_KHONG_TRA_KET_QUA],
  ["oauth_provider_not_found", GOOGLE_KHONG_TRA_KET_QUA],
  ["no_callback_url", GOOGLE_KHONG_TRA_KET_QUA],
  ["invalid_callback_request", GOOGLE_KHONG_TRA_KET_QUA],

  ["email_not_found", TAI_KHOAN_THIEU_EMAIL],
  ["email_not_verified", TAI_KHOAN_THIEU_EMAIL],

  ["invalid_client", LIEN_KET_KET_NOI_AI],
  ["client_disabled", LIEN_KET_KET_NOI_AI],
  ["unauthorized_client", LIEN_KET_KET_NOI_AI],
  ["invalid_redirect", LIEN_KET_KET_NOI_AI],
  ["unsupported_response_type", LIEN_KET_KET_NOI_AI],
  ["unsupported_prompt_select_account", LIEN_KET_KET_NOI_AI],
]);

/** Mã lỗi đã biết ⇒ lời riêng; còn lại ⇒ `LOI_CHUNG`. Tra bằng `Map` nên `__proto__`, `constructor`... không lọt. */
export function thongDiepLoiDangNhap(error: string | string[] | undefined): string {
  return typeof error === "string" ? (LOI_THEO_MA.get(error) ?? LOI_CHUNG) : LOI_CHUNG;
}

/** Mã đã biết, để test duyệt hết bảng. */
export const MA_LOI_DA_BIET: readonly string[] = [...LOI_THEO_MA.keys()];
