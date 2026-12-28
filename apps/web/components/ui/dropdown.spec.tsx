import assert from "node:assert/strict";
import { useState } from "react";
import test from "node:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Dropdown } from "./dropdown.js";

const options = [
  { value: "", label: "Chưa phân công" },
  { value: "11", label: "Nguyễn An" },
  { value: "12", label: "Trần Bình" },
];

function Harness({ initial = "11", disabled = false, onPick }: { initial?: string; disabled?: boolean; onPick?: (value: string) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <div>
      <label htmlFor="nguoi">Người phụ trách</label>
      <Dropdown id="nguoi" value={value} options={options} disabled={disabled} placeholder="Chọn người" onChange={(next) => { onPick?.(next); setValue(next); }} />
      <button type="button">Ô kế tiếp</button>
      <p>ngoài</p>
    </div>
  );
}

// So phần tử DOM bằng `===`: assert.equal in cả cây DOM khi đỏ (xem scripts/check-patterns.sh).
function focusOn(expected: Element, message = "focus sai phần tử"): void {
  assert.ok(document.activeElement === expected, message);
}

const trigger = () => screen.getByRole("button", { name: "Người phụ trách" });

test("ô hiện nhãn dòng đang chọn, không có <select> hiển thị, danh sách đóng", () => {
  const { container } = render(<Harness />);
  try {
    assert.equal(trigger().textContent, "Nguyễn An");
    assert.ok(container.querySelector("select") === null, "không có <select> gốc");
    assert.ok(screen.queryByRole("listbox") === null, "danh sách đóng sẵn");
  } finally { cleanup(); }
});

test("value không khớp dòng nào ⇒ hiện placeholder", () => {
  render(<Harness initial="999" />);
  try {
    assert.equal(trigger().textContent, "Chọn người");
  } finally { cleanup(); }
});

test("ARIA: nút haspopup/expanded/controls, label trỏ vào nút, listbox + option + aria-selected", async () => {
  render(<Harness />);
  try {
    const button = trigger();
    assert.equal(button.getAttribute("type"), "button");
    assert.equal(button.getAttribute("aria-haspopup"), "listbox");
    assert.equal(button.getAttribute("aria-expanded"), "false");
    assert.equal((screen.getByText("Người phụ trách") as HTMLLabelElement).htmlFor, button.id);
    await act(async () => { await userEvent.click(button); });
    const list = screen.getByRole("listbox");
    assert.equal(button.getAttribute("aria-expanded"), "true");
    assert.equal(button.getAttribute("aria-controls"), list.id);
    const rows = screen.getAllByRole("option");
    assert.deepEqual(rows.map((row) => row.textContent), ["Chưa phân công", "Nguyễn An", "Trần Bình"]);
    assert.deepEqual(rows.map((row) => row.getAttribute("aria-selected")), ["false", "true", "false"]);
    assert.ok(rows[1]!.classList.contains("font-semibold"), "dòng đang chọn đậm 600, không chỉ khác màu");
  } finally { cleanup(); }
});

test("danh sách mở XUỐNG dưới ô: render sau ô trong cùng khối, neo top-full cách 4px, rộng bằng ô, cuộn từ 280px", async () => {
  render(<Harness />);
  try {
    const button = trigger();
    await act(async () => { await userEvent.click(button); });
    const list = screen.getByRole("listbox");
    assert.ok(button.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING, "listbox đứng sau nút");
    assert.ok(list.parentElement === button.parentElement, "cùng khối với ô");
    for (const cls of ["top-full", "mt-1", "left-0", "right-0", "max-h-[280px]", "overflow-y-auto", "z-[var(--z-dropdown)]"]) {
      assert.ok(list.classList.contains(cls), `thiếu lớp ${cls}`);
    }
    assert.ok(!list.classList.contains("bottom-full"), "không bao giờ mở lên trên");
  } finally { cleanup(); }
});

