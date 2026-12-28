/**
 * `AppShell` (D9) — khung dùng chung, thay `AppHeader` cũ ở toàn bộ 7 chỗ gọi.
 *
 * Acceptance T1 "Menu đúng theo vai, gồm người hai vai": bảng tổ hợp vai dưới
 * đây soi ĐÚNG counterexample nêu trong plan — cài đặt đọc `roles[0]` sẽ cho
 * hai thứ tự mảng khác nhau HAI kết quả, trong khi kiểm tập hợp thì không.
 *
 * Chuông thông báo nằm ở topbar; mọi truy vấn `role="link"` ở đây đều SCOPE theo container
 * (`within(nav)` / `within(header)`), không gọi `getByRole` trần trên toàn
 * `document`.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { useState, type ReactElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  AppRouterContext,
  type AppRouterInstance,
} from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { deferredFetch, renderWithRouter, type RouterCalls } from "../../test/kit.js";
import { AppShell } from "./AppShell.js";
import { notifyNotificationsMaybeChanged } from "@/lib/notification-bus";

/**
 * `AppShell` tự suy `cohortId`/mục đang đứng từ `usePathname()` (D9, không
 * nhận qua prop — xem `lib/nav.ts`), nên test cần khớp route thật đi qua
 * `PathnameContext` THẬT của Next, cùng triết lý `renderWithRouter` ở
 * `test/kit.tsx` ("không mock cả module, chỉ thay context nó đọc").
 *
 * KHÔNG sửa `test/kit.tsx` để thêm việc này — file đó nằm ngoài Allowed scope
 * của dispatch T1 (`apps/web/test/**` không có trong danh sách). Gói riêng ở
 * đây, cục bộ cho spec này.
 */
function renderShell(ui: ReactElement, pathname = "/"): RouterCalls {
  return renderWithRouter(<PathnameContext.Provider value={pathname}>{ui}</PathnameContext.Provider>);
}

/** Trả `unread_count` cho `/v1/me/notifications`; mọi URL khác → danh sách rỗng vô hại. */
function stubNotifications(unreadCount: number) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (url.startsWith("/v1/me/notifications")) {
      return json({ success: true, next_cursor: null, unread_count: unreadCount, data: [] });
    }
    return json({ success: true, next_cursor: null, data: [] });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

