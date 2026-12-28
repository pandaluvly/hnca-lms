import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { AppShell } from "../../components/shell/AppShell.js";
import { renderWithRouter } from "../../test/kit.js";
import ShellError from "./error.js";

function stubNotifications() {
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({ success: true, next_cursor: null, unread_count: 0, data: [] }),
      { headers: { "Content-Type": "application/json" } },
    )) as typeof fetch;

  return () => {
    globalThis.fetch = original;
  };
}

test("shell error thử lại đúng một lần và không làm lộ chi tiết lỗi", async () => {
  let resetCalls = 0;
  render(<ShellError error={new Error("SECRET-xyz")} reset={() => void (resetCalls += 1)} />);
  try {
    assert.equal(screen.getByText("Đã có lỗi xảy ra").textContent, "Đã có lỗi xảy ra");
    assert.equal(screen.queryAllByText(/SECRET-xyz/).length, 0);
    await userEvent.click(screen.getByRole("button", { name: "Thử lại" }));
    assert.equal(resetCalls, 1);
  } finally {
    cleanup();
  }
});

test("shell error trong AppShell chỉ render một main landmark", () => {
  const restoreFetch = stubNotifications();
  try {
    renderWithRouter(
      <PathnameContext.Provider value="/lop-cua-toi">
        <AppShell hoTen="Panda" roles={["student"]}>
          <ShellError error={new Error("SECRET-xyz")} reset={() => {}} />
        </AppShell>
      </PathnameContext.Provider>,
    );

    assert.equal(screen.getAllByRole("main").length, 1);
  } finally {
    restoreFetch();
    cleanup();
  }
});
