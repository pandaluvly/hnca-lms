/**
 * Thanh tab dưới của học viên ở 390px: ba nhãn nằm một dòng và icon thẳng hàng.
 *
 * jsdom không dựng layout — khoá bằng class thật (cùng cách `touch-targets.spec.tsx`): nhãn không
 * được xuống dòng (`truncate` = nowrap + ellipsis khi màn quá hẹp), mục co được (`min-w-0`) và
 * khoảng đệm ngang đủ nhỏ để nhãn dài nhất vừa 1/6 của 390px.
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

test("bottom nav học viên: ba tab ở 390 (mục còn lại chỉ từ 768), mọi nhãn một dòng, vùng chạm ≥44px", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ success: true, next_cursor: null, unread_count: 0, data: [] }), {
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch;
  try {
    renderShell(
      <AppShell hoTen="Panda" roles={["student"]}>
        {null}
      </AppShell>,
      "/lop-cua-toi/12",
    );
    const nav = screen.getByRole("navigation", { name: "Điều hướng chính" });
    const links = within(nav).getAllByRole("link");
    assert.equal(links.filter((l) => !l.hasAttribute("data-chi-tu-md")).length, 3, "ở 390 chỉ ba tab");
    for (const link of links) {
      const name = link.textContent ?? "";
      const label = link.querySelector("span");
      assert.ok(label, `${name}: thiếu nhãn`);
      assert.match(label.className, /\btruncate\b/, `${name}: nhãn phải một dòng, có "${label.className}"`);
      assert.match(label.className, /\bmax-w-full\b/, `${name}: nhãn phải bị chặn theo bề ngang mục`);
      assert.match(link.className, /\bmin-w-0\b/, `${name}: mục phải co được, có "${link.className}"`);
      assert.doesNotMatch(link.className, /\bpx-2\b/, `${name}: đệm ngang px-2 làm nhãn dài xuống dòng ở 390px`);
      assert.match(link.className, /\bmin-h-11\b/, `${name}: vùng chạm`);
    }
  } finally {
    globalThis.fetch = original;
    cleanup();
  }
});

test("§42 gạch 20(a): tab dưới đang chọn có nền (không chỉ đổi màu chữ); tab khác không có nền", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ success: true, next_cursor: null, unread_count: 0, data: [] }), {
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch;
  try {
    renderShell(
      <AppShell hoTen="Panda" roles={["student"]}>
        {null}
      </AppShell>,
      "/lop-cua-toi/12/lich-hoc",
    );
    const nav = screen.getByRole("navigation", { name: "Điều hướng chính" });
    const links = within(nav).getAllByRole("link");
    const dangChon = links.filter((link) => link.getAttribute("aria-current") === "page");
    assert.equal(dangChon.length, 1);
    assert.equal(dangChon[0]!.textContent, "Lịch học");
    assert.match(dangChon[0]!.className, /\bbg-primary-fill\b/);
    for (const link of links.filter((l) => l.getAttribute("aria-current") !== "page")) {
      assert.doesNotMatch(link.className, /\bbg-primary-fill\b/, link.textContent ?? "");
    }
  } finally {
    globalThis.fetch = original;
    cleanup();
  }
});
