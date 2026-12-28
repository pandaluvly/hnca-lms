import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanup, render, screen } from "@testing-library/react";

test("chưa đặt NEXT_PUBLIC_SUPPORT_PHONE: hộp 'Không vào được?' chỉ sang email, không có link Zalo", async () => {
  delete process.env.NEXT_PUBLIC_SUPPORT_PHONE;
  const { default: LoginPage } = await import("./page.js");
  render(<LoginPage />);
  try {
    const hop = screen.getByText("Không vào được?").parentElement!;
    assert.equal(hop.textContent, "Không vào được?Viết thư tới support@hungnghiepcungai.com, gửi kèm email đã đăng ký để được kiểm tra.");
    assert.equal(screen.getByRole("link", { name: "support@hungnghiepcungai.com" }).getAttribute("href"), "mailto:support@hungnghiepcungai.com");
    assert.equal(document.querySelector('a[href*="zalo.me"]'), null);
  } finally {
    cleanup();
  }
});
