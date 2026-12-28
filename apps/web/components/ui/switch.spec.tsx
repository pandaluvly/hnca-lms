import assert from "node:assert/strict";
import test from "node:test";
import { useState } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Switch } from "./switch.js";

function CoTrangThai({ dau = false, onDoi = () => {} }: { dau?: boolean; onDoi?: (next: boolean) => void }) {
  const [bat, setBat] = useState(dau);
  return (
    <Switch
      label="Cho phép học viên hỏi Bé Thông"
      hint="Tắt thì học viên vẫn nhận nhắc lịch."
      checked={bat}
      onCheckedChange={(next) => {
        onDoi(next);
        setBat(next);
      }}
    />
  );
}

test("Switch: role=switch, tên từ nhãn, aria-checked theo checked, gợi ý nối aria-describedby, vùng bấm ≥ 44px", () => {
  try {
    render(<CoTrangThai />);
    const sw = screen.getByRole("switch", { name: "Cho phép học viên hỏi Bé Thông" });
    assert.equal(sw.getAttribute("aria-checked"), "false");
    assert.equal(sw.getAttribute("type"), "button");
    assert.ok(sw.classList.contains("min-h-11"));
    const goiY = screen.getByText("Tắt thì học viên vẫn nhận nhắc lịch.");
    assert.equal(sw.getAttribute("aria-describedby"), goiY.id);
  } finally {
    cleanup();
  }
});

test("Switch: bấm, Space, Enter và bấm vào nhãn đều đổi trạng thái; chữ trạng thái đổi theo", async () => {
  const user = userEvent.setup();
  const lan: boolean[] = [];
  try {
    render(<CoTrangThai onDoi={(next) => lan.push(next)} />);
    const sw = screen.getByRole("switch");
    assert.ok(screen.getByText("Đang tắt"));
    await act(async () => { await user.click(sw); });
    assert.equal(sw.getAttribute("aria-checked"), "true");
    assert.ok(screen.getByText("Đang bật"));
    await act(async () => { sw.focus(); await user.keyboard(" "); });
    assert.equal(sw.getAttribute("aria-checked"), "false");
    await act(async () => { await user.keyboard("{Enter}"); });
    assert.equal(sw.getAttribute("aria-checked"), "true");
    await act(async () => { await user.click(screen.getByText("Cho phép học viên hỏi Bé Thông")); });
    assert.equal(sw.getAttribute("aria-checked"), "false");
    assert.deepEqual(lan, [true, false, true, false]);
  } finally {
    cleanup();
  }
});

test("Switch: trạng thái nói bằng vị trí núm và chữ, không chỉ màu; chữ trạng thái không lặp vào tên", () => {
  try {
    const { rerender } = render(<Switch aria-label="Hiện khoá" checked={false} onCheckedChange={() => {}} />);
    const sw = screen.getByRole("switch", { name: "Hiện khoá" });
    const truot = sw.querySelector('[data-slot="duong-truot"]');
    const num = sw.querySelector('[data-slot="num"]');
    assert.ok(truot !== null && num !== null);
    assert.ok(truot.classList.contains("bg-text-tertiary"), "tắt: nền đủ tương phản, không phải bg-muted gần trắng");
    assert.ok(num.classList.contains("left-0.5"));
    rerender(<Switch aria-label="Hiện khoá" checked onCheckedChange={() => {}} stateLabels={{ on: "Đang hiện", off: "Đang ẩn" }} />);
    assert.ok(truot.classList.contains("bg-primary"));
    assert.ok(num.classList.contains("left-[22px]"));
    assert.equal(screen.getByText("Đang hiện").getAttribute("aria-hidden"), "true");
  } finally {
    cleanup();
  }
});

test("Switch: busy ⇒ khoá + aria-busy, bấm không gọi onCheckedChange; disabled cũng khoá", async () => {
  const user = userEvent.setup();
  let goi = 0;
  try {
    const { rerender } = render(<Switch label="Hỏi Bé Thông" checked busy onCheckedChange={() => { goi += 1; }} />);
    const sw = screen.getByRole("switch") as HTMLButtonElement;
    assert.equal(sw.disabled, true);
    assert.equal(sw.getAttribute("aria-busy"), "true");
    await act(async () => { await user.click(sw); });
    rerender(<Switch label="Hỏi Bé Thông" checked disabled onCheckedChange={() => { goi += 1; }} />);
    assert.equal(sw.disabled, true);
    assert.equal(sw.getAttribute("aria-busy"), null);
    await act(async () => { await user.click(sw); });
    assert.equal(goi, 0);
    const duong = sw.querySelector('[data-slot="duong-truot"]')!;
    for (const lop of ["bg-surface-disabled", "ring-border-disabled"]) assert.ok(duong.classList.contains(lop), `đường trượt tắt thiếu ${lop}`);
    assert.ok(!duong.classList.contains("bg-primary"));
    assert.ok(sw.classList.contains("text-text-disabled"), "tắt hẳn: chữ trạng thái màu tắt");
    assert.ok(!sw.className.includes("opacity-"), "không làm mờ cả nút");
    rerender(<Switch label="Hỏi Bé Thông" checked busy onCheckedChange={() => {}} />);
    assert.ok(sw.querySelector('[data-slot="duong-truot"]')!.classList.contains("bg-primary"), "đang gửi vẫn mang màu bật, không đổi sang xám");
    assert.ok(sw.classList.contains("text-foreground") && !sw.className.includes("text-disabled"), "đang gửi: chữ giữ màu bật, không xám");
  } finally {
    cleanup();
  }
});

test("Switch: lỗi ⇒ aria-invalid + câu lỗi role=alert thay gợi ý, nối aria-describedby", () => {
  try {
    render(<Switch label="Hỏi Bé Thông" hint="Gợi ý" error="Chưa lưu được." checked={false} onCheckedChange={() => {}} />);
    const sw = screen.getByRole("switch");
    const loi = screen.getByRole("alert");
    assert.equal(loi.textContent, "Chưa lưu được.");
    assert.equal(sw.getAttribute("aria-invalid"), "true");
    assert.equal(sw.getAttribute("aria-describedby"), loi.id);
    assert.ok(screen.queryByText("Gợi ý") === null, "có lỗi thì không hiện gợi ý");
  } finally {
    cleanup();
  }
});
