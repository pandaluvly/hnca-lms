import assert from "node:assert/strict";
import test from "node:test";
import { render, screen } from "@testing-library/react";
import { Logo } from "./Logo.js";

test("Logo hiển thị wordmark chính thức với tên thương hiệu qua alt", () => {
  render(<Logo />);
  const logo = screen.getByRole("img", { name: "Hưng Nghiệp Cùng AI" });
  assert.equal(logo.getAttribute("src"), "/brand/ngang-mau.svg");
  assert.match(logo.className, /h-10/);
  assert.match(logo.className, /w-auto/);
});

test("Logo hẹp dùng icon ở mobile và wordmark từ md", () => {
  render(<Logo compactOnMobile />);
  const logos = screen.getAllByRole("img", { name: "Hưng Nghiệp Cùng AI" });
  assert.deepEqual(logos.map((logo) => logo.getAttribute("src")), ["/brand/icon-mau.svg", "/brand/ngang-mau.svg"]);
  assert.equal(logos[0]?.getAttribute("height"), "28");
  assert.equal(logos[0]?.hasAttribute("width"), false);
  // Preflight `img { height: auto }` đè thuộc tính height ⇒ chiều cao phải nằm trong style.
  assert.equal(logos[0]?.style.height, "28px");
  assert.equal(logos[0]?.style.width, "auto");
  assert.match(logos[1]?.className ?? "", /hidden/);
  assert.match(logos[1]?.className ?? "", /md:block/);
});
