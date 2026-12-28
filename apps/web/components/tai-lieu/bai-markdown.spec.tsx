/** `BaiMarkdown` — thân bài của mục Tài liệu (DC H3): an toàn khi gặp markdown độc, ảnh chỉ của chính bài. */
import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, render, screen, within } from "@testing-library/react";
import { mucLucTuMarkdown } from "../../lib/tai-lieu.js";
import { BaiMarkdown } from "./BaiMarkdown.js";

const ANH = [{ id: "7", url: "https://r2.example/anh-7.png" }];

function ve(markdown: string, anh = ANH) {
  return render(<BaiMarkdown markdown={markdown} anh={anh} />);
}

test("HTML thô không thành phần tử: <script> và <img onerror> bị bỏ hẳn", () => {
  const { container } = ve('Trước\n\n<script>window.__xss = 1</script>\n\n<img src="x" onerror="window.__xss = 2">\n\nSau');
  assert.ok(container.querySelector("script") === null, "không có thẻ script");
  assert.ok(container.querySelector("img") === null, "không có thẻ img");
  assert.ok(container.querySelector("[onerror]") === null, "không có thuộc tính onerror");
  assert.equal((window as unknown as { __xss?: number }).__xss, undefined);
  assert.ok(screen.getByText("Trước"));
  assert.ok(screen.getByText("Sau"));
  cleanup();
});

test("liên kết: chỉ http/https/mailto thành thẻ a; javascript:, data:, đường tương đối ra chữ thường; mở tab mới an toàn", () => {
  const { container } = ve("[an toàn](https://a.vn/x) [thư](mailto:a@b.vn) [độc](javascript:alert(1)) [data](data:text/html,x) [tương đối](/ho-so)");
  const href = (ten: string) => screen.getByText(ten).closest("a")!.getAttribute("href");
  assert.equal(href("an toàn"), "https://a.vn/x");
  assert.equal(href("thư"), "mailto:a@b.vn");
  for (const ten of ["độc", "data", "tương đối"]) {
    assert.ok(screen.getByText(ten, { exact: false }).closest("a") === null, `${ten}: không được là thẻ a`);
  }
  assert.equal(container.querySelectorAll("a").length, 2);
  const an = screen.getByText("an toàn").closest("a")!;
  assert.equal(an.getAttribute("target"), "_blank");
  assert.match(an.getAttribute("rel") ?? "", /noopener/);
  assert.equal(container.querySelectorAll("a[href^='javascript']").length, 0);
  cleanup();
});

test("ảnh: anh:<id> có trong mảng anh của bài ⇒ ra URL + chú thích; id của bài khác và địa chỉ ngoài ⇒ chỉ còn chú thích chữ", () => {
  const { container } = ve("![Hình của bài](anh:7)\n\n![Ảnh bài khác](anh:99)\n\n![Ảnh ngoài](https://evil.example/t.png)");
  const imgs = Array.from(container.querySelectorAll("img"));
  assert.deepEqual(imgs.map((i) => i.getAttribute("src")), ["https://r2.example/anh-7.png"]);
  assert.ok(screen.getByText("Hình của bài"));
  assert.ok(screen.getByText("Ảnh bài khác"), "không có URL ⇒ vẫn hiện chú thích chữ");
  assert.ok(screen.getByText("Ảnh ngoài"));
  cleanup();
});

test("bảng, khối code, tiêu đề: h1 hạ thành h2 (trang đã có h1 là tên bài); h2 có id không dấu cho mục lục", () => {
  const { container } = ve("# Tiêu đề lớn\n\n## Chuyện gì hay xảy ra\n\n### Mục con\n\n| Lỗi | Hậu quả |\n|---|---|\n| A | B |\n\n```js\nconst a = 1;\n```");
  assert.ok(container.querySelector("h1") === null, "không có h1 trong thân bài");
  assert.equal(container.querySelector("h2#chuyen-gi-hay-xay-ra")?.textContent, "Chuyện gì hay xảy ra");
  assert.equal(container.querySelectorAll("h2").length, 2);
  assert.ok(container.querySelector("h3"));
  const bang = screen.getByRole("table");
  assert.ok(within(bang).getByRole("columnheader", { name: "Lỗi" }));
  assert.ok(within(bang).getByRole("cell", { name: "B" }));
  assert.equal(container.querySelector("pre code")?.textContent, "const a = 1;");
  cleanup();
});

test("khối `> Đọc nhanh:` thành khung Đọc nhanh, bỏ chữ dẫn đầu; trích dẫn thường giữ là blockquote", () => {
  const { container } = ve("> Đọc nhanh: Chat để bàn, file để chốt.\n\nĐoạn.\n\n> Một câu trích dẫn.");
  const khung = container.querySelector("aside")!;
  assert.ok(within(khung as HTMLElement).getByText("Đọc nhanh"));
  assert.ok(within(khung as HTMLElement).getByText("Chat để bàn, file để chốt."));
  assert.equal(khung.textContent?.includes("Đọc nhanh:"), false);
  assert.equal(container.querySelectorAll("blockquote").length, 1);
  cleanup();
});

