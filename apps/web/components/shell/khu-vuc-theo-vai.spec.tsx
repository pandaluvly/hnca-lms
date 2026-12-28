/**
 * Nhãn khu + nav theo VAI, không theo URL — đi qua `AppShell` thật.
 *
 * - Nhãn khu chỉ hiện khu tài khoản có vai vào; trang bị cấm (học viên mở `/giang-vien`) rơi về khu
 *   của chính họ.
 * - Giảng viên ở trang dùng chung (`/ho-so`, `/thong-bao`, `/khoa-hoc`) giữ nav giảng viên.
 * - Ở 390px giảng viên tới được "Học viên" và "Hồ sơ" qua menu ☰ (thanh dưới chỉ ba tab).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { useState } from "react";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { renderWithRouter } from "../../test/kit.js";
import { Dialog } from "../ui/dialog.js";
import { Dropdown } from "../ui/dropdown.js";
import { AppShell } from "./AppShell.js";

function stubChuong() {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ success: true, next_cursor: null, unread_count: 0, data: [] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch;
}

function renderShell(roles: readonly string[], pathname: string) {
  stubChuong();
  renderWithRouter(
    <PathnameContext.Provider value={pathname}>
      <AppShell hoTen="Panda" roles={roles}>{null}</AppShell>
    </PathnameContext.Provider>,
  );
  return screen.getByRole("banner");
}

function tenMuc(navName: string): string[] {
  return within(screen.getByRole("navigation", { name: navName }))
    .getAllByRole("link")
    .filter((a) => !a.hasAttribute("data-chi-tu-md"))
    .map((a) => a.textContent ?? "");
}

const NAV_GIANG_VIEN_DESKTOP = ["Tổng quan", "Bài cần chấm", "Lớp dạy", "Học viên", "Hồ sơ"];
const NAV_GIANG_VIEN_MOBILE = ["Tổng quan", "Bài cần chấm", "Lớp dạy"];

// ── Nhãn khu không vượt quyền ────────────────────────────────────────────

for (const [roles, pathname, khu, nhan] of [
  [["student"], "/giang-vien", "hoc-vien", "Học viên"],
  [["student"], "/quan-tri", "hoc-vien", "Học viên"],
  [["student"], "/quan-tri/12", "hoc-vien", "Học viên"],
  [["trainer"], "/quan-tri", "giang-vien", "Giảng viên"],
  [["mentor"], "/quan-tri/zalo", "giang-vien", "Giảng viên"],
  [["trainer"], "/lop-cua-toi", "giang-vien", "Giảng viên"],
  [["academic_admin"], "/lop-cua-toi/7", "quan-tri", "Quản trị"],
] as const) {
  test(`nhãn khu: ${roles.join(",")} mở ${pathname} ⇒ ${nhan}, không mang khu không có vai`, () => {
    const header = renderShell(roles, pathname);
    assert.equal(header.getAttribute("data-khu-vuc"), khu);
    assert.equal(within(header).getByTestId("nhan-khu-vuc").textContent, nhan);
  });
}

test("nhãn khu: học viên đang ở khu mình rồi mở trang giảng viên bị cấm ⇒ vẫn 'Học viên'", async () => {
  stubChuong();
  function DiChuyen() {
    const [duongDan, setDuongDan] = useState("/lop-cua-toi/7");
    return (
      <>
        <button type="button" onClick={() => setDuongDan("/giang-vien")}>sang giảng viên</button>
        <PathnameContext.Provider value={duongDan}>
          <AppShell hoTen="Panda" roles={["student"]}>{null}</AppShell>
        </PathnameContext.Provider>
      </>
    );
  }
  renderWithRouter(<DiChuyen />);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "sang giảng viên" })));
  const header = screen.getByRole("banner");
  assert.equal(header.getAttribute("data-khu-vuc"), "hoc-vien");
  assert.equal(within(header).getByTestId("nhan-khu-vuc").textContent, "Học viên");
});

// ── Nav giảng viên trên trang dùng chung ─────────────────────────────────

for (const roles of [["trainer"], ["mentor"]]) {
  for (const pathname of ["/ho-so", "/thong-bao", "/khoa-hoc"]) {
    test(`nav: ${roles.join(",")} ở ${pathname} ⇒ vẫn nav giảng viên (desktop đủ mục, mobile ba tab), nhãn Giảng viên`, () => {
      const header = renderShell(roles, pathname);
      assert.deepEqual(tenMuc("Điều hướng chính trên desktop"), NAV_GIANG_VIEN_DESKTOP);
      assert.deepEqual(tenMuc("Điều hướng chính"), NAV_GIANG_VIEN_MOBILE);
      assert.equal(within(header).getByTestId("nhan-khu-vuc").textContent, "Giảng viên");
    });
  }
}

test("nav: giảng viên đi /giang-vien → /ho-so ⇒ mục Hồ sơ là mục đang đứng trong nav giảng viên", async () => {
  stubChuong();
  function DiChuyen() {
    const [duongDan, setDuongDan] = useState("/giang-vien");
    return (
      <>
        <button type="button" onClick={() => setDuongDan("/ho-so")}>sang hồ sơ</button>
        <PathnameContext.Provider value={duongDan}>
          <AppShell hoTen="Panda" roles={["trainer"]}>{null}</AppShell>
        </PathnameContext.Provider>
      </>
    );
  }
  renderWithRouter(<DiChuyen />);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "sang hồ sơ" })));
  const desktop = screen.getByRole("navigation", { name: "Điều hướng chính trên desktop" });
  assert.deepEqual(tenMuc("Điều hướng chính trên desktop"), NAV_GIANG_VIEN_DESKTOP);
  assert.deepEqual(
    within(desktop).getAllByRole("link").filter((a) => a.getAttribute("aria-current") === "page").map((a) => a.textContent),
    ["Hồ sơ"],
  );
});

test("nav: giảng viên + học viên mở thẳng /thong-bao ⇒ giữ nav gộp, không mất nhóm mục học viên", () => {
  renderShell(["student", "trainer"], "/thong-bao");
  assert.deepEqual(tenMuc("Điều hướng chính"), ["Tổng quan", "Lịch học", "Bài tập"]);
});

test("nav: học viên ở /khoa-hoc giữ tab học viên; Khoá học ở ☰", async () => {
  const header = renderShell(["student"], "/khoa-hoc");
  assert.equal(tenMuc("Điều hướng chính").includes("Bài cần chấm"), false);
  assert.equal(tenMuc("Điều hướng chính").includes("Khoá học"), false);
  await userEvent.click(within(header).getByRole("button", { name: "Tài khoản — Panda" }));
  assert.equal(within(header).getByRole("link", { name: "Khoá học" }).getAttribute("href"), "/khoa-hoc");
});

// ── 390px: menu ☰ mang các mục không có trên thanh dưới ──────────────────

test("390: giảng viên mở ☰ thấy Học viên, Hồ sơ — đúng href, vùng chạm ≥44px", async () => {
  const header = renderShell(["trainer"], "/giang-vien");
  await userEvent.click(within(header).getByRole("button", { name: "Tài khoản — Panda" }));
  const menu = within(header).getByRole("navigation", { name: "Điều hướng thêm" });
  const links = within(menu).getAllByRole("link");
  assert.deepEqual(
    links.map((a) => [a.textContent, a.getAttribute("href")]),
    [["Học viên", "/giang-vien/hoc-vien"], ["Hồ sơ", "/ho-so"]],
  );
  for (const a of links) assert.equal(a.className.split(/\s+/).includes("min-h-[var(--size-touch-min)]"), true, a.className);
  // Nút Đăng xuất vẫn còn trong menu.
  assert.ok(within(document.getElementById("account-menu-panel")!).getByRole("button", { name: "Đăng xuất" }));
});

test("390: ở /ho-so menu ☰ của giảng viên đánh dấu Hồ sơ là trang hiện tại", async () => {
  const header = renderShell(["trainer"], "/ho-so");
  await userEvent.click(within(header).getByRole("button", { name: "Tài khoản — Panda" }));
  const menu = within(header).getByRole("navigation", { name: "Điều hướng thêm" });
  assert.equal(within(menu).getByRole("link", { name: "Hồ sơ" }).getAttribute("aria-current"), "page");
});

test("390: học viên mở ☰ thấy Khoá học và Hồ sơ", async () => {
  const header = renderShell(["student"], "/lop-cua-toi/7");
  await userEvent.click(within(header).getByRole("button", { name: "Tài khoản — Panda" }));
  const menu = within(header).getByRole("navigation", { name: "Điều hướng thêm" });
  assert.deepEqual(
    within(menu).getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")]),
    [["Khoá học", "/khoa-hoc"], ["Hồ sơ", "/ho-so"]],
  );
  cleanup();
});

// ── Thân bài theo khu: phần tử gốc mang `data-khu` (globals.css đọc nó để chọn 16/24 hay 14/22) ──

for (const [roles, pathname, khu] of [
  [["student"], "/lop-cua-toi", "hoc-vien"],
  [["student"], "/quan-tri", "hoc-vien"],
  [["trainer"], "/giang-vien", "giang-vien"],
  [["trainer"], "/thong-bao", "giang-vien"],
  [["academic_admin"], "/quan-tri", "quan-tri"],
  [["academic_admin"], "/ho-so", "quan-tri"],
] as const) {
  test(`data-khu: ${roles.join(",")} ở ${pathname} ⇒ phần tử gốc AppShell mang data-khu="${khu}"`, () => {
    const header = renderShell(roles, pathname);
    try {
      const goc = header.parentElement;
      assert.ok(goc !== null);
      assert.equal(goc.getAttribute("data-khu"), khu);
      assert.equal(goc.querySelectorAll("[data-khu]").length, 0, "chỉ MỘT phần tử gốc mang data-khu");
      assert.equal(header.getAttribute("data-khu-vuc"), khu, "cùng khu với nhãn khu");
    } finally {
      cleanup();
    }
  });
}

// ── Hộp thoại và danh sách portal vẫn nằm dưới phần tử gốc `data-khu` (cỡ chữ thân theo khu) ──

for (const [roles, pathname, khu] of [
  [["academic_admin"], "/quan-tri", "quan-tri"],
  [["trainer"], "/giang-vien", "giang-vien"],
  [["student"], "/lop-cua-toi", "hoc-vien"],
] as const) {
  test(`portal: Dialog mở trong AppShell khu ${khu} ⇒ hộp có tổ tiên [data-khu="${khu}"], không nằm ngoài shell`, () => {
    stubChuong();
    try {
      renderWithRouter(
        <PathnameContext.Provider value={pathname}>
          <AppShell hoTen="Panda" roles={roles}>
            <Dialog open onClose={() => {}} title="Sửa điểm danh">
              <textarea aria-label="Ghi chú" className="kieu-than" />
            </Dialog>
          </AppShell>
        </PathnameContext.Provider>,
      );
      const hop = screen.getByRole("dialog", { name: "Sửa điểm danh" });
      assert.equal(hop.closest("[data-khu]")?.getAttribute("data-khu"), khu);
      assert.equal(screen.getByRole("banner").parentElement, hop.closest("[data-khu]"), "cùng một phần tử gốc với AppShell");
    } finally {
      cleanup();
    }
  });
}

test("portal: danh sách Dropdown portal trong AppShell khu quản trị cũng nằm dưới [data-khu]", async () => {
  stubChuong();
  try {
    renderWithRouter(
      <PathnameContext.Provider value="/quan-tri">
        <AppShell hoTen="Panda" roles={["academic_admin"]}>
          <label htmlFor="dd">Vai</label>
          <Dropdown portal id="dd" value="" options={[{ value: "a", label: "Một" }]} placeholder="Chọn" onChange={() => {}} />
        </AppShell>
      </PathnameContext.Provider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Vai" }));
    assert.equal(screen.getByRole("listbox").closest("[data-khu]")?.getAttribute("data-khu"), "quan-tri");
  } finally {
    cleanup();
  }
});
