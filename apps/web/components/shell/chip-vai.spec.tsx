/** Chip vai ở thanh trên (`SPEC-giao-dien-phase1 §3.4`): màu theo vai, không dùng màu trạng thái. */
import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, render, screen } from "@testing-library/react";
import type { KhuVuc } from "@/lib/nav";
import { TopBar } from "./TopBar.js";

function renderTopBar(khuVuc: KhuVuc) {
  render(
    <TopBar
      khuVuc={khuVuc}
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
  return { chip: screen.getByTestId("nhan-khu-vuc"), header: screen.getByRole("banner") };
}

const KY_VONG: ReadonlyArray<readonly [KhuVuc, string, readonly string[]]> = [
  ["hoc-vien", "Học viên", ["bg-primary-fill", "text-primary"]],
  ["giang-vien", "Giảng viên", ["bg-muted", "text-text-brand"]],
  ["quan-tri", "Quản trị", ["bg-surface-inverse", "text-white"]],
];

for (const [khu, nhan, mau] of KY_VONG) {
  test(`chip vai ${khu}: bo 6, đệm 3/8, bậc Eyebrow, màu ${mau.join(" ")}`, () => {
    try {
      const { chip } = renderTopBar(khu);
      assert.equal(chip.textContent, nhan);
      for (const cls of ["kieu-label-sm", "uppercase", "rounded-[var(--hnca-radius-chip)]", "px-2", "py-0.75", ...mau]) {
        assert.ok(chip.classList.contains(cls), `thiếu lớp ${cls}: ${chip.className}`);
      }
      assert.ok(!chip.classList.contains("rounded-[var(--radius-pill)]"));
    } finally {
      cleanup();
    }
  });
}

test("không vai nào dùng màu trạng thái (warning/danger/success) cho chip lẫn vạch dưới", () => {
  for (const [khu] of KY_VONG) {
    try {
      const { chip, header } = renderTopBar(khu);
      assert.doesNotMatch(`${chip.className} ${header.className}`, /warning|danger|success/, khu);
    } finally {
      cleanup();
    }
  }
});
