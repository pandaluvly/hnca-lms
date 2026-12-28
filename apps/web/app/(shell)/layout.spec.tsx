/**
 * Layout dùng chung của route group `(shell)`: topbar và nav sống ở layout, đổi trang chỉ đổi `children`.
 * (`.ai/DC-web-hieu-ung-chuyen.md`, dòng "Layout không remount khi đổi route".)
 *
 * Các test render layout THẬT (`./layout.tsx`) với page THẬT làm `children` và đổi page bằng `rerender`,
 * đúng cách App Router giữ layout và thay segment `page`. Nếu một page tự dựng `AppShell`, nav bị dựng
 * lại (đổi node) hoặc xuất hiện hai nav — các test dưới đây đỏ.
 */

import assert from "node:assert/strict";
import test from "node:test";
import type { ReactElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import ShellRouteLayout from "./layout.js";
import MyCohortsPage from "./lop-cua-toi/page.js";
import NotificationsPage from "./thong-bao/page.js";
import ProfilePage from "./ho-so/page.js";
import GiangVienPage from "./giang-vien/page.js";
import GiangVienCohortsPage from "./giang-vien/lop/page.js";
import SchedulePage from "./lop-cua-toi/[cohortId]/lich-hoc/page.js";
import AssignmentsPage from "./lop-cua-toi/[cohortId]/bai-tap/page.js";
import { Suspense } from "react";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const ME = {
  id: 1,
  email: "hocvien@example.test",
  ho_ten: "Panda",
  avatar_url: null,
  sdt: null,
  danh_xung: null,
  roles: ["student", "trainer"],
};

function enrollment(deliveryMode: string) {
  return {
    id: 9,
    status: "active",
    enrolled_at: "2026-09-01T00:00:00.000Z",
    activated_at: "2026-09-01T00:00:00.000Z",
    cohort: {
      id: 12,
      code: "K01",
      title: "K01",
      status: "active",
      delivery_mode: deliveryMode,
      start_date: "2026-09-01",
      timezone: "Asia/Ho_Chi_Minh",
      course: { id: 1, slug: "s", title: "t" },
    },
    progress: { lessons_total: 3, lessons_completed: 1, assignments_total: 0, assignments_passed: 0 },
  };
}

type Net = { readonly urls: string[]; readonly restore: () => void };

/** Mọi route trả dữ liệu rỗng hợp lệ; riêng `/v1/me` cho `me` hoặc lỗi theo `meStatus`. */
function stubNet(opts: { meStatus?: number; deliveryMode?: string } = {}): Net {
  const original = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    urls.push(`${init?.method ?? "GET"} ${url}`);
    if (url === "/v1/me") {
      if (opts.meStatus !== undefined && opts.meStatus >= 400) {
        return json({ success: false, error: { code: "X", message: "me hỏng", details: null, correlation_id: "c" } }, opts.meStatus);
      }
      return json({ success: true, data: ME });
    }
    if (url.startsWith("/v1/me/enrollments")) return json({ success: true, next_cursor: null, data: [enrollment(opts.deliveryMode ?? "live")] });
    if (url.startsWith("/v1/me/notifications")) return json({ success: true, next_cursor: null, unread_count: 0, data: [] });
    if (url === "/v1/me/zalo-link") return json({ success: true, data: null });
    return json({ success: true, next_cursor: null, data: [] });
  }) as typeof fetch;
  return { urls, restore: () => void (globalThis.fetch = original) };
}

