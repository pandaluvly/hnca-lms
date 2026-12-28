/**
 * Trang Zoom (`/zoom/*.html`, SDK tự host ở `/zoom/sdk/*`) cần `crossOriginIsolated`: COOP `same-origin` +
 * COEP `require-corp` (Safari không có `credentialless`). Header này làm hỏng mọi nhúng/popup khác, nên chỉ đặt cho
 * đường dẫn `/zoom/*` (`.ai/DC-zoom-buoc-1.md` QĐ9). CORP `same-origin` để file SDK chỉ cùng origin nạp được.
 * Vào các trang này bằng full page load (`<a href>`), không bằng `next/link`.
 */
export const ZOOM_ISOLATION_SOURCE = "/zoom/:path*";

export const ZOOM_ISOLATION_HEADERS: ReadonlyArray<{ key: string; value: string }> = [
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Embedder-Policy", value: "require-corp" },
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
];