/** Mạng hỏng — chuông phải im lặng chịu, không được làm vỡ cả trang (D9). */
function stubNotificationsBroken() {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new TypeError("mạng hỏng");
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

/** Các tab hiện ở thanh dưới 390: bỏ mục `data-chi-tu-md` (chỉ hiện từ 768). */
function navLinkNames(): string[] {
  const nav = screen.getByRole("navigation", { name: "Điều hướng chính" });
  return within(nav)
    .queryAllByRole("link")
    .filter((l) => !l.hasAttribute("data-chi-tu-md"))
    .map((l) => l.textContent ?? "");
}

/** Mọi tab trong thanh dưới, kể cả mục chỉ hiện từ 768. */
function navLinkNamesTuMd(): string[] {
  const nav = screen.getByRole("navigation", { name: "Điều hướng chính" });
  return within(nav)
    .queryAllByRole("link")
    .map((l) => l.textContent ?? "");
}

// ── Menu đúng theo vai (T1) ──────────────────────────────────────────────

test("student → tab dưới đúng ba mục: Tổng quan · Lịch học · Bài tập", async () => {
  const restore = stubNotifications(0);
  try {
    renderShell(
      <AppShell hoTen="Panda" roles={["student"]}>
        {null}
      </AppShell>,
      "/lop-cua-toi/12",
    );
    assert.deepEqual(navLinkNames(), ["Tổng quan", "Lịch học", "Bài tập"]);
  } finally {
    restore();
  }
});

test("768: học viên có đủ sáu tab dưới (ba tab 390 + Khoá học · Tài liệu · Hồ sơ chỉ từ 768), tên + Đăng xuất hiện từ 768, ☰ ẩn từ 768 (khung 531:8056)", async () => {
  const restore = stubNotifications(0);
  try {
    renderShell(
      <AppShell hoTen="Panda" roles={["student"]} coQuyenThuVien>
        {null}
      </AppShell>,
      "/tai-lieu",
    );
    assert.deepEqual(navLinkNamesTuMd(), ["Tổng quan", "Lịch học", "Bài tập", "Khoá học", "Tài liệu", "Hồ sơ"]);
    assert.deepEqual(navLinkNames(), ["Tổng quan", "Lịch học", "Bài tập"]);
    const nav = screen.getByRole("navigation", { name: "Điều hướng chính" });
    for (const ten of ["Khoá học", "Tài liệu", "Hồ sơ"]) {
      const link = within(nav).getByRole("link", { name: ten });
      assert.ok(link.hasAttribute("data-chi-tu-md"), `${ten}: đánh dấu chỉ từ 768`);
      assert.match(link.className, /\bmax-md:hidden\b/, `${ten}: ẩn dưới 768`);
    }
    assert.equal(within(nav).getByRole("link", { name: "Tài liệu" }).getAttribute("aria-current"), "page");
    const header = screen.getByRole("banner");
    const menu = within(header).getByRole("button", { name: "Tài khoản — Panda" });
    assert.match(menu.closest("div")!.className, /\bmd:hidden\b/, "☰ ẩn từ 768 vì thanh dưới đã đủ mục");
    assert.match(within(header).getByRole("button", { name: "Đăng xuất" }).closest("div.hidden")!.className, /\bmd:flex\b/, "tên + Đăng xuất hiện từ 768");
  } finally {
    restore();
  }
});

test("390: menu ☰ có \"Bài của tôi\" (icon bút) ngay dưới \"Tài liệu\" khi có quyền thư viện; không có quyền thì ẩn; chỉ ở menu, không ở thanh dưới hay sidebar; ở /tai-lieu/cua-toi chỉ mục này sáng", async () => {
  const restore = stubNotifications(0);
  try {
    renderShell(
      <AppShell hoTen="Panda" roles={["student"]} coQuyenThuVien>
        {null}
      </AppShell>,
      "/tai-lieu/cua-toi",
    );
    fireEvent.click(screen.getByRole("button", { name: "Tài khoản — Panda" }));
    const menu = within(await waitFor(() => screen.getByRole("navigation", { name: "Điều hướng thêm" })));
    assert.deepEqual(menu.getAllByRole("link").map((l) => l.textContent), ["Khoá học", "Tài liệu", "Bài của tôi", "Hồ sơ"]);
    const muc = menu.getByRole("link", { name: "Bài của tôi" });
    assert.equal(muc.getAttribute("href"), "/tai-lieu/cua-toi");
    assert.ok(muc.querySelector("svg.lucide-pen-line"), "icon bút");
    assert.deepEqual(menu.getAllByRole("link").filter((l) => l.getAttribute("aria-current") === "page").map((l) => l.textContent), ["Bài của tôi"]);
    assert.equal(screen.getAllByRole("link", { name: "Bài của tôi" }).length, 1, "không có ở thanh dưới hay sidebar");
    cleanup();
    renderShell(
      <AppShell hoTen="Panda" roles={["student"]}>
        {null}
      </AppShell>,
      "/lop-cua-toi/12",
    );
    fireEvent.click(screen.getByRole("button", { name: "Tài khoản — Panda" }));
    const khongQuyen = within(await waitFor(() => screen.getByRole("navigation", { name: "Điều hướng thêm" })));
    assert.ok(khongQuyen.queryByRole("link", { name: "Bài của tôi" }) === null, "không có quyền thư viện ⇒ không có mục");
    assert.ok(khongQuyen.queryByRole("link", { name: "Tài liệu" }) === null);
  } finally {
    restore();
  }
});

test("768: học viên nhiều lớp đang trong một lớp ⇒ thanh dưới vẫn sáu mục không có 'Lớp của tôi', ☰ còn tới 1024 và chứa 'Lớp của tôi' (sidebar chỉ từ 1024)", async () => {
  const restore = stubNotifications(0);
  try {
    renderShell(
      <AppShell hoTen="Panda" roles={["student"]} soLopHocVien={2} coQuyenThuVien>
        {null}
      </AppShell>,
      "/lop-cua-toi/12/lich-hoc",
    );
    assert.deepEqual(navLinkNamesTuMd(), ["Tổng quan", "Lịch học", "Bài tập", "Khoá học", "Tài liệu", "Hồ sơ"], "thanh dưới 768 đúng sáu mục");
    const header = screen.getByRole("banner");
    const menu = within(header).getByRole("button", { name: "Tài khoản — Panda" });
    assert.doesNotMatch(menu.closest("div")!.className, /\bmd:hidden\b/, "☰ còn ở 768 vì 'Lớp của tôi' không có trên thanh dưới");
    assert.match(menu.closest("div")!.className, /\blg:hidden\b/, "☰ ẩn từ 1024 khi sidebar hiện");
    fireEvent.click(menu);
    const dieuHuong = within(await waitFor(() => screen.getByRole("navigation", { name: "Điều hướng thêm" })));
    assert.equal(dieuHuong.getByRole("link", { name: "Lớp của tôi" }).getAttribute("href"), "/lop-cua-toi");
  } finally {
    restore();
  }
});

test("768: giảng viên và quản trị chưa có khung 768 ⇒ giữ ba tab + ☰ tới 1024, không mục nào chỉ-từ-768", async () => {
  const restore = stubNotifications(0);
  try {
    renderShell(
      <AppShell hoTen="Panda" roles={["trainer"]} coQuyenThuVien>
        {null}
      </AppShell>,
      "/giang-vien",
    );
    const nav = screen.getByRole("navigation", { name: "Điều hướng chính" });
    assert.equal(within(nav).queryAllByRole("link").filter((l) => l.hasAttribute("data-chi-tu-md")).length, 0);
    assert.deepEqual(navLinkNamesTuMd(), ["Tổng quan", "Bài cần chấm", "Lớp dạy"]);
    const header = screen.getByRole("banner");
    const menu = within(header).getByRole("button", { name: "Tài khoản — Panda" });
    assert.doesNotMatch(menu.closest("div")!.className, /\bmd:hidden\b/, "☰ còn ở 768");
  } finally {
    restore();
  }
});

test("trainer (không student) ở trang dùng chung → nav giảng viên: ba tab mobile Tổng quan · Bài cần chấm · Lớp dạy", async () => {
  const restore = stubNotifications(0);
  try {
    renderShell(
      <AppShell hoTen="Panda" roles={["trainer"]}>
        {null}
      </AppShell>,
    );
    assert.deepEqual(navLinkNames(), ["Tổng quan", "Bài cần chấm", "Lớp dạy"]);
  } finally {
    restore();
  }
});

test("academic_admin (không student) ở khu quản trị → tab dưới đúng 4 mục: Tổng quan · Lớp · Học viên · Hệ thống; Hồ sơ vào ☰", async () => {
  const restore = stubNotifications(0);
  try {
    renderShell(
      <AppShell hoTen="Panda" roles={["academic_admin"]}>
        {null}
      </AppShell>,
      "/quan-tri",
    );
    assert.deepEqual(navLinkNames(), ["Tổng quan", "Lớp", "Học viên", "Hệ thống"]);
    assert.ok(within(screen.getByRole("navigation", { name: "Điều hướng chính" })).queryByRole("link", { name: "Hồ sơ" }) === null, "Hồ sơ không ở tab dưới");
    fireEvent.click(screen.getByRole("button", { name: "Tài khoản — Panda" }));
    assert.deepEqual(
      within(screen.getByRole("navigation", { name: "Điều hướng thêm" })).getAllByRole("link").map((link) => link.textContent),
      ["Hồ sơ"],
    );
  } finally {
    restore();
  }
});

test("khu quản trị: đúng một mục tab dưới sáng (aria-current) cho từng đường dẫn, kể cả trang lớp và trang con", async () => {
  const restore = stubNotifications(0);
  try {
    for (const [pathname, sang] of [
      ["/quan-tri", "Tổng quan"],
      ["/quan-tri/lop", "Lớp"],
      ["/quan-tri/12", "Lớp"],
      ["/quan-tri/hoc-vien", "Học viên"],
      ["/quan-tri/don-website", "Học viên"],
      ["/quan-tri/zalo", "Học viên"],
      ["/quan-tri/he-thong", "Hệ thống"],
      ["/quan-tri/nhom-zalo", "Hệ thống"],
      ["/quan-tri/usage-agy", "Hệ thống"],
    ] as const) {
      renderShell(<AppShell hoTen="Panda" roles={["academic_admin"]}>{null}</AppShell>, pathname);
      const nav = screen.getByRole("navigation", { name: "Điều hướng chính" });
      const dangSang = within(nav).getAllByRole("link").filter((link) => link.getAttribute("aria-current") === "page").map((link) => link.textContent);
      assert.deepEqual(dangSang, [sang], pathname);
      cleanup();
    }
  } finally {
    restore();
    cleanup();
  }
});

test("trang dùng chung /ho-so của quản trị không vai học viên: vẫn nav quản trị, không mục nào sáng", async () => {
  const restore = stubNotifications(0);
  try {
    renderShell(<AppShell hoTen="Panda" roles={["super_admin"]}>{null}</AppShell>, "/ho-so");
    assert.deepEqual(navLinkNames(), ["Tổng quan", "Lớp", "Học viên", "Hệ thống"]);
    const nav = screen.getByRole("navigation", { name: "Điều hướng chính" });
    assert.deepEqual(within(nav).getAllByRole("link").filter((link) => link.getAttribute("aria-current") === "page"), []);
  } finally {
    restore();
    cleanup();
  }
});

test("quản trị kiêm học viên: ở khu học viên giữ nav gộp (ba tab học viên), chỉ khu quản trị đổi", async () => {
  const restore = stubNotifications(0);
  try {
    renderShell(<AppShell hoTen="Panda" roles={["student", "academic_admin"]}>{null}</AppShell>, "/lop-cua-toi/12");
    assert.deepEqual(navLinkNames(), ["Tổng quan", "Lịch học", "Bài tập"]);
    cleanup();
    renderShell(<AppShell hoTen="Panda" roles={["student", "academic_admin"]}>{null}</AppShell>, "/quan-tri/12");
    assert.deepEqual(navLinkNames(), ["Tổng quan", "Lớp", "Học viên", "Hệ thống"]);
  } finally {
    restore();
    cleanup();
  }
});

test("mục Lớp (staff) vẽ icon BookOpen, aria-hidden", async () => {
  // Counterexample: ICON["book-open"] trỏ icon khác (vd House) → không có `lucide-book-open`.
  for (const [role, ten] of [["trainer", "Lớp dạy"], ["academic_admin", "Lớp"]] as const) {
    const restore = stubNotifications(0);
    try {
      renderShell(
        <AppShell hoTen="Panda" roles={[role]}>
          {null}
        </AppShell>,
      );
      const nav = screen.getByRole("navigation", { name: "Điều hướng chính" });
      const svg = within(nav).getByRole("link", { name: ten }).querySelector("svg");
      assert.ok(svg, role);
      assert.equal(svg.classList.contains("lucide-book-open"), true, role);
      assert.equal(svg.getAttribute("aria-hidden"), "true", role);
    } finally {
      restore();
      cleanup();
    }
  }
});

test("mục Hồ sơ vẽ icon User, aria-hidden cho staff", async () => {
  const restore = stubNotifications(0);
  try {
    renderShell(
      <AppShell hoTen="Panda" roles={["academic_admin"]}>
        {null}
      </AppShell>,
    );
    // Hồ sơ của quản trị không ở tab dưới (vào ☰) nên đọc ở sidebar desktop.
    const nav = screen.getByRole("navigation", { name: "Điều hướng chính trên desktop" });
    const svg = within(nav).getByRole("link", { name: "Hồ sơ" }).querySelector("svg");
    assert.ok(svg);
    assert.equal(svg.classList.contains("lucide-user"), true);
    assert.equal(svg.getAttribute("aria-hidden"), "true");
  } finally {
    restore();
    cleanup();
  }
});

test("admin + student → CẢ HAI nhóm cộng lại (D9 'thêm, không thay thế'), 6 mục", async () => {
  const restore = stubNotifications(0);
  try {
    renderShell(
      <AppShell hoTen="Panda" roles={["student", "academic_admin"]}>
        {null}
      </AppShell>,
      "/lop-cua-toi/12",
    );
    assert.deepEqual(navLinkNames(), ["Tổng quan", "Lịch học", "Bài tập"]);
  } finally {
    restore();
  }
});

test("thứ tự phần tử trong `roles` KHÔNG đổi menu — counterexample T1: đọc roles[0] sẽ sai một trong hai", async () => {
  const restoreA = stubNotifications(0);
  renderShell(
    <AppShell hoTen="Panda" roles={["trainer", "student"]}>
      {null}
    </AppShell>,
    "/lop-cua-toi/12",
  );
  const xuoi = navLinkNames();
  restoreA();
  cleanup();

  const restoreB = stubNotifications(0);
  renderShell(
    <AppShell hoTen="Panda" roles={["student", "trainer"]}>
      {null}
    </AppShell>,
    "/lop-cua-toi/12",
  );
  const nguoc = navLinkNames();
  restoreB();

  assert.deepEqual(xuoi, nguoc);
});

test("không truyền `roles` → mặc định [] không vỡ trang", async () => {
  const restore = stubNotifications(0);
  try {
    renderShell(<AppShell hoTen={null}>{null}</AppShell>);
    assert.deepEqual(navLinkNames(), []);
    // Header cũ vẫn còn nguyên — prop mới không được làm hỏng nút Đăng xuất.
    assert.ok(screen.getByRole("button", { name: "Đăng xuất" }));
  } finally {
    restore();
  }
});

// ── Liên kết staff ở topbar — hành vi cũ của AppHeader, PHẢI còn nguyên ───

test("Quản trị chỉ còn trong nav: academic_admin/super_admin (kèm hoặc không kèm student) → topbar KHÔNG có link 'Quản trị', nav có 'Lớp' → /quan-tri/lop ở khu quản trị, 'Quản trị' → /quan-tri ở nav gộp", async () => {
  const restore = stubNotifications(0);
  try {
    for (const roles of [["academic_admin"], ["super_admin"], ["student", "academic_admin"]]) {
      for (const pathname of ["/quan-tri", "/lop-cua-toi", "/thong-bao"]) {
        renderShell(<AppShell hoTen="Panda" roles={roles}>{null}</AppShell>, pathname);
        const header = screen.getByRole("banner");
        assert.equal(within(header).queryAllByRole("link", { name: "Quản trị" }).length, 0, `${roles.join(",")} ${pathname}`);
        const sidebar = screen.getByRole("navigation", { name: "Điều hướng chính trên desktop" });
        // Nav quản trị (không vai học viên, hoặc đang ở /quan-tri) trỏ "Lớp" tới danh sách lớp; nav gộp có lối vào khu "Quản trị".
        const navQuanTri = !roles.includes("student") || pathname === "/quan-tri";
        if (navQuanTri) assert.equal(within(sidebar).getByRole("link", { name: "Lớp" }).getAttribute("href"), "/quan-tri/lop", `${roles.join(",")} ${pathname}`);
        else assert.equal(within(sidebar).getByRole("link", { name: "Quản trị" }).getAttribute("href"), "/quan-tri", `lối vào khu quản trị mang tên khu, không gọi là "Lớp": ${roles.join(",")} ${pathname}`);
        cleanup();
      }
    }
  } finally {
    restore();
    cleanup();
  }
});

/**
 * Phần tử có hiện ở bề rộng `width` không, suy từ class Tailwind của nó và mọi tổ tiên (`hidden`,
 * `md:*`, `lg:*`) cùng thuộc tính `hidden`. jsdom không tính CSS nên phải đọc class.
 */
function hienO(el: Element, width: number): boolean {
  for (let n: Element | null = el; n !== null; n = n.parentElement) {
    const cls = (n.getAttribute("class") ?? "").split(/\s+/);
    let an = cls.includes("hidden");
    for (const [bp, min] of [["md", 768], ["lg", 1024]] as const) {
      if (width < min) continue;
      for (const c of cls) {
        if (!c.startsWith(`${bp}:`)) continue;
        const v = c.slice(bp.length + 1);
        if (v === "hidden") an = true;
        else if (["flex", "inline-flex", "block", "inline-block", "grid"].includes(v)) an = false;
      }
    }
    if (an || n.hasAttribute("hidden")) return false;
  }
  return true;
}

const VAI_QUAN_TRI = new Set(["academic_admin", "super_admin"]);

test("lối tới /quan-tri: mọi tổ hợp vai × khu × 390/768/1280 có ĐÚNG MỘT lối nếu có vai quản trị, KHÔNG có nếu không", async () => {
  const restore = stubNotifications(0);
  try {
    const toHopVai = [
      [], ["student"], ["trainer"], ["mentor"], ["trainer", "student"],
      ["academic_admin"], ["super_admin"], ["student", "academic_admin"],
      ["trainer", "academic_admin"], ["mentor", "super_admin"], ["trainer", "student", "academic_admin"],
    ];
    const duongDan = ["/quan-tri", "/quan-tri/12", "/giang-vien", "/giang-vien/12", "/lop-cua-toi", "/lop-cua-toi/12", "/thong-bao", "/ho-so"];
    for (const roles of toHopVai) {
      const kyVong = roles.some((r) => VAI_QUAN_TRI.has(r)) ? 1 : 0;
      for (const pathname of duongDan) {
        renderShell(<AppShell hoTen="Panda" roles={roles}>{null}</AppShell>, pathname);
        // Mở ☰ để đếm cả mục trong menu; ở 1280 cả nút lẫn panel nằm trong khung `lg:hidden`.
        fireEvent.click(within(screen.getByRole("banner")).getByRole("button", { name: "Tài khoản — Panda" }));
        for (const width of [390, 768, 1280]) {
          const loi = [...document.querySelectorAll('a[href="/quan-tri"]')].filter((a) => hienO(a, width));
          assert.equal(loi.length, kyVong, `${roles.join("+") || "không vai"} ${pathname} @${width}: ${loi.map((a) => a.textContent).join(", ")}`);
          assert.equal(
            loi.filter((a) => screen.getByRole("banner").contains(a) && a.closest("nav") === null).length,
            0,
            `${roles.join("+")} ${pathname} @${width}: topbar không mang link /quan-tri`,
          );
        }
        cleanup();
      }
    }
  } finally {
    restore();
    cleanup();
  }
});

test("quản trị kiêm giảng viên ở khu giảng viên: 'Quản trị' ở sidebar và ☰, thanh tab dưới vẫn đúng ba tab; giảng viên thuần không có", async () => {
  const restore = stubNotifications(0);
  try {
    for (const roles of [["trainer", "academic_admin"], ["mentor", "super_admin"]]) {
      renderShell(<AppShell hoTen="Panda" roles={roles}>{null}</AppShell>, "/giang-vien/12");
      const sidebar = screen.getByRole("navigation", { name: "Điều hướng chính trên desktop" });
      assert.equal(within(sidebar).getByRole("link", { name: "Quản trị" }).getAttribute("href"), "/quan-tri", roles.join("+"));
      const bottom = screen.getByRole("navigation", { name: "Điều hướng chính" });
      assert.deepEqual(within(bottom).getAllByRole("link").map((l) => l.textContent), ["Tổng quan", "Bài cần chấm", "Lớp dạy"]);
      fireEvent.click(within(screen.getByRole("banner")).getByRole("button", { name: "Tài khoản — Panda" }));
      const menu = screen.getByRole("navigation", { name: "Điều hướng thêm" });
      assert.equal(within(menu).getByRole("link", { name: "Quản trị" }).getAttribute("href"), "/quan-tri", roles.join("+"));
      assert.equal(within(screen.getByRole("banner")).queryAllByRole("link", { name: "Quản trị" }).filter((l) => l.closest("nav") === null).length, 0);
      cleanup();
    }

    renderShell(<AppShell hoTen="Panda" roles={["trainer"]}>{null}</AppShell>, "/giang-vien/12");
    fireEvent.click(within(screen.getByRole("banner")).getByRole("button", { name: "Tài khoản — Panda" }));
    assert.equal(screen.queryAllByRole("link", { name: "Quản trị" }).length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("S-16 (di trú): chỉ vai student → topbar KHÔNG có liên kết staff nào", async () => {
  const restore = stubNotifications(0);
  try {
    renderShell(
      <AppShell hoTen="Panda" roles={["student"]}>
        {null}
      </AppShell>,
    );
    const header = screen.getByRole("banner");
    assert.equal(within(header).queryAllByRole("link", { name: "Quản trị" }).length, 0);
    assert.equal(within(header).queryAllByRole("link", { name: "Lớp tôi dạy" }).length, 0);
  } finally {
    restore();
  }
});

test("C8: trainer + student ở /giang-vien thấy Khu học viên, desktop bốn mục và mobile ba tab", async () => {
  const restore = stubNotifications(0);
  try {
    renderShell(
      <AppShell hoTen="Panda" roles={["trainer", "student"]}>{null}</AppShell>,
      "/giang-vien",
    );
    const header = screen.getByRole("banner");
    assert.equal(within(header).getByRole("link", { name: "Khu học viên" }).getAttribute("href"), "/lop-cua-toi");
    assert.equal(within(header).queryAllByRole("link", { name: "Lớp tôi dạy" }).length, 0);
    const nav = screen.getByRole("navigation", { name: "Điều hướng chính" });
    assert.deepEqual(
      within(nav).getAllByRole("link").map((link) => link.textContent),
      ["Tổng quan", "Bài cần chấm", "Lớp dạy"],
    );
    assert.equal(within(nav).queryAllByRole("link", { name: "Lịch học" }).length, 0);
    assert.equal(within(nav).queryAllByRole("link", { name: "Bài tập" }).length, 0);
    const desktopNav = screen.getByRole("navigation", { name: "Điều hướng chính trên desktop" });
    assert.deepEqual(
      within(desktopNav).getAllByRole("link").map((link) => link.textContent),
      ["Tổng quan", "Bài cần chấm", "Lớp dạy", "Học viên", "Hồ sơ"],
    );
  } finally {
    restore();
  }
});

test("B-polish: topbar chỉ ẩn liên kết staff trong khu giảng viên", async () => {
  const restore = stubNotifications(0);
  try {
    renderShell(<AppShell hoTen="Panda" roles={["trainer", "student"]}>{null}</AppShell>, "/lop-cua-toi/12");
    let header = screen.getByRole("banner");
    assert.equal(within(header).getByRole("link", { name: "Lớp tôi dạy" }).getAttribute("href"), "/giang-vien");
    assert.equal(within(header).queryAllByRole("link", { name: "Khu học viên" }).length, 0);
    cleanup();

    renderShell(<AppShell hoTen="Panda" roles={["academic_admin"]}>{null}</AppShell>, "/quan-tri");
    header = screen.getByRole("banner");
    assert.equal(within(header).queryAllByRole("link", { name: "Quản trị" }).length, 0);
    assert.equal(within(header).queryAllByRole("link", { name: "Khu học viên" }).length, 0);
  } finally {
    restore();
    cleanup();
  }
});

test("B5: AppShell đánh dấu đúng một tab cho Home và chi tiết lớp giảng viên", async () => {
  const restore = stubNotifications(0);
  try {
    for (const [pathname, expected] of [["/giang-vien", "Tổng quan"], ["/giang-vien/123", "Lớp dạy"]] as const) {
      renderShell(<AppShell hoTen="Panda" roles={["trainer"]}>{null}</AppShell>, pathname);
      const nav = screen.getByRole("navigation", { name: "Điều hướng chính" });
      assert.deepEqual(
        within(nav).getAllByRole("link").filter((link) => link.getAttribute("aria-current") === "page").map((link) => link.textContent),
        [expected],
      );
      cleanup();
    }
  } finally {
    restore();
  }
});

// ── aria-current="page" — đúng route (T1) ─────────────────────────────────

test("aria-current: /lop-cua-toi/12 → đúng Tổng quan có aria-current='page'", async () => {
  const restore = stubNotifications(0);
  try {
    renderShell(
      <AppShell hoTen="Panda" roles={["student"]}>
        {null}
      </AppShell>,
      "/lop-cua-toi/12",
    );
    const nav = screen.getByRole("navigation", { name: "Điều hướng chính" });
    const current = within(nav)
      .getAllByRole("link")
      .filter((l) => l.getAttribute("aria-current") === "page")
      .map((l) => l.textContent);
    assert.deepEqual(current, ["Tổng quan"]);
  } finally {
    restore();
  }
});

test("aria-current: /lop-cua-toi/12/lich-hoc → đúng Lịch học", async () => {
  const restore = stubNotifications(0);
  try {
    renderShell(
      <AppShell hoTen="Panda" roles={["student"]}>
        {null}
      </AppShell>,
      "/lop-cua-toi/12/lich-hoc",
    );
    const nav = screen.getByRole("navigation", { name: "Điều hướng chính" });
    const current = within(nav)
      .getAllByRole("link")
      .filter((l) => l.getAttribute("aria-current") === "page")
      .map((l) => l.textContent);
    assert.deepEqual(current, ["Lịch học"]);
  } finally {
    restore();
  }
});

test("aria-current: chưa chọn lớp (/lop-cua-toi) → đúng Tổng quan là 'current' ở cả sidebar lẫn tab dưới", async () => {
  const restore = stubNotifications(0);
  try {
    renderShell(
      <AppShell hoTen="Panda" roles={["student"]}>
        {null}
      </AppShell>,
      "/lop-cua-toi",
    );
    for (const name of ["Điều hướng chính trên desktop", "Điều hướng chính"]) {
      const nav = screen.getByRole("navigation", { name });
      const current = within(nav)
        .getAllByRole("link")
        .filter((l) => l.getAttribute("aria-current") === "page")
        .map((l) => [l.textContent, l.getAttribute("href")]);
      assert.deepEqual(current, [["Tổng quan", "/lop-cua-toi"]], name);
    }
  } finally {
    restore();
  }
});

// ── Chuông — số chưa đọc ĐỌC ĐƯỢC BẰNG CHỮ (BB-2, D9) ─────────────────────

test("chuông: unread_count=5 → hiện CHỮ '5' đọc được, không chỉ chấm màu", async () => {
  const restore = stubNotifications(5);
  try {
    renderShell(
      <AppShell hoTen="Panda" roles={["student"]}>
        {null}
      </AppShell>,
    );
    const header = screen.getByRole("banner");
    await waitFor(() => {
      const bell = within(header).getByRole("link", { name: "Thông báo — 5 chưa đọc" });
      assert.equal(bell.textContent?.trim(), "5");
    });
  } finally {
    restore();
  }
});

test("chuông: unread_count=0 → nhãn 'Thông báo' trơn, không vỡ trang", async () => {
  // Biên "0 → ẩn badge, không hiện '0' thừa" đã khoá ĐỒNG BỘ ở
  // `lib/nav.spec.ts` (`bellBadgeText`) — ở đây chỉ cần chắc dây nối
  // fetch→state→render không vỡ khi server trả 0.
  const restore = stubNotifications(0);
  try {
    renderShell(
      <AppShell hoTen="Panda" roles={["student"]}>
        {null}
      </AppShell>,
    );
    const header = screen.getByRole("banner");
    await waitFor(() => assert.ok(within(header).getByRole("link", { name: "Thông báo" })));
  } finally {
    restore();
  }
});

test("chuông: mạng hỏng → im lặng ẩn badge, KHÔNG làm vỡ cả trang (D9)", async () => {
  const restore = stubNotificationsBroken();
  try {
    renderShell(
      <AppShell hoTen="Panda" roles={["student"]}>
        {null}
      </AppShell>,
      "/lop-cua-toi/12",
    );
    // Trang vẫn dựng đủ — không ném lỗi ra ngoài React, nav vẫn còn nguyên.
    assert.deepEqual(navLinkNames(), ["Tổng quan", "Lịch học", "Bài tập"]);
    const header = screen.getByRole("banner");
    const bell = within(header).getByRole("link", { name: "Thông báo" });
    assert.equal(bell.textContent?.trim(), "");
  } finally {
    restore();
  }
});

// ── Nội dung con — AppShell phải bọc được `children` (thay AppHeader+main cũ) ──

test("children hiện đúng bên trong khung, không bị nuốt", async () => {
  const restore = stubNotifications(0);
  try {
    renderShell(
      <AppShell hoTen="Panda" roles={["student"]}>
        <main>
          <h1>Nội dung màn</h1>
        </main>
      </AppShell>,
    );
    assert.ok(screen.getByRole("heading", { name: "Nội dung màn" }));
  } finally {
    restore();
  }
});

// ── Đua request — response TRỄ của lượt gọi CŨ HƠN không được đè lượt MỚI HƠN ────────────
// (review remediation B-T5-rem, finding "Important": `taiLai()` bản đầu không canh thứ tự — hai
// lượt gọi chồng nhau (vd đánh dấu đọc hai thông báo gần nhau, mỗi lượt bắn một `notifyNotificationsMaybeChanged()`)
// mà mạng trả lời KHÔNG theo đúng thứ tự đã gọi sẽ để response của lượt CŨ ghi đè số của lượt MỚI
// đã xong trước — chuông hiện lại một số lỗi thời.

test("chuông: response trễ của lượt gọi CŨ bị bỏ qua, không đè số của lượt MỚI đã xong trước", async () => {
  const original = globalThis.fetch;
  const pending: Array<{ url: string; resolve: (n: number) => void }> = [];
  globalThis.fetch = ((input: RequestInfo | URL) => {
    const url = String(input);
    return new Promise<Response>((resolve) => {
      pending.push({
        url,
        resolve: (n: number) =>
          resolve(
            new Response(JSON.stringify({ success: true, next_cursor: null, unread_count: n, data: [] }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }),
          ),
      });
    });
  }) as typeof fetch;

  try {
    renderShell(
      <AppShell hoTen="Panda" roles={["student"]}>
        {null}
      </AppShell>,
    );

    // Lượt tải đầu tiên lúc mount.
    await waitFor(() => assert.equal(pending.length, 1));

    // Một hành động khác (vd đánh dấu đọc ở /thong-bao) kích thêm một lượt tải MỚI trong khi lượt
    // đầu CHƯA xong — hai request `/v1/me/notifications?limit=1` chồng lên nhau.
    act(() => {
      notifyNotificationsMaybeChanged();
    });
    await waitFor(() => assert.equal(pending.length, 2));

    // Trả lời NGƯỢC THỨ TỰ: lượt MỚI (pending[1]) xong TRƯỚC, lượt CŨ (pending[0]) xong SAU — đúng
    // ca đua request thật (mạng không đảm bảo trả lời theo đúng thứ tự đã gọi).
    await act(async () => {
      pending[1]!.resolve(3);
    });
    const header = screen.getByRole("banner");
    await waitFor(() =>
      assert.equal(within(header).getByRole("link", { name: /Thông báo/ }).textContent?.trim(), "3"),
    );

    // Lượt CŨ xong TRỄ — PHẢI bị bỏ qua, không được đè "3" (lượt mới, đúng) thành "9" (lỗi thời).
    await act(async () => {
      pending[0]!.resolve(9);
    });
    assert.equal(within(header).getByRole("link", { name: /Thông báo/ }).textContent?.trim(), "3");
  } finally {
    globalThis.fetch = original;
    cleanup();
  }
});

// ── Mobile Header & Hamburger Account Menu ────────────────────────────────

test("mobile header: hamburger có mặt, aria-expanded=false, bấm mở panel hiện tên và Đăng xuất, bấm lại đóng", async () => {
  const restore = stubNotifications(0);
  try {
    renderShell(<AppShell hoTen="Panda" roles={["student"]}>{null}</AppShell>);
    const header = screen.getByRole("banner");
    const hamburger = within(header).getByRole("button", { name: "Tài khoản — Panda" });
    assert.equal(hamburger.getAttribute("aria-expanded"), "false");
    const controlsId = hamburger.getAttribute("aria-controls");
    assert.equal(typeof controlsId === "string" && controlsId.length > 0, true, "phải có aria-controls");
    assert.equal(document.getElementById(controlsId!) === null, true, "panel chưa mở thì không được render");

    // Bấm mở
    await userEvent.click(hamburger);
    assert.equal(hamburger.getAttribute("aria-expanded"), "true");
    const panel = document.getElementById(controlsId!);
    assert.equal(panel !== null, true, "panel phải được render khi mở");
    assert.equal(within(panel!).getByText("Panda").textContent, "Panda");
    assert.equal(within(panel!).getByRole("button", { name: "Đăng xuất" }) !== null, true);

    // Bấm lại đóng
    await userEvent.click(hamburger);
    assert.equal(hamburger.getAttribute("aria-expanded"), "false");
    assert.equal(document.getElementById(controlsId!) === null, true, "panel phải đóng khi bấm lại hamburger");
  } finally {
    restore();
  }
});

test("mobile header: Escape đóng panel và focus trở về nút hamburger", async () => {
  const restore = stubNotifications(0);
  try {
    renderShell(<AppShell hoTen="Panda" roles={["student"]}>{null}</AppShell>);
    const header = screen.getByRole("banner");
    const hamburger = within(header).getByRole("button", { name: "Tài khoản — Panda" });

    await userEvent.click(hamburger);
    const controlsId = hamburger.getAttribute("aria-controls")!;
    assert.equal(document.getElementById(controlsId) !== null, true);

    const panel = document.getElementById(controlsId)!;
    const panelSignOut = within(panel).getByRole("button", { name: "Đăng xuất" });
    panelSignOut.focus();
    assert.equal(panel.contains(document.activeElement), true, "focus phải ở trong panel trước khi Escape");

    fireEvent.keyDown(document, { key: "Escape" });
    assert.equal(hamburger.getAttribute("aria-expanded"), "false");
    assert.equal(document.getElementById(controlsId) === null, true, "Escape phải đóng panel");
    assert.equal(document.activeElement === hamburger, true, "focus phải trở về nút hamburger sau khi Escape");
  } finally {
    restore();
  }
});

test("mobile header: pointerdown bên ngoài đóng panel, pointerdown bên trong KHÔNG đóng", async () => {
  const restore = stubNotifications(0);
  try {
    renderShell(<AppShell hoTen="Panda" roles={["student"]}>{null}</AppShell>);
    const header = screen.getByRole("banner");
    const hamburger = within(header).getByRole("button", { name: "Tài khoản — Panda" });

    await userEvent.click(hamburger);
    const controlsId = hamburger.getAttribute("aria-controls")!;
    const panel = document.getElementById(controlsId)!;
    assert.equal(panel !== null, true);

    // Pointerdown bên trong panel -> không đóng
    fireEvent.pointerDown(panel);
    assert.equal(document.getElementById(controlsId) !== null, true, "pointerdown bên trong panel không được đóng panel");
    assert.equal(hamburger.getAttribute("aria-expanded"), "true");

    // Pointerdown bên ngoài panel -> đóng
    fireEvent.pointerDown(document.body);
    assert.equal(document.getElementById(controlsId) === null, true, "pointerdown bên ngoài phải đóng panel");
    assert.equal(hamburger.getAttribute("aria-expanded"), "false");
  } finally {
    restore();
  }
});

test("mobile header: đổi pathname (chuyển route) đóng panel", async () => {
  const restore = stubNotifications(0);
  try {
    const router = {
      replace: () => {},
      push: () => {},
      refresh: () => {},
      back: () => {},
      forward: () => {},
      prefetch: () => {},
    } as unknown as AppRouterInstance;

    const { rerender } = render(
      <AppRouterContext.Provider value={router}>
        <PathnameContext.Provider value="/lop-cua-toi/12">
          <AppShell hoTen="Panda" roles={["student"]}>
            {null}
          </AppShell>
        </PathnameContext.Provider>
      </AppRouterContext.Provider>,
    );

    const header = screen.getByRole("banner");
    const hamburger = within(header).getByRole("button", { name: "Tài khoản — Panda" });
    await userEvent.click(hamburger);
    const controlsId = hamburger.getAttribute("aria-controls")!;
    assert.equal(document.getElementById(controlsId) !== null, true);

    // Chuyển route
    rerender(
      <AppRouterContext.Provider value={router}>
        <PathnameContext.Provider value="/lop-cua-toi/12/lich-hoc">
          <AppShell hoTen="Panda" roles={["student"]}>
            {null}
          </AppShell>
        </PathnameContext.Provider>
      </AppRouterContext.Provider>,
    );

    assert.equal(document.getElementById(controlsId) === null, true, "panel phải đóng khi route thay đổi");
    assert.equal(hamburger.getAttribute("aria-expanded"), "false");
  } finally {
    restore();
  }
});

test("mobile header: nút Đăng xuất trong panel gọi cùng endpoint sign-out, hiện pending và error trong panel", async () => {
  const restore = stubNotifications(0);
  const stub = deferredFetch();
  try {
    renderShell(<AppShell hoTen="Panda" roles={["student"]}>{null}</AppShell>);
    const header = screen.getByRole("banner");
    const hamburger = within(header).getByRole("button", { name: "Tài khoản — Panda" });
    await userEvent.click(hamburger);

    const controlsId = hamburger.getAttribute("aria-controls")!;
    const panel = document.getElementById(controlsId)!;
    const panelSignOut = within(panel).getByRole("button", { name: "Đăng xuất" });
    const allSignOutButtons = within(header).getAllByRole("button", { name: "Đăng xuất" });
    const desktopSignOut = allSignOutButtons.find((btn) => btn !== panelSignOut)!;
    assert.equal(desktopSignOut !== undefined, true, "nút Đăng xuất desktop phải có mặt trong header");

    await userEvent.click(panelSignOut);
    assert.deepEqual(
      stub.calls.filter((c) => c.includes("sign-out")),
      ["/api/auth/sign-out"],
    );
    assert.equal(panelSignOut.textContent?.trim(), "Đang đăng xuất…");
    assert.equal(panelSignOut.hasAttribute("disabled"), true);

    // I-2: Desktop button shares the same useSignOut instance
    assert.equal(desktopSignOut.textContent?.trim(), "Đang đăng xuất…");
    assert.equal(desktopSignOut.hasAttribute("disabled"), true);

    await act(async () => {
      stub.finish(500);
    });

    const alert = within(panel).getByRole("alert");
    assert.equal(alert.textContent !== "", true, "lỗi phải hiện bên trong panel");
    assert.equal(panelSignOut.textContent?.trim(), "Đăng xuất");
    assert.equal(panelSignOut.hasAttribute("disabled"), false);

    // I-2: Panel alert's textContent equals desktop error textContent
    const desktopError = document.getElementById("sign-out-error");
    assert.equal(alert.textContent === desktopError?.textContent, true, "thông báo lỗi phải đồng bộ giữa panel và desktop");
    assert.equal(desktopSignOut.textContent?.trim(), "Đăng xuất");
    assert.equal(desktopSignOut.hasAttribute("disabled"), false);
  } finally {
    restore();
  }
});

test("mobile header: hoTen=null → nhãn nút là 'Tài khoản', panel không có dòng tên", async () => {
  const restore = stubNotifications(0);
  try {
    renderShell(<AppShell hoTen={null} roles={["student"]}>{null}</AppShell>);
    const header = screen.getByRole("banner");
    const hamburger = within(header).getByRole("button", { name: "Tài khoản" });
    assert.equal(hamburger.getAttribute("aria-label"), "Tài khoản");

    await userEvent.click(hamburger);
    const controlsId = hamburger.getAttribute("aria-controls")!;
    const panel = document.getElementById(controlsId)!;
    assert.equal(panel !== null, true);
    const signOut = within(panel).getByRole("button", { name: "Đăng xuất" });
    assert.equal(within(panel).getByRole("button", { name: "Đăng xuất" }) !== null, true);
    assert.equal(panel.textContent?.trim(), "Khoá họcHồ sơĐăng xuất");
    assert.equal(within(panel).queryAllByText("Panda").length, 0);
    assert.equal(within(panel).getByRole("link", { name: "Khoá học" }).getAttribute("href"), "/khoa-hoc");
    assert.equal(signOut.textContent?.trim(), "Đăng xuất");
  } finally {
    restore();
  }
});

test("mobile header: AppShell dùng icon chính thức ở mobile và wordmark từ md", () => {
  const restore = stubNotifications(0);
  try {
    renderShell(<AppShell hoTen="Panda" roles={["student"]}>{null}</AppShell>);
    const header = screen.getByRole("banner");
    const logos = within(header).getAllByRole("img", { name: "Hưng Nghiệp Cùng AI" });
    assert.deepEqual(logos.map((logo) => logo.getAttribute("src")), ["/brand/icon-mau.svg", "/brand/ngang-mau.svg"]);
    assert.match(logos[1]?.className ?? "", /hidden/);
    assert.match(logos[1]?.className ?? "", /md:block/);
  } finally {
    restore();
  }
});

test("mobile header: staff-only và student+admin đều có chuông + hamburger, nav có 'Lớp'; liên kết staff giảng viên có md:, quản trị không có liên kết topbar", async () => {
  const restore = stubNotifications(0);
  try {
    // 1. trainer (không student)
    renderShell(<AppShell hoTen="Panda" roles={["trainer"]}>{null}</AppShell>);
    const headerTr = screen.getByRole("banner");
    assert.equal(within(headerTr).getByRole("link", { name: /Thông báo/ }) !== null, true);
    assert.equal(within(headerTr).getByRole("button", { name: "Tài khoản — Panda" }) !== null, true);
    assert.equal(navLinkNames().includes("Lớp dạy"), true);
    const staffLinkTr = within(headerTr).getByRole("link", { name: "Lớp tôi dạy" });
    assert.equal(staffLinkTr.className.includes("hidden"), true);
    assert.equal(staffLinkTr.className.includes("md:inline-flex"), true);
    cleanup();

    // 2. academic_admin (không student)
    renderShell(<AppShell hoTen="Panda" roles={["academic_admin"]}>{null}</AppShell>);
    const headerAdm = screen.getByRole("banner");
    assert.equal(within(headerAdm).getByRole("link", { name: /Thông báo/ }) !== null, true);
    assert.equal(within(headerAdm).getByRole("button", { name: "Tài khoản — Panda" }) !== null, true);
    assert.equal(navLinkNames().includes("Lớp"), true);
    assert.equal(within(headerAdm).queryAllByRole("link", { name: "Quản trị" }).length, 0);
    cleanup();

    // 3. student + academic_admin
    renderShell(<AppShell hoTen="Panda" roles={["student", "academic_admin"]}>{null}</AppShell>, "/lop-cua-toi/12");
    const headerBoth = screen.getByRole("banner");
    assert.equal(within(headerBoth).getByRole("link", { name: /Thông báo/ }) !== null, true);
    assert.equal(within(headerBoth).getByRole("button", { name: "Tài khoản — Panda" }) !== null, true);
    assert.equal(navLinkNames().includes("Quản trị"), false);
    assert.equal(
      within(screen.getByRole("navigation", { name: "Điều hướng chính trên desktop" })).getByRole("link", { name: "Quản trị" }).getAttribute("href"),
      "/quan-tri",
      "nav gộp: lối vào khu quản trị mang tên khu",
    );
    assert.equal(within(headerBoth).queryAllByRole("link", { name: "Quản trị" }).length, 0);
  } finally {
    restore();
  }
});

test("khu vực: topbar gắn nhãn + vạch màu đúng khu theo đường dẫn; mở thẳng trang dùng chung thì theo vai cao nhất", async () => {
  const restore = stubNotifications(0);
  try {
    for (const [pathname, nhan, khu] of [
      ["/quan-tri", "Quản trị", "quan-tri"],
      ["/quan-tri/12", "Quản trị", "quan-tri"],
      ["/giang-vien", "Giảng viên", "giang-vien"],
      ["/giang-vien/bai-can-cham", "Giảng viên", "giang-vien"],
      ["/lop-cua-toi", "Học viên", "hoc-vien"],
      ["/lop-cua-toi/7/bai-tap", "Học viên", "hoc-vien"],
      ["/thong-bao", "Quản trị", "quan-tri"],
      ["/ho-so", "Quản trị", "quan-tri"],
    ] as const) {
      renderShell(<AppShell hoTen="Panda" roles={["student", "trainer", "super_admin"]}>{null}</AppShell>, pathname);
      const header = screen.getByRole("banner");
      const chip = within(header).queryByTestId("nhan-khu-vuc");
      assert.equal(chip?.textContent ?? null, nhan, pathname);
      assert.equal(header.getAttribute("data-khu-vuc"), khu, pathname);
      cleanup();
    }
  } finally {
    restore();
  }
});

test("khu vực: không vai nào khớp thì trang dùng chung và đường dẫn chỉ trùng tiền tố không gắn nhãn", async () => {
  const restore = stubNotifications(0);
  try {
    for (const pathname of ["/thong-bao", "/ho-so", "/quan-trix"]) {
      renderShell(<AppShell hoTen="Panda" roles={[]}>{null}</AppShell>, pathname);
      const header = screen.getByRole("banner");
      assert.equal(within(header).queryAllByTestId("nhan-khu-vuc").length, 0, pathname);
      assert.equal(header.getAttribute("data-khu-vuc"), null, pathname);
      cleanup();
    }
  } finally {
    restore();
  }
});

test("khu vực: mở thẳng trang dùng chung theo vai cao nhất — chỉ giảng viên ⇒ Giảng viên, chỉ học viên ⇒ Học viên", async () => {
  const restore = stubNotifications(0);
  try {
    for (const [roles, khu] of [
      [["trainer"], "giang-vien"],
      [["student", "trainer"], "giang-vien"],
      [["student"], "hoc-vien"],
    ] as const) {
      renderShell(<AppShell hoTen="Panda" roles={roles}>{null}</AppShell>, "/thong-bao");
      assert.equal(screen.getByRole("banner").getAttribute("data-khu-vuc"), khu, roles.join(","));
      cleanup();
    }
  } finally {
    restore();
  }
});

test("khu vực: từ khu Giảng viên sang Thông báo rồi Hồ sơ vẫn giữ nhãn Giảng viên (không nhảy về vai cao nhất)", async () => {
  const restore = stubNotifications(0);
  function DiChuyen() {
    const [duongDan, setDuongDan] = useState("/giang-vien");
    return (
      <>
        <button type="button" onClick={() => setDuongDan("/thong-bao")}>sang thông báo</button>
        <button type="button" onClick={() => setDuongDan("/ho-so")}>sang hồ sơ</button>
        <PathnameContext.Provider value={duongDan}>
          <AppShell hoTen="Panda" roles={["student", "trainer", "super_admin"]}>{null}</AppShell>
        </PathnameContext.Provider>
      </>
    );
  }
  try {
    renderWithRouter(<DiChuyen />);
    const header = () => screen.getByRole("banner");
    assert.equal(header().getAttribute("data-khu-vuc"), "giang-vien");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "sang thông báo" })));
    assert.equal(header().getAttribute("data-khu-vuc"), "giang-vien");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "sang hồ sơ" })));
    assert.equal(header().getAttribute("data-khu-vuc"), "giang-vien");
    assert.equal(within(header()).getByTestId("nhan-khu-vuc").textContent, "Giảng viên");
  } finally {
    cleanup();
    restore();
  }
});

test("khu vực: ba khu mang ba màu vạch khác nhau", async () => {
  const restore = stubNotifications(0);
  try {
    const vach: string[] = [];
    for (const pathname of ["/quan-tri", "/giang-vien", "/lop-cua-toi"]) {
      renderShell(<AppShell hoTen="Panda" roles={["student", "trainer", "super_admin"]}>{null}</AppShell>, pathname);
      const cls = screen.getByRole("banner").className.split(/\s+/).filter((c) => c.startsWith("border-b-") && c !== "border-b-[3px]");
      assert.equal(cls.length, 1, `${pathname}: ${cls.join(" ")}`);
      vach.push(cls[0]!);
      cleanup();
    }
    assert.equal(new Set(vach).size, 3, vach.join(" "));
  } finally {
    restore();
  }
});
