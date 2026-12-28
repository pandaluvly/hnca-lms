/**
 * `SessionResourceList` — `slide_pdf` có `download_url` ⇒ nút "Xem slide" mở tab mới; loại khác giữ
 * "Tải xuống" / "Mở liên kết".
 */

import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { SessionResource } from "@/lib/schemas";
import { SessionResourceList } from "./SessionResourceList.js";

function res(over: Partial<SessionResource>): SessionResource {
  return { id: 1, title: "Tài liệu", resource_type: "template_file", file_size_bytes: 1000, ...over };
}

test("slide_pdf có download_url: link 'Xem slide' trỏ đúng href, target=_blank, icon trình chiếu", () => {
  render(
    <SessionResourceList
      resources={[res({ id: 1, title: "Slide Buổi 1", resource_type: "slide_pdf", download_url: "https://r2.example/slide.pdf?x=1" })]}
    />,
  );
  const link = within(screen.getByText("Slide Buổi 1").closest("li")!).getByRole("link", { name: "Xem slide" });
  assert.equal(link.getAttribute("href"), "https://r2.example/slide.pdf?x=1");
  assert.equal(link.getAttribute("target"), "_blank");
  assert.match(link.getAttribute("rel") ?? "", /noopener/);
  assert.equal(link.querySelector("svg")?.classList.contains("lucide-presentation"), true);
  assert.equal(screen.queryAllByRole("link", { name: "Tải xuống" }).length, 0);
  cleanup();
});

test("template_file: 'Tải xuống'; external_link: 'Mở liên kết'; không có chữ 'Xem slide'", () => {
  render(
    <SessionResourceList
      resources={[
        res({ id: 2, title: "Mẫu bài làm", resource_type: "template_file", download_url: "https://r2.example/mau.docx" }),
        res({ id: 3, title: "Đọc thêm", resource_type: "external_link", file_size_bytes: null, external_url: "https://example.com/doc" }),
      ]}
    />,
  );
  const tai = within(screen.getByText("Mẫu bài làm").closest("li")!).getByRole("link", { name: "Tải xuống" });
  assert.equal(tai.getAttribute("href"), "https://r2.example/mau.docx");
  assert.equal(tai.getAttribute("target"), "_blank");
  assert.ok(within(screen.getByText("Đọc thêm").closest("li")!).getByRole("link", { name: "Mở liên kết" }));
  assert.equal(screen.queryAllByRole("link", { name: "Xem slide" }).length, 0);
  cleanup();
});

test("slide_pdf thiếu download_url (dữ liệu bất thường): không render link 'Xem slide'", () => {
  render(<SessionResourceList resources={[res({ id: 4, title: "Slide lỗi", resource_type: "slide_pdf" })]} />);
  assert.equal(screen.queryAllByRole("link").length, 0);
  assert.ok(screen.getByText("Chưa có liên kết"));
  cleanup();
});