test("mở bằng chuột: focus vào dòng đang chọn; bấm dòng khác ⇒ onChange, đóng, focus về ô", async () => {
  const picked: string[] = [];
  render(<Harness onPick={(v) => picked.push(v)} />);
  try {
    await act(async () => { await userEvent.click(trigger()); });
    focusOn(screen.getByRole("option", { name: "Nguyễn An" }));
    await act(async () => { await userEvent.click(screen.getByRole("option", { name: "Trần Bình" })); });
    assert.deepEqual(picked, ["12"]);
    assert.ok(screen.queryByRole("listbox") === null);
    assert.equal(trigger().textContent, "Trần Bình");
    focusOn(trigger());
  } finally { cleanup(); }
});

test("chọn lại đúng giá trị đang chọn ⇒ đóng nhưng không gọi onChange", async () => {
  const picked: string[] = [];
  render(<Harness onPick={(v) => picked.push(v)} />);
  try {
    await act(async () => { await userEvent.click(trigger()); });
    await act(async () => { await userEvent.click(screen.getByRole("option", { name: "Nguyễn An" })); });
    assert.deepEqual(picked, []);
    assert.ok(screen.queryByRole("listbox") === null);
  } finally { cleanup(); }
});

test("bàn phím: ↓ trên ô mở danh sách và focus dòng đang chọn; ↑/↓ di chuyển; Enter chọn, đóng, focus về ô", async () => {
  const picked: string[] = [];
  render(<Harness onPick={(v) => picked.push(v)} />);
  try {
    trigger().focus();
    await act(async () => { await userEvent.keyboard("{ArrowDown}"); });
    assert.ok(screen.getByRole("listbox"));
    focusOn(screen.getByRole("option", { name: "Nguyễn An" }));
    await act(async () => { await userEvent.keyboard("{ArrowDown}"); });
    focusOn(screen.getByRole("option", { name: "Trần Bình" }));
    await act(async () => { await userEvent.keyboard("{ArrowDown}"); });
    focusOn(screen.getByRole("option", { name: "Trần Bình" }), "hết dòng thì đứng yên");
    await act(async () => { await userEvent.keyboard("{ArrowUp}{ArrowUp}"); });
    focusOn(screen.getByRole("option", { name: "Chưa phân công" }));
    await act(async () => { await userEvent.keyboard("{Enter}"); });
    assert.deepEqual(picked, [""]);
    assert.ok(screen.queryByRole("listbox") === null);
    focusOn(trigger());
    assert.equal(trigger().textContent, "Chưa phân công");
  } finally { cleanup(); }
});

test("bàn phím: ↑ trên ô mở danh sách; Space chọn dòng đang xét", async () => {
  const picked: string[] = [];
  render(<Harness initial="" onPick={(v) => picked.push(v)} />);
  try {
    trigger().focus();
    await act(async () => { await userEvent.keyboard("{ArrowUp}"); });
    focusOn(screen.getByRole("option", { name: "Chưa phân công" }));
    await act(async () => { await userEvent.keyboard("{ArrowDown}{ }"); });
    assert.deepEqual(picked, ["11"]);
    focusOn(trigger());
  } finally { cleanup(); }
});

test("Esc khi focus đang ở trong listbox ⇒ đóng, không đổi giá trị, focus về ô", async () => {
  const picked: string[] = [];
  render(<Harness onPick={(v) => picked.push(v)} />);
  try {
    await act(async () => { await userEvent.click(trigger()); });
    const row = screen.getByRole("option", { name: "Nguyễn An" });
    focusOn(row, "focus đã rời ô và nằm trong listbox trước khi nhấn Esc");
    await act(async () => { await userEvent.keyboard("{ArrowDown}"); });
    await act(async () => { await userEvent.keyboard("{Escape}"); });
    assert.ok(screen.queryByRole("listbox") === null);
    assert.deepEqual(picked, []);
    assert.equal(trigger().textContent, "Nguyễn An");
    focusOn(trigger());
  } finally { cleanup(); }
});

test("Tab đóng danh sách và focus đi tiếp sang ô kế, không bị giữ lại", async () => {
  render(<Harness />);
  try {
    await act(async () => { await userEvent.click(trigger()); });
    assert.ok(document.activeElement !== trigger(), "focus đã rời ô");
    await act(async () => { await userEvent.tab(); });
    assert.ok(screen.queryByRole("listbox") === null);
    focusOn(screen.getByRole("button", { name: "Ô kế tiếp" }));
  } finally { cleanup(); }
});

