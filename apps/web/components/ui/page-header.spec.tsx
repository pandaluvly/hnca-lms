import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, render, screen } from "@testing-library/react";
import { PageHeader } from "./page-header.js";

test("thẻ đầu trang: Card Thường chứa lời chào → quay lại → eyebrow → h1 → phụ đề → chip → khối thêm, đúng thứ tự", () => {
  const { container } = render(
    <PageHeader
      greeting="Chào anh Khang"
      back={{ href: "/lop-cua-toi", label: "Lớp của tôi" }}
      eyebrow="K01"
      title="Cơ bản — Lớp 2"
      subtitle="Đã học 0/3 buổi"
      chip={<span>Sắp khai giảng</span>}
    >
      <div data-testid="them">hàng tab</div>
    </PageHeader>,
  );
  const the = container.firstElementChild as HTMLElement;
  assert.equal(the.getAttribute("data-variant"), "thuong");
  const h1 = screen.getByRole("heading", { level: 1 });
  assert.equal(h1.textContent, "Cơ bản — Lớp 2");
  assert.ok(h1.classList.contains("kieu-headline"));
  const thuTu = [
    screen.getByText("Chào anh Khang"),
    screen.getByRole("link", { name: /Lớp của tôi/ }),
    screen.getByText("K01"),
    h1,
    screen.getByText("Đã học 0/3 buổi"),
    screen.getByText("Sắp khai giảng"),
    screen.getByTestId("them"),
  ];
  for (let i = 1; i < thuTu.length; i += 1) {
    assert.ok(thuTu[i - 1]!.compareDocumentPosition(thuTu[i]!) & Node.DOCUMENT_POSITION_FOLLOWING, `mục ${i} đứng sau mục ${i - 1}`);
  }
  assert.equal(screen.getByRole("link", { name: /Lớp của tôi/ }).getAttribute("href"), "/lop-cua-toi");
  assert.ok(the.contains(thuTu[thuTu.length - 1]!), "mọi mục nằm trong một thẻ");
  cleanup();
});

test("thẻ đầu trang chỉ có tiêu đề: không sinh khối rỗng cho mục vắng", () => {
  const { container } = render(<PageHeader title="Hồ sơ">{null}</PageHeader>);
  const the = container.firstElementChild as HTMLElement;
  assert.deepEqual(Array.from(the.children).map((el) => el.tagName), ["H1"]);
  cleanup();
});
