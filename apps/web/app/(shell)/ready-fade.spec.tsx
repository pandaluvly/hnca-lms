/**
 * Nội dung thật của mọi trang trong `(shell)` mờ vào (`hn-vao-khoi`) khi dữ liệu về, thay cho việc
 * snap thẳng từ skeleton (`.ai/DC-web-het-nhay-noi-dung.md`, dòng "Nội dung mờ vào").
 *
 * Hai lớp: (1) render THẬT từng page qua layout và soi `<h1>` của nhánh ready có tổ tiên
 * `hn-vao-khoi`; (2) quét mã nguồn để những page cần payload quá lớn để dựng ở đây cũng không thể
 * quay về `<main>` trần ở nhánh ready.
 */

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { ReactElement } from "react";
import { cleanup, render, waitFor } from "@testing-library/react";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import ShellRouteLayout from "./layout.js";
import MyCohortsPage from "./lop-cua-toi/page.js";
import NotificationsPage from "./thong-bao/page.js";
import ProfilePage from "./ho-so/page.js";
import GiangVienPage from "./giang-vien/page.js";
import GiangVienCohortsPage from "./giang-vien/lop/page.js";
import HocVienPage from "./giang-vien/hoc-vien/page.js";
import BaiCanChamPage from "./giang-vien/bai-can-cham/page.js";
import QuanTriPage from "./quan-tri/page.js";
import ZaloAdminPage from "./quan-tri/zalo/page.js";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const ME = {
  id: 1,
  email: "admin@example.test",
  ho_ten: "Panda",
  avatar_url: null,
  sdt: null,
  danh_xung: null,
  roles: ["student", "trainer", "super_admin"],
};

function stubNet(): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/v1/me") return json({ success: true, data: ME });
    if (url === "/v1/me/zalo-link") return json({ success: true, data: null });
    if (url.startsWith("/v1/me/notifications")) return json({ success: true, next_cursor: null, unread_count: 0, data: [] });
    if (url === "/v1/admin/overview") {
      return json({
        success: true,
        data: {
          generated_at: "2026-10-02T00:00:00.000Z",
          running_cohorts: [],
          upcoming_sessions: [],
          recent_attendance: [],
          attention: {
            sessions_missing_venue: [], open_sessions_without_deadline: [],
            learners_without_class: { count: 0, sample: [] }, cohorts_without_documents: [],
          },
        },
      });
    }
    return json({ success: true, next_cursor: null, data: [] });
  }) as typeof fetch;
  return () => void (globalThis.fetch = original);
}

const router = {
  replace: () => {},
  push: () => {},
  refresh: () => {},
  back: () => {},
  forward: () => {},
  prefetch: () => {},
} as unknown as AppRouterInstance;

function within(pathname: string, page: ReactElement): ReactElement {
  return (
    <AppRouterContext.Provider value={router}>
      <PathnameContext.Provider value={pathname}>
        <ShellRouteLayout>{page}</ShellRouteLayout>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
}

// `xong`: điều kiện thêm cho route mà h1 dựng trước khi khối dữ liệu tải xong (`/quan-tri`: h1 của
// thẻ đầu trang có ngay, còn các thẻ Tổng quan tự tải) — chờ khối dữ liệu rồi mới soi skeleton.
const ROUTES: readonly { path: string; page: ReactElement; xong?: (container: HTMLElement) => boolean }[] = [
  { path: "/lop-cua-toi", page: <MyCohortsPage /> },
  { path: "/thong-bao", page: <NotificationsPage /> },
  { path: "/ho-so", page: <ProfilePage /> },
  { path: "/giang-vien", page: <GiangVienPage /> },
  { path: "/giang-vien/lop", page: <GiangVienCohortsPage /> },
  { path: "/giang-vien/hoc-vien", page: <HocVienPage /> },
  { path: "/giang-vien/bai-can-cham", page: <BaiCanChamPage /> },
  { path: "/quan-tri", page: <QuanTriPage />, xong: (container) => Array.from(container.querySelectorAll("h2")).some((h2) => h2.textContent === "Buổi trong 7 ngày tới") },
  { path: "/quan-tri/zalo", page: <ZaloAdminPage /> },
];

for (const route of ROUTES) {
  test(`${route.path}: nội dung nhánh ready nằm trong khối hn-vao-khoi của chính page`, async () => {
    const restore = stubNet();
    try {
      const { container } = render(within(route.path, route.page));
      const heading = await waitFor(() => {
        const found = container.querySelector("main h1");
        assert.ok(found, "chưa có h1 của nhánh ready");
        assert.ok(route.xong === undefined || route.xong(container), "khối dữ liệu của route chưa tải xong");
        return found;
      });
      assert.ok(heading.closest(".hn-vao-khoi"), "nhánh ready phải nằm trong phần tử hn-vao-khoi");
      assert.ok(container.querySelector("[aria-busy]") === null, "skeleton phải đã được thay bằng nội dung");
    } finally {
      restore();
      cleanup();
    }
  });
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.tsx$/.test(entry.name) && !/\.spec\.tsx$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name));
}

test("mọi <main> của nhánh ready (có pb-10) ở (shell) và components/staff là ReadyMain, không phải <main> trần", () => {
  const bare = [...sourceFiles(join("app", "(shell)")), ...sourceFiles(join("components", "staff"))].filter((file) =>
    /<main\b[^>]*pb-10/.test(readFileSync(file, "utf8")),
  );
  assert.deepEqual(
    bare.map((file) => relative(root, file)),
    [],
  );
});

test("mỗi page (shell) có nhánh ready dựng thẳng <ReadyMain> hoặc chuyển cho một màn dùng nó", () => {
  const pages = sourceFiles(join("app", "(shell)")).filter((file) => file.endsWith("page.tsx"));
  const staffScreens = sourceFiles(join("components", "staff")).map((file) => readFileSync(file, "utf8"));
  const withoutFade = pages.filter((file) => {
    const text = readFileSync(file, "utf8");
    if (text.includes("<ReadyMain")) return false;
    const usedScreens = [...text.matchAll(/<(Staff\w+(?:Screen|Page)|StaffSubmission\w+)\b/g)].map((m) => m[1]);
    return !usedScreens.some((name) => staffScreens.some((screen) => screen.includes(`export function ${name}`) && screen.includes("<ReadyMain")));
  });
  assert.deepEqual(
    withoutFade.map((file) => relative(root, file)),
    [],
  );
});
