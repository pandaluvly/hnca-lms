import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { cleanup, render, screen } from "@testing-library/react";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { AppShell } from "./AppShell.js";

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const readAppFile = (path: string) => readFileSync(resolve(appRoot, path), "utf8");

function renderShell() {
  const router = {
    replace: () => {},
    push: () => {},
    refresh: () => {},
    back: () => {},
    forward: () => {},
    prefetch: () => {},
  } as unknown as AppRouterInstance;
  return render(
    <AppRouterContext.Provider value={router}>
      <PathnameContext.Provider value="/lop-cua-toi/12">
        <AppShell hoTen="Panda" roles={["student"]}>
          <div data-testid="page-content" />
        </AppShell>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
  );
}

test("safe-area requires viewportFit cover", () => {
  const source = readAppFile("app/layout.tsx");
  assert.match(source, /export const viewport: Viewport = \{[^}]*viewportFit: "cover"[^}]*\}/);
});

test("AppShell reserves bottom-nav height, safe-area, and breathing room for content", () => {
  renderShell();
  const contentFrame = screen.getByTestId("page-content").parentElement;
  assert.ok(contentFrame);
  assert.match(
    contentFrame.parentElement?.className ?? "",
    /pb-\[calc\(var\(--bottom-nav-height\)\+env\(safe-area-inset-bottom\)\+24px\)\]/,
  );
  assert.match(contentFrame.parentElement?.className ?? "", /lg:pb-0/);
  cleanup();
});

test("max-width container is inside the shell content frame, not around navigation", () => {
  renderShell();
  const contentFrame = screen.getByTestId("page-content").parentElement;
  assert.ok(contentFrame);
  assert.match(contentFrame.className, /max-w-\[var\(--hnca-khung-trang\)\]/);
  assert.doesNotMatch(contentFrame.parentElement?.className ?? "", /max-w-/);
  cleanup();
});

test("primary Button hover uses the primary-hover token, not a brightness filter", () => {
  const source = readAppFile("components/ui/button.tsx");
  assert.match(source, /variant: "primary", tat: false, class: "bg-primary text-primary-foreground hover:bg-primary-ink"/);
  assert.doesNotMatch(source, /variant: "primary"[^\n]*brightness/);
});

test("globals nạp token sinh và ánh xạ họ chữ, bóng, đường cong qua Tailwind theme", () => {
  const source = readAppFile("app/globals.css");
  const token = readAppFile("app/tokens.generated.css");
  assert.match(source, /@import "\.\/tokens\.generated\.css";/);
  assert.match(token, /--font-family-body: "Inter", system-ui, -apple-system, "Segoe UI", sans-serif;/);
  assert.match(token, /--font-family-heading: "Be Vietnam Pro", Arial, sans-serif;/);
  assert.match(source, /--font-sans: var\(--font-family-body\);/);
  assert.match(source, /--font-heading: var\(--font-family-heading\);/);
  assert.match(token, new RegExp("--color-primary-ink: " + "#" + "1d4ed8;"));
  for (const bac of ["1", "2", "3"]) assert.match(source, new RegExp(`--shadow-elevation-${bac}: var\\(--elevation-${bac}\\);`));
  for (const duong of ["standard", "enter", "exit"]) assert.match(source, new RegExp(`--ease-${duong}: var\\(--motion-easing-${duong}\\);`));
});
