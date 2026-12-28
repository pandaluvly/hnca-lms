/** Ảnh bìa khoá học: khung tỉ lệ cố định, bìa mặc định khi chưa có ảnh hoặc ảnh tải lỗi. */

import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CourseCover } from "./CourseCover.js";

test("chưa có ảnh: bìa mặc định có icon và chữ cái đầu tên khoá, không có <img>, không phải ô trống", () => {
  render(<CourseCover title="ứng dụng AI văn phòng" thumbnailUrl={null} />);
  const cover = screen.getByTestId("course-cover");
  assert.ok(cover.querySelector("img") === null, "bìa mặc định không có <img>");
  const macDinh = screen.getByTestId("course-cover-default");
  assert.ok(macDinh.querySelector("svg.lucide-graduation-cap"));
  assert.equal(macDinh.textContent, "Ứ");
  assert.match(cover.className, /\bbg-primary-fill\b/);
  cleanup();
});

test("có ảnh: <img> alt = tên khoá, loading=lazy, nằm trong khung tỉ lệ 16:9 cố định", () => {
  render(<CourseCover title="AI văn phòng" thumbnailUrl="https://r2.test/get/a.png" />);
  const img = screen.getByRole("img", { name: "AI văn phòng" });
  assert.equal(img.getAttribute("src"), "https://r2.test/get/a.png");
  assert.equal(img.getAttribute("loading"), "lazy");
  assert.match(img.className, /\bobject-cover\b/);
  assert.match(screen.getByTestId("course-cover").className, /aspect-\[16\/9\]/);
  assert.ok(screen.queryByTestId("course-cover-default") === null, "có ảnh thì không hiện bìa mặc định");
  cleanup();
});

test("ảnh tải lỗi (URL ký hết hạn) ⇒ rơi về bìa mặc định", () => {
  render(<CourseCover title="AI văn phòng" thumbnailUrl="https://r2.test/get/het-han.png" />);
  fireEvent.error(screen.getByRole("img", { name: "AI văn phòng" }));
  assert.ok(screen.queryByRole("img") === null, "ảnh lỗi thì bỏ <img>");
  assert.ok(screen.getByTestId("course-cover-default"));
  cleanup();
});

test("dải bìa Home: cao cố định 64px (80px từ sm), không theo tỉ lệ ảnh", () => {
  render(<CourseCover variant="strip" title="AI văn phòng" thumbnailUrl="https://r2.test/get/a.png" />);
  const cover = screen.getByTestId("course-cover");
  assert.match(cover.className, /\bh-16\b/);
  assert.match(cover.className, /\bsm:h-20\b/);
  assert.doesNotMatch(cover.className, /aspect-/);
  cleanup();
});
