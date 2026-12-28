import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, render, screen } from "@testing-library/react";
import { InlineAlert, type AlertTone } from "./alert.js";

const KY: Record<AlertTone, { role: "alert" | "status"; lop: string[] }> = {
  info: { role: "status", lop: ["bg-primary-fill", "text-primary"] },
  success: { role: "status", lop: ["bg-success-fill", "text-success-ink"] },
  warning: { role: "status", lop: ["bg-warning-fill", "text-warning-ink"] },
  danger: { role: "alert", lop: ["bg-danger-fill", "text-danger-ink"] },
};

for (const tone of Object.keys(KY) as AlertTone[]) {
  test(`InlineAlert ${tone}: role ${KY[tone].role}, cặp nền -fill + chữ cùng tông, icon ẩn khỏi trình đọc, có chữ`, () => {
    try {
      render(<InlineAlert tone={tone}>Nội dung {tone}</InlineAlert>);
      const khoi = screen.getByRole(KY[tone].role);
      assert.equal(khoi.textContent, `Nội dung ${tone}`);
      for (const lop of KY[tone].lop) assert.ok(khoi.classList.contains(lop), `thiếu lớp ${lop}`);
      assert.ok(khoi.classList.contains("rounded-[var(--radius)]"));
      const icon = khoi.querySelector("svg");
      assert.ok(icon !== null, "thiếu icon");
      assert.equal(icon.getAttribute("aria-hidden"), "true");
      assert.equal(screen.queryAllByRole(KY[tone].role === "alert" ? "status" : "alert").length, 0);
    } finally {
      cleanup();
    }
  });
}

test("InlineAlert: có tiêu đề thì tiêu đề đậm đứng trên nội dung", () => {
  try {
    render(
      <InlineAlert tone="warning" title="Sắp hết hạn">
        Còn 2 ngày.
      </InlineAlert>,
    );
    const khoi = screen.getByRole("status");
    assert.equal(screen.getByText("Sắp hết hạn").className.includes("font-semibold"), true);
    assert.equal(khoi.textContent, "Sắp hết hạnCòn 2 ngày.");
  } finally {
    cleanup();
  }
});

test("InlineAlert: ref và props HTML (tabIndex, id) đi tới khối gốc", () => {
  try {
    let giu: HTMLDivElement | null = null;
    render(
      <InlineAlert
        tone="danger"
        ref={(el) => {
          giu = el;
        }}
        tabIndex={-1}
        id="tom-tat"
      >
        Lỗi
      </InlineAlert>,
    );
    const khoi = screen.getByRole("alert");
    assert.equal(giu, khoi);
    assert.equal(khoi.getAttribute("tabindex"), "-1");
    assert.equal(khoi.id, "tom-tat");
  } finally {
    cleanup();
  }
});

test("InlineAlert: warning và danger cùng hình tròn có chấm than (cùng icon), ô icon 20px; info và success là hình khác", () => {
  try {
    const lopIcon = (tone: AlertTone): string => {
      render(<InlineAlert tone={tone}>x</InlineAlert>);
      const icon = screen.getByRole(KY[tone].role).querySelector("svg")!;
      assert.ok(icon.classList.contains("size-5"), `icon ${tone} phải cao 20px (size-5)`);
      const lop = Array.from(icon.classList).filter((cls) => cls.startsWith("lucide-")).join(" ");
      cleanup();
      return lop;
    };
    const canhBao = lopIcon("warning");
    const nguyHiem = lopIcon("danger");
    assert.ok(canhBao.includes("lucide-circle-alert"), `warning phải là hình tròn chấm than, thực tế: ${canhBao}`);
    assert.equal(canhBao, nguyHiem);
    assert.notEqual(lopIcon("info"), canhBao);
    assert.notEqual(lopIcon("success"), canhBao);
  } finally {
    cleanup();
  }
});
