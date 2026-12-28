import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, render, screen } from "@testing-library/react";
import { toneClass, type Tone } from "@/lib/status";
import { Badge } from "./badge.js";

test("Chip trạng thái: pill, đệm 4/10, kieu-caption + Medium, luôn có chữ", () => {
  render(<Badge badge={{ label: "Đang học", tone: "success" }} />);
  try {
    const chip = screen.getByText("Đang học");
    for (const cls of ["rounded-[var(--radius-pill)]", "px-2.5", "py-1", "kieu-caption", "font-medium"]) {
      assert.ok(chip.classList.contains(cls), `thiếu lớp ${cls}`);
    }
  } finally {
    cleanup();
  }
});

test("năm sắc thái khớp §3.3: nền -fill + chữ đậm; Trung tính = surface-muted + text-tertiary", () => {
  const ky: Record<Tone, string> = {
    neutral: "bg-muted text-text-tertiary",
    primary: "bg-primary-fill text-primary",
    success: "bg-success-fill text-success-ink",
    warning: "bg-warning-fill text-warning-ink",
    danger: "bg-danger-fill text-danger-ink",
  };
  assert.deepEqual(Object.keys(toneClass).sort(), Object.keys(ky).sort());
  for (const tone of Object.keys(ky) as Tone[]) {
    assert.equal(toneClass[tone], ky[tone], tone);
    render(<Badge badge={{ label: `nhãn-${tone}`, tone }} />);
    const chip = screen.getByText(`nhãn-${tone}`);
    for (const cls of ky[tone].split(" ")) assert.ok(chip.classList.contains(cls), `${tone}: thiếu ${cls}`);
    cleanup();
  }
});
