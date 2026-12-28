/** Thanh công cụ và vùng soạn (`.ai/DC-thu-vien-pr5c-web-viet-bai.md` H2, H4): roving tabindex, aria-pressed, ảnh và chú thích, link https. */
import assert from "node:assert/strict";
import test from "node:test";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { datKhungNhin } from "../../../test/kit.js";
import { patchProseMirrorRangeRects } from "../../course/tiptap-test-polyfill.js";
import { BaiVietEditor } from "./BaiVietEditor.js";

patchProseMirrorRangeRects();

async function dung(tuyChon: { md?: string; chiDoc?: boolean; onDoi?: (md: string) => void; onChonAnh?: (f: File) => void } = {}) {
  await act(async () => {
    render(
      <BaiVietEditor
        markdownBanDau={tuyChon.md ?? ""}
        chiDoc={tuyChon.chiDoc ?? false}
        layUrlAnh={(src) => (src === "anh:5" ? "https://r2.example/5.png" : null)}
        onDoiMarkdown={tuyChon.onDoi ?? (() => {})}
        onChonAnh={tuyChon.onChonAnh ?? (() => {})}
      />,
    );
  });
  await new Promise((r) => setTimeout(r, 0));
}
const nutThanh = () => screen.getAllByRole("button").filter((b) => b.hasAttribute("data-nut-thanh"));

test("thanh công cụ rộng: 13 nút theo frame, mỗi nút có aria-label tiếng Việt; chỉ nút bật/tắt có aria-pressed", async () => {
  await dung();
  const ten = nutThanh().map((b) => b.getAttribute("aria-label"));
  assert.deepEqual(ten, [
    "Tiêu đề mục (H2)", "Tiêu đề mục con (H3)", "Đậm", "Nghiêng", "Gạch ngang chữ", "Link", "Trích dẫn", "Danh sách chấm", "Danh sách số", "Khối code", "Chèn bảng", "Đường kẻ ngang", "Chèn ảnh",
  ]);
  assert.equal(screen.getByRole("toolbar", { name: "Định dạng bài viết" }).querySelectorAll("button").length, 13);
  assert.equal(screen.getByRole("button", { name: "Đậm" }).getAttribute("aria-pressed"), "false");
  assert.equal(screen.getByRole("button", { name: "Chèn ảnh" }).hasAttribute("aria-pressed"), false);
  assert.equal(screen.getByRole("button", { name: "Đường kẻ ngang" }).hasAttribute("aria-pressed"), false);
  cleanup();
});

test("Tab vào thanh một lần (đúng một nút tabindex 0), mũi tên đi giữa các nút, Tab tiếp ra khỏi thanh", async () => {
  await dung();
  assert.equal(nutThanh().filter((b) => b.tabIndex === 0).length, 1);
  await userEvent.tab();
  assert.equal(document.activeElement, screen.getByRole("button", { name: "Tiêu đề mục (H2)" }));
  await userEvent.keyboard("{ArrowRight}");
  assert.equal(document.activeElement, screen.getByRole("button", { name: "Tiêu đề mục con (H3)" }));
  await userEvent.keyboard("{End}");
  assert.equal(document.activeElement, screen.getByRole("button", { name: "Chèn ảnh" }));
  await userEvent.keyboard("{ArrowRight}");
  assert.equal(document.activeElement, screen.getByRole("button", { name: "Tiêu đề mục (H2)" }), "vòng về đầu");
  await userEvent.keyboard("{ArrowLeft}");
  assert.equal(document.activeElement, screen.getByRole("button", { name: "Chèn ảnh" }));
  await userEvent.tab();
  assert.ok(!nutThanh().includes(document.activeElement as HTMLButtonElement), "Tab ra khỏi thanh, không đi hết 13 nút");
  cleanup();
});

