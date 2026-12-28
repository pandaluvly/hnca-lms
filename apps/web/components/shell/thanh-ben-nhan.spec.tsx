/**
 * Thanh bên desktop: icon 20px, nhãn theo cỡ thân của khu, mục đang chọn đậm hơn một bậc kèm nền.
 * Tab dưới mobile giữ icon 16px và nhãn caption.
 *
 * jsdom không dựng layout — khoá bằng class thật (cùng cách `bottom-nav-nhan.spec.tsx`).
 */

import assert from "node:assert/strict";
import test from "node:test";
import type { ReactElement } from "react";
import { cleanup, screen, within } from "@testing-library/react";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { renderWithRouter } from "../../test/kit.js";
import { AppShell } from "./AppShell.js";

function renderShell(ui: ReactElement, pathname: string) {
  return renderWithRouter(<PathnameContext.Provider value={pathname}>{ui}</PathnameContext.Provider>);
}

const cacLop = (el: Element) => (el.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);

async function voiShell(roles: string[], pathname: string, kiem: () => void) {
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ success: true, next_cursor: null, unread_count: 0, data: [] }), {
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch;
  try {
    renderShell(
      <AppShell hoTen="Panda" roles={roles}>
        {null}
      </AppShell>,
      pathname,
    );
    kiem();
  } finally {
    globalThis.fetch = original;
    cleanup();
  }
}

const KHU: ReadonlyArray<readonly [string, string[], string]> = [
  ["học viên", ["student"], "/lop-cua-toi/12/lich-hoc"],
  ["giảng viên", ["trainer"], "/giang-vien"],
  ["quản trị", ["academic_admin"], "/quan-tri/lop"],
];

for (const [ten, roles, pathname] of KHU) {
  test(`thanh bên ${ten}: icon size-5, nhãn thường kieu-than không font-medium, mục đang chọn kieu-than-strong + bg-primary-fill`, async () => {
    await voiShell(roles, pathname, () => {
      const sidebar = screen.getByRole("navigation", { name: "Điều hướng chính trên desktop" });
      const links = within(sidebar).getAllByRole("link");
      const dangChon = links.filter((l) => l.getAttribute("aria-current") === "page");
      const thuong = links.filter((l) => l.getAttribute("aria-current") !== "page");
      assert.ok(dangChon.length >= 1, "phải có mục đang chọn");
      assert.ok(thuong.length >= 1, "phải có mục thường");

      for (const link of links) {
        const nhan = link.textContent ?? "";
        const icon = link.querySelector("svg");
        assert.ok(icon, `${nhan}: thiếu icon`);
        const lopIcon = cacLop(icon);
        assert.ok(lopIcon.includes("size-5"), `${nhan}: icon phải size-5, có "${lopIcon.join(" ")}"`);
        assert.ok(!lopIcon.includes("size-4"), `${nhan}: icon không được size-4`);
        const lop = cacLop(link);
        assert.ok(!lop.includes("font-medium"), `${nhan}: thanh bên không dùng font-medium`);
        assert.ok(lop.includes("min-h-11"), `${nhan}: dòng cao 44`);
        assert.ok(lop.includes("gap-2.5"), `${nhan}: icon cách nhãn 10`);
        assert.ok(lop.includes("px-3"), `${nhan}: đệm trái 12`);
      }
      for (const link of thuong) {
        const lop = cacLop(link);
        assert.ok(lop.includes("kieu-than"), `${link.textContent}: thiếu kieu-than`);
        assert.ok(!lop.includes("kieu-than-strong"), `${link.textContent}: mục thường không đậm`);
        assert.ok(!lop.includes("bg-primary-fill"), `${link.textContent}: mục thường không có nền`);
      }
      for (const link of dangChon) {
        const lop = cacLop(link);
        assert.ok(lop.includes("kieu-than-strong"), `${link.textContent}: thiếu kieu-than-strong`);
        assert.ok(!lop.includes("kieu-than"), `${link.textContent}: mục chọn chỉ một kiểu chữ`);
        assert.ok(lop.includes("bg-primary-fill"), `${link.textContent}: thiếu nền`);
        assert.ok(lop.includes("text-primary"), `${link.textContent}: thiếu màu primary`);
      }
    });
  });
}

test("tab dưới học viên vẫn icon size-4, nhãn kieu-caption + font-medium, không dùng kieu-than", async () => {
  await voiShell(["student"], "/lop-cua-toi/12/lich-hoc", () => {
    const nav = screen.getByRole("navigation", { name: "Điều hướng chính" });
    const links = within(nav).getAllByRole("link");
    assert.equal(links.filter((l) => !l.hasAttribute("data-chi-tu-md")).length, 3, "ở 390 chỉ ba tab");
    for (const link of links) {
      const nhan = link.textContent ?? "";
      const lopIcon = cacLop(link.querySelector("svg")!);
      assert.ok(lopIcon.includes("size-4"), `${nhan}: icon tab dưới phải size-4`);
      assert.ok(!lopIcon.includes("size-5"), `${nhan}: icon tab dưới không size-5`);
      const lop = cacLop(link);
      assert.ok(lop.includes("kieu-caption"), `${nhan}: thiếu kieu-caption`);
      assert.ok(lop.includes("font-medium"), `${nhan}: thiếu font-medium`);
      assert.ok(!lop.includes("kieu-than") && !lop.includes("kieu-than-strong"), `${nhan}: tab dưới không dùng kieu-than`);
    }
  });
});

test("thanh bên desktop như Figma 213:432: rộng 232 (lg:w-58), đệm ngang 12, đệm trên 20", async () => {
  await voiShell(["student"], "/lop-cua-toi/12", () => {
    const lop = cacLop(screen.getByRole("navigation", { name: "Điều hướng chính trên desktop" }));
    assert.ok(lop.includes("lg:w-58"), `có "${lop.join(" ")}"`);
    assert.ok(!lop.includes("lg:w-56"));
    for (const c of ["lg:px-3", "lg:pt-5"]) assert.ok(lop.includes(c), `thiếu ${c}`);
    for (const c of ["lg:px-2", "lg:py-4"]) assert.ok(!lop.includes(c), `còn ${c} đè đệm Figma`);
  });
});
