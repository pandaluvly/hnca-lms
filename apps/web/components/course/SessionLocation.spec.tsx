/**
 * `SessionLocationInfo` (DR D16, Plan F Task 4) — dùng chung cho dòng buổi, trang chi tiết buổi,
 * và Home. Test riêng ở đây tập trung vào phần LOGIC chung cho cả ba chỗ dùng: `leadText`, và luật
 * an toàn `map_url` (chỉ render link khi bắt đầu đúng `https://`) — hai component gọi nó
 * (`SessionItem`, `DynamicPrimaryCard`) không cần tự lặp lại các ca này.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, render, screen } from "@testing-library/react";
import { SessionLocationInfo, type SessionLocation } from "./SessionLocation.js";

function loc(over: Partial<SessionLocation> = {}): SessionLocation {
  return { name: "Văn phòng HNCA Q1", address: "12 Nguyễn Huệ, Q1", map_url: "https://maps.example.test/a", ...over };
}

test("leadText mặc định 'Đến lớp': hiện 'Đến lớp: <tên>'", () => {
  render(<SessionLocationInfo location={loc()} />);
  assert.ok(screen.getByText("Đến lớp: Văn phòng HNCA Q1"));
  cleanup();
});

test("leadText={null} (trang chi tiết buổi — đã có heading 'Địa điểm' riêng): CHỈ hiện tên, không lặp chữ", () => {
  render(<SessionLocationInfo location={loc()} leadText={null} />);
  assert.ok(screen.getByText("Văn phòng HNCA Q1"));
  assert.equal(screen.queryAllByText(/Đến lớp/).length, 0);
  cleanup();
});

test("address=null: KHÔNG render dòng địa chỉ, không văng lỗi", () => {
  render(<SessionLocationInfo location={loc({ address: null })} />);
  assert.ok(screen.getByText("Đến lớp: Văn phòng HNCA Q1"));
  assert.equal(screen.queryAllByText("12 Nguyễn Huệ, Q1").length, 0);
  cleanup();
});

test("map_url hợp lệ (https://): 'Mở bản đồ' là link TRỎ ĐÚNG map_url, mở tab mới an toàn", () => {
  render(<SessionLocationInfo location={loc({ map_url: "https://maps.example.test/xyz" })} />);
  const link = screen.getByRole("link", { name: /Mở bản đồ/ });
  assert.equal(link.getAttribute("href"), "https://maps.example.test/xyz");
  assert.equal(link.getAttribute("target"), "_blank");
  assert.match(link.getAttribute("rel") ?? "", /noopener/);
  cleanup();
});

test("map_url = null: KHÔNG render nút 'Mở bản đồ'", () => {
  render(<SessionLocationInfo location={loc({ map_url: null })} />);
  assert.equal(screen.queryAllByRole("link", { name: /Mở bản đồ/ }).length, 0);
  cleanup();
});

// ── Counterexample chính (Behaviour F-T4): "chỉ kiểm chuỗi khác rỗng" — PHẢI phân biệt được với
// "bắt đầu đúng https://". `javascript:`/`http://` đều là chuỗi khác rỗng.
test("map_url = 'javascript:alert(1)' (khác rỗng nhưng KHÔNG an toàn): KHÔNG render nút — counterexample 'chỉ kiểm khác rỗng' phải đỏ ở đây", () => {
  render(<SessionLocationInfo location={loc({ map_url: "javascript:alert(1)" })} />);
  assert.equal(screen.queryAllByRole("link", { name: /Mở bản đồ/ }).length, 0);
  cleanup();
});

test("map_url = 'http://...' (không phải https): KHÔNG render nút", () => {
  render(<SessionLocationInfo location={loc({ map_url: "http://maps.example.test/a" })} />);
  assert.equal(screen.queryAllByRole("link", { name: /Mở bản đồ/ }).length, 0);
  cleanup();
});

test("map_url = '' (chuỗi rỗng): KHÔNG render nút", () => {
  render(<SessionLocationInfo location={loc({ map_url: "" })} />);
  assert.equal(screen.queryAllByRole("link", { name: /Mở bản đồ/ }).length, 0);
  cleanup();
});
