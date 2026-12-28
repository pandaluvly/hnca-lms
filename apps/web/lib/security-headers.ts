/**
 * Header bảo mật cho mọi đường dẫn của `apps/web`. Trang Zoom (`/zoom/*`) nhận thêm bộ COOP/COEP/CORP riêng ở
 * `zoom-isolation.ts`; hai bộ không trùng khoá nên cùng áp được.
 *
 * - Chỉ trang cùng origin được nhúng app vào iframe (`frame-ancestors 'self'` + `X-Frame-Options`), chặn clickjacking.
 * - HSTS 1 năm cho chính host đang phục vụ; không `includeSubDomains`, không `preload`, để không ràng buộc host khác.
 * - `Permissions-Policy` chỉ tắt những quyền app không dùng; camera và micro để nguyên vì trang Zoom cần.
 */
export const SECURITY_HEADERS_SOURCE = "/:path*";

export const SECURITY_HEADERS: ReadonlyArray<{ key: string; value: string }> = [
  { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "geolocation=(), payment=(), usb=()" },
];
