/**
 * Chuyển trang trong `AppShell`: chỉ khung nội dung dựng lại khi đổi đường dẫn, topbar và hai
 * thanh nav giữ nguyên (`.ai/DC-web-hieu-ung-chuyen.md`); hiệu ứng vào nằm ở nhánh ready của page.
 */

import assert from "node:assert/strict";
import test from "node:test";
import type { ReactElement } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { AppShell } from "./AppShell.js";

const ENTER = "hn-vao-khoi";

function stubNotifications() {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ success: true, next_cursor: null, unread_count: 0, data: [] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch;
}

const router = {
  replace: () => {},
  push: () => {},
  refresh: () => {},
  back: () => {},
  forward: () => {},
  prefetch: () => {},
} as unknown as AppRouterInstance;

function shellAt(pathname: string): ReactElement {
  return (
    <AppRouterContext.Provider value={router}>
      <PathnameContext.Provider value={pathname}>
        <AppShell hoTen="Học viên" roles={["student"]}>
          <p data-testid="noi-dung">Nội dung {pathname}</p>
        </AppShell>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
}

function chromeElements(): HTMLElement[] {
  return [
    ...document.querySelectorAll<HTMLElement>("header"),
    screen.getByRole("navigation", { name: "Điều hướng chính" }),
    screen.getByRole("navigation", { name: "Điều hướng chính trên desktop", hidden: true }),
  ];
}

test("khung nội dung không tự chạy hiệu ứng vào (hiệu ứng thuộc nhánh ready của page); header và hai nav cũng không", async () => {
  stubNotifications();
  render(shellAt("/lop-cua-toi"));
  await waitFor(() => screen.getByTestId("noi-dung"));
  const frame = screen.getByTestId("noi-dung").closest("[data-page-content]");
  assert.ok(frame, "nội dung trang phải nằm trong khung data-page-content");
  assert.ok(!frame.classList.contains(ENTER), "khung không được mang hiệu ứng vào: nó chỉ làm mờ skeleton lúc đổi route");
  assert.ok(frame.closest(`.${ENTER}`) === null);
  for (const chrome of chromeElements()) {
    assert.ok(chrome.closest(`.${ENTER}`) === null, `${chrome.tagName} không được nằm trong khối hiệu ứng`);
    assert.ok(chrome.querySelector(`.${ENTER}`) === null, `${chrome.tagName} không được chứa khối hiệu ứng`);
  }
});

test("đổi pathname: header và nav giữ nguyên node, khung nội dung được dựng lại", async () => {
  stubNotifications();
  const { rerender } = render(shellAt("/lop-cua-toi"));
  await waitFor(() => screen.getByTestId("noi-dung"));
  const before = { chrome: chromeElements(), frame: screen.getByTestId("noi-dung").closest("[data-page-content]") };
  assert.ok(before.frame);

  rerender(shellAt("/thong-bao"));
  await waitFor(() => assert.match(screen.getByTestId("noi-dung").textContent ?? "", /\/thong-bao/));

  const after = chromeElements();
  assert.equal(after.length, before.chrome.length);
  after.forEach((element, index) => assert.ok(element === before.chrome[index], "chrome bị dựng lại khi đổi route"));
  assert.ok(screen.getByTestId("noi-dung").closest("[data-page-content]") !== before.frame, "khung nội dung phải được dựng lại khi đổi route");
});

test("mục nav đổi nền/màu bằng transition --motion-duration-fast ở cả sidebar và tab dưới", async () => {
  stubNotifications();
  render(shellAt("/lop-cua-toi"));
  await waitFor(() => screen.getByTestId("noi-dung"));
  const links = chromeElements()
    .filter((element) => element.tagName === "NAV")
    .flatMap((nav) => [...nav.querySelectorAll("a")]);
  assert.ok(links.length >= 8, "phải soi cả hai thanh nav");
  for (const link of links) {
    assert.match(link.className, /transition-\[[^\]]*color[^\]]*background-color[^\]]*\]/, link.textContent ?? "");
    assert.match(link.className, /duration-\[var\(--motion-duration-fast\)\]/);
    assert.match(link.className, /ease-standard/);
  }
});
