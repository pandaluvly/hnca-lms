// Kiểm màn chính trên trình duyệt thật (ADR-006 C3): axe, chữ < 12px, vùng bấm, 4K. Chỉ Chromium, một worker, bản build production
// (CI: `next build` rồi chạy `.next/standalone`). Không nằm trong `bash scripts/verify.sh` (máy Panda không cần Chromium): job `ui-browser` của CI.
//
// Chạy: pnpm --filter @hnca/web exec playwright test -c e2e/playwright.config.ts
// Ghi lại baseline (một worker, trên ảnh Linux của CI): UI_AUDIT_UPDATE=1 [UI_AUDIT_ALLOW_INCREASE=1] <lệnh trên>
// Trỏ vào server đã chạy sẵn (không dựng server): UI_AUDIT_BASE_URL=http://127.0.0.1:3199
//
// Chỉ có giao diện sáng: app chưa bật dark (không phần tử nào đặt `data-theme`, .ai/DESIGN-TOKENS.md), nên không có dự án dark.
// Tên spec là `*.e2e.ts`, KHÔNG phải `*.spec.ts`: scripts/run-tests.ts nạp mọi `*.spec.ts(x)` vào node:test.
import { defineConfig, devices } from "@playwright/test";
import { AUDIT_OUTPUT_DIR } from "./ui-audit-paths";

const PORT = 3100;
const externalBaseUrl = process.env.UI_AUDIT_BASE_URL;
const baseURL = externalBaseUrl ?? `http://127.0.0.1:${PORT}`;

const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
  { width: 2560, height: 1440 },
  { width: 3840, height: 2160 },
] as const;

export default defineConfig({
  testDir: ".",
  testMatch: /.*\.e2e\.ts$/,
  globalSetup: "./ui-audit-setup.ts",
  globalTeardown: "./ui-audit-teardown.ts",
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  timeout: 60_000,
  reporter: process.env.CI ? [["list"]] : "list",
  outputDir: AUDIT_OUTPUT_DIR,
  use: {
    ...devices["Desktop Chrome"],
    baseURL,
    locale: "vi-VN",
    timezoneId: "Asia/Ho_Chi_Minh",
    colorScheme: "light",
    reducedMotion: "reduce",
  },
  projects: VIEWPORTS.map((viewport) => ({
    name: `${viewport.width}-light`,
    use: { viewport, isMobile: viewport.width < 768, hasTouch: viewport.width < 768 },
  })),
  webServer: externalBaseUrl
    ? undefined
    : {
        // `.next/standalone` do CI dựng (kèm `.next/static` và `public` chép vào cạnh server.js, như apps/web/Dockerfile).
        command: "node .next/standalone/apps/web/server.js",
        cwd: "..",
        env: { PORT: String(PORT), HOSTNAME: "127.0.0.1", NODE_ENV: "production" },
        url: `${baseURL}/web-health`,
        reuseExistingServer: false,
        timeout: 60_000,
      },
});
