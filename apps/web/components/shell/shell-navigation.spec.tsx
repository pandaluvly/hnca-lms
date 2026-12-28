import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { AppShell } from "./AppShell.js";

const router = {
  replace: () => {},
  push: () => {},
  refresh: () => {},
  back: () => {},
  forward: () => {},
  prefetch: () => {},
} as unknown as AppRouterInstance;

function renderShell(
  roles: readonly string[],
  cohortDeliveryMode: string | null = null,
  pathname = "/lop-cua-toi/12/lich-hoc",
  soLopHocVien = 0,
) {
  return render(
    <AppRouterContext.Provider value={router}>
      <PathnameContext.Provider value={pathname}>
        <AppShell hoTen="Panda" roles={roles} cohortDeliveryMode={cohortDeliveryMode} soLopHocVien={soLopHocVien}>
          {null}
        </AppShell>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
  );
}

function stubUnreadCount(onRequest?: () => void) {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => {
    onRequest?.();
    return new Response(JSON.stringify({ success: true, next_cursor: null, unread_count: 0, data: [] }), {
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

/** Nhãn các mục của một thanh điều hướng; mục `data-chi-tu-md` (chỉ hiện từ 768) không tính vào thanh dưới 390. */
function labels(navName: string) {
  return within(screen.getByRole("navigation", { name: navName }))
    .getAllByRole("link")
    .filter((link) => !link.hasAttribute("data-chi-tu-md"))
    .map((link) => link.textContent ?? "");
}

function hrefs(nav: HTMLElement): string[] {
  return within(nav)
    .getAllByRole("link")
    .map((link) => link.getAttribute("href"))
    .filter((href): href is string => href !== null);
}

type NavigationDestination = {
  name: string;
  roles: readonly string[];
  pathname: string;
  cohortDeliveryMode?: string | null;
  soLopHocVien?: number;
  expected: readonly string[];
};

const NAV_DESTINATIONS: readonly NavigationDestination[] = [
  {
    name: "học viên một lớp",
    roles: ["student"],
    pathname: "/lop-cua-toi/12",
    soLopHocVien: 1,
    expected: ["/lop-cua-toi/12", "/lop-cua-toi/12/lich-hoc", "/lop-cua-toi/12/bai-tap", "/khoa-hoc", "/ho-so", "/thong-bao"],
  },
  {
    name: "học viên từ hai lớp",
    roles: ["student"],
    pathname: "/lop-cua-toi/12",
    soLopHocVien: 2,
    expected: ["/lop-cua-toi/12", "/lop-cua-toi/12/lich-hoc", "/lop-cua-toi/12/bai-tap", "/khoa-hoc", "/lop-cua-toi", "/ho-so", "/thong-bao"],
  },
  {
    name: "học viên lớp tự học",
    roles: ["student"],
    pathname: "/lop-cua-toi/12",
    cohortDeliveryMode: "self_paced",
    soLopHocVien: 1,
    expected: ["/lop-cua-toi/12", "/lop-cua-toi/12/lich-hoc", "/lop-cua-toi/12/bai-tap", "/khoa-hoc", "/ho-so", "/thong-bao"],
  },
  {
    name: "staff ngoài khu giảng viên",
    roles: ["academic_admin"],
    pathname: "/quan-tri",
    expected: ["/quan-tri", "/quan-tri/lop", "/quan-tri/hoc-vien", "/quan-tri/he-thong", "/ho-so", "/thong-bao"],
  },
  {
    name: "trainer trong khu giảng viên",
    roles: ["trainer"],
    pathname: "/giang-vien",
    expected: ["/giang-vien", "/giang-vien/bai-can-cham", "/giang-vien/lop", "/giang-vien/hoc-vien", "/ho-so", "/thong-bao"],
  },
  {
    name: "mentor trong khu giảng viên",
    roles: ["mentor"],
    pathname: "/giang-vien",
    expected: ["/giang-vien", "/giang-vien/bai-can-cham", "/giang-vien/lop", "/giang-vien/hoc-vien", "/ho-so", "/thong-bao"],
  },
  {
    name: "mentor ngoài khu giảng viên",
    roles: ["mentor"],
    pathname: "/ho-so",
    expected: ["/giang-vien", "/giang-vien/bai-can-cham", "/giang-vien/lop", "/giang-vien/hoc-vien", "/ho-so", "/thong-bao"],
  },
  {
    name: "admin",
    roles: ["super_admin"],
    pathname: "/quan-tri",
    expected: ["/quan-tri", "/quan-tri/lop", "/quan-tri/hoc-vien", "/quan-tri/he-thong", "/ho-so", "/thong-bao"],
  },
];

for (const navigation of NAV_DESTINATIONS) {
  test(`mọi đích cũ vẫn tới được: ${navigation.name}`, () => {
    const restore = stubUnreadCount();
    try {
      renderShell(
        navigation.roles,
        navigation.cohortDeliveryMode ?? null,
        navigation.pathname,
        navigation.soLopHocVien ?? 0,
      );
      const bottomNav = screen.getByRole("navigation", { name: "Điều hướng chính" });
      fireEvent.click(screen.getByRole("button", { name: "Tài khoản — Panda" }));
      const menuNav = screen.queryByRole("navigation", { name: "Điều hướng thêm" });
      const bell = within(screen.getByRole("banner")).getByRole("link", { name: /^Thông báo/ });
      const observed = [
        ...new Set([...hrefs(bottomNav), ...(menuNav === null ? [] : hrefs(menuNav)), bell.getAttribute("href")]),
      ].sort();
      assert.deepEqual(observed, [...navigation.expected].sort());
    } finally {
      restore();
      cleanup();
    }
  });
}

test("mobile tabs và ☰ chia từ cùng danh sách sidebar, không có Thông báo", () => {
  const restore = stubUnreadCount();
  try {
    for (const roles of [["student"], ["academic_admin"], ["student", "trainer"]]) {
      renderShell(roles, "self_paced");
      const bottom = labels("Điều hướng chính");
      const sidebar = labels("Điều hướng chính trên desktop");
      fireEvent.click(screen.getByRole("button", { name: "Tài khoản — Panda" }));
      const extra = screen.queryByRole("navigation", { name: "Điều hướng thêm" });
      const mobileRoutes = [...bottom, ...(extra === null ? [] : within(extra).getAllByRole("link").map((link) => link.textContent ?? ""))];
      assert.deepEqual(mobileRoutes, sidebar, roles.join(","));
      assert.equal(sidebar.includes("Thông báo"), false, roles.join(","));
      cleanup();
    }
  } finally {
    restore();
  }
});

test("trainer nav: bottom tabs plus the ☰ menu reach every sidebar item", () => {
  const restore = stubUnreadCount();
  try {
    renderShell(["trainer"], "self_paced");
    fireEvent.click(screen.getByRole("button", { name: "Tài khoản — Panda" }));
    assert.deepEqual(
      [...labels("Điều hướng chính"), ...labels("Điều hướng thêm")],
      labels("Điều hướng chính trên desktop"),
    );
  } finally {
    restore();
    cleanup();
  }
});

test("nav hidden at the inactive breakpoint is absent from the rendered layout", () => {
  const restore = stubUnreadCount();
  try {
    renderShell(["student"]);
    const mobile = screen.getByRole("navigation", { name: "Điều hướng chính" });
    const sidebar = screen.getByRole("navigation", { name: "Điều hướng chính trên desktop" });
    assert.match(mobile.className, /\blg:hidden\b/);
    assert.match(mobile.className, /min-h-\[calc\(var\(--bottom-nav-height\)\+env\(safe-area-inset-bottom\)\)\]/);
    assert.match(sidebar.className, /\bhidden\b/);
  } finally {
    restore();
    cleanup();
  }
});

test("splitting shell leaves unread notification fetch owned by AppShell and called once", async () => {
  let requests = 0;
  const restore = stubUnreadCount(() => {
    requests += 1;
  });
  try {
    renderShell(["student"]);
    await waitFor(() => assert.equal(requests, 1));
  } finally {
    restore();
    cleanup();
  }
});
