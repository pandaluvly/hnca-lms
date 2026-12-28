/** Link quay lại: bậc Nhãn nút, màu primary, không gạch chân (`SPEC-giao-dien-phase1 §3.2`). */

import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, render, screen } from "@testing-library/react";
import { Breadcrumb } from "./breadcrumb.js";

test("Breadcrumb dùng bậc Nhãn nút + màu primary, không còn cỡ 13px hay gạch chân", () => {
  render(<Breadcrumb href="/lop-cua-toi">Lớp của tôi</Breadcrumb>);
  try {
    const link = screen.getByRole("link", { name: "← Lớp của tôi" });
    assert.ok(link.classList.contains("kieu-label"));
    assert.ok(link.classList.contains("text-primary"));
    assert.ok(!/text-\[|text-(xs|sm|base)(\s|$)/.test(link.className), link.className);
    assert.ok(!link.classList.contains("underline"), link.className);
  } finally {
    cleanup();
  }
});

test("Breadcrumb: className của chỗ gọi (vùng chạm) đứng trước lớp gốc", () => {
  render(<Breadcrumb href="/x" className="inline-flex min-h-11">Về</Breadcrumb>);
  try {
    assert.equal(screen.getByRole("link").className, "inline-flex min-h-11 kieu-label text-primary");
  } finally {
    cleanup();
  }
});
