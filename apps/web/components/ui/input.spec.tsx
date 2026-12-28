import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, render, screen } from "@testing-library/react";
import { Input, Textarea } from "./input.js";

test("Input: nhãn luôn hiện và gắn vào ô bằng htmlFor", () => {
  try {
    render(<Input label="Số điện thoại" />);
    const o = screen.getByLabelText("Số điện thoại");
    assert.equal(o.tagName, "INPUT");
    const nhan = screen.getByText("Số điện thoại");
    assert.equal(nhan.tagName, "LABEL");
    assert.equal(nhan.getAttribute("for"), o.id);
    assert.notEqual(o.id, "");
  } finally {
    cleanup();
  }
});

test("Input: gợi ý nối vào ô qua aria-describedby; chưa lỗi thì không aria-invalid", () => {
  try {
    render(<Input label="Email" hint="Dùng để nhận thông báo." />);
    const o = screen.getByLabelText("Email");
    const goiY = screen.getByText("Dùng để nhận thông báo.");
    assert.equal(o.getAttribute("aria-describedby"), goiY.id);
    assert.equal(o.getAttribute("aria-invalid"), null);
  } finally {
    cleanup();
  }
});

test("Input: có lỗi ⇒ aria-invalid, câu lỗi thay gợi ý, có chữ và role alert, nối qua aria-describedby", () => {
  try {
    render(<Input label="Email" hint="Dùng để nhận thông báo." error="Email chưa đúng định dạng." />);
    const o = screen.getByLabelText("Email");
    const loi = screen.getByRole("alert");
    assert.equal(loi.textContent, "Email chưa đúng định dạng.");
    assert.equal(o.getAttribute("aria-invalid"), "true");
    assert.equal(o.getAttribute("aria-describedby"), loi.id);
    assert.ok(screen.queryByText("Dùng để nhận thông báo.") === null, "lỗi thay chỗ gợi ý");
  } finally {
    cleanup();
  }
});

test("Input: aria-describedby do nơi dùng truyền đứng trước id của dòng phụ; id truyền vào được giữ", () => {
  try {
    render(<Input label="Điểm" id="score" aria-describedby="ngoai" error="Điểm quá lớn." />);
    const o = screen.getByLabelText("Điểm");
    assert.equal(o.id, "score");
    assert.equal(o.getAttribute("aria-describedby"), "ngoai score-error");
  } finally {
    cleanup();
  }
});

test("Input: disabled dùng token nền/chữ/viền tắt (surface-disabled, text-on-disabled, border-disabled), không opacity lẻ; ô cao tối thiểu 48px, không tắt outline", () => {
  try {
    render(<Input label="Tên" disabled />);
    const o = screen.getByLabelText("Tên") as HTMLInputElement;
    assert.equal(o.disabled, true);
    for (const lop of [
      "min-h-[var(--hnca-control-md)]",
      "bg-card",
      "border-border-control",
      "disabled:bg-surface-disabled",
      "disabled:text-text-on-disabled",
      "disabled:border-border-disabled",
      "disabled:cursor-not-allowed",
      "focus-visible:border-primary",
      "aria-invalid:border-danger-ink",
    ]) {
      assert.ok(o.classList.contains(lop), `thiếu lớp ${lop}`);
    }
    assert.ok(!o.className.split(" ").some((lop) => lop.includes("opacity-") || lop.startsWith("outline")), "không opacity lẻ, không đụng outline");
  } finally {
    cleanup();
  }
});

test("Input: ref chuyển được vào ô, props khác (type, inputMode) đi tới phần tử gốc", () => {
  try {
    let giu: HTMLInputElement | null = null;
    render(
      <Input
        label="Mốc"
        ref={(el) => {
          giu = el;
        }}
        inputMode="numeric"
        type="tel"
      />,
    );
    const o = screen.getByLabelText("Mốc");
    assert.equal(giu, o);
    assert.equal(o.getAttribute("inputmode"), "numeric");
    assert.equal(o.getAttribute("type"), "tel");
  } finally {
    cleanup();
  }
});

test("Textarea: cùng luật nhãn/lỗi với Input, cao tối thiểu 96px và kéo giãn dọc", () => {
  try {
    render(<Textarea label="Nhận xét" error="Nhận xét là bắt buộc." />);
    const o = screen.getByLabelText("Nhận xét");
    assert.equal(o.tagName, "TEXTAREA");
    assert.equal(o.getAttribute("aria-invalid"), "true");
    assert.equal(o.getAttribute("aria-describedby"), screen.getByRole("alert").id);
    for (const lop of ["min-h-24", "resize-y"]) assert.ok(o.classList.contains(lop), `thiếu lớp ${lop}`);
  } finally {
    cleanup();
  }
});

test("Textarea: disabled và không lỗi ⇒ không aria-invalid, không aria-describedby", () => {
  try {
    render(<Textarea label="Ghi chú" disabled />);
    const o = screen.getByLabelText("Ghi chú") as HTMLTextAreaElement;
    assert.equal(o.disabled, true);
    assert.equal(o.getAttribute("aria-invalid"), null);
    assert.equal(o.getAttribute("aria-describedby"), null);
  } finally {
    cleanup();
  }
});
