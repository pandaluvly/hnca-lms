/**
 * Nút "Chuyển khu" trên topbar — đi qua `AppShell` thật (không lắp `TopBar` tay) để canh cả dây
 * nối vai → danh sách khu → topbar.
 *
 * Tài khoản có từ hai khu trở lên: nhãn khu thành nút mở danh sách khu. Một khu (hoặc không khu
 * nào): header giữ đúng markup nhãn tĩnh, ghim trong `topbar-mot-khu.fixture.json`.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { useState, type ReactElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { renderWithRouter } from "../../test/kit.js";
import { AppShell } from "./AppShell.js";
import { TopBar } from "./TopBar.js";

const MARKUP_MOT_KHU = JSON.parse(
  readFileSync(new URL("./topbar-mot-khu.fixture.json", import.meta.url), "utf8"),
) as Record<string, string>;

let soLanGoiChuong = 0;

function stubChuong() {
  soLanGoiChuong = 0;
  globalThis.fetch = (async () => {
    soLanGoiChuong++;
    return new Response(JSON.stringify({ success: true, next_cursor: null, unread_count: 0, data: [] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
}

function renderShell(roles: readonly string[], pathname: string) {
  stubChuong();
  const ui: ReactElement = (
    <PathnameContext.Provider value={pathname}>
      <AppShell hoTen="Panda" roles={roles}>{null}</AppShell>
    </PathnameContext.Provider>
  );
  renderWithRouter(ui);
  return screen.getByRole("banner");
}

function nutChuyenKhu(header: HTMLElement): HTMLElement {
  return within(header).getByRole("button", { name: /^Chuyển khu/ });
}

function danhSachKhu(nut: HTMLElement): HTMLElement {
  const id = nut.getAttribute("aria-controls");
  assert.equal(typeof id === "string" && id.length > 0, true, "nút phải có aria-controls");
  const panel = document.getElementById(id!);
  assert.equal(panel !== null, true, "danh sách khu phải đang mở");
  return panel!;
}

function mucKhu(panel: HTMLElement): Array<[string, string | null, string | null]> {
  return within(panel)
    .getAllByRole("link")
    .map((a) => [a.textContent ?? "", a.getAttribute("href"), a.getAttribute("aria-current")]);
}

// ── Danh sách khu theo vai ───────────────────────────────────────────────

test("super_admin + trainer ⇒ nút chuyển khu có đúng 2 mục Quản trị · Giảng viên, cả hai thứ tự vai", async () => {
  for (const roles of [["super_admin", "trainer"], ["trainer", "super_admin"]]) {
    const header = renderShell(roles, "/quan-tri");
    const nut = nutChuyenKhu(header);
    assert.equal(nut.getAttribute("aria-expanded"), "false");
    await userEvent.click(nut);
    assert.equal(nut.getAttribute("aria-expanded"), "true");
    assert.deepEqual(mucKhu(danhSachKhu(nut)), [
      ["Quản trị", "/quan-tri", "true"],
      ["Giảng viên", "/giang-vien", null],
    ], roles.join(","));
    cleanup();
  }
});

test("academic_admin + mentor + student ⇒ 3 mục, đang ở khu Giảng viên thì mục đó mang aria-current", async () => {
  const header = renderShell(["student", "mentor", "academic_admin"], "/giang-vien/bai-can-cham");
  const nut = nutChuyenKhu(header);
  await userEvent.click(nut);
  assert.deepEqual(mucKhu(danhSachKhu(nut)), [
    ["Quản trị", "/quan-tri", null],
    ["Giảng viên", "/giang-vien", "true"],
    ["Học viên", "/lop-cua-toi", null],
  ]);
});

test("trainer + student ⇒ 2 mục Giảng viên · Học viên; ở khu học viên thì Học viên là khu hiện tại", async () => {
  const header = renderShell(["student", "trainer"], "/lop-cua-toi/7/bai-tap");
  const nut = nutChuyenKhu(header);
  await userEvent.click(nut);
  assert.deepEqual(mucKhu(danhSachKhu(nut)), [
    ["Giảng viên", "/giang-vien", null],
    ["Học viên", "/lop-cua-toi", "true"],
  ]);
});

test("trang dùng chung mở thẳng ⇒ khu hiện tại theo vai cao nhất, nhãn trên nút giữ chữ khu đó", async () => {
  const header = renderShell(["trainer", "super_admin"], "/thong-bao");
  const nut = nutChuyenKhu(header);
  assert.equal(within(header).getByTestId("nhan-khu-vuc").textContent, "Quản trị");
  assert.equal(nut.contains(within(header).getByTestId("nhan-khu-vuc")), true, "nhãn khu nằm trong nút");
  await userEvent.click(nut);
  assert.deepEqual(
    mucKhu(danhSachKhu(nut)).filter(([, , cur]) => cur === "true").map(([ten]) => ten),
    ["Quản trị"],
  );
});

test("đường dẫn thuộc khu tài khoản không có vai ⇒ nhãn rơi về khu vai cao nhất, mục đó mang aria-current", async () => {
  const header = renderShell(["super_admin", "trainer"], "/lop-cua-toi");
  const nut = nutChuyenKhu(header);
  assert.equal(within(header).getByTestId("nhan-khu-vuc").textContent, "Quản trị");
  await userEvent.click(nut);
  assert.deepEqual(mucKhu(danhSachKhu(nut)).map(([, , cur]) => cur), ["true", null]);
});

// ── Một khu: markup giữ nguyên ───────────────────────────────────────────

for (const [ten, roles, pathname] of [
  ["student@/lop-cua-toi", ["student"], "/lop-cua-toi"],
  ["student@/thong-bao", ["student"], "/thong-bao"],
  ["trainer@/giang-vien", ["trainer"], "/giang-vien"],
  ["mentor@/ho-so", ["mentor"], "/ho-so"],
  ["academic_admin@/quan-tri", ["academic_admin"], "/quan-tri"],
  ["none@/thong-bao", [], "/thong-bao"],
] as const) {
  test(`một khu (${ten}) ⇒ không có nút chuyển khu, header y nguyên markup cũ`, async () => {
    const header = renderShell(roles, pathname);
    await waitFor(() => assert.notEqual(soLanGoiChuong, 0));
    await act(async () => new Promise((r) => setTimeout(r, 20)));
    assert.equal(within(header).queryByRole("button", { name: /^Chuyển khu/ }) === null, true, "không được có nút chuyển khu");
    const kyVong = MARKUP_MOT_KHU[ten];
    assert.equal(typeof kyVong, "string", `thiếu markup chụp sẵn cho ${ten}`);
    assert.equal(screen.getByRole("banner").outerHTML, kyVong);
  });
}

test("TopBar không nhận danh sách khu (chỗ gọi cũ) ⇒ nhãn tĩnh như trước", () => {
  render(
    <TopBar
      khuVuc="quan-tri"
      hoTen="Panda"
      staff={null}
      studentWorkspaceHref={null}
      badgeText={null}
      bellLabel="Thông báo"
      signOutNow={() => {}}
      pending={false}
      error={null}
    />,
  );
  const header = screen.getByRole("banner");
  assert.equal(within(header).queryByRole("button", { name: /^Chuyển khu/ }) === null, true, "không được có nút chuyển khu");
  assert.equal(within(header).getByTestId("nhan-khu-vuc").tagName, "SPAN");
});

// ── Bàn phím, chạm, đóng ─────────────────────────────────────────────────

test("bàn phím: Enter mở, Tab vào danh sách, Escape đóng và trả focus về nút", async () => {
  const header = renderShell(["super_admin", "trainer"], "/quan-tri");
  const nut = nutChuyenKhu(header);
  nut.focus();
  await userEvent.keyboard("{Enter}");
  assert.equal(nut.getAttribute("aria-expanded"), "true");
  const panel = danhSachKhu(nut);

  await userEvent.tab();
  assert.equal(document.activeElement === within(panel).getByRole("link", { name: "Quản trị" }), true, "Tab đầu vào mục Quản trị");
  await userEvent.tab();
  assert.equal(document.activeElement === within(panel).getByRole("link", { name: "Giảng viên" }), true, "Tab sau vào mục Giảng viên");
  assert.equal(panel.contains(document.activeElement), true, "focus phải ở trong danh sách trước khi Escape");

  await userEvent.keyboard("{Escape}");
  assert.equal(nut.getAttribute("aria-expanded"), "false");
  assert.equal(document.getElementById(nut.getAttribute("aria-controls")!) === null, true, "Escape phải đóng danh sách");
  assert.equal(document.activeElement === nut, true, "focus phải trở về nút chuyển khu");
});

test("bàn phím: Space mở danh sách", async () => {
  const header = renderShell(["super_admin", "trainer"], "/quan-tri");
  const nut = nutChuyenKhu(header);
  nut.focus();
  await userEvent.keyboard(" ");
  assert.equal(nut.getAttribute("aria-expanded"), "true");
  assert.equal(mucKhu(danhSachKhu(nut)).length, 2);
});

test("nút và từng mục có vùng chạm tối thiểu 44px (min-h-11)", async () => {
  const header = renderShell(["super_admin", "trainer"], "/quan-tri");
  const nut = nutChuyenKhu(header);
  assert.equal(nut.className.split(/\s+/).includes("min-h-11"), true, nut.className);
  await userEvent.click(nut);
  for (const a of within(danhSachKhu(nut)).getAllByRole("link")) {
    assert.equal(a.className.split(/\s+/).includes("min-h-11"), true, a.className);
  }
});

test("pointerdown bên ngoài đóng danh sách, bên trong thì không", async () => {
  const header = renderShell(["super_admin", "trainer"], "/quan-tri");
  const nut = nutChuyenKhu(header);
  await userEvent.click(nut);
  const panel = danhSachKhu(nut);
  fireEvent.pointerDown(within(panel).getByRole("link", { name: "Giảng viên" }));
  assert.equal(nut.getAttribute("aria-expanded"), "true");
  fireEvent.pointerDown(document.body);
  assert.equal(nut.getAttribute("aria-expanded"), "false");
});

test("đổi đường dẫn (đã chọn khu) ⇒ danh sách tự đóng", async () => {
  function DiChuyen() {
    const [duongDan, setDuongDan] = useState("/quan-tri");
    return (
      <>
        <button type="button" onClick={() => setDuongDan("/giang-vien")}>sang giảng viên</button>
        <PathnameContext.Provider value={duongDan}>
          <AppShell hoTen="Panda" roles={["super_admin", "trainer"]}>{null}</AppShell>
        </PathnameContext.Provider>
      </>
    );
  }
  stubChuong();
  renderWithRouter(<DiChuyen />);
  const nut = nutChuyenKhu(screen.getByRole("banner"));
  await userEvent.click(nut);
  assert.equal(nut.getAttribute("aria-expanded"), "true");
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "sang giảng viên" })));
  const nutSau = nutChuyenKhu(screen.getByRole("banner"));
  assert.equal(nutSau.getAttribute("aria-expanded"), "false");
  assert.equal(within(screen.getByRole("banner")).getByTestId("nhan-khu-vuc").textContent, "Giảng viên");
});
