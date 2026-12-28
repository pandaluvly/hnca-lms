/**
 * Đường quay lại sau đăng nhập — giá trị `?next=` của `/dang-nhap`, rồi thành `callbackURL` gửi
 * Better Auth. Chỉ nhận đường dẫn TƯƠNG ĐỐI cùng origin (§2.2 one-origin): một giá trị trình duyệt
 * có thể hiểu thành host khác là một open-redirect qua OAuth callback.
 *
 * Từ chối:
 *  - không bắt đầu bằng `/`, hoặc bắt đầu bằng `//` (protocol-relative);
 *  - mọi dấu `\` — trình duyệt đổi `\` thành `/`, nên `/\evil.com` là `//evil.com`;
 *  - ký tự điều khiển — trình duyệt bỏ tab/xuống dòng khỏi URL, nên `/\t/evil.com` cũng là `//evil.com`;
 *  - mọi giá trị mà sau khi phân giải không còn cùng origin;
 *  - `/` và `/dang-nhap…` — quay về đó không đưa người dùng tới đâu cả.
 */

const BASE = "https://hnca.invalid";
const MAX_LENGTH = 2048;

export function safeReturnPath(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_LENGTH) return null;
  if (!raw.startsWith("/") || raw.startsWith("//")) return null;
  if (raw.includes("\\")) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw, BASE);
  } catch {
    return null;
  }
  if (url.origin !== BASE) return null;
  const path = `${url.pathname}${url.search}${url.hash}`;
  if (url.pathname === "/" || url.pathname === "/dang-nhap" || url.pathname.startsWith("/dang-nhap/")) return null;
  return path;
}

/** Link tới trang đăng nhập, kèm `next` khi `returnPath` an toàn để quay lại. */
export function loginHref(returnPath: string): string {
  const next = safeReturnPath(returnPath);
  return next === null ? "/dang-nhap" : `/dang-nhap?next=${encodeURIComponent(next)}`;
}