test("bấm Đậm rồi gõ ⇒ markdown có `**…**` và nút chuyển aria-pressed=true; bấm H2 ⇒ `## `; markdown báo lên là markdown, không HTML", async () => {
  const ra: string[] = [];
  await dung({ onDoi: (md) => ra.push(md) });
  await userEvent.click(screen.getByRole("button", { name: "Đậm" }));
  assert.equal(screen.getByRole("button", { name: "Đậm" }).getAttribute("aria-pressed"), "true");
  await userEvent.type(screen.getByRole("textbox", { name: "Nội dung bài viết" }), "chữ đậm");
  assert.match(ra.at(-1) ?? "", /\*\*chữ đậm\*\*/);
  await userEvent.click(screen.getByRole("button", { name: "Tiêu đề mục (H2)" }));
  assert.equal(screen.getByRole("button", { name: "Tiêu đề mục (H2)" }).getAttribute("aria-pressed"), "true");
  assert.match(ra.at(-1) ?? "", /^## /m);
  assert.ok(ra.every((md) => !/<[a-z]/i.test(md)), "không có HTML");
  cleanup();
});

test("điện thoại: chỉ nhóm ưu tiên và nút \"Thêm định dạng\"; mở ra thì hiện nốt các nút còn lại", async () => {
  const khoiPhuc = datKhungNhin(false);
  try {
    await dung();
    assert.deepEqual(
      nutThanh().map((b) => b.getAttribute("aria-label")),
      ["Tiêu đề mục (H2)", "Đậm", "Nghiêng", "Link", "Trích dẫn", "Danh sách chấm", "Chèn ảnh", "Thêm định dạng"],
    );
    await userEvent.click(screen.getByRole("button", { name: "Thêm định dạng" }));
    assert.equal(nutThanh().length, 8 + 6);
    assert.ok(screen.getByRole("button", { name: "Chèn bảng" }));
  } finally {
    khoiPhuc();
    cleanup();
  }
});

test("điện thoại: đúng một nút tabindex 0 khi đóng và khi mở \"Thêm định dạng\"; mũi tên từ nút Thêm đi tới nút phụ", async () => {
  const khoiPhuc = datKhungNhin(false);
  try {
    await dung();
    const soTab0 = () => nutThanh().filter((b) => b.tabIndex === 0).length;
    assert.equal(soTab0(), 1, "đóng");
    await userEvent.tab();
    await userEvent.keyboard("{End}");
    assert.ok(document.activeElement === screen.getByRole("button", { name: "Thêm định dạng" }));
    await userEvent.keyboard("{Enter}");
    assert.equal(screen.getByRole("button", { name: "Thêm định dạng" }).getAttribute("aria-expanded"), "true");
    assert.equal(soTab0(), 1, "mở");
    assert.equal(screen.getByRole("button", { name: "Thêm định dạng" }).tabIndex, 0, "nút đang focus giữ tabindex 0");
    await userEvent.keyboard("{ArrowRight}");
    assert.ok(document.activeElement === screen.getByRole("button", { name: "Tiêu đề mục con (H3)" }));
    assert.equal(soTab0(), 1, "sau khi đi tới nút phụ");
    await userEvent.keyboard("{End}");
    assert.ok(document.activeElement === screen.getByRole("button", { name: "Đường kẻ ngang" }));
    assert.equal(soTab0(), 1, "ở nút phụ cuối");
  } finally {
    khoiPhuc();
    cleanup();
  }
});

test("link: hộp nhập thay window.prompt, chỉ nhận https; link hợp lệ vào markdown", async () => {
  const ra: string[] = [];
  await dung({ md: "Xem tài liệu", onDoi: (md) => ra.push(md) });
  await userEvent.click(screen.getByRole("button", { name: "Link" }));
  const o = screen.getByLabelText("Địa chỉ link");
  await userEvent.type(o, "http://khong-an-toan.vn");
  await userEvent.click(screen.getByRole("button", { name: "Chèn link" }));
  assert.ok(screen.getByText("Link chỉ nhận địa chỉ bắt đầu bằng https://"));
  await userEvent.clear(o);
  await userEvent.type(o, "https://an-toan.vn/trang");
  await userEvent.click(screen.getByRole("button", { name: "Chèn link" }));
  assert.match(ra.at(-1) ?? "", /\[https:\/\/an-toan\.vn\/trang\]\(https:\/\/an-toan\.vn\/trang\)/);
  assert.ok(screen.queryByLabelText("Địa chỉ link") === null, "không còn phần tử");
  cleanup();
});

test("ảnh trong bài: hiện ảnh theo `anh:<id>`, ô chú thích có nhãn, thiếu chú thích có cảnh báo; gõ chú thích ⇒ cảnh báo mất và markdown có `![chú thích](anh:5)`", async () => {
  const ra: string[] = [];
  await dung({ md: "![](anh:5)", onDoi: (md) => ra.push(md) });
  const o = screen.getByLabelText("Chú thích ảnh (bắt buộc)");
  assert.equal(document.querySelector("figure img")?.getAttribute("src"), "https://r2.example/5.png");
  assert.ok(screen.getByText("Ảnh chưa có chú thích"));
  await userEvent.type(o, "Sơ đồ thư mục chung");
  assert.ok(screen.queryByText("Ảnh chưa có chú thích") === null, "không còn phần tử");
  assert.match(ra.at(-1) ?? "", /!\[Sơ đồ thư mục chung\]\(anh:5\)/);
  cleanup();
});

test("chọn tệp ảnh bằng nút ảnh báo lên `onChonAnh`", async () => {
  const nhan: File[] = [];
  await dung({ onChonAnh: (f) => nhan.push(f) });
  const o = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  assert.equal(o.accept, "image/jpeg,image/png,image/webp,image/gif");
  const tep = new File([new Uint8Array([1, 2, 3])], "a.png", { type: "image/png" });
  await userEvent.upload(o, tep);
  assert.equal(nhan.length, 1);
  assert.equal(nhan[0]?.name, "a.png");
  cleanup();
});

test("chỉ-đọc: mọi nút của thanh tắt", async () => {
  await dung({ chiDoc: true });
  assert.ok(nutThanh().every((b) => (b as HTMLButtonElement).disabled));
  cleanup();
});
