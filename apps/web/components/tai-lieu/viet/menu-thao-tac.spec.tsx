/** Menu thao tác dùng chung ("⋯" đầu trang trình soạn, "⋮" dòng nháp): mẫu menu button của WAI-ARIA, dùng được chỉ bằng bàn phím. */
import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Ellipsis, Eye, FileText, Trash2 } from "lucide-react";
import { MenuThaoTac } from "./MenuThaoTac.js";

afterEach(() => cleanup());

function dung() {
  const da: string[] = [];
  render(
    <div>
      <button type="button">Trước</button>
      <MenuThaoTac
        nhanNut="Thêm thao tác"
        nhanMenu="Thao tác"
        bieuTuongNut={<Ellipsis aria-hidden="true" className="size-5" />}
        muc={[
          { nhan: "Xem trước", icon: Eye, onChon: () => da.push("xem") },
          { nhan: "Quy chuẩn viết bài", icon: FileText, onChon: () => da.push("quy-chuan") },
          { nhan: "Xoá nháp", icon: Trash2, onChon: () => da.push("xoa"), kieu: "danger" },
        ]}
      />
      <button type="button">Sau</button>
    </div>,
  );
  return { da, nut: screen.getByRole("button", { name: "Thêm thao tác" }) };
}

const muc = (ten: string) => screen.getByRole("menuitem", { name: ten });
const dangFocus = (el: Element, thongDiep: string) => assert.ok(document.activeElement === el, thongDiep);

test("nút mở: aria-haspopup=menu, aria-expanded theo trạng thái", async () => {
  const { nut } = dung();
  assert.equal(nut.getAttribute("aria-haspopup"), "menu");
  assert.equal(nut.getAttribute("aria-expanded"), "false");
  assert.ok(screen.queryByRole("menu") === null);
  await userEvent.click(nut);
  assert.equal(nut.getAttribute("aria-expanded"), "true");
  assert.ok(screen.getByRole("menu", { name: "Thao tác" }));
});

test("mở bằng ↓ ⇒ focus mục đầu; mở bằng ↑ ⇒ focus mục cuối", async () => {
  const { nut } = dung();
  nut.focus();
  await userEvent.keyboard("{ArrowDown}");
  dangFocus(muc("Xem trước"), "↓ mở menu và focus mục đầu");
  await userEvent.keyboard("{Escape}");
  await userEvent.keyboard("{ArrowUp}");
  dangFocus(muc("Xoá nháp"), "↑ mở menu và focus mục cuối");
});

test("mở bằng Enter hoặc Space ⇒ focus mục đầu", async () => {
  const { nut } = dung();
  nut.focus();
  await userEvent.keyboard("{Enter}");
  dangFocus(muc("Xem trước"), "Enter");
  await userEvent.keyboard("{Escape}");
  await userEvent.keyboard(" ");
  dangFocus(muc("Xem trước"), "Space");
});

test("↓/↑ đi vòng; Home/End về mục đầu/cuối", async () => {
  const { nut } = dung();
  nut.focus();
  await userEvent.keyboard("{ArrowDown}");
  await userEvent.keyboard("{ArrowDown}");
  dangFocus(muc("Quy chuẩn viết bài"), "↓ sang mục hai");
  await userEvent.keyboard("{ArrowDown}");
  dangFocus(muc("Xoá nháp"), "↓ sang mục ba");
  await userEvent.keyboard("{ArrowDown}");
  dangFocus(muc("Xem trước"), "↓ ở mục cuối về mục đầu");
  await userEvent.keyboard("{ArrowUp}");
  dangFocus(muc("Xoá nháp"), "↑ ở mục đầu về mục cuối");
  await userEvent.keyboard("{ArrowUp}");
  dangFocus(muc("Quy chuẩn viết bài"), "↑ lùi một mục");
  await userEvent.keyboard("{Home}");
  dangFocus(muc("Xem trước"), "Home");
  await userEvent.keyboard("{End}");
  dangFocus(muc("Xoá nháp"), "End");
});

test("không mục nào nằm trong chuỗi Tab", async () => {
  const { nut } = dung();
  await userEvent.click(nut);
  const ds = screen.getAllByRole("menuitem");
  assert.equal(ds.length, 3);
  for (const m of ds) assert.equal(m.getAttribute("tabindex"), "-1", m.textContent ?? "");
});

test("Esc đóng menu và trả focus về nút mở", async () => {
  const { nut } = dung();
  await userEvent.click(nut);
  dangFocus(muc("Xem trước"), "mở bằng click focus mục đầu");
  await userEvent.keyboard("{Escape}");
  assert.ok(screen.queryByRole("menu") === null, "menu đã đóng");
  assert.equal(nut.getAttribute("aria-expanded"), "false");
  dangFocus(nut, "focus về nút mở");
});

test("Tab đóng menu, focus đi tiếp sau nút mở; Shift+Tab đóng, focus lùi trước nút mở", async () => {
  const { nut } = dung();
  nut.focus();
  await userEvent.keyboard("{ArrowDown}");
  await userEvent.keyboard("{ArrowDown}");
  await userEvent.tab();
  assert.ok(screen.queryByRole("menu") === null, "Tab đóng menu");
  dangFocus(screen.getByRole("button", { name: "Sau" }), "focus sang phần tử sau nút mở");
  nut.focus();
  await userEvent.keyboard("{ArrowDown}");
  await userEvent.tab({ shift: true });
  assert.ok(screen.queryByRole("menu") === null, "Shift+Tab đóng menu");
  dangFocus(screen.getByRole("button", { name: "Trước" }), "focus về phần tử trước nút mở");
});

test("bấm ra ngoài thì đóng", async () => {
  const { nut, da } = dung();
  await userEvent.click(nut);
  await userEvent.click(screen.getByRole("button", { name: "Sau" }));
  assert.ok(screen.queryByRole("menu") === null);
  assert.deepEqual(da, []);
});

test("chọn mục bằng Enter: đóng menu và chạy đúng việc của mục đó", async () => {
  const { nut, da } = dung();
  nut.focus();
  await userEvent.keyboard("{ArrowDown}");
  await userEvent.keyboard("{End}");
  await userEvent.keyboard("{Enter}");
  assert.deepEqual(da, ["xoa"]);
  assert.ok(screen.queryByRole("menu") === null, "menu đã đóng");
  dangFocus(nut, "focus ở nút mở, không rơi về body");
  await userEvent.keyboard("{ArrowDown}");
  await userEvent.keyboard("{ArrowDown}");
  await userEvent.keyboard("{Enter}");
  assert.deepEqual(da, ["xoa", "quy-chuan"]);
});