test("khối mermaid: trước khi vẽ xong vẫn đọc được mã nguồn sơ đồ", () => {
  ve("```mermaid\ngraph TD; A-->B;\n```");
  assert.ok(screen.getByText("graph TD; A-->B;"));
  cleanup();
});

test("lời kể: 'Anh Khang kể:' … 'Hết phần anh Khang kể.' thành khung có tên người kể + chữ cái đầu; markdown trong khung vẫn an toàn; chữ mở/đóng không hiện lại", () => {
  const { container } = ve(["Mở bài.", "Anh Khang kể:", "Hồi đó mình bàn giao bằng **miệng**.", "[độc](javascript:alert(1)) <script>window.__ke = 1</script>", "Hết phần anh Khang kể.", "Kết bài."].join("\n\n"));
  const khung = container.querySelector("[data-slot='loi-ke']") as HTMLElement;
  assert.ok(khung, "có khung lời kể");
  assert.equal(khung.getAttribute("aria-label"), "Anh Khang kể");
  assert.ok(within(khung).getByText("Anh Khang kể"), "tên người kể");
  assert.ok(within(khung).getByText("AK"), "avatar chữ cái đầu + cuối");
  assert.equal(within(khung).getByText("miệng").tagName, "STRONG", "markdown thường trong khung vẫn được dựng");
  assert.ok(khung.querySelector("script") === null && khung.querySelector("a[href^='javascript']") === null, "khung lời kể không mở đường cho HTML/liên kết độc");
  assert.equal((window as unknown as { __ke?: number }).__ke, undefined);
  assert.ok(screen.queryByText(/Hết phần/) === null, "dòng đóng là dấu hiệu, không in ra");
  assert.ok(screen.queryByText("Anh Khang kể:") === null, "dòng mở là dấu hiệu, không in ra");
  assert.ok(screen.getByText("Mở bài.") && screen.getByText("Kết bài."));
  assert.ok(!khung.contains(screen.getByText("Mở bài.")) && !khung.contains(screen.getByText("Kết bài.")), "đoạn ngoài không bị nuốt vào khung");
  cleanup();
});

test("lời kể: chỉ có dòng mở, không có dòng đóng ⇒ không thành khung, nội dung giữ nguyên", () => {
  const { container } = ve("Anh Khang kể:\n\nVẫn chưa hết.");
  assert.ok(container.querySelector("[data-slot='loi-ke']") === null);
  assert.ok(screen.getByText("Anh Khang kể:") && screen.getByText("Vẫn chưa hết."));
  cleanup();
});

test("tiêu đề trùng chữ: id thứ hai trở đi thêm -2, -3, khớp mục lục, kể cả khi tiêu đề nằm trong khối lời kể", () => {
  const md = [
    "## Cách làm", "A.",
    "## Cách làm", "B.",
    "Lan kể:", "## Cách làm", "Chuyện của Lan.", "Hết phần Lan kể.",
    "## Cách làm 2", "C.",
    "## Cách **làm**", "D.",
  ].join("\n\n");
  const { container } = ve(md);
  const idVe = Array.from(container.querySelectorAll("h2")).map((h) => h.id);
  assert.equal(new Set(idVe).size, idVe.length, `id trùng: ${idVe.join(", ")}`);
  assert.deepEqual(idVe, ["cach-lam", "cach-lam-2", "cach-lam-3", "cach-lam-2-2", "cach-lam-4"]);
  assert.deepEqual(mucLucTuMarkdown(md).map((m) => m.id), idVe);
  cleanup();
});

test("tiêu đề có ảnh hoặc dấu gạch dưới: id trên bài đúng bằng id mục lục trỏ tới", () => {
  const md = ["## Bước một ![sơ đồ](anh:1)", "A.", "## ![Ảnh chụp màn hình](anh:2)", "B.", "## Đặt tên file_ban_giao", "C."].join("\n\n");
  const { container } = ve(md);
  const idVe = Array.from(container.querySelectorAll("h2")).map((h) => h.id);
  assert.deepEqual(idVe, mucLucTuMarkdown(md).map((m) => m.id));
  assert.equal(idVe[0], "buoc-mot-so-do");
  cleanup();
});

test("chuỗi dài trong code và link được ngắt dòng, không đẩy trang rộng hơn màn điện thoại", () => {
  const { container } = ve("Tệp `06-QuanLy/he-thong/2026-12-01_ban-giao-du-an_checkpoint.md` và [https://a.vn/mot-duong-dan-rat-dai](https://a.vn/mot-duong-dan-rat-dai).");
  for (const phanTu of [container.querySelector("code")!, container.querySelector("a")!]) assert.match(phanTu.className, /\bbreak-words\b/, phanTu.tagName);
  cleanup();
});
