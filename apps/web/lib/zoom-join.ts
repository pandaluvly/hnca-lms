/**
 * Chọn cách vào phòng Zoom cho một buổi (`.ai/DC-zoom-t6-vao-hoc-web.md`, `.ai/DC-zoom-buoc-1.md` QĐ9).
 *
 * Ba nút theo thiết bị:
 *  - "Vào học trên web": trang tĩnh `/zoom/hoc.html` (Meeting SDK). Chỉ khi link của buổi là link riêng của
 *    registrant Zoom (có `tk`), vì đó là dấu hiệu buổi Zoom tự động mà học viên này có registrant.
 *  - "Mở bằng app Zoom": chính `meeting_url` (link riêng khi là buổi tự động).
 *  - Trình duyệt trong Zalo: không mở SDK, chỉ hướng dẫn mở trình duyệt + nút app Zoom.
 * Máy tính: nút web là nút chính. Điện thoại: app Zoom là nút chính, web là lựa chọn phụ (T0 M5: iPhone Safari vào được).
 * Chưa biết thiết bị (lúc vẽ lần đầu, chưa đọc `navigator.userAgent`): chỉ nút app như trước, không nháy nút web.
 */

export type JoinDevice = "unknown" | "desktop" | "mobile" | "zalo";

/** Đường dẫn trang vào học trên web. Vào bằng full page load (`<a href>`), không bằng `next/link`: COOP/COEP chỉ có ở lần tải đầu. */
export function webJoinPath(sessionId: number | string): string {
  return `/zoom/hoc.html?buoi=${encodeURIComponent(String(sessionId))}`;
}

/** Trang vào phòng của trợ giảng/kỹ thuật viên (token nhân sự, không phải token học viên). */
export function staffWebJoinPath(sessionId: number | string): string {
  return `${webJoinPath(sessionId)}&vai=nhan-su`;
}

/** Phân loại thiết bị theo `navigator.userAgent`. Zalo kiểm trước vì UA của Zalo cũng chứa "iPhone"/"Android". */
export function classifyJoinDevice(userAgent: string): JoinDevice {
  if (userAgent.trim() === "") return "unknown";
  if (/Zalo/i.test(userAgent)) return "zalo";
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(userAgent)) return "mobile";
  return "desktop";
}

/**
 * `meeting_url` là link riêng của một registrant Zoom: https, tên miền Zoom, có tham số `tk`. Link nhập tay của lớp
 * (không phải Zoom tự động) không có `tk`, nên không có nút "Vào học trên web" cho nó.
 */
export function isZoomRegistrantLink(meetingUrl: string | null, meetingProvider: string | null): boolean {
  if (meetingUrl === null || (meetingProvider !== null && meetingProvider.toLowerCase() !== "zoom")) return false;
  let url: URL;
  try {
    url = new URL(meetingUrl);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || !/(^|\.)zoom\.(us|com)$/i.test(url.hostname)) return false;
  return (url.searchParams.get("tk") ?? "") !== "";
}

export interface JoinPlan {
  readonly device: JoinDevice;
  /** Đường dẫn trang vào học trên web; `null` khi không có nút web (không phải link riêng, hoặc Zalo). */
  readonly webHref: string | null;
  /** Nút chính; nút còn lại (nếu có) là nút phụ. */
  readonly primary: "web" | "app";
  /** Hiện câu hướng dẫn mở bằng trình duyệt (Zalo). */
  readonly showZaloGuide: boolean;
}

export function planJoin(input: {
  readonly sessionId: number | string;
  readonly meetingUrl: string | null;
  readonly meetingProvider: string | null;
  readonly userAgent: string;
}): JoinPlan {
  const device = classifyJoinDevice(input.userAgent);
  const webEligible = isZoomRegistrantLink(input.meetingUrl, input.meetingProvider);
  if (!webEligible) return { device, webHref: null, primary: "app", showZaloGuide: false };
  if (device === "zalo") return { device, webHref: null, primary: "app", showZaloGuide: true };
  if (device === "unknown") return { device, webHref: null, primary: "app", showZaloGuide: false };
  return { device, webHref: webJoinPath(input.sessionId), primary: device === "desktop" ? "web" : "app", showZaloGuide: false };
}
