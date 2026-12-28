import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Checkbox, Radio, RadioGroup } from "./choice.js";

test("Checkbox: cả hàng nhãn bấm được, cao tối thiểu 44px, ô 20px tô theo --primary", async () => {
  const user = userEvent.setup();
  let bat = false;
  try {
    render(
      <Checkbox
        label="Bắt buộc để cấp chứng nhận"
        checked={bat}
        onChange={(e) => {
          bat = e.target.checked;
        }}
      />,
    );
    const o = screen.getByRole("checkbox", { name: "Bắt buộc để cấp chứng nhận" }) as HTMLInputElement;
    const hang = o.closest("label");
    assert.ok(hang !== null);
    assert.ok(hang.classList.contains("min-h-11"));
    assert.ok(o.classList.contains("size-5"));
    assert.ok(o.classList.contains("accent-primary"));
    await user.click(screen.getByText("Bắt buộc để cấp chứng nhận"));
    assert.equal(bat, true, "bấm vào chữ nhãn phải đổi được ô");
  } finally {
    cleanup();
  }
});

test("Checkbox: lỗi ⇒ aria-invalid + câu lỗi có chữ nối qua aria-describedby; disabled giữ nguyên", () => {
  try {
    render(<Checkbox label="Đồng ý" error="Cần đồng ý để tiếp tục." disabled />);
    const o = screen.getByRole("checkbox", { name: "Đồng ý" }) as HTMLInputElement;
    const loi = screen.getByRole("alert");
    assert.equal(loi.textContent, "Cần đồng ý để tiếp tục.");
    assert.equal(o.getAttribute("aria-invalid"), "true");
    assert.equal(o.getAttribute("aria-describedby"), loi.id);
    assert.equal(o.disabled, true);
  } finally {
    cleanup();
  }
});

test("RadioGroup: fieldset + legend, tên nhóm là legend; Radio là input gốc có nhãn", async () => {
  const user = userEvent.setup();
  let chon = "";
  try {
    render(
      <RadioGroup legend="Danh xưng">
        <Radio
          name="dx"
          label="Anh"
          value="anh"
          checked={chon === "anh"}
          onChange={() => {
            chon = "anh";
          }}
        />
        <Radio
          name="dx"
          label="Chị"
          value="chi"
          checked={chon === "chi"}
          onChange={() => {
            chon = "chi";
          }}
        />
      </RadioGroup>,
    );
    const nhom = screen.getByRole("group", { name: "Danh xưng" });
    assert.equal(nhom.tagName, "FIELDSET");
    assert.equal(nhom.querySelector("legend")?.textContent, "Danh xưng");
    const anh = screen.getByRole("radio", { name: "Anh" }) as HTMLInputElement;
    assert.equal(anh.type, "radio");
    assert.ok(anh.closest("label")?.classList.contains("min-h-11"));
    assert.ok(anh.classList.contains("size-5") && anh.classList.contains("accent-primary"));
    await user.click(screen.getByText("Anh"));
    assert.equal(chon, "anh");
  } finally {
    cleanup();
  }
});

test("RadioGroup: gợi ý nối vào nhóm; có lỗi thì lỗi thay gợi ý, nhóm aria-invalid", () => {
  try {
    const { rerender } = render(
      <RadioGroup legend="Kết quả" hint="Chọn một.">
        <Radio name="kq" label="Đạt" />
      </RadioGroup>,
    );
    const nhom = screen.getByRole("group", { name: "Kết quả" });
    assert.equal(nhom.getAttribute("aria-describedby"), screen.getByText("Chọn một.").id);
    assert.equal(nhom.getAttribute("aria-invalid"), null);
    rerender(
      <RadioGroup legend="Kết quả" hint="Chọn một." error="Chọn Đạt hoặc Cần nộp lại">
        <Radio name="kq" label="Đạt" />
      </RadioGroup>,
    );
    const loi = screen.getByRole("alert");
    assert.equal(loi.textContent, "Chọn Đạt hoặc Cần nộp lại");
    assert.equal(nhom.getAttribute("aria-describedby"), loi.id);
    assert.equal(nhom.getAttribute("aria-invalid"), "true");
    assert.ok(screen.queryByText("Chọn một.") === null, "lỗi thay chỗ gợi ý");
  } finally {
    cleanup();
  }
});

test("RadioGroup: fieldset disabled khoá cả Radio và đổi chữ nhãn sang màu disabled", () => {
  try {
    render(
      <RadioGroup legend="Danh xưng" disabled>
        <Radio name="dx" label="Anh" />
      </RadioGroup>,
    );
    const anh = screen.getByRole("radio", { name: "Anh" }) as HTMLInputElement;
    assert.equal(anh.matches(":disabled"), true);
    assert.ok(anh.closest("label")?.className.includes("has-[:disabled]:cursor-not-allowed"));
    assert.ok(anh.closest("label")?.className.includes("has-[:disabled]:text-text-disabled"));
  } finally {
    cleanup();
  }
});

test("RadioGroup: legendTone mặc định đậm màu chữ chính; 'quiet' là chữ thường màu phụ", async () => {
  try {
    const { rerender } = render(<RadioGroup legend="Danh xưng"><Radio name="x" value="a" label="A" /></RadioGroup>);
    let legend = document.querySelector("legend")!;
    assert.ok(legend.classList.contains("font-semibold") && legend.classList.contains("text-foreground"));
    rerender(<RadioGroup legend="Danh xưng" legendTone="quiet"><Radio name="x" value="a" label="A" /></RadioGroup>);
    legend = document.querySelector("legend")!;
    assert.ok(!legend.classList.contains("font-semibold") && legend.classList.contains("text-text-secondary"));
  } finally {
    cleanup();
  }
});
