import type { NextConfig } from "next";
import { SECURITY_HEADERS, SECURITY_HEADERS_SOURCE } from "./lib/security-headers";
import { ZOOM_ISOLATION_HEADERS, ZOOM_ISOLATION_SOURCE } from "./lib/zoom-isolation";

/**
 * `apps/web` phục vụ dưới ĐÚNG MỘT origin cùng `hnca-api`
 * (`DR-auth-one-origin.md`) — reverse proxy đưa `/v1/*`, `/api/auth/*`,
 * `/health*` sang api, phần còn lại về đây. Nên ở đây KHÔNG có rewrite/proxy
 * nào tới api: thêm vào là dựng lại đường vòng mà one-origin vừa dẹp.
 */
const nextConfig: NextConfig = {
  /**
   * `standalone`: Next gom server + đúng những `node_modules` thật sự chạm tới
   * vào `.next/standalone`, nên image không cần mang theo cả `node_modules` của
   * pnpm workspace (symlink chồng chéo, copy sang image là hỏng). Đây là điều
   * kiện để `apps/web/Dockerfile` chạy được — bỏ dòng này thì image build xong
   * vẫn crash lúc `node server.js` vì thiếu file.
   */
  output: "standalone",
  reactStrictMode: true,
  poweredByHeader: false,
  /**
   * Header bảo mật cho mọi trang (`lib/security-headers.ts`); COOP/COEP chỉ cho các trang Zoom tĩnh
   * (`public/zoom/`, xem `lib/zoom-isolation.ts`).
   */
  async headers() {
    return [
      { source: SECURITY_HEADERS_SOURCE, headers: SECURITY_HEADERS.map((header) => ({ ...header })) },
      { source: ZOOM_ISOLATION_SOURCE, headers: ZOOM_ISOLATION_HEADERS.map((header) => ({ ...header })) },
    ];
  },
};

export default nextConfig;