function withRouter(pathname: string, page: ReactElement, replaced: string[] = []): ReactElement {
  const router = {
    replace: (href: string) => void replaced.push(href),
    push: () => {},
    refresh: () => {},
    back: () => {},
    forward: () => {},
    prefetch: () => {},
  } as unknown as AppRouterInstance;
  return (
    <AppRouterContext.Provider value={router}>
      <PathnameContext.Provider value={pathname}>
        <ShellRouteLayout>{page}</ShellRouteLayout>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
}

/** Topbar dính của shell; các trang có thể có `<header>` riêng trong nội dung. */
function topbar(): HTMLElement {
  const bars = document.querySelectorAll<HTMLElement>("header.sticky");
  assert.equal(bars.length, 1, "phải có đúng một topbar");
  return bars[0]!;
}

function chrome(): HTMLElement[] {
  return [
    topbar(),
    screen.getByRole("navigation", { name: "Điều hướng chính" }),
    screen.getByRole("navigation", { name: "Điều hướng chính trên desktop", hidden: true }),
  ];
}

const ROUTES: readonly { path: string; page: ReactElement; heading: string }[] = [
  { path: "/lop-cua-toi", page: <MyCohortsPage />, heading: "Lớp của tôi" },
  { path: "/thong-bao", page: <NotificationsPage />, heading: "Thông báo" },
  { path: "/ho-so", page: <ProfilePage />, heading: "Hồ sơ" },
  { path: "/giang-vien", page: <GiangVienPage />, heading: "Tổng quan" },
  { path: "/giang-vien/lop", page: <GiangVienCohortsPage />, heading: "Lớp tôi dạy" },
];

test("chuyển qua năm page thật: header và hai nav giữ nguyên node, /v1/me chỉ được gọi một lần", async () => {
  const net = stubNet();
  try {
    const first = ROUTES[0]!;
    const { rerender } = render(withRouter(first.path, first.page));
    await screen.findByRole("heading", { name: first.heading });
    const before = chrome();

    for (const route of ROUTES.slice(1)) {
      rerender(withRouter(route.path, route.page));
      await screen.findByRole("heading", { name: route.heading });
      chrome().forEach((element, index) => assert.ok(element === before[index], `${route.path}: chrome bị dựng lại`));
    }
    topbar();
    assert.equal(net.urls.filter((u) => u === "GET /v1/me").length, 1, "me phải tải một lần ở layout, không phải ở từng page");
  } finally {
    net.restore();
    cleanup();
  }
});

test("chuông giữ route Thông báo, còn Hồ sơ được đánh dấu sau khi đổi trang", async () => {
  const net = stubNet();
  try {
    const { rerender } = render(withRouter("/thong-bao", <NotificationsPage />));
    await screen.findByRole("heading", { name: "Thông báo" });
    const header = screen.getByRole("banner");
    assert.equal(within(header).getByRole("link", { name: /Thông báo/ }).getAttribute("href"), "/thong-bao");
    const sidebar = screen.getByRole("navigation", { name: "Điều hướng chính trên desktop" });
    assert.equal(within(sidebar).queryAllByRole("link", { name: /Thông báo/ }).length, 0);
    rerender(withRouter("/ho-so", <ProfilePage />));
    await screen.findByRole("heading", { name: "Hồ sơ" });
    assert.equal(within(sidebar).getByRole("link", { name: /Hồ sơ/ }).getAttribute("aria-current"), "page");
  } finally {
    net.restore();
    cleanup();
  }
});

test("nhãn 'Bài học' của lớp tự học sống qua đổi trang cùng lớp, nav không bị dựng lại", async () => {
  const net = stubNet({ deliveryMode: "self_paced" });
  try {
    const lichHoc = "/lop-cua-toi/12/lich-hoc";
    const baiTap = "/lop-cua-toi/12/bai-tap";
    const { rerender } = render(
      withRouter(lichHoc, <Suspense fallback={null}><SchedulePage params={Promise.resolve({ cohortId: "12" })} /></Suspense>),
    );
    const nav = await waitFor(() => {
      const element = screen.getByRole("navigation", { name: "Điều hướng chính" });
      assert.ok(within(element).getByRole("link", { name: "Bài học" }));
      return element;
    });
    await act(async () => {
      rerender(
        withRouter(baiTap, <Suspense fallback={null}><AssignmentsPage params={Promise.resolve({ cohortId: "12" })} /></Suspense>),
      );
    });
    // Ngay sau khi đổi trang, trước khi page mới tải xong, nhãn vẫn là "Bài học" — không chớp về "Lịch học".
    assert.ok(within(screen.getByRole("navigation", { name: "Điều hướng chính" })).getByRole("link", { name: "Bài học" }));
    await screen.findByRole("heading", { name: "Bài tập" });
    assert.ok(screen.getByRole("navigation", { name: "Điều hướng chính" }) === nav);
    assert.equal(within(nav).queryAllByRole("link", { name: "Lịch học" }).length, 0);
  } finally {
    net.restore();
    cleanup();
  }
});

test("/v1/me 401: về /dang-nhap, không dựng page nào", async () => {
  const net = stubNet({ meStatus: 401 });
  const replaced: string[] = [];
  try {
    render(withRouter("/lop-cua-toi", <MyCohortsPage />, replaced));
    await waitFor(() => assert.deepEqual(replaced, ["/dang-nhap"]));
    assert.equal(screen.queryAllByRole("heading", { name: "Lớp của tôi" }).length, 0);
    assert.equal(net.urls.filter((u) => u.startsWith("GET /v1/me/enrollments")).length, 0);
  } finally {
    net.restore();
    cleanup();
  }
});

test("/v1/me 500: page cần me hiện lỗi BÊN TRONG shell, thử lại tải lại me; page chỉ cần shell vẫn chạy", async () => {
  const net = stubNet({ meStatus: 500 });
  try {
    const { rerender } = render(withRouter("/lop-cua-toi", <MyCohortsPage />));
    await waitFor(() => assert.ok(screen.getByRole("alert")));
    assert.ok(topbar(), "topbar vẫn có khi me hỏng");
    assert.equal(screen.queryAllByRole("heading", { name: "Lớp của tôi" }).length, 0);
    const before = net.urls.filter((u) => u === "GET /v1/me").length;
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Thử lại" })));
    await waitFor(() => assert.ok(net.urls.filter((u) => u === "GET /v1/me").length > before));

    rerender(withRouter("/giang-vien/lop", <GiangVienCohortsPage />));
    await screen.findByRole("heading", { name: "Lớp tôi dạy" });
  } finally {
    net.restore();
    cleanup();
  }
});
