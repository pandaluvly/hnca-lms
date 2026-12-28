/**
 * Mọi bề rộng màn hình đều có đường tới đủ mục nav và đúng một chỗ đăng xuất.
 *
 * jsdom không có layout nên không đo được phần tử nào đang hiện. Test đọc class hiển thị của
 * Tailwind (`hidden`, `flex`, `md:hidden`, `lg:flex`…) trên phần tử và mọi tổ tiên của nó, rồi
 * suy phần tử có hiện ở từng breakpoint không. Ba đường tới mục nav là sidebar, thanh tab dưới và
 * menu ☰; ở mỗi breakpoint, hợp các đường đang hiện phải phủ hết mục của sidebar.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { renderWithRouter } from "../../test/kit.js";
import { AppShell } from "./AppShell.js";

/** Breakpoint Tailwind mặc định, từ hẹp tới rộng; `""` là không tiền tố (390px). */
const BREAKPOINTS = [
  { ten: "", rong: 390 },
  { ten: "sm", rong: 640 },
  { ten: "md", rong: 768 },
  { ten: "md", rong: 1023 },
  { ten: "lg", rong: 1024 },
  { ten: "xl", rong: 1280 },
] as const;
const THU_TU = ["", "sm", "md", "lg", "xl", "2xl"];
const HIEN_THI = new Set(["block", "inline-block", "inline", "flex", "inline-flex", "grid", "inline-grid", "contents"]);

/** Class hiển thị có hiệu lực ở breakpoint `bp`: tiền tố lớn nhất ≤ `bp` thắng. */
function hienO(el: Element, bp: string): boolean {
  const gioiHan = THU_TU.indexOf(bp);
  let hien = true;
  let muc = -1;
  for (const cls of el.classList) {
    const [tienTo, tenClass] = cls.includes(":") ? cls.split(":", 2) : ["", cls];
    const thuTu = THU_TU.indexOf(tienTo!);
    if (thuTu < 0 || thuTu > gioiHan || thuTu < muc) continue;
    if (tenClass === "hidden") {
      hien = false;
      muc = thuTu;
    } else if (HIEN_THI.has(tenClass!)) {
      hien = true;
      muc = thuTu;
    }
  }
  return hien;
}

function hienTrenMan(el: Element, bp: string): boolean {
  for (let cur: Element | null = el; cur !== null; cur = cur.parentElement) {
    if (!hienO(cur, bp)) return false;
  }
  return true;
}

function nhanMuc(nav: HTMLElement): string[] {
  return within(nav).getAllByRole("link").map((a) => a.textContent ?? "");
}

function stubChuong() {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ success: true, next_cursor: null, unread_count: 0, data: [] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch;
}

const CA = [
  { roles: ["trainer"], pathname: "/giang-vien" },
  { roles: ["mentor"], pathname: "/giang-vien/bai-can-cham" },
  { roles: ["student"], pathname: "/lop-cua-toi/12" },
  { roles: ["academic_admin"], pathname: "/quan-tri" },
  { roles: ["student", "trainer"], pathname: "/giang-vien/lop" },
] as const;

for (const { roles, pathname } of CA) {
  test(`${roles.join("+")} ở ${pathname}: mọi bề rộng đều tới được đủ mục nav`, () => {
    stubChuong();
    renderWithRouter(
      <PathnameContext.Provider value={pathname}>
        <AppShell hoTen="Panda" roles={roles}>{null}</AppShell>
      </PathnameContext.Provider>,
    );
    const sidebar = screen.getByRole("navigation", { name: "Điều hướng chính trên desktop" });
    const duoi = screen.getByRole("navigation", { name: "Điều hướng chính" });
    const nutMenu = screen.getByRole("button", { name: "Tài khoản — Panda" });
    fireEvent.click(nutMenu);
    const menuNav = screen.queryByRole("navigation", { name: "Điều hướng thêm" });
    const canDu = nhanMuc(sidebar);

    for (const { ten, rong } of BREAKPOINTS) {
      const toiDuoc = new Set<string>();
      if (hienTrenMan(sidebar, ten)) nhanMuc(sidebar).forEach((m) => toiDuoc.add(m));
      if (hienTrenMan(duoi, ten)) nhanMuc(duoi).forEach((m) => toiDuoc.add(m));
      if (menuNav !== null && hienTrenMan(nutMenu, ten)) nhanMuc(menuNav).forEach((m) => toiDuoc.add(m));
      assert.deepEqual(
        canDu.filter((m) => !toiDuoc.has(m)),
        [],
        `${rong}px: thiếu đường tới các mục này`,
      );
    }
    cleanup();
  });
}

test("mọi bề rộng có đúng một nút Đăng xuất đang hiện (topbar hoặc trong ☰)", () => {
  stubChuong();
  renderWithRouter(
    <PathnameContext.Provider value="/giang-vien">
      <AppShell hoTen="Panda" roles={["trainer"]}>{null}</AppShell>
    </PathnameContext.Provider>,
  );
  const nutMenu = screen.getByRole("button", { name: "Tài khoản — Panda" });
  fireEvent.click(nutMenu);
  const nutDangXuat = within(screen.getByRole("banner")).getAllByRole("button", { name: "Đăng xuất" });
  assert.equal(nutDangXuat.length, 2, "topbar và panel ☰ mỗi nơi một nút");
  for (const { ten, rong } of BREAKPOINTS) {
    assert.equal(nutDangXuat.filter((nut) => hienTrenMan(nut, ten)).length, 1, `${rong}px`);
  }
  cleanup();
});
