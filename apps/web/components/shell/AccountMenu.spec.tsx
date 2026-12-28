/**
 * Menu tài khoản theo khung Figma 285:2587 (`Menu/Item`) và 531:9353 (icon từng mục): thứ tự tên, kẻ, mục, kẻ, Đăng xuất; mục cao theo token
 * vùng chạm; "Đăng xuất" là một mục như các mục khác (không kiểu link); pending và lỗi giữ hành vi.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { renderWithRouter } from "../../test/kit.js";
import type { NavItem } from "../../lib/nav.js";
import { AccountMenu } from "./AccountMenu.js";

const MUC: readonly NavItem[] = [
  { key: "hoc-vien", label: "Học viên", href: "/giang-vien/hoc-vien", icon: "users" },
  { key: "ho-so", label: "Hồ sơ", href: "/ho-so", icon: "user" },
];

async function moMenu(props: { navItems?: readonly NavItem[]; pending?: boolean; error?: string | null; hoTen?: string | null; pathname?: string; signOutNow?: () => void }) {
  renderWithRouter(
    <PathnameContext.Provider value={props.pathname ?? "/giang-vien"}>
      <AccountMenu hoTen={props.hoTen === undefined ? "Trần Thu Hà" : props.hoTen} navItems={props.navItems ?? MUC} signOutNow={props.signOutNow ?? (() => {})} pending={props.pending ?? false} error={props.error ?? null} />
    </PathnameContext.Provider>,
  );
  await userEvent.click(screen.getByRole("button", { name: /Tài khoản/ }));
  return document.getElementById("account-menu-panel")!;
}

test("thứ tự: tên → kẻ → các mục → kẻ → Đăng xuất", async () => {
  try {
    const panel = await moMenu({});
    const con = [...panel.children].map((c) => (c.tagName === "HR" ? "kẻ" : c.tagName === "NAV" ? "nav" : (c.textContent ?? "").trim()));
    assert.deepEqual(con, ["Trần Thu Hà", "kẻ", "nav", "kẻ", "Đăng xuất"]);
    assert.deepEqual(within(panel).getAllByRole("link").map((a) => a.textContent), ["Học viên", "Hồ sơ"]);
  } finally {
    cleanup();
  }
});

test("mục menu cao theo token vùng chạm (≥ 44), đệm ngang 12, chữ thân 16, mỗi mục có một icon trang trí", async () => {
  try {
    const panel = await moMenu({});
    const muc = [...within(panel).getAllByRole("link"), within(panel).getByRole("button", { name: "Đăng xuất" })];
    for (const m of muc) {
      const lop = m.className.split(/\s+/);
      for (const c of ["min-h-[var(--size-touch-min)]", "px-3", "kieu-body", "rounded-[var(--hnca-radius-menu-item)]"]) assert.ok(lop.includes(c), `thiếu ${c}: ${m.className}`);
      const icon = m.querySelector("svg");
      assert.ok(icon !== null, "frame 531:9353: mỗi mục menu có icon");
      assert.equal(icon.getAttribute("aria-hidden"), "true");
      assert.ok(icon.getAttribute("class")?.includes("size-5"), "icon cỡ size-5");
    }
    assert.ok(panel.className.split(/\s+/).includes("rounded-[var(--hnca-radius-menu)]"));
    assert.ok(panel.className.split(/\s+/).includes("p-1"));
    assert.ok(panel.className.split(/\s+/).includes("shadow-elevation-2"));
  } finally {
    cleanup();
  }
});

test("Đăng xuất không còn kiểu link (gạch chân, màu nhấn, đậm) — cùng kiểu các mục khác", async () => {
  try {
    const panel = await moMenu({});
    const lop = within(panel).getByRole("button", { name: "Đăng xuất" }).className.split(/\s+/);
    for (const c of ["underline", "text-primary", "font-medium", "kieu-body-admin"]) assert.ok(!lop.includes(c), `không được có ${c}`);
    assert.ok(lop.includes("text-foreground"));
    const muc = within(panel).getByRole("link", { name: "Học viên" }).className.split(/\s+/);
    assert.ok(muc.includes("text-foreground"));
  } finally {
    cleanup();
  }
});

test("mục đang là trang hiện tại: aria-current + nền primary-fill + chữ đậm hơn một bậc", async () => {
  try {
    const panel = await moMenu({ pathname: "/ho-so" });
    const hs = within(panel).getByRole("link", { name: "Hồ sơ" });
    assert.equal(hs.getAttribute("aria-current"), "page");
    for (const c of ["bg-primary-fill", "kieu-body-strong"]) assert.ok(hs.classList.contains(c), `thiếu ${c}`);
    assert.equal(within(panel).getByRole("link", { name: "Học viên" }).getAttribute("aria-current"), null);
  } finally {
    cleanup();
  }
});

test("pending: Đăng xuất đổi chữ + tắt; có lỗi: role=alert nằm sau mục cuối; bấm gọi signOutNow", async () => {
  try {
    let goi = 0;
    const panel = await moMenu({ pending: true, error: "Chưa đăng xuất được.", signOutNow: () => { goi += 1; } });
    const nut = within(panel).getByRole("button", { name: "Đang đăng xuất…" }) as HTMLButtonElement;
    assert.equal(nut.disabled, true);
    assert.equal(within(panel).getByRole("alert").textContent, "Chưa đăng xuất được.");
    assert.equal(panel.lastElementChild, within(panel).getByRole("alert"));
    assert.equal(goi, 0);
  } finally {
    cleanup();
  }
  try {
    let goi = 0;
    const panel = await moMenu({ signOutNow: () => { goi += 1; } });
    await userEvent.click(within(panel).getByRole("button", { name: "Đăng xuất" }));
    assert.equal(goi, 1);
  } finally {
    cleanup();
  }
});

test("không tên người dùng và không mục điều hướng: chỉ còn Đăng xuất, không kẻ thừa", async () => {
  try {
    const panel = await moMenu({ hoTen: null, navItems: [] });
    assert.equal(panel.querySelectorAll("hr").length, 0);
    assert.deepEqual([...panel.children].map((c) => (c.textContent ?? "").trim()), ["Đăng xuất"]);
  } finally {
    cleanup();
  }
});