test("bấm ra ngoài đóng danh sách và không đổi giá trị", async () => {
  const picked: string[] = [];
  render(<Harness onPick={(v) => picked.push(v)} />);
  try {
    await act(async () => { await userEvent.click(trigger()); });
    assert.ok(screen.getByRole("listbox"));
    await act(async () => { await userEvent.click(screen.getByText("ngoài")); });
    assert.ok(screen.queryByRole("listbox") === null);
    assert.deepEqual(picked, []);
  } finally { cleanup(); }
});

test("bấm lại ô khi đang mở ⇒ đóng", async () => {
  render(<Harness />);
  try {
    await act(async () => { await userEvent.click(trigger()); });
    await act(async () => { await userEvent.click(trigger()); });
    assert.ok(screen.queryByRole("listbox") === null);
  } finally { cleanup(); }
});

test("disabled: nút disabled, bấm chuột và ↓ đều không mở", async () => {
  render(<Harness disabled />);
  try {
    const button = trigger() as HTMLButtonElement;
    assert.equal(button.disabled, true);
    for (const lop of ["disabled:bg-surface-disabled", "disabled:border-border-disabled", "disabled:text-text-on-disabled"]) assert.ok(button.classList.contains(lop), `thiếu ${lop}`);
    assert.ok(!button.className.includes("opacity-"), "không làm mờ cả nút");
    await act(async () => { await userEvent.click(button); });
    button.focus();
    await act(async () => { await userEvent.keyboard("{ArrowDown}"); });
    assert.ok(screen.queryByRole("listbox") === null);
  } finally { cleanup(); }
});

test("đang mở mà bị disabled (đang gửi) ⇒ danh sách đóng", async () => {
  function Wrapper() {
    const [busy, setBusy] = useState(false);
    return (
      <>
        <Dropdown id="x" value="11" options={options} disabled={busy} onChange={() => {}} />
        <button type="button" onClick={() => setBusy(true)}>khoá</button>
      </>
    );
  }
  render(<Wrapper />);
  try {
    await act(async () => { await userEvent.click(document.getElementById("x") as HTMLElement); });
    assert.ok(screen.getByRole("listbox"));
    await act(async () => { screen.getByRole("button", { name: "khoá" }).click(); });
    assert.ok(screen.queryByRole("listbox") === null);
  } finally { cleanup(); }
});

test("Dropdown portal: danh sách vẽ vào body, đặt cố định dưới ô; chọn một dòng gọi onChange và đóng", async () => {
  try {
    const picks: string[] = [];
    render(
      <div style={{ overflow: "hidden", height: 40 }}>
        <label htmlFor="p">Người</label>
        <Dropdown portal id="p" value="" options={options} placeholder="Chọn người" onChange={(v) => picks.push(v)} />
      </div>,
    );
    await act(async () => { await userEvent.click(screen.getByRole("button", { name: "Người" })); });
    const list = screen.getByRole("listbox");
    assert.equal(list.parentElement, document.body, "không nằm trong khung overflow của nơi dùng");
    assert.equal(list.style.position, "fixed");
    assert.ok(list.className.includes("z-[var(--z-modal)]"));
    await act(async () => { await userEvent.click(screen.getByRole("option", { name: "Trần Bình" })); });
    assert.deepEqual(picks, ["12"]);
    assert.equal(screen.queryAllByRole("listbox").length, 0);
  } finally {
    cleanup();
  }
});

test("Dropdown portal: cuộn trang khi đang mở thì đóng danh sách (vị trí cố định không còn khớp ô)", async () => {
  try {
    render(<Dropdown portal id="p2" value="" options={options} placeholder="Chọn" onChange={() => {}} />);
    await act(async () => { await userEvent.click(screen.getByRole("button")); });
    assert.ok(screen.getByRole("listbox"));
    await act(async () => { fireEvent.scroll(window); });
    assert.equal(screen.queryAllByRole("listbox").length, 0);
  } finally {
    cleanup();
  }
});
